"""Running a project's own tests on what an executor wrote, before the review.

A reviewer can only read. Without a result to look at, it returns work that
is fine because "the tests were not run", and passes work that fails.

The files are not in the project yet at that point, and this is code nobody
has read. So the tests run on a throwaway copy of the folder with the new
files written into it, inside a macOS sandbox: they can write only in that
copy, reach only this computer's own address, and cannot read the places
where passwords and keys are kept. Where there is no such sandbox, nothing
is run, and the reviewer is told so.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from agent_team.config import DATA_DIR, STATE_ROOT
from agent_team.files.writer import resolve_inside

TIMEOUT_S = 120
MAX_COPY_FILES = 20_000
MAX_COPY_BYTES = 300_000_000
MAX_SUITES = 3
_OUTPUT_FAILED = 6_000      # characters of the end of the output a reviewer is given
_OUTPUT_PASSED = 600

# Not copied: rebuilt from the files, or found again next to the original.
_SKIP_DIRS = {
    ".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".tox", ".nox",
    ".mypy_cache", ".pytest_cache", ".ruff_cache", ".next", ".turbo", ".gradle", "target",
}
_SECRETS = (
    ".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".netrc", ".npmrc", ".pypirc",
    ".git-credentials", ".config/gh", ".config/gcloud", ".config/anthropic", ".claude",
    ".claude.json", ".codex", "Library/Keychains", "Library/Cookies", "Library/Mail",
    "Library/Messages", "Library/Safari", "Library/Application Support/Google",
    "Library/Application Support/Firefox",
)

_PROFILE = """(version 1)
(allow default)
(deny file-write*)
(allow file-write* (subpath (param "WORK")) (regex #"^/dev/(null|zero|tty|fd|stdout|stderr|dtracehelper)"))
(deny network*)
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket) (remote unix-socket (subpath (param "WORK"))))
(deny signal)
(allow signal (target same-sandbox))
(deny appleevent-send)
(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))
{secrets}
"""


@dataclass
class TestReport:
    """What came of running the tests. `reason` and `detail` say why there is no result."""
    __test__ = False            # not a test class, whatever its name says to pytest

    status: str                 # passed | failed | not_run
    command: str = ""
    passed: int | None = None
    failed: int | None = None
    output: str = ""
    # no_tests | no_sandbox | too_large | refused | missing | blocked | timeout | setup
    reason: str = ""
    detail: str = ""
    failed_before: bool = False # they failed without the new files as well

    def to_dict(self) -> dict:
        return {
            "status": self.status, "command": self.command, "passed": self.passed,
            "failed": self.failed, "output": self.output, "reason": self.reason,
            "detail": self.detail, "failed_before": self.failed_before,
        }


@dataclass
class Suite:
    folder: Path                # in the copy
    kind: str                   # python | node
    tests: list[Path] = field(default_factory=list)


# ── the sandbox ─────────────────────────────────────────────────────────

_sandbox_checked: bool | None = None


def sandbox_works() -> bool:
    """Whether this computer can hold the tests in: macOS, and its tool answers."""
    global _sandbox_checked
    if _sandbox_checked is None:
        try:
            _sandbox_checked = sys.platform == "darwin" and subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"],
                capture_output=True, timeout=10,
            ).returncode == 0
        except (OSError, subprocess.SubprocessError):
            _sandbox_checked = False
    return _sandbox_checked


def _profile() -> str:
    home = Path.home()
    closed = [home / name for name in _SECRETS]
    closed += [DATA_DIR, STATE_ROOT / ".env", STATE_ROOT / "local_providers"]
    rules = "\n".join(f"(deny file-read* (subpath {json.dumps(str(p))}))" for p in closed)
    return _PROFILE.format(secrets=rules)


def _search_path() -> str:
    """Where programs are looked for: an app opened from the Dock is given almost no PATH."""
    home = Path.home()
    nvm = sorted((home / ".nvm/versions/node").glob("*/bin"),
                 key=lambda p: [int(n) for n in re.findall(r"\d+", p.parent.name)], reverse=True)
    places = [*os.environ.get("PATH", "").split(os.pathsep), "/opt/homebrew/bin", "/usr/local/bin",
              str(home / ".local/bin"), str(home / ".volta/bin"), *(str(p) for p in nvm[:1]),
              "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    return os.pathsep.join(dict.fromkeys(p for p in places if p))


# ── the copy ────────────────────────────────────────────────────────────

class TooLarge(RuntimeError):
    pass


def _copy(source: Path, target: Path) -> None:
    """Copy a folder without what can be rebuilt, and without its .env files."""
    count = size = 0
    target.mkdir(parents=True, exist_ok=True)
    for here, folders, names in os.walk(source):
        folders[:] = [f for f in folders if f not in _SKIP_DIRS and not (Path(here) / f).is_symlink()]
        there = target / Path(here).relative_to(source)
        there.mkdir(exist_ok=True)
        for name in names:
            file = Path(here) / name
            if file.is_symlink() or not file.is_file():
                continue        # a link could lead out of the copy
            if name == ".env" or (name.startswith(".env.") and "example" not in name):
                continue
            count, size = count + 1, size + file.stat().st_size
            if count > MAX_COPY_FILES or size > MAX_COPY_BYTES:
                raise TooLarge
            try:
                shutil.copy2(file, there / name)
            except OSError:
                continue


def _write(folder: Path, files: dict[str, str]) -> list[Path]:
    written = []
    for path, content in files.items():
        target = resolve_inside(folder, path)
        if target is not None:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content)
            written.append(target)
    return written


# ── finding the tests ───────────────────────────────────────────────────

_MANIFESTS = ("pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "tox.ini", "requirements.txt",
              "package.json")
_PY_TEST = re.compile(r"^(test_.*|.*_test)\.py$")
_JS_TEST = re.compile(r"\.(test|spec)\.(js|mjs|cjs)$")


def _found(folder: Path, others: set[Path], pattern: re.Pattern) -> list[Path]:
    found = []
    for here, folders, names in os.walk(folder):
        folders[:] = [f for f in folders if f not in _SKIP_DIRS and Path(here) / f not in others]
        found += [Path(here) / n for n in names if pattern.match(n) or pattern.search(n)]
    return sorted(found)


def _test_script(folder: Path) -> dict | None:
    """package.json, when it has a test script of its own."""
    try:
        data = json.loads((folder / "package.json").read_text(encoding="utf-8"))
        script = data["scripts"]["test"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return data if isinstance(script, str) and script.strip() and "no test specified" not in script else None


def find_suites(root: Path, written: list[Path] = ()) -> list[Suite]:
    """The test suites of the folder, and of the parts of it the new files belong to."""
    folders = [root]
    for path in written:
        for parent in path.parents:
            if parent == root or root not in parent.parents:
                break
            if any((parent / name).exists() for name in _MANIFESTS):
                if parent not in folders:
                    folders.append(parent)
                break
    suites = []
    for folder in folders:
        others = {f for f in folders if f != folder}
        python = _found(folder, others, _PY_TEST)
        if python:
            suites.append(Suite(folder, "python", python))
        if _test_script(folder) is not None:
            suites.append(Suite(folder, "node"))
        elif not (folder / "package.json").exists():
            scripts = _found(folder, others, _JS_TEST)
            if scripts:
                suites.append(Suite(folder, "node", scripts))
    return suites[:MAX_SUITES]


def may_have_tests(root: Path) -> bool:
    """Whether the folder has tests today. Cheap enough to ask before a run."""
    try:
        return root.is_dir() and bool(find_suites(root))
    except OSError:
        return False


# ── how each kind is run ────────────────────────────────────────────────

class CannotRun(RuntimeError):
    def __init__(self, reason: str, detail: str = ""):
        super().__init__(detail)
        self.reason, self.detail = reason, detail


def _above(folder: Path, top: Path):
    """The folder and those over it, up to and including `top`."""
    for place in (folder, *folder.parents):
        yield place
        if place == top:
            return


def _pythons(original: Path, top: Path) -> list[str]:
    """Interpreters to try: the project's own, the computer's, and the one running this."""
    found = [str(place / venv / "bin/python") for place in _above(original, top) for venv in (".venv", "venv")
             if (place / venv / "bin/python").exists()]
    system = shutil.which("python3", path=_search_path())
    # Without Apple's command line tools /usr/bin/python3 only opens a window that offers them.
    if system == "/usr/bin/python3" and subprocess.run(
        ["/usr/bin/xcode-select", "-p"], capture_output=True,
    ).returncode != 0:
        system = None
    return list(dict.fromkeys([*found, *([system] if system else []), sys.executable]))


def _has_pytest(python: str) -> bool:
    try:
        return subprocess.run([python, "-c", "import pytest"], capture_output=True, timeout=20,
                              cwd=tempfile.gettempdir()).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _wants_pytest(suite: Suite) -> bool:
    folder = suite.folder
    if (folder / "pytest.ini").exists() or any(p.name == "conftest.py" for p in folder.rglob("conftest.py")):
        return True
    try:
        tool = tomllib.loads((folder / "pyproject.toml").read_text(encoding="utf-8")).get("tool", {})
        if isinstance(tool, dict) and "pytest" in tool:
            return True
    except (OSError, ValueError):
        pass
    texts = [p.read_text(encoding="utf-8", errors="replace") for p in suite.tests[:200]]
    return any(re.search(r"^\s*(import|from)\s+pytest\b", t, re.M) for t in texts) \
        or not any("unittest" in t for t in texts)


def _python_command(suite: Suite, original: Path, top: Path) -> tuple[list[str], str]:
    pythons = _pythons(original, top)
    if not _wants_pytest(suite):
        parents = {p.parent for p in suite.tests}
        start = suite.folder / "tests"
        if parents == {start}:
            args = ["-m", "unittest", "discover", "-s", "tests"]
            if (start / "__init__.py").exists():
                args += ["-t", "."]
            return [pythons[0], *args], "python3 " + " ".join(args)
        if parents == {suite.folder}:
            args = ["-m", "unittest", "discover"] if all(p.name.startswith("test") for p in suite.tests) \
                else ["-m", "unittest", *(p.stem for p in suite.tests)]
            return [pythons[0], *args], "python3 " + " ".join(args)
    python = next((p for p in pythons if _has_pytest(p)), None)
    if python is None:
        raise CannotRun("missing", "pytest")
    return [python, "-m", "pytest", "-q", "--tb=short", "-p", "no:cacheprovider"], "pytest"


def _link_packages(source: Path, target: Path) -> None:
    """A node_modules of the copy's own, whose packages are the installed ones.

    A folder and not one link: tools such as Vite write their caches there.
    """
    target.mkdir()
    for entry in source.iterdir():
        if not entry.name.startswith(".") or entry.name in (".bin", ".pnpm"):
            (target / entry.name).symlink_to(entry)


def _node_command(suite: Suite, original: Path, top: Path, copy_top: Path) -> tuple[list[str], str]:
    path = _search_path()
    if suite.tests:
        node = shutil.which("node", path=path)
        if not node:
            raise CannotRun("missing", "node")
        return [node, "--test", *(str(p.relative_to(suite.folder)) for p in suite.tests)], "node --test"
    npm = shutil.which("npm", path=path)
    if not npm:
        raise CannotRun("missing", "npm")
    data = _test_script(suite.folder) or {}
    if data.get("dependencies") or data.get("devDependencies"):
        linked = False
        for here, there in zip(_above(suite.folder, copy_top), _above(original, top)):
            packages = there / "node_modules"
            if packages.is_dir():
                linked = True
                if not (here / "node_modules").exists():
                    _link_packages(packages.resolve(), here / "node_modules")
        if not linked:
            raise CannotRun("missing", "node_modules")
    return [npm, "test"], "npm test"


# ── running them ────────────────────────────────────────────────────────

_HELD_IN = re.compile(r"\bEPERM\b|\[Errno 1\] Operation not permitted|: Operation not permitted")
_ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


async def _execute(command: list[str], folder: Path, work: Path, timeout: float) -> tuple[int | None, str]:
    """Run a command in the sandbox. Returns its exit code (None: it did not end in time) and output."""
    home = work / "home"
    home.mkdir(exist_ok=True)
    (work / "tmp").mkdir(exist_ok=True)
    env = {
        "PATH": _search_path(), "HOME": str(home), "TMPDIR": str(work / "tmp"), "LANG": "en_US.UTF-8",
        "CI": "1", "NO_COLOR": "1", "PYTHONDONTWRITEBYTECODE": "1",
        # What is tested is the copy, also when the project is installed in its environment from its own folder.
        "PYTHONPATH": os.pathsep.join(str(p) for p in (folder, folder / "src") if p.is_dir()),
        "npm_config_update_notifier": "false", "npm_config_cache": str(home / ".npm"),
    }
    log = work / "output.log"
    with log.open("wb") as sink:
        process = await asyncio.create_subprocess_exec(
            "/usr/bin/sandbox-exec", "-D", f"WORK={work}", "-p", _profile(), *command,
            cwd=str(folder), env=env, stdin=asyncio.subprocess.DEVNULL, stdout=sink, stderr=sink,
            start_new_session=True,
        )
        try:
            code = await asyncio.wait_for(process.wait(), timeout)
        except asyncio.TimeoutError:
            code = None
        finally:
            # Whatever the tests started and left behind goes with them, also when the task is cancelled.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
            if process.returncode is None:
                await process.wait()
    with log.open("rb") as written:
        written.seek(max(0, log.stat().st_size - 400_000))
        text = written.read().decode("utf-8", errors="replace")
    return code, _ANSI.sub("", text).replace(str(folder) + "/", "").replace(str(work), "").strip()


def _counts(text: str) -> tuple[int | None, int | None]:
    """How many tests passed and failed, from the runner's own closing lines."""
    ran = re.findall(r"^Ran (\d+) tests? in", text, re.M)
    if ran:
        bad = sum(int(n) for n in re.findall(r"(?:failures|errors)=(\d+)", text.rsplit("Ran ", 1)[-1]))
        return max(0, int(ran[-1]) - bad), bad
    node = re.findall(r"^(?:#|ℹ) (pass|fail) (\d+)", text, re.M)
    if node:
        last = dict(node)
        return int(last.get("pass", 0)), int(last.get("fail", 0))
    lines = [line for line in text.splitlines()
             if re.match(r"\s*Tests:?\s", line) or re.search(r"\d+ (passed|failed|errors?)\b.* in [\d.]+", line)]
    if not lines:
        return None, None
    passed = re.search(r"(\d+) passed", lines[-1])
    failed = sum(int(n) for n in re.findall(r"(\d+) (?:failed|errors?)\b", lines[-1]))
    return int(passed[1]) if passed else 0, failed


