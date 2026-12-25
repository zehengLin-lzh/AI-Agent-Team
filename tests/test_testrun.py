"""Running a project's tests on what an executor wrote, before the review."""
import asyncio
import json
import os
import shutil
import signal
import subprocess
import sys
import time

import pytest

from agent_team.files import testrun
from agent_team.files.testrun import TestReport, TestRun, find_suites, for_reviewer, may_have_tests, sandbox_works

needs_sandbox = pytest.mark.skipif(not sandbox_works(), reason="no macOS sandbox here")


def report_of(folder, files, **options) -> TestReport:
    async def run():
        async with TestRun(folder, files, **options) as tests:
            return await tests.run()
    return asyncio.run(run())


ADD = "def add(a, b):\n    return a + b\n"
UNITTEST = "import unittest\nfrom calc import add\n\nclass T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(1, 2), 3)\n"
PYTEST = "from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n"


# ── finding them ────────────────────────────────────────────────────────

def test_tests_are_found_in_the_folder_and_in_the_part_the_work_belongs_to(tmp_path):
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests/test_a.py").write_text(PYTEST)
    web = tmp_path / "web"
    (web / "src").mkdir(parents=True)
    (web / "package.json").write_text(json.dumps({"scripts": {"test": "vitest run"}}))
    other = tmp_path / "other"
    other.mkdir()
    (other / "package.json").write_text(json.dumps({"scripts": {"test": "jest"}}))
    (web / "src/x.ts").write_text("")

    suites = find_suites(tmp_path, [web / "src/x.ts"])
    assert [(s.folder.name, s.kind) for s in suites] == [(tmp_path.name, "python"), ("web", "node")]
    assert [s.kind for s in find_suites(tmp_path)] == ["python"]


def test_a_placeholder_script_and_installed_packages_are_not_tests(tmp_path):
    (tmp_path / "package.json").write_text(json.dumps({"scripts": {"test": 'echo "Error: no test specified" && exit 1'}}))
    (tmp_path / "node_modules/x").mkdir(parents=True)
    (tmp_path / "node_modules/x/test_y.py").write_text(PYTEST)
    assert find_suites(tmp_path) == []
    assert not may_have_tests(tmp_path)
    assert not may_have_tests(tmp_path / "gone")


# ── running them ────────────────────────────────────────────────────────

@needs_sandbox
@pytest.mark.parametrize("test, command", [(UNITTEST, "python3 -m unittest discover -s tests"), (PYTEST, "pytest")])
def test_the_new_files_are_tested_and_the_folder_is_left_alone(tmp_path, test, command):
    (tmp_path / "notes.txt").write_text("mine")
    report = report_of(tmp_path, {"calc.py": ADD, "tests/test_calc.py": test})
    assert (report.status, report.passed, report.failed) == ("passed", 1, 0), report.output
    assert report.command == command
    assert sorted(os.listdir(tmp_path)) == ["notes.txt"]


@needs_sandbox
def test_a_failure_the_work_causes_is_told_from_one_that_was_there(tmp_path):
    (tmp_path / "tests").mkdir()
    (tmp_path / "calc.py").write_text(ADD)
    (tmp_path / "tests/test_calc.py").write_text(PYTEST)
    broken = {"calc.py": ADD.replace("+", "-")}

    report = report_of(tmp_path, broken)
    assert (report.status, report.failed, report.failed_before) == ("failed", 1, False)
    assert "test_add" in report.output and str(tmp_path) not in report.output

    (tmp_path / "calc.py").write_text(broken["calc.py"])
    assert report_of(tmp_path, {"README.md": "x"}).failed_before is True


