//! Starts, watches and stops the Python backend.
//!
//! The backend is the project's FastAPI app. It comes from one of two places:
//!
//! * a checkout of the repository, run with the `uv` on this machine. This is
//!   how a development build works, and what `AGENT_TEAM_HOME` selects;
//! * the copy carried inside the app, with its own `uv`. The first time the
//!   app opens, `uv` downloads Python and the dependencies into the app's
//!   data folder; nothing is ever written into the app itself.
//!
//! Either way it listens on a free local port and requires a random token,
//! so only this app can talk to it. It is started in its own process group
//! so that stopping it also stops the helpers it spawned (MCP servers).

use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

/// The first `uv run` in a fresh checkout installs dependencies.
const START_TIMEOUT: Duration = Duration::from_secs(120);
/// Downloading Python and every dependency on a slow connection.
const PREPARE_TIMEOUT: Duration = Duration::from_secs(20 * 60);
const STOP_GRACE: Duration = Duration::from_secs(5);
/// The Python the bundled backend runs on; `uv` downloads it.
const PYTHON_VERSION: &str = "3.12";

#[derive(Clone, Serialize)]
pub struct BackendInfo {
    pub url: String,
    pub token: String,
}

/// What the start-up screen shows while it waits.
#[derive(Clone, Serialize)]
pub struct Progress {
    /// `preparing` (first-time install), `starting`, `ready` or `failed`.
    pub step: &'static str,
    /// The latest line of output, for a sign of life during a long install.
    pub detail: String,
}

#[derive(Clone)]
enum Phase {
    Preparing,
    Starting,
    Ready(BackendInfo),
    Failed(String),
}

/// Where the backend's code comes from.
#[derive(Debug, PartialEq)]
pub enum Source {
    /// A checkout of the repository, run with this machine's `uv`.
    Checkout(PathBuf),
    /// The backend and `uv` shipped inside the app.
    Bundled { backend: PathBuf, bin: PathBuf },
}

/// Pick the backend. `home` is `AGENT_TEAM_HOME`; `dev` is a development build.
pub fn choose_source(
    home: Option<PathBuf>,
    resources: Option<&Path>,
    dev: bool,
    built_from: PathBuf,
) -> Source {
    if let Some(home) = home.filter(|h| !h.as_os_str().is_empty()) {
        return Source::Checkout(home);
    }
    if !dev {
        if let Some(resources) = resources {
            let backend = resources.join("backend");
            let bin = resources.join("bin");
            if backend.join("src/agent_team/server/app.py").is_file() && bin.join("uv").is_file() {
                return Source::Bundled { backend, bin };
            }
        }
    }
    Source::Checkout(built_from)
}

/// The checkout this build was compiled in: how a build made for this
/// machine (`tauri dev`, `tauri build`) finds its backend.
#[cfg(not(feature = "shipped"))]
fn built_from() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The app made to be given to other people (`npm run bundle`) does not
/// carry that path: it would take the builder's home folder, user name
/// included, along with it. That app runs the backend inside it, or the
/// checkout `AGENT_TEAM_HOME` names.
#[cfg(feature = "shipped")]
fn built_from() -> PathBuf {
    PathBuf::new()
}

/// Changes when the app or its locked dependencies change, so the installed
/// environment is refreshed exactly then.
pub fn stamp_for(version: &str, lock: &[u8]) -> String {
    // FNV-1a: stable across builds, which the standard hasher does not promise.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in lock {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{version} {hash:016x} python-{PYTHON_VERSION}")
}

/// The last line with something on it, shortened to fit one row.
pub fn last_line(text: &str) -> String {
    let line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let mut short: String = line.chars().take(140).collect();
    if line.chars().count() > 140 {
        short.push('…');
    }
    short
}

pub struct Supervisor {
    phase: Mutex<Phase>,
    changed: Condvar,
    child: Mutex<Option<Child>>,
    /// Bumped on every start, so a launch that was superseded cannot report.
    generation: Mutex<u64>,
    log_path: PathBuf,
    /// The app's own resources, where a bundled backend lives.
    resources: Option<PathBuf>,
    /// Where a bundled backend keeps everything it writes.
    data_dir: PathBuf,
    version: String,
}

