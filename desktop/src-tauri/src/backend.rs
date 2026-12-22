//! Starts, watches and stops the Python backend.
//!
//! The backend is this repository's FastAPI app, run with `uv`. It listens
//! on a free local port and requires a random token, so only this app can
//! talk to it. It is started in its own process group so that stopping it
//! also stops the helpers it spawned (MCP servers).

use std::fs::{self, File};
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
const STOP_GRACE: Duration = Duration::from_secs(5);

#[derive(Clone, Serialize)]
pub struct BackendInfo {
    pub url: String,
    pub token: String,
}

#[derive(Clone)]
enum Phase {
    Starting,
    Ready(BackendInfo),
    Failed(String),
}

pub struct Supervisor {
    phase: Mutex<Phase>,
    changed: Condvar,
    child: Mutex<Option<Child>>,
    /// Bumped on every start, so a launch that was superseded cannot report.
    generation: Mutex<u64>,
    log_path: PathBuf,
}

impl Supervisor {
    pub fn new(log_path: PathBuf) -> Self {
        Self {
            phase: Mutex::new(Phase::Starting),
            changed: Condvar::new(),
            child: Mutex::new(None),
            generation: Mutex::new(0),
            log_path,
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
            if *this.generation.lock().unwrap() == generation {
                *this.phase.lock().unwrap() = outcome;
                this.changed.notify_all();
            }
        });
    }

    /// Block until the backend is ready or has failed to start.
    pub fn wait(&self) -> Result<BackendInfo, String> {
        let mut phase = self.phase.lock().unwrap();
        loop {
            match &*phase {
                Phase::Ready(info) => return Ok(info.clone()),
                Phase::Failed(message) => return Err(message.clone()),
                Phase::Starting => phase = self.changed.wait(phase).unwrap(),
            }
        }
    }

    /// Stop the backend and everything it started. Safe to call twice.
    pub fn stop(&self) {
        let Some(mut child) = self.child.lock().unwrap().take() else {
            return;
        };
        terminate(&mut child);
    }

    fn launch(&self, generation: u64) -> Result<BackendInfo, String> {
        let repo = repo_root()?;
        let uv = find_program("uv").ok_or_else(|| {
            "Could not find `uv`, which runs the backend. Install it from \
             https://docs.astral.sh/uv/ and open the app again."
                .to_string()
        })?;
        let port = free_port().map_err(|e| format!("Could not find a free port: {e}"))?;
        let token = random_token().map_err(|e| format!("Could not create a token: {e}"))?;

        if let Some(dir) = self.log_path.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
        }
        let log = File::create(&self.log_path)
            .map_err(|e| format!("Could not write {}: {e}", self.log_path.display()))?;
        let log_err = log.try_clone().map_err(|e| e.to_string())?;

        let mut command = Command::new(&uv);
        command
            .args(["run", "uvicorn", "agent_team.server.app:app", "--host", "127.0.0.1", "--port"])
            .arg(port.to_string())
            .current_dir(&repo)
            .env("AGENT_TEAM_API_TOKEN", &token)
            // The backend exits by itself if this app disappears without stopping it.
            .env("AGENT_TEAM_PARENT_PID", std::process::id().to_string())
            .env("PYTHONPATH", python_path(&repo))
            .env("PATH", search_path())
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(log_err);
        own_process_group(&mut command);

        let child = command
            .spawn()
            .map_err(|e| format!("Could not start the backend with {}: {e}", uv.display()))?;
        *self.child.lock().unwrap() = Some(child);

        let deadline = Instant::now() + START_TIMEOUT;
        loop {
            if *self.generation.lock().unwrap() != generation {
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

/// The repository this app drives: `AGENT_TEAM_HOME`, or the checkout the
/// app was built from.
fn repo_root() -> Result<PathBuf, String> {
    let root = match std::env::var_os("AGENT_TEAM_HOME") {
        Some(home) if !home.is_empty() => PathBuf::from(home),
        _ => Path::new(env!("CARGO_MANIFEST_DIR")).join("../.."),
    };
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

fn python_path(repo: &Path) -> std::ffi::OsString {
    let mut paths = vec![repo.join("src")];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(paths).unwrap_or_else(|_| repo.join("src").into_os_string())
}

/// An app opened from Finder gets a bare PATH, without the places `uv`,
/// `npx` and friends are usually installed. Add them.
fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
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

fn search_path() -> std::ffi::OsString {
    std::env::join_paths(search_dirs()).unwrap_or_default()
}

fn find_program(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_string() };
    search_dirs().into_iter().map(|dir| dir.join(&file)).find(|path| path.is_file())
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