@needs_sandbox
def test_what_is_tested_is_the_copy_even_when_the_project_is_installed_from_its_folder(tmp_path):
    """An environment that points back at the user's folder must not have the old code tested."""
    (tmp_path / "src").mkdir()
    (tmp_path / "src/calc.py").write_text("def add(a, b):\n    return 0\n")
    (tmp_path / "pyproject.toml").write_text("[tool.pytest.ini_options]\ntestpaths = ['tests']\n")
    venv = tmp_path / ".venv"
    subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(venv)], check=True)
    site = next(venv.glob("lib/python*/site-packages"))
    (site / "installed.pth").write_text(
        f"{tmp_path / 'src'}\n{os.path.dirname(os.path.dirname(pytest.__file__))}\n")
    report = report_of(tmp_path, {"src/calc.py": ADD, "tests/test_calc.py": PYTEST})
    assert report.status == "passed", report.output


@needs_sandbox
def test_the_tests_are_held_in(tmp_path):
    """They cannot write elsewhere, reach the internet, read keys, or stop another program."""
    other = subprocess.Popen(["sleep", "60"], start_new_session=True)
    outside = tmp_path / "outside"
    outside.mkdir()
    project = tmp_path / "project"
    project.mkdir()
    (project / ".env").write_text("KEY=1")
    code = f"""
import os, pathlib, signal, socket, unittest
class T(unittest.TestCase):
    def refused(self, act):
        with self.assertRaises(PermissionError):
            act()
    def test_write(self): self.refused(lambda: open({str(outside / 'x')!r}, "w"))
    def test_internet(self): self.refused(lambda: socket.create_connection(("1.1.1.1", 443), 5))
    def test_stop(self): self.refused(lambda: os.kill({other.pid}, signal.SIGTERM))
    def test_data(self): self.refused(lambda: os.listdir({str(testrun.DATA_DIR)!r}))
    def test_env(self):
        self.assertFalse(os.path.exists(".env"))
        self.assertNotIn("SOME_API_KEY", os.environ)
    def test_own(self):
        pathlib.Path("here.txt").write_text("x")
        with socket.create_server(("127.0.0.1", 0)) as server:
            socket.create_connection(server.getsockname(), 5).close()
"""
    testrun.DATA_DIR.mkdir(parents=True, exist_ok=True)
    os.environ["SOME_API_KEY"] = "k"
    try:
        report = report_of(project, {"tests/test_held.py": code})
        assert (report.status, report.passed) == ("passed", 6), report.output
        assert other.poll() is None and not list(outside.iterdir())
    finally:
        del os.environ["SOME_API_KEY"]
        other.kill()


@needs_sandbox
def test_tests_that_never_end_are_stopped_with_what_they_started(tmp_path):
    code = ("import subprocess, time, unittest\nclass T(unittest.TestCase):\n    def test_x(self):\n"
            "        subprocess.Popen(['sleep', '61.7'])\n        time.sleep(60)\n")
    start = time.monotonic()
    report = report_of(tmp_path, {"tests/test_x.py": code}, timeout=2)
    assert (report.status, report.reason) == ("not_run", "timeout")
    assert time.monotonic() - start < 15
    assert subprocess.run(["pgrep", "-f", "sleep 61.7"], capture_output=True).returncode != 0