impl Supervisor {
    pub fn new(log_path: PathBuf, resources: Option<PathBuf>, data_dir: PathBuf, version: String) -> Self {
        Self {
            phase: Mutex::new(Phase::Starting),
            changed: Condvar::new(),
            child: Mutex::new(None),
            generation: Mutex::new(0),
            log_path,
            resources,
            data_dir,
            version,
        }
    }

    /// Begin starting the backend. Returns at once; `wait` reports the outcome.
    pub fn start(self: &Arc<Self>) {
        let generation = {
            let mut g = self.generation.lock().unwrap();
            *g += 1;
            *g
        };
        *self.phase.lock().unwrap() = Phase::Starting;
        let this = Arc::clone(self);
        thread::spawn(move || {
            let outcome = match this.launch(generation) {
                Ok(info) => Phase::Ready(info),
                Err(message) => Phase::Failed(message),
            };
            this.set_phase(generation, outcome);
        });
    }

    fn current(&self, generation: u64) -> bool {
        *self.generation.lock().unwrap() == generation
    }

    fn set_phase(&self, generation: u64, phase: Phase) {
        if self.current(generation) {
            *self.phase.lock().unwrap() = phase;
            self.changed.notify_all();
        }
    }

    /// Block until the backend is ready or has failed to start.
    pub fn wait(&self) -> Result<BackendInfo, String> {
        let mut phase = self.phase.lock().unwrap();
        loop {
            match &*phase {
                Phase::Ready(info) => return Ok(info.clone()),
                Phase::Failed(message) => return Err(message.clone()),
                Phase::Preparing | Phase::Starting => phase = self.changed.wait(phase).unwrap(),
            }
        }
    }

    /// Where start-up has got to. Never blocks.
    pub fn progress(&self) -> Progress {
        let step = match &*self.phase.lock().unwrap() {
            Phase::Preparing => "preparing",
            Phase::Starting => "starting",
            Phase::Ready(_) => "ready",
            Phase::Failed(_) => "failed",
        };
        let detail = if step == "preparing" {
            last_line(&fs::read_to_string(&self.log_path).unwrap_or_default())
        } else {
            String::new()
        };
        Progress { step, detail }
    }

    /// Stop the backend and everything it started. Safe to call twice.
    pub fn stop(&self) {
        let Some(mut child) = self.child.lock().unwrap().take() else {
            return;
        };
        terminate(&mut child);
    }

    fn source(&self) -> Source {
        choose_source(
            std::env::var_os("AGENT_TEAM_HOME").map(PathBuf::from),
            self.resources.as_deref(),
            cfg!(debug_assertions),
            built_from(),
        )
    }

    /// Where a bundled backend writes: `AGENT_TEAM_DATA_HOME` if set, else the app's data folder.
    fn data_home(&self) -> PathBuf {
        match std::env::var_os("AGENT_TEAM_DATA_HOME") {
            Some(home) if !home.is_empty() => PathBuf::from(home),
            _ => self.data_dir.clone(),
        }
    }