def _not_installed(text: str, folder: Path) -> str:
    """A package the tests need that this computer does not have, or ""."""
    for name in re.findall(r"ModuleNotFoundError: No module named '([\w]+)", text):
        if not any((folder / base / name).exists() or (folder / base / f"{name}.py").exists()
                   for base in ("", "src", "tests")):
            return name
    match = re.search(r"Cannot find (?:package|module) '([^'./][^']*)'", text)
    return match[1] if match else ""


async def _run_suite(suite: Suite, copy: Path, original: Path, work: Path, timeout: float) -> TestReport:
    beside = original / suite.folder.relative_to(copy)
    try:
        if suite.kind == "python":
            command, shown = await asyncio.to_thread(_python_command, suite, beside, original)
        else:
            command, shown = await asyncio.to_thread(_node_command, suite, beside, original, copy)
    except CannotRun as why:
        return TestReport("not_run", reason=why.reason, detail=why.detail)
    where = suite.folder.relative_to(copy).as_posix()
    if where != ".":
        shown = f"cd {where} && {shown}"
    code, text = await _execute(command, suite.folder, work, timeout)
    if code is None:
        return TestReport("not_run", shown, output=text[-_OUTPUT_FAILED:], reason="timeout", detail=str(int(timeout)))
    passed, failed = _counts(text)
    if code == 0:
        return TestReport("passed", shown, passed, failed, text[-_OUTPUT_PASSED:])
    if suite.kind == "python" and code == 5:
        return TestReport("not_run", shown, reason="no_tests")
    if _HELD_IN.search(text):
        # Something was refused by the sandbox: that says nothing about the work.
        return TestReport("not_run", shown, passed, failed, text[-_OUTPUT_FAILED:], reason="blocked")
    missing = _not_installed(text, suite.folder)
    if missing:
        return TestReport("not_run", shown, output=text[-_OUTPUT_FAILED:], reason="missing", detail=missing)
    if suite.kind == "python" and "pytest" in command and code in (3, 4):
        return TestReport("not_run", shown, output=text[-_OUTPUT_FAILED:], reason="setup")
    return TestReport("failed", shown, passed, failed, text[-_OUTPUT_FAILED:])