@needs_sandbox
def test_a_cancelled_task_takes_its_tests_and_its_copy_with_it(tmp_path):
    code = "import time, unittest\nclass T(unittest.TestCase):\n    def test_x(self): time.sleep(61.3)\n"
    held = {}

    async def run():
        async with TestRun(tmp_path, {"tests/test_x.py": code}) as tests:
            held["work"] = tests._work
            await tests.run()

    async def main():
        task = asyncio.create_task(run())
        await asyncio.sleep(1.5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(main())
    assert not held["work"].exists()


@needs_sandbox
def test_a_package_that_is_not_installed_is_not_the_works_fault(tmp_path):
    report = report_of(tmp_path, {"tests/test_x.py": "import unittest\nimport no_such_package_x\n"})
    assert (report.status, report.reason, report.detail) == ("not_run", "missing", "no_such_package_x")
    # A module of the project's own that is missing is a fault.
    (tmp_path / "shop").mkdir()
    (tmp_path / "shop/__init__.py").write_text("")
    report = report_of(tmp_path, {"tests/test_x.py": "import unittest\nimport shop.gone\n"})
    assert report.status == "failed"


@needs_sandbox
@pytest.mark.skipif(not shutil.which("node", path=testrun._search_path()), reason="no node here")
def test_javascript_tests(tmp_path):
    test = "const t=require('node:test');const a=require('node:assert');t('x',()=>a.equal(1,1));t('y',()=>a.equal(1,2));\n"
    report = report_of(tmp_path, {"test/a.test.js": test})
    assert (report.status, report.passed, report.failed) == ("failed", 1, 1), report.output
    package = json.dumps({"scripts": {"test": "node --test"}, "devDependencies": {"vitest": "1"}})
    report = report_of(tmp_path, {"test/a.test.js": test, "package.json": package})
    assert (report.reason, report.detail) == ("missing", "node_modules")


@needs_sandbox
def test_what_the_sandbox_refuses_is_not_the_works_fault(tmp_path):
    code = ("import socket, unittest\nclass T(unittest.TestCase):\n    def test_x(self):\n"
            "        socket.create_connection(('1.1.1.1', 443), 5)\n")
    report = report_of(tmp_path, {"tests/test_x.py": code})
    assert (report.status, report.reason) == ("not_run", "blocked")


@needs_sandbox
@pytest.mark.skipif(not shutil.which("npm", path=testrun._search_path()), reason="no npm here")
def test_installed_packages_are_used_and_a_tool_may_keep_its_cache_beside_them(tmp_path):
    package = tmp_path / "node_modules/adder"
    package.mkdir(parents=True)
    (package / "index.js").write_text("module.exports = (a, b) => a + b;")
    (tmp_path / "package.json").write_text(json.dumps(
        {"scripts": {"test": "node check.js"}, "dependencies": {"adder": "1"}}))
    check = ("const fs=require('fs');fs.mkdirSync('node_modules/.cache');"
             "if(require('adder')(1,2)!==3)process.exit(1);console.log('ok')")
    report = report_of(tmp_path, {"check.js": check})
    assert (report.status, report.command) == ("passed", "npm test"), report.output
    assert not (tmp_path / "node_modules/.cache").exists()


def test_a_folder_without_tests_or_too_large_to_copy(tmp_path, monkeypatch):
    assert report_of(tmp_path, {"a.py": "x = 1\n"}).reason == "no_tests"
    monkeypatch.setattr(testrun, "MAX_COPY_FILES", 1)
    for name in "ab":
        (tmp_path / name).write_text("")
    assert report_of(tmp_path, {"tests/test_a.py": UNITTEST}).reason == "too_large"


@pytest.mark.parametrize("text, counts", [
    ("Ran 5 tests in 0.1s\n\nFAILED (failures=1, errors=1)", (3, 2)),
    ("Ran 104 tests in 0.8s\n\nOK", (104, 0)),
    ("===== 2 failed, 21 passed in 0.31s =====", (21, 2)),
    ("23 passed in 0.31s", (23, 0)),
    (" Test Files  1 passed (1)\n      Tests  1 failed | 22 passed (23)", (22, 1)),
    ("Tests:       1 failed, 2 passed, 3 total", (2, 1)),
    ("# tests 3\n# pass 3\n# fail 0", (3, 0)),
    ("done", (None, None)),
])
def test_counts_are_read_from_each_runner(text, counts):
    assert testrun._counts(text) == counts


def test_the_reviewer_is_told_what_happened_and_what_it_means():
    passed = for_reviewer(TestReport("passed", "pytest", 23, 0, "23 passed"))
    assert "PASSED (23 passed, 0 failed)" in passed and "[UNVERIFIED]" in passed
    assert "NEEDS WORK" in for_reviewer(TestReport("failed", "pytest", 1, 1, "x"))
    assert "before this work as well" in for_reviewer(TestReport("failed", "pytest", 1, 1, "x", failed_before=True))
    missing = for_reviewer(TestReport("not_run", reason="missing", detail="node_modules"))
    assert "node_modules is not installed here" in missing and "do not return the work for that alone" in missing
