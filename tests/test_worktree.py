"""Worktree isolation and review, against real git repositories in tmp dirs."""
import asyncio
import sqlite3
import subprocess
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agent_team.server.tasks_api import API_TOKEN_ENV, repo_router, router
from agent_team.tasks import (
    Review, ReviewRefused, TaskConflictError, TaskInputError, TaskManager, TaskStatus, TaskStore,
)
from agent_team.tasks import worktree as wt


def git(cwd: Path, *args: str) -> str:
    done = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


@pytest.fixture
def repo(tmp_path) -> Path:
    """A repository on `main` with one commit: app.py and docs/readme.md."""
    root = tmp_path / "project"
    (root / "docs").mkdir(parents=True)
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "Test User")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "commit.gpgsign", "false")
    (root / "app.py").write_text("def greet():\n    return 'hello'\n")
    (root / "docs" / "readme.md").write_text("# Project\n")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "initial")
    return root


@pytest.fixture
def trees(tmp_path) -> Path:
    return tmp_path / "worktrees"


@pytest.fixture
def store(tmp_path):
    s = TaskStore(tmp_path / "tasks.db")
    yield s
    s.close()


def snapshot(root: Path) -> tuple:
    """Everything a refused merge must leave alone."""
    return (
        git(root, "rev-parse", "HEAD"),
        git(root, "status", "--porcelain"),
        git(root, "branch", "--list"),
        (root / "app.py").read_text(),
    )