    fn open_log(&self) -> Result<File, String> {
        if let Some(dir) = self.log_path.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
        }
        File::create(&self.log_path).map_err(|e| format!("Could not write {}: {e}", self.log_path.display()))
    }

    fn append_log(&self) -> Result<File, String> {
        OpenOptions::new()
            .append(true)
            .open(&self.log_path)
            .map_err(|e| format!("Could not write {}: {e}", self.log_path.display()))
    }

    /// Run `command` to the end, with its output in the log. Stoppable like the backend.
    fn run_to_end(&self, mut command: Command, generation: u64, limit: Duration) -> Result<bool, String> {
        command
            .stdin(Stdio::null())
            .stdout(self.append_log()?)
            .stderr(self.append_log()?);
        own_process_group(&mut command);
        let child = command.spawn().map_err(|e| format!("Could not run {:?}: {e}", command.get_program()))?;
        *self.child.lock().unwrap() = Some(child);
        let deadline = Instant::now() + limit;
        loop {
            if !self.current(generation) {
                return Err("Superseded by a newer start.".into());
            }
            {
                let mut slot = self.child.lock().unwrap();
                let Some(child) = slot.as_mut() else {
                    return Err("Stopped before it finished.".into());
                };
                if let Ok(Some(status)) = child.try_wait() {
                    *slot = None;
                    return Ok(status.success());
                }
            }
            if Instant::now() >= deadline {
                self.stop();
                return Err(format!("Still not finished after {} minutes.", limit.as_secs() / 60));
            }
            thread::sleep(Duration::from_millis(200));
        }
    }

    /// Make sure the bundled backend's Python and dependencies are installed.
    /// Returns the Python to run it with.
    fn prepare(&self, backend: &Path, bin: &Path, home: &Path, generation: u64) -> Result<PathBuf, String> {
        let runtime = home.join("runtime");
        let python = runtime.join("venv/bin/python");
        let stamp_path = runtime.join("stamp");
        let lock = fs::read(backend.join("uv.lock"))
            .map_err(|e| format!("The app is incomplete: could not read its uv.lock ({e})."))?;
        let stamp = stamp_for(&self.version, &lock);
        if python.is_file() && fs::read_to_string(&stamp_path).is_ok_and(|s| s == stamp) {
            return Ok(python);
        }

        self.set_phase(generation, Phase::Preparing);
        fs::create_dir_all(&runtime).map_err(|e| format!("Could not create {}: {e}", runtime.display()))?;
        let _ = fs::remove_file(&stamp_path);

        let mut command = Command::new(bin.join("uv"));
        command
            .args(["sync", "--frozen", "--no-dev", "--no-install-project", "--project"])
            .arg(backend)
            .current_dir(home);
        uv_environment(&mut command, &runtime);
        command.env("PATH", search_path(Some(bin)));

        let installed = self.run_to_end(command, generation, PREPARE_TIMEOUT).map_err(|e| {
            format!("Setting up the app's Python environment did not finish. {e}\n\n{}", self.log_tail())
        })?;
        if !installed || !python.is_file() {
            return Err(format!(
                "Could not set up the app's Python environment. This step downloads Python \
                 and the app's libraries, so it needs an internet connection the first time.\n\n{}",
                self.log_tail()
            ));
        }
        fs::write(&stamp_path, &stamp).map_err(|e| format!("Could not write {}: {e}", stamp_path.display()))?;
        Ok(python)
    }

    fn launch(&self, generation: u64) -> Result<BackendInfo, String> {
        let log = self.open_log()?;
        let log_err = log.try_clone().map_err(|e| e.to_string())?;
        let port = free_port().map_err(|e| format!("Could not find a free port: {e}"))?;
        let token = random_token().map_err(|e| format!("Could not create a token: {e}"))?;

        let mut command = match self.source() {
            Source::Checkout(repo) => {
                let repo = checkout_root(repo)?;
                let uv = find_program("uv").ok_or_else(|| {
                    "Could not find `uv`, which runs the backend. Install it from \
                     https://docs.astral.sh/uv/ and open the app again."
                        .to_string()
                })?;
                let mut command = Command::new(uv);
                command
                    .args(["run", "uvicorn"])
                    .current_dir(&repo)
                    .env("PYTHONPATH", python_path(&repo))
                    .env("PATH", search_path(None));
                command
            }
            Source::Bundled { backend, bin } => {
                let home = self.data_home();
                fs::create_dir_all(&home).map_err(|e| format!("Could not create {}: {e}", home.display()))?;
                let python = self.prepare(&backend, &bin, &home, generation)?;
                self.set_phase(generation, Phase::Starting);
                let mut command = Command::new(python);
                command
                    .args(["-m", "uvicorn"])
                    .current_dir(&home)
                    .env("AGENT_TEAM_DATA_HOME", &home)
                    .env("PYTHONPATH", backend.join("src"))
                    // The app's own files are never written to.
                    .env("PYTHONDONTWRITEBYTECODE", "1")
                    // MCP servers are started with the bundled `uvx`.
                    .env("PATH", search_path(Some(&bin)));
                uv_environment(&mut command, &home.join("runtime"));
                command
            }
        };
        command
            .args(["agent_team.server.app:app", "--host", "127.0.0.1", "--port"])
            .arg(port.to_string())
            .env("AGENT_TEAM_API_TOKEN", &token)
            // The backend exits by itself if this app disappears without stopping it.
            .env("AGENT_TEAM_PARENT_PID", std::process::id().to_string())
            .stdin(Stdio::null())
            .stdout(self.append_log().unwrap_or(log))
            .stderr(self.append_log().unwrap_or(log_err));
        own_process_group(&mut command);

        let child = command
            .spawn()
            .map_err(|e| format!("Could not start the backend with {:?}: {e}", command.get_program()))?;
        *self.child.lock().unwrap() = Some(child);

        let deadline = Instant::now() + START_TIMEOUT;
        loop {
            if !self.current(generation) {
                return Err("Superseded by a newer start.".into());
            }
            {
                let mut slot = self.child.lock().unwrap();
                let Some(child) = slot.as_mut() else {
                    return Err("The backend was stopped while starting.".into());
                };
                if let Ok(Some(status)) = child.try_wait() {
                    *slot = None;
                    return Err(format!(
                        "The backend stopped while starting ({status}).\n\n{}",
                        self.log_tail()
                    ));
                }
            }
            if healthy(port) {
                return Ok(BackendInfo { url: format!("http://127.0.0.1:{port}"), token });
            }
            if Instant::now() >= deadline {
                self.stop();
                return Err(format!(
                    "The backend did not answer within {} seconds.\n\n{}",
                    START_TIMEOUT.as_secs(),
                    self.log_tail()
                ));
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    fn log_tail(&self) -> String {
        let text = fs::read_to_string(&self.log_path).unwrap_or_default();
        let lines: Vec<&str> = text.lines().collect();
        let tail = lines[lines.len().saturating_sub(15)..].join("\n");
        format!("{tail}\n\nFull log: {}", self.log_path.display())
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.stop();
    }
}

/// A checkout is usable if the backend's entry point is in it.
fn checkout_root(root: PathBuf) -> Result<PathBuf, String> {
    if root.as_os_str().is_empty() {
        return Err(
            "This build of the app carries no backend. Set AGENT_TEAM_HOME to the folder of the Agent Team repository."
                .to_string(),
        );
    }
    let root = root.canonicalize().unwrap_or(root);
    if root.join("src/agent_team/server/app.py").is_file() {
        Ok(root)
    } else {
        Err(format!(
            "Could not find the Agent Team repository at {}. Set AGENT_TEAM_HOME to its folder.",
            root.display()
        ))
    }
}

/// Keep everything `uv` downloads inside the app's data folder, and make it
/// use its own Python whatever this machine happens to have.
fn uv_environment(command: &mut Command, runtime: &Path) {
    command
        .env("UV_PROJECT_ENVIRONMENT", runtime.join("venv"))
        .env("UV_PYTHON_INSTALL_DIR", runtime.join("python"))
        .env("UV_CACHE_DIR", runtime.join("cache"))
        .env("UV_TOOL_DIR", runtime.join("tools"))
        .env("UV_PYTHON_PREFERENCE", "only-managed")
        .env("UV_PYTHON", PYTHON_VERSION)
        .env("UV_NO_CONFIG", "1");
}

fn python_path(repo: &Path) -> OsString {
    let mut paths = vec![repo.join("src")];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(paths).unwrap_or_else(|_| repo.join("src").into_os_string())
}

/// An app opened from Finder gets a bare PATH, without the places `uv`,
/// `npx` and friends are usually installed. Add them.
fn search_dirs(first: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = first.map(Path::to_path_buf).into_iter().collect();
    dirs.extend(std::env::var_os("PATH").iter().flat_map(std::env::split_paths));
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        extra.push(home.join(".local/bin"));
        extra.push(home.join(".cargo/bin"));
    }
    for dir in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        extra.push(PathBuf::from(dir));
    }
    for dir in extra {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

fn search_path(first: Option<&Path>) -> OsString {
    std::env::join_paths(search_dirs(first)).unwrap_or_default()
}

fn find_program(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    search_dirs(None).into_iter().map(|dir| dir.join(&file)).find(|path| path.is_file())
}

fn free_port() -> std::io::Result<u16> {
    Ok(TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

fn random_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// True once `GET /health` answers 200.
fn healthy(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    if stream
        .write_all(b"GET /health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .is_err()
    {
        return false;
    }
    // "HTTP/1.1 200 OK": the status code is bytes 9..12.
    let mut head = [0u8; 12];
    stream.read_exact(&mut head).is_ok() && head.starts_with(b"HTTP/1.") && &head[9..12] == b"200"
}

#[cfg(unix)]
fn own_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
fn own_process_group(_command: &mut Command) {}

/// Ask the backend's whole process group to stop; force it after a grace period.
#[cfg(unix)]
fn terminate(child: &mut Child) {
    let group = -(child.id() as libc::pid_t);
    unsafe { libc::kill(group, libc::SIGTERM) };
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        // The group is gone once signalling it fails.
        let leader_done = matches!(child.try_wait(), Ok(Some(_)));
        if leader_done && unsafe { libc::kill(group, 0) } != 0 {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    unsafe { libc::kill(group, libc::SIGKILL) };
    let _ = child.wait();
}

#[cfg(not(unix))]
fn terminate(child: &mut Child) {
    let _ = STOP_GRACE;
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle_in(dir: &Path) {
        fs::create_dir_all(dir.join("backend/src/agent_team/server")).unwrap();
        fs::write(dir.join("backend/src/agent_team/server/app.py"), "").unwrap();
        fs::create_dir_all(dir.join("bin")).unwrap();
        fs::write(dir.join("bin/uv"), "").unwrap();
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mat-agent-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_packaged_app_uses_its_own_backend() {
        let dir = scratch("bundled");
        bundle_in(&dir);
        let source = choose_source(None, Some(&dir), false, PathBuf::from("/checkout"));
        assert_eq!(source, Source::Bundled { backend: dir.join("backend"), bin: dir.join("bin") });
    }

    #[test]
    fn agent_team_home_wins_over_the_bundle() {
        let dir = scratch("home");
        bundle_in(&dir);
        let source = choose_source(Some(PathBuf::from("/mine")), Some(&dir), false, PathBuf::from("/checkout"));
        assert_eq!(source, Source::Checkout(PathBuf::from("/mine")));
    }

    #[test]
    fn an_empty_agent_team_home_is_ignored() {
        let dir = scratch("empty-home");
        bundle_in(&dir);
        let source = choose_source(Some(PathBuf::new()), Some(&dir), false, PathBuf::from("/checkout"));
        assert!(matches!(source, Source::Bundled { .. }));
    }

    #[test]
    fn a_build_that_knows_no_checkout_says_what_to_set() {
        // The app for other people has no path compiled in; without the backend inside it either:
        let error = checkout_root(PathBuf::new()).unwrap_err();
        assert!(error.contains("AGENT_TEAM_HOME"), "{error}");
        assert!(!error.contains(" at ."), "{error}");
    }

    #[test]
    #[cfg(not(feature = "shipped"))]
    fn a_build_for_this_machine_knows_where_it_was_built() {
        assert!(built_from().join("src/agent_team/server/app.py").is_file());
    }

    #[test]
    #[cfg(feature = "shipped")]
    fn the_app_for_other_people_carries_no_path() {
        assert!(built_from().as_os_str().is_empty());
    }

    #[test]
    fn a_development_build_uses_the_checkout() {
        let dir = scratch("dev");
        bundle_in(&dir);
        let source = choose_source(None, Some(&dir), true, PathBuf::from("/checkout"));
        assert_eq!(source, Source::Checkout(PathBuf::from("/checkout")));
    }

    #[test]
    fn an_app_without_a_complete_bundle_uses_the_checkout() {
        let dir = scratch("partial");
        fs::create_dir_all(dir.join("backend/src/agent_team/server")).unwrap();
        fs::write(dir.join("backend/src/agent_team/server/app.py"), "").unwrap();
        // no bin/uv
        assert_eq!(
            choose_source(None, Some(&dir), false, PathBuf::from("/checkout")),
            Source::Checkout(PathBuf::from("/checkout"))
        );
        assert_eq!(
            choose_source(None, None, false, PathBuf::from("/checkout")),
            Source::Checkout(PathBuf::from("/checkout"))
        );
    }

    #[test]
    fn the_stamp_changes_with_the_version_or_the_lock_and_only_then() {
        let stamp = stamp_for("0.2.0", b"lock one");
        assert_eq!(stamp, stamp_for("0.2.0", b"lock one"));
        assert_ne!(stamp, stamp_for("0.2.1", b"lock one"));
        assert_ne!(stamp, stamp_for("0.2.0", b"lock two"));
    }

    #[test]
    fn last_line_skips_blank_lines_and_shortens() {
        assert_eq!(last_line("one\n  two  \n\n"), "two");
        assert_eq!(last_line(""), "");
        let long = "x".repeat(300);
        assert_eq!(last_line(&long).chars().count(), 141);
    }

    #[test]
    fn the_bundled_tools_come_first_on_the_path() {
        let dirs = search_dirs(Some(Path::new("/app/bin")));
        assert_eq!(dirs[0], PathBuf::from("/app/bin"));
        assert!(dirs.contains(&PathBuf::from("/usr/bin")));
    }
}