def _together(reports: list[TestReport]) -> TestReport:
    """One report for several suites: a failure anywhere is a failure."""
    ran = [r for r in reports if r.status != "not_run"]
    if not ran:
        return next((r for r in reports if r.reason != "no_tests"), reports[0])
    if len(ran) == 1:
        return ran[0]
    known = [r for r in ran if r.passed is not None]
    return TestReport(
        "failed" if any(r.status == "failed" for r in ran) else "passed",
        " ; ".join(r.command for r in ran),
        sum(r.passed or 0 for r in known) if known else None,
        sum(r.failed or 0 for r in known) if known else None,
        "\n\n".join(f"$ {r.command}\n{r.output}" for r in ran if r.status == "failed" or r.output)[-_OUTPUT_FAILED:],
    )


class TestRun:
    """The tests of one state of the work. Made, looked at, run, and gone.

        async with TestRun(folder, files) as tests:
            if tests.found: report = await tests.run()
    """
    __test__ = False

    def __init__(self, folder: str | Path, files: dict[str, str], *, original: str | Path | None = None,
                 timeout: float = TIMEOUT_S):
        self.folder = Path(folder)
        self.files = files
        # Where installed packages are: the user's own copy, when the work is done in a worktree.
        self.original = Path(original) if original and Path(original).is_dir() else self.folder
        self.timeout = timeout
        self.found: list[Suite] = []
        self.problem: TestReport | None = None
        self._work: Path | None = None

    async def __aenter__(self) -> "TestRun":
        self._work = Path(tempfile.mkdtemp(prefix="agent-team-tests-")).resolve()
        try:
            self.found = await asyncio.to_thread(self._prepare, "copy", self.files)
        except TooLarge:
            self.problem = TestReport("not_run", reason="too_large")
        except OSError as exc:
            self.problem = TestReport("not_run", reason="setup", detail=type(exc).__name__)
        except BaseException:
            await self.__aexit__()
            raise
        if self.problem is None and not self.found:
            self.problem = TestReport("not_run", reason="no_tests")
        return self

    async def __aexit__(self, *_exc) -> None:
        work, self._work = self._work, None
        if work is not None:
            await asyncio.to_thread(shutil.rmtree, work, ignore_errors=True)

    def _prepare(self, name: str, files: dict[str, str]) -> list[Suite]:
        copy = self._work / name
        if self.folder.is_dir():
            _copy(self.folder, copy)
        else:
            copy.mkdir()
        return find_suites(copy, _write(copy, files))

    async def _run_all(self, name: str, suites: list[Suite]) -> TestReport:
        copy = self._work / name
        return _together([await _run_suite(s, copy, self.original, self._work, self.timeout) for s in suites])

    async def run(self) -> TestReport:
        if self.problem is not None:
            return self.problem
        report = await self._run_all("copy", self.found)
        if report.status == "failed":
            # Work is not to blame for tests that were failing already.
            try:
                before = await asyncio.to_thread(self._prepare, "before", {})
                if before:
                    report.failed_before = (await self._run_all("before", before)).status == "failed"
            except (TooLarge, OSError):
                pass
        return report