async def _finish(manager: TaskManager, task_id: str, timeout: float = 10.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while manager.get(task_id).is_active:
        assert asyncio.get_running_loop().time() < deadline, "task did not finish"
        await asyncio.sleep(0.01)
    return manager.get(task_id)


def writing(files: dict[str, str | None]):
    """A pipeline that writes (or, for None, deletes) files in the task's folder."""
    async def pipeline(emitter, task):
        base = Path(task.execution_path)
        for name, content in files.items():
            target = base / name
            if content is None:
                target.unlink()
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(content)
        await emitter.emit("complete", {})
    return pipeline


EDIT = {"app.py": "def greet():\n    return 'hi there'\n", "new/util.py": "X = 1\n"}


class TestInspect:
    def test_plain_folder(self, tmp_path):
        info = wt.inspect(tmp_path)
        assert info.exists and not info.is_repo and not info.can_isolate

    def test_missing_folder(self, tmp_path):
        assert not wt.inspect(tmp_path / "nope").exists
        assert not wt.inspect("").exists

    def test_repository(self, repo):
        info = wt.inspect(repo)
        assert info.can_isolate and info.branch == "main" and info.subdir == ""
        assert Path(info.root) == repo.resolve() and info.dirty_files == 0

    def test_subfolder_and_uncommitted_count(self, repo):
        (repo / "app.py").write_text("changed\n")
        (repo / "scratch.txt").write_text("x\n")
        info = wt.inspect(repo / "docs")
        assert info.subdir == "docs" and info.dirty_files == 2

    def test_repository_without_commits_cannot_isolate(self, tmp_path):
        empty = tmp_path / "empty"
        empty.mkdir()
        git(empty, "init", "-q")
        info = wt.inspect(empty)
        assert info.is_repo and not info.can_isolate

    def test_a_repository_git_cannot_open_is_not_an_ordinary_folder(self, repo, tmp_path, monkeypatch):
        """Treated as one, a task would write straight into it with nothing to review."""
        plain = tmp_path / "plain"
        plain.mkdir()
        monkeypatch.setattr(wt, "git_runs", lambda: False)
        info = wt.inspect(repo / "docs")
        assert info.git_problem == "missing" and not info.is_repo and not info.can_isolate
        assert Path(info.root) == repo.resolve()
        assert wt.inspect(plain).git_problem is None

        monkeypatch.setattr(wt, "git_runs", lambda: True)
        real = wt._git
        monkeypatch.setattr(wt, "_git", lambda cwd, *args, **k: subprocess.CompletedProcess(
            args, 128, "", "fatal: detected dubious ownership in repository") if "rev-parse" in args else real(cwd, *args, **k))
        info = wt.inspect(repo)
        assert info.git_problem == "refused" and "dubious ownership" in info.git_detail

    def test_git_that_only_offers_to_be_installed_does_not_count(self, tmp_path, monkeypatch):
        fake = tmp_path / "bin" / "git"
        fake.parent.mkdir()
        fake.write_text("#!/bin/sh\necho 'xcode-select: note: No developer tools were found' >&2\nexit 1\n")
        fake.chmod(0o755)
        monkeypatch.setattr(wt, "_git_checked", (float("-inf"), False))
        monkeypatch.setenv("PATH", str(fake.parent))
        assert wt.git_runs() is False

    def test_branch_name(self):
        assert wt.branch_name("abcdef123", "Add login rate-limit!") == "task/add-login-rate-limit-abcdef"
        assert wt.branch_name("abcdef123", "给登录加限流") == "task/abcdef"


class TestIsolation:
    @pytest.mark.asyncio
    async def test_task_works_apart_from_the_users_files(self, repo, store, trees):
        before = snapshot(repo)
        manager = TaskManager(store, writing(EDIT), worktrees_dir=trees)
        task = manager.create("Edit greeting", execution_path=str(repo))
        done = await _finish(manager, task.id)

        assert snapshot(repo)[0::3] == before[0::3]            # HEAD and app.py untouched
        assert git(repo, "status", "--porcelain") == ""
        assert not (repo / "new").exists()
        assert done.status is TaskStatus.COMPLETED
        assert done.isolated and done.review is Review.PENDING and done.review_files == 2
        assert done.execution_path == str(repo)                # still the user's folder
        assert done.branch.startswith("task/edit-greeting-") and done.base_branch == "main"
        assert Path(done.worktree_path, "new", "util.py").read_text() == "X = 1\n"

        events = manager.events(task.id)
        review = [e for e in events if e["type"] == "task_review"]
        assert review and review[0]["data"]["files"] == 2
        assert events.index(review[0]) < len(events) - 1       # before the final status
        assert events[-1]["data"] == {"status": "completed"}

    @pytest.mark.asyncio
    async def test_review_event_keeps_each_file_and_its_counts_after_the_worktree_is_gone(self, repo, store, trees):
        manager = TaskManager(store, writing({**EDIT, "docs/readme.md": None}), worktrees_dir=trees)
        task = manager.create("Edit", execution_path=str(repo))
        await _finish(manager, task.id)
        live = await manager.changes(task.id)

        await manager.accept(task.id)                            # merged: the worktree is removed
        assert await manager.changes(task.id) == []
        pending = next(e["data"] for e in manager.events(task.id) if e["type"] == "task_review")
        assert pending["files"] == len(live) == 3
        assert pending["changes"] == [
            {
                "path": c["path"], "status": c["status"], "binary": c["binary"],
                "additions": c["additions"], "deletions": c["deletions"],
            }
            for c in live
        ]
        assert all("diff" not in c for c in pending["changes"])  # the log does not carry the code

    @pytest.mark.asyncio
    async def test_changes_lists_added_modified_deleted(self, repo, store, trees):
        files = {**EDIT, "docs/readme.md": None}
        manager = TaskManager(store, writing(files), worktrees_dir=trees)
        task = manager.create("Edit", execution_path=str(repo))
        await _finish(manager, task.id)

        changes = {c["path"]: c for c in await manager.changes(task.id)}
        assert {p: c["status"] for p, c in changes.items()} == {
            "app.py": "modified", "new/util.py": "added", "docs/readme.md": "deleted",
        }
        assert (changes["app.py"]["additions"], changes["app.py"]["deletions"]) == (1, 1)
        assert "+    return 'hi there'" in changes["app.py"]["diff"]
        assert "+X = 1" in changes["new/util.py"]["diff"]

    @pytest.mark.asyncio
    async def test_change_stats_counts_files_and_lines_without_diffs(self, repo, store, trees):
        manager = TaskManager(store, writing({**EDIT, "docs/readme.md": None}), worktrees_dir=trees)
        task = manager.create("Edit", execution_path=str(repo))
        await _finish(manager, task.id)

        full = await manager.changes(task.id)
        assert await manager.change_stats(task.id) == {
            "files": len(full),
            "additions": sum(c["additions"] for c in full),
            "deletions": sum(c["deletions"] for c in full),
        }

    @pytest.mark.asyncio
    async def test_asking_for_changes_from_two_places_at_once_does_not_collide(self, repo, store, trees):
        """The changes panel and the top bar both ask while a task runs. Each
        read stages the worktree, and two git processes on one index fail
        with "index.lock: File exists" unless they take turns."""
        manager = TaskManager(store, writing(EDIT), worktrees_dir=trees)
        task = manager.create("Edit", execution_path=str(repo))
        await _finish(manager, task.id)

        asks = [manager.changes(task.id) for _ in range(12)] + [manager.change_stats(task.id) for _ in range(12)]
        answers = await asyncio.gather(*asks)
        assert all(len(a) == 2 for a in answers[:12])
        assert all(a["files"] == 2 for a in answers[12:])

    @pytest.mark.asyncio
    async def test_change_stats_is_zero_for_a_task_with_no_worktree(self, store, trees, tmp_path):
        manager = TaskManager(store, writing({}), worktrees_dir=trees)
        task = manager.create("Plain", execution_path=str(tmp_path))
        await _finish(manager, task.id)
        assert await manager.change_stats(task.id) == {"files": 0, "additions": 0, "deletions": 0}

    @pytest.mark.asyncio
    async def test_no_changes_leaves_nothing_behind(self, repo, store, trees):
        manager = TaskManager(store, writing({}), worktrees_dir=trees)
        task = manager.create("Look only", execution_path=str(repo))
        done = await _finish(manager, task.id)

        assert done.review is Review.NONE and done.worktree_path is None and done.branch is None
        assert git(repo, "branch", "--list") == "* main"
        assert not (trees / task.id).exists()
        assert "worktrees" not in git(repo, "worktree", "list") or len(git(repo, "worktree", "list").splitlines()) == 1

    @pytest.mark.asyncio
    async def test_project_in_a_subfolder(self, repo, store, trees):
        manager = TaskManager(store, writing({"guide.md": "hi\n"}), worktrees_dir=trees)
        task = manager.create("Docs", execution_path=str(repo / "docs"))
        await _finish(manager, task.id)
        assert [c["path"] for c in await manager.changes(task.id)] == ["docs/guide.md"]

    @pytest.mark.asyncio
    async def test_uncommitted_user_changes_are_not_carried_in(self, repo, store, trees):
        (repo / "app.py").write_text("def greet():\n    return 'draft'\n")
        seen = {}

        async def reading(emitter, task):
            seen["app"] = Path(task.execution_path, "app.py").read_text()

        manager = TaskManager(store, reading, worktrees_dir=trees)
        task = manager.create("Read", execution_path=str(repo))
        await _finish(manager, task.id)
        assert "hello" in seen["app"] and "draft" in (repo / "app.py").read_text()

    @pytest.mark.asyncio
    async def test_nothing_is_written_into_a_repository_when_git_cannot_run(self, repo, store, trees, monkeypatch):
        monkeypatch.setattr(wt, "git_runs", lambda: False)
        manager = TaskManager(store, writing(EDIT), worktrees_dir=trees)
        before = (repo / "app.py").read_text()
        with pytest.raises(TaskInputError, match="Git is not installed"):
            manager.create("change it", execution_path=str(repo))
        assert store.list_tasks() == [] and (repo / "app.py").read_text() == before
        # Reading is fine: a plan writes nothing.
        assert manager.create("plan it", execution_path=str(repo), plan_only=True).id
        await manager.shutdown()

    @pytest.mark.asyncio
    async def test_two_tasks_on_one_repository_do_not_collide(self, repo, store, trees):
        gate = asyncio.Event()

        async def pipeline(emitter, task):
            Path(task.execution_path, "app.py").write_text(f"# {task.prompt}\n")
            await gate.wait()

        manager = TaskManager(store, pipeline, worktrees_dir=trees)
        first = manager.create("one", execution_path=str(repo))
        second = manager.create("two", execution_path=str(repo))     # no conflict error
        await asyncio.sleep(0.3)
        gate.set()
        a, b = await _finish(manager, first.id), await _finish(manager, second.id)

        assert a.worktree_path != b.worktree_path and a.branch != b.branch
        assert Path(a.worktree_path, "app.py").read_text() == "# one\n"
        assert Path(b.worktree_path, "app.py").read_text() == "# two\n"

    @pytest.mark.asyncio
    async def test_plain_folder_is_written_directly_and_still_exclusive(self, tmp_path, store, trees):
        folder = tmp_path / "plain"
        folder.mkdir()
        gate = asyncio.Event()

        async def pipeline(emitter, task):
            Path(task.execution_path, "out.txt").write_text("x")
            await gate.wait()

        manager = TaskManager(store, pipeline, worktrees_dir=trees)
        task = manager.create("write", execution_path=str(folder))
        with pytest.raises(TaskConflictError):
            manager.create("write too", execution_path=str(folder))
        gate.set()
        done = await _finish(manager, task.id)
        assert not done.isolated and done.review is Review.NONE
        assert (folder / "out.txt").read_text() == "x"
        assert await manager.changes(task.id) == []

    @pytest.mark.asyncio
    async def test_plan_only_gets_no_worktree(self, repo, store, trees):
        manager = TaskManager(store, writing({}), worktrees_dir=trees)
        task = manager.create("plan", execution_path=str(repo), plan_only=True)
        done = await _finish(manager, task.id)
        assert not done.isolated and not trees.exists()

    @pytest.mark.asyncio
    async def test_cancelled_task_keeps_its_work_for_review(self, repo, store, trees):
        started = asyncio.Event()

        async def pipeline(emitter, task):
            Path(task.execution_path, "half.txt").write_text("partial\n")
            started.set()
            await asyncio.sleep(60)

        manager = TaskManager(store, pipeline, worktrees_dir=trees)
        task = manager.create("long", execution_path=str(repo))
        await started.wait()
        done = await manager.cancel(task.id)
        assert done.status is TaskStatus.CANCELLED
        assert done.review is Review.PENDING and done.review_files == 1

    @pytest.mark.asyncio
    async def test_interrupted_task_is_put_up_for_review_on_restart(self, repo, store, trees):
        started = asyncio.Event()

        async def pipeline(emitter, task):
            Path(task.execution_path, "half.txt").write_text("partial\n")
            started.set()
            await asyncio.sleep(60)

        manager = TaskManager(store, pipeline, worktrees_dir=trees)
        task = manager.create("long", execution_path=str(repo))
        await started.wait()
        # Simulate a crash: the row stays "running" with a worktree on disk.
        run = manager._runs[task.id]
        manager._runs.clear()
        store.update_task(task.id, status=TaskStatus.RUNNING)

        restarted = TaskManager(store, pipeline, worktrees_dir=trees)
        assert restarted.recover() == 1
        again = restarted.get(task.id)
        assert again.status is TaskStatus.INTERRUPTED and again.review is Review.PENDING
        run.cancel()
        await asyncio.gather(run, return_exceptions=True)


async def reviewed_task(repo, store, trees, files=None, prompt="Edit greeting"):
    manager = TaskManager(store, writing(files or EDIT), worktrees_dir=trees)
    task = manager.create(prompt, execution_path=str(repo))
    await _finish(manager, task.id)
    return manager, manager.get(task.id)


class TestAccept:
    @pytest.mark.asyncio
    async def test_merge_brings_changes_into_the_starting_branch(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        done = await manager.accept(task.id)

        assert done.review is Review.MERGED and done.worktree_path is None and done.branch is None
        assert "hi there" in (repo / "app.py").read_text()
        assert (repo / "new" / "util.py").read_text() == "X = 1\n"
        assert git(repo, "status", "--porcelain") == ""
        assert git(repo, "branch", "--list") == "* main"
        assert not Path(task.worktree_path).exists()
        assert git(repo, "log", "-1", "--format=%s") == "Edit greeting"
        assert git(repo, "log", "-1", "--format=%an") == "Test User"
        assert manager.events(task.id)[-1]["data"]["review"] == "merged"

    @pytest.mark.asyncio
    async def test_merge_when_the_branch_moved_on_without_conflict(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        (repo / "other.txt").write_text("mine\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "my own work")

        assert (await manager.accept(task.id)).review is Review.MERGED
        assert "hi there" in (repo / "app.py").read_text()
        assert (repo / "other.txt").exists()

    @pytest.mark.asyncio
    async def test_unrelated_uncommitted_changes_survive_a_merge(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        (repo / "docs" / "readme.md").write_text("# Project\n\nmy draft\n")

        assert (await manager.accept(task.id)).review is Review.MERGED
        assert "my draft" in (repo / "docs" / "readme.md").read_text()
        assert "hi there" in (repo / "app.py").read_text()

    @pytest.mark.asyncio
    async def test_conflict_is_refused_and_repository_is_untouched(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        (repo / "app.py").write_text("def greet():\n    return 'bonjour'\n")
        git(repo, "commit", "-q", "-am", "my own edit")
        before = snapshot(repo)

        with pytest.raises(ReviewRefused) as refused:
            await manager.accept(task.id)

        assert refused.value.code == "conflict" and refused.value.files == ["app.py"]
        assert snapshot(repo) == before
        assert not (repo / ".git" / "MERGE_HEAD").exists()
        still = manager.get(task.id)
        assert still.review is Review.PENDING and Path(still.worktree_path).is_dir()
        # The work is safe on its branch, and keeping it still works.
        assert (await manager.accept(task.id, "keep")).review is Review.KEPT

    @pytest.mark.asyncio
    async def test_overwriting_uncommitted_changes_is_refused(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        (repo / "app.py").write_text("def greet():\n    return 'unsaved draft'\n")
        before = snapshot(repo)

        with pytest.raises(ReviewRefused) as refused:
            await manager.accept(task.id)

        assert refused.value.code == "dirty" and "app.py" in refused.value.files
        assert snapshot(repo) == before
        assert manager.get(task.id).review is Review.PENDING

    @pytest.mark.asyncio
    async def test_fast_forward_while_user_is_on_another_branch(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        git(repo, "checkout", "-q", "-b", "elsewhere")

        assert (await manager.accept(task.id)).review is Review.MERGED
        assert git(repo, "symbolic-ref", "--short", "HEAD") == "elsewhere"
        assert "hello" in (repo / "app.py").read_text()                 # their files untouched
        assert "hi there" in git(repo, "show", "main:app.py")

    @pytest.mark.asyncio
    async def test_other_branch_that_moved_on_is_refused(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        (repo / "other.txt").write_text("mine\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "more on main")
        git(repo, "checkout", "-q", "-b", "elsewhere")
        main_before = git(repo, "rev-parse", "main")

        with pytest.raises(ReviewRefused) as refused:
            await manager.accept(task.id)
        assert refused.value.code == "not_fast_forward"
        assert git(repo, "rev-parse", "main") == main_before

    @pytest.mark.asyncio
    async def test_detached_head_can_only_keep_the_branch(self, repo, store, trees):
        git(repo, "checkout", "-q", "--detach")
        manager, task = await reviewed_task(repo, store, trees)
        assert task.base_branch is None
        with pytest.raises(ReviewRefused) as refused:
            await manager.accept(task.id)
        assert refused.value.code == "no_base_branch"
        assert (await manager.accept(task.id, "keep")).review is Review.KEPT

    @pytest.mark.asyncio
    async def test_keep_leaves_a_branch_and_nothing_else(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        done = await manager.accept(task.id, "keep")

        assert done.review is Review.KEPT and done.branch == task.branch
        assert done.worktree_path is None and not Path(task.worktree_path).exists()
        assert "hello" in (repo / "app.py").read_text()
        assert "hi there" in git(repo, "show", f"{task.branch}:app.py")
        assert git(repo, "rev-parse", "main") == task.base_commit

    @pytest.mark.asyncio
    async def test_cannot_review_twice_or_while_running(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        await manager.accept(task.id)
        with pytest.raises(TaskConflictError):
            await manager.accept(task.id)
        with pytest.raises(TaskConflictError):
            await manager.discard(task.id)

        gate = asyncio.Event()

        async def waiting(emitter, t):
            await gate.wait()

        running = TaskManager(store, waiting, worktrees_dir=trees)
        active = running.create("busy", execution_path=str(repo))
        await asyncio.sleep(0.2)
        with pytest.raises(TaskConflictError):
            await running.accept(active.id)
        gate.set()
        await _finish(running, active.id)


class TestDiscard:
    @pytest.mark.asyncio
    async def test_discard_removes_worktree_and_branch(self, repo, store, trees):
        manager, task = await reviewed_task(repo, store, trees)
        before = snapshot(repo)
        done = await manager.discard(task.id)

        assert done.review is Review.DISCARDED and done.worktree_path is None and done.branch is None
        assert not Path(task.worktree_path).exists()
        assert git(repo, "branch", "--list") == "* main"
        assert len(git(repo, "worktree", "list").splitlines()) == 1
        assert snapshot(repo)[0] == before[0] and "hello" in (repo / "app.py").read_text()

    def test_never_removes_a_folder_it_does_not_own(self, repo, trees, tmp_path):
        precious = tmp_path / "precious"
        precious.mkdir()
        (precious / "keep.txt").write_text("x")
        with pytest.raises(wt.GitError):
            wt.discard(repo, precious, "task/x", trees)
        with pytest.raises(wt.GitError):
            wt.discard(repo, trees, "task/x", trees)          # the root itself
        assert (precious / "keep.txt").exists()

    def test_only_task_branches_are_deleted(self, repo, trees):
        git(repo, "branch", "feature")
        wt.discard(repo, None, "feature", trees)
        assert "feature" in git(repo, "branch", "--list")


class TestStoreUpgrade:
    def test_database_from_before_worktrees_gains_the_columns(self, tmp_path):
        path = tmp_path / "old.db"
        old = sqlite3.connect(path)
        old.executescript("""
            CREATE TABLE tasks (
                id TEXT PRIMARY KEY, title TEXT NOT NULL, prompt TEXT NOT NULL,
                mode TEXT NOT NULL, execution_path TEXT,
                plan_only INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
                pending_question TEXT, error TEXT, created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL, finished_at TEXT
            );
            INSERT INTO tasks VALUES ('t1','Old','do it','coding','/x',0,'completed',
                                      NULL,NULL,'2026-01-01','2026-01-01','2026-01-01');
        """)
        old.commit()
        old.close()

        store = TaskStore(path)
        task = store.get_task("t1")
        assert task.title == "Old" and task.review is Review.NONE and not task.isolated
        assert task.to_dict()["review"] == "none"
        TaskStore(path).close()                                # opening twice is fine
        store.close()


class TestApi:
    @pytest.fixture
    def client(self, tmp_path, trees, monkeypatch):
        from contextlib import asynccontextmanager
        monkeypatch.delenv(API_TOKEN_ENV, raising=False)

        @asynccontextmanager
        async def lifespan(app):
            store = TaskStore(tmp_path / "api.db")
            app.state.task_manager = TaskManager(store, writing(EDIT), worktrees_dir=trees)
            try:
                yield
            finally:
                await app.state.task_manager.shutdown()
                store.close()

        app = FastAPI(lifespan=lifespan)
        app.include_router(router)
        app.include_router(repo_router)
        with TestClient(app) as c:
            yield c

    def _finished(self, client, repo):
        import time
        task = client.post("/tasks", json={"prompt": "Edit greeting", "execution_path": str(repo)}).json()
        for _ in range(500):
            task = client.get(f"/tasks/{task['id']}").json()
            if task["status"] == "completed":
                return task
            time.sleep(0.01)
        raise AssertionError("task did not finish")

    def test_a_mode_that_does_not_exist_is_refused(self, client, repo):
        refused = client.post("/tasks", json={"prompt": "Edit greeting", "mode": "dancing", "execution_path": str(repo)})
        assert refused.status_code == 422
        assert client.get("/tasks").json()["tasks"] == []

    def test_a_misspelt_accept_does_not_fall_back_to_a_merge(self, client, repo):
        task = self._finished(client, repo)
        refused = client.post(f"/tasks/{task['id']}/accept", json={"action": "keep"})
        assert refused.status_code == 422
        assert client.get(f"/tasks/{task['id']}").json()["review"] == "pending"
        assert client.post(f"/tasks/{task['id']}/accept", json={"mode": "keep"}).json()["review"] == "kept"

    def test_repo_status(self, client, repo, tmp_path):
        info = client.get("/repo-status", params={"path": str(repo)}).json()
        assert info["can_isolate"] and info["branch"] == "main" and info["dirty_files"] == 0
        plain = client.get("/repo-status", params={"path": str(tmp_path)}).json()
        assert plain["exists"] and not plain["can_isolate"]
        assert not client.get("/repo-status", params={"path": "/no/such/dir"}).json()["exists"]

    def test_repo_status_without_a_folder_is_refused(self, client):
        # It used to answer 200 with "does not exist", as if a folder had been asked about.
        assert client.get("/repo-status").status_code == 422
        assert client.get("/repo-status", params={"path": "   "}).status_code == 422

    def test_changes_then_accept(self, client, repo):
        task = self._finished(client, repo)
        assert task["isolated"] and task["review"] == "pending" and task["review_files"] == 2
        files = client.get(f"/tasks/{task['id']}/changes").json()["files"]
        assert [f["path"] for f in files] == ["app.py", "new/util.py"]
        stats = client.get(f"/tasks/{task['id']}/change-stats").json()
        assert stats["files"] == 2 and stats["additions"] >= 2
        assert client.get("/tasks/nope/change-stats").status_code == 404

        merged = client.post(f"/tasks/{task['id']}/accept", json={"mode": "merge"})
        assert merged.status_code == 200 and merged.json()["review"] == "merged"
        assert "hi there" in (repo / "app.py").read_text()
        assert client.post(f"/tasks/{task['id']}/accept").status_code == 409

    def test_refused_merge_reports_code_and_files(self, client, repo):
        task = self._finished(client, repo)
        (repo / "app.py").write_text("def greet():\n    return 'bonjour'\n")
        git(repo, "commit", "-q", "-am", "mine")
        refused = client.post(f"/tasks/{task['id']}/accept", json={"mode": "merge"})
        assert refused.status_code == 409
        assert refused.json()["detail"]["code"] == "conflict"
        assert refused.json()["detail"]["files"] == ["app.py"]

    def test_discard_and_bad_requests(self, client, repo):
        task = self._finished(client, repo)
        assert client.post(f"/tasks/{task['id']}/accept", json={"mode": "push"}).status_code == 422
        assert client.post(f"/tasks/{task['id']}/discard").json()["review"] == "discarded"
        assert client.get("/tasks/nope/changes").status_code == 404
        assert client.post("/tasks/nope/discard").status_code == 404