# ── what the reviewer is told ───────────────────────────────────────────

_WHY = {
    "no_tests": "the project has no tests",
    "no_sandbox": "this computer has no sandbox to run them in",
    "too_large": "the folder is too large to copy",
    "refused": "the user chose not to have them run",
    "missing": "{detail} is not installed here",
    "blocked": "they need something the sandbox does not allow, such as the internet or a file elsewhere",
    "timeout": "they had not finished after {detail} seconds",
    "setup": "the test runner could not start with this project's settings",
}


def why_not(report: TestReport) -> str:
    return _WHY.get(report.reason, "they could not be started").format(detail=report.detail or "something they need")


def for_reviewer(report: TestReport) -> str:
    if report.status == "not_run":
        note = (
            "TEST RESULTS\nThe tests were not run: " + why_not(report) + ". Nobody in this run can run them. "
            "Do not ask for them to be run, and do not return the work for that alone: judge the code by reading it, "
            "following each thing a person does with it from what they enter to what they get back."
        )
        if report.reason == "timeout":
            note += (" Look for something in the code or the tests that never ends.\n"
                     f"The end of the output so far:\n{report.output[-2000:]}")
        return note
    counts = "" if report.passed is None else f" ({report.passed} passed, {report.failed or 0} failed)"
    note = (
        "TEST RESULTS\nThe system has just run the project's tests on this work, in a copy of the project with the "
        f"files above written into it.\nCommand: {report.command}\nResult: {report.status.upper()}{counts}\n"
        f"The end of the output:\n{report.output}\n\n"
        "This is what happened, not a claim. Do not ask for the tests to be run or for their output. "
    )
    if report.status == "passed":
        return note + (
            "An [UNVERIFIED] mark on something these tests exercise is settled by them: do not ask for it to be "
            "looked up.\n"
            "Passing tests say nothing about code they do not run, such as the scripts of a web page. Work out which "
            "files that is and read those most closely, line by line: follow each thing a person does there (add, "
            "open, change, delete, come back later) from what they enter to what is saved and shown again, and check "
            "that every field survives it. Name every fault you find, not only the first ones: a second look checks "
            "only what you named."
        )
    if report.failed_before:
        return note + (
            "The tests were failing before this work as well. Return the work only for failures it causes or was "
            "asked to fix, and mention the others."
        )
    return note + "Failing tests mean NEEDS WORK: say which fail, why, and whether the code or the test is wrong."
