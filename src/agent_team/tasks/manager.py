"""TaskManager — runs pipelines as background tasks that outlive connections."""
import asyncio
import dataclasses
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import datetime
from pathlib import Path

from agent_team.config import MAX_CONCURRENT_TASKS
from agent_team.tasks import worktree as wt
from agent_team.tasks.emitter import EVT_TASK_REVIEW, EVT_USER_MESSAGE, TaskEmitter
from agent_team.tasks.store import TaskStore
from agent_team.tasks.types import (
    Review, ReviewRefused, Task, TaskConflictError, TaskInputError, TaskNotFoundError, TaskStatus,
)

# Runs one task to completion, talking to the client only through the emitter.
Pipeline = Callable[[TaskEmitter, Task], Awaitable[None]]


def _normalize_path(path: str | None) -> str | None:
    if not path:
        return None
    return str(Path(path).expanduser().resolve())


def _title_from(prompt: str) -> str:
    first = next((ln.strip() for ln in prompt.splitlines() if ln.strip()), "")
    return first[:80] or "Untitled task"


class TaskManager:
    def __init__(self, store: TaskStore, pipeline: Pipeline,
                 max_concurrent: int = MAX_CONCURRENT_TASKS,
                 worktrees_dir: Path | None = None):
        self.store = store
        self._pipeline = pipeline
        self._slots = asyncio.Semaphore(max_concurrent)
        self._emitters: dict[str, TaskEmitter] = {}
        self._runs: dict[str, asyncio.Task] = {}
        self._shutting_down = False
        self._worktrees_dir = worktrees_dir
        # git does not like two commands changing one repository at once.
        self._repo_locks: dict[str, asyncio.Lock] = {}
        # Set by the app: finds or makes the project a task's folder belongs to.
        self.projects = None

    def recover(self) -> int:
        """Mark tasks left active by a previous process as interrupted.

        Call once at startup, before creating tasks. The change is written
        to each task's event log too, so a replay ends on the true status.
        Whatever an interrupted task had written in its worktree is put up
        for review rather than lost.
        """
        leftovers = self.store.list_active_tasks()
        for task in leftovers:
            emitter = TaskEmitter(task.id, self.store)
            try:
                self._record_changes(task, emitter, self._collect_changes(task))
            except Exception:
                pass  # a broken worktree must not stop the backend starting
            emitter.set_status(TaskStatus.INTERRUPTED, finished=True)
        return len(leftovers)

    def _repo_lock(self, repo_path: str) -> asyncio.Lock:
        return self._repo_locks.setdefault(repo_path, asyncio.Lock())

    def _collect_changes(self, task: Task) -> list[wt.FileChange] | None:
        """The files the task changed; with none, its empty worktree is removed.

        None for a task that has no worktree. Runs git, so it blocks: on
        the event loop, call it in a thread. It touches neither the store
        nor the emitter, which belong to the loop's thread.
        """
        if not (task.repo_path and task.worktree_path and task.base_commit):
            return None
        changed = wt.changes(task.worktree_path, task.base_commit)
        if not changed:
            wt.discard(task.repo_path, task.worktree_path, task.branch, self._worktrees_dir)
        return changed

    def _record_changes(self, task: Task, emitter: TaskEmitter, changed: list[wt.FileChange] | None) -> None:
        """After a run: put the task's changes up for review, or forget its worktree.

        The event keeps each file's name and line counts (not its diff), so
        the task can still say what it changed once the worktree is gone.
        """
        if changed is None:
            return
        if changed:
            self.store.update_task(task.id, review=Review.PENDING, review_files=len(changed))
            emitter.record(EVT_TASK_REVIEW, {
                "review": Review.PENDING.value, "files": len(changed), "branch": task.branch,
                "changes": [
                    {
                        "path": c.path, "status": c.status, "binary": c.binary,
                        "additions": c.additions, "deletions": c.deletions,
                    }
                    for c in changed
                ],
            })
        else:
            self.store.update_task(task.id, worktree_path=None, branch=None)

    # ── queries ─────────────────────────────────────────────────────────

    def get(self, task_id: str) -> Task:
        task = self.store.get_task(task_id)
        if task is None:
            raise TaskNotFoundError(task_id)
        return task

    def list_tasks(self) -> list[Task]:
        return self.store.list_tasks()

    def events(self, task_id: str, after_seq: int = 0) -> list[dict]:
        self.get(task_id)
        return self.store.list_events(task_id, after_seq)

    # ── commands ────────────────────────────────────────────────────────

    def create(self, prompt: str, mode: str = "coding",
               execution_path: str | None = None, plan_only: bool = False,
               prior_plan: str | None = None, discussion_id: str | None = None) -> Task:
        """Create a task and start it in the background. Needs a running loop.

        With `prior_plan` the task builds that plan as it stands instead of
        planning again; `discussion_id` names the discussion it came from.
        """
        execution_path = execution_path or None
        target = _normalize_path(execution_path)
        # A folder that is not there used to be swapped for its parent without
        # a word: the agents then read, and wrote into, a folder nobody chose.
        if target and not Path(target).exists():
            raise TaskInputError(f"Folder not found: {target}")
        if target and not Path(target).is_dir():
            raise TaskInputError(f"Not a folder: {target}")
        # A task that writes into a git repository gets its own worktree, so
        # any number can run on one project. Anything else writes straight
        # into the folder, where two tasks would overwrite each other.
        repo = wt.inspect(target) if target and not plan_only else None
        isolated = bool(repo and repo.can_isolate)
        # Without git there is no branch to work on and nothing to review:
        # writing straight into someone's repository is not a fallback.
        if repo and repo.git_problem == "missing":
            raise TaskInputError(
                f"{target} is a Git repository, but Git is not installed on this computer. "
                "Install it first (on a Mac: xcode-select --install)."
            )
        if repo and repo.git_problem:
            raise TaskInputError(f"Git could not open the repository at {target}: {repo.git_detail}")
        if target and not plan_only and not isolated:
            for other in self.store.list_active_tasks():
                if (not other.plan_only and not other.isolated
                        and _normalize_path(other.execution_path) == target):
                    raise TaskConflictError(
                        f"Task {other.id} is already working in {target}"
                    )

        now = datetime.now().isoformat(timespec="milliseconds")
        task = Task(
            id=uuid.uuid4().hex,
            title=_title_from(prompt),
            prompt=prompt,
            mode=mode,
            status=TaskStatus.QUEUED,
            execution_path=execution_path,
            plan_only=plan_only,
            created_at=now,
            updated_at=now,
            repo_path=repo.root if isolated else None,
            repo_subdir=repo.subdir if isolated else "",
            project_id=self._project_id(target),
            discussion_id=discussion_id,
            prior_plan=prior_plan or None,
        )
        self.store.create_task(task)
        emitter = TaskEmitter(task.id, self.store)
        emitter.record(EVT_USER_MESSAGE, {"content": prompt})
        self._emitters[task.id] = emitter
        self._runs[task.id] = asyncio.create_task(
            self._run(task, emitter), name=f"task-{task.id}"
        )
        return task

    def _project_id(self, folder: str | None) -> str | None:
        if self.projects is None or not folder:
            return None
        try:
            project = self.projects.ensure(folder)
        except Exception:
            return None                  # a task must start even if its project cannot be read
        return project.id if project else None

    async def _run(self, task: Task, emitter: TaskEmitter) -> None:
        final, error = TaskStatus.COMPLETED, None
        held = False

        async def take_slot() -> None:
            nonlocal held
            if held:
                return
            waits = self._slots.locked() and emitter.on_resume is not None
            if waits:
                # Answered, but both slots went to other tasks meanwhile: it is
                # queued again, and says so the same way a new task does.
                emitter.record("status", {
                    "phase": "queue", "message": "Waiting for another task to finish before going on.",
                })
                emitter.set_status(TaskStatus.QUEUED)
            await self._slots.acquire()
            held = True
            if waits:
                emitter.set_status(TaskStatus.RUNNING)

        def give_slot() -> None:
            nonlocal held
            if held:
                held = False
                self._slots.release()

        try:
            try:
                await take_slot()
                emitter.on_wait, emitter.on_resume = give_slot, take_slot
                emitter.set_status(TaskStatus.RUNNING)
                await self._pipeline(emitter, await self._isolate(task, emitter))
            finally:
                emitter.on_wait = emitter.on_resume = None
            # The pipeline reports its own failures as an "error" event and
            # then returns normally. One agent failing is not the run failing:
            # a run the pipeline went on to report complete has its result,
            # and says so itself (a last error) when it has none.
            if emitter.error and not emitter.completed:
                final, error = TaskStatus.FAILED, emitter.error
        except asyncio.CancelledError:
            final = TaskStatus.INTERRUPTED if self._shutting_down else TaskStatus.CANCELLED
            raise
        except Exception as exc:
            final, error = TaskStatus.FAILED, f"{type(exc).__name__}: {exc}"
            emitter.record("error", {"content": error})
        finally:
            # Before the final status, so a client following the stream
            # learns about the review before the stream ends.
            try:
                current = self.get(task.id)
                if current.worktree_path:
                    async with self._repo_lock(current.repo_path):
                        changed = await asyncio.to_thread(self._collect_changes, current)
                    self._record_changes(current, emitter, changed)
            except Exception as exc:
                emitter.record("status", {
                    "phase": "worktree", "message": f"Could not collect changes: {exc}",
                })
            try:
                emitter.set_status(final, error=error, finished=True)
            finally:
                # Given back only now. While its changes are collected the task
                # is still called running, and the next one starts the moment a
                # slot is free: given back earlier, the list showed more tasks
                # at work than there are slots.
                give_slot()
            emitter.close()
            self._emitters.pop(task.id, None)
            self._runs.pop(task.id, None)

    async def _isolate(self, task: Task, emitter: TaskEmitter) -> Task:
        """Give an isolated task its worktree; returns the task as the pipeline should see it."""
        if not task.repo_path:
            return task
        async with self._repo_lock(task.repo_path):
            tree = await asyncio.to_thread(
                wt.create, task.repo_path, task.id, task.title, task.repo_subdir,
                self._worktrees_dir,
            )
        self.store.update_task(
            task.id, worktree_path=tree.path, branch=tree.branch,
            base_branch=tree.base_branch, base_commit=tree.base_commit,
        )
        emitter.record("status", {
            "phase": "worktree",
            "message": f"Working on branch {tree.branch}, apart from your files",
        })
        return dataclasses.replace(task, execution_path=tree.workdir)

    # ── review ──────────────────────────────────────────────────────────

    async def changes(self, task_id: str) -> list[dict]:
        """Files the task has changed so far. Works while it is still running."""
        task = self.get(task_id)
        if not (task.worktree_path and task.base_commit):
            return []
        # Reading stages the worktree's index, so reads take turns with each
        # other and with whatever else is running git on this repository.
        async with self._repo_lock(task.repo_path or task.worktree_path):
            files = await asyncio.to_thread(wt.changes, task.worktree_path, task.base_commit)
        return [f.to_dict() for f in files]

    async def change_stats(self, task_id: str) -> dict:
        """Files and lines the task has changed so far, without the diffs."""
        task = self.get(task_id)
        if not (task.worktree_path and task.base_commit):
            return {"files": 0, "additions": 0, "deletions": 0}
        async with self._repo_lock(task.repo_path or task.worktree_path):
            return await asyncio.to_thread(wt.change_stats, task.worktree_path, task.base_commit)

    def _reviewable(self, task_id: str) -> Task:
        task = self.get(task_id)
        if task.is_active:
            raise TaskConflictError("Task is still running")
        if task.review is not Review.PENDING or not task.worktree_path:
            raise TaskConflictError("Task has no changes waiting for review")
        return task

    def _reviewed(self, task: Task, review: Review) -> Task:
        self.store.update_task(
            task.id, review=review, review_files=0, worktree_path=None,
            branch=task.branch if review is Review.KEPT else None,
        )
        TaskEmitter(task.id, self.store).record(EVT_TASK_REVIEW, {
            "review": review.value, "branch": task.branch, "base_branch": task.base_branch,
        })
        return self.get(task.id)

    async def accept(self, task_id: str, mode: str = "merge") -> Task:
        """Commit the task's changes and merge them back, or keep them on its branch.

        Raises ReviewRefused when the merge cannot be done cleanly; the
        user's repository is then exactly as it was, and the task is still
        waiting for review.
        """
        if mode not in ("merge", "keep"):
            raise ValueError(f"Unknown accept mode: {mode}")
        task = self._reviewable(task_id)
        async with self._repo_lock(task.repo_path):
            task = self._reviewable(task_id)  # may have been settled while we waited
            message = f"{task.title}\n\nCarma task {task.id}"
            try:
                outcome = await asyncio.to_thread(
                    wt.accept, task.repo_path, task.worktree_path, task.branch,
                    task.base_branch, task.base_commit, message, mode, self._worktrees_dir,
                )
            except wt.MergeRefused as exc:
                raise ReviewRefused(exc.code, str(exc), exc.files) from exc
            except wt.GitError as exc:
                raise ReviewRefused("git_error", str(exc)) from exc
            return self._reviewed(task, Review.MERGED if outcome == "merged" else Review.KEPT)

    async def discard(self, task_id: str) -> Task:
        """Delete the task's changes, its worktree and its branch."""
        task = self._reviewable(task_id)
        async with self._repo_lock(task.repo_path):
            task = self._reviewable(task_id)
            try:
                await asyncio.to_thread(
                    wt.discard, task.repo_path, task.worktree_path, task.branch,
                    self._worktrees_dir,
                )
            except wt.GitError as exc:
                raise ReviewRefused("git_error", str(exc)) from exc
            return self._reviewed(task, Review.DISCARDED)

    async def settle_project(self, project_id: str, discard: bool = False) -> list[Task]:
        """Leave no unmerged work of a project's tasks behind in Carma's own folders.

        Each task's changes are committed on the task's branch in the user's
        repository, as "keep the branch" does. Returns the tasks for which
        that could not be done; with `discard` their changes are deleted.
        """
        stuck = []
        for task in self.store.tasks_of_project(project_id):
            if task.is_active or not (task.repo_path and task.worktree_path):
                continue
            async with self._repo_lock(task.repo_path):
                task = self.store.get_task(task.id)
                if task is None or not task.worktree_path or not Path(task.worktree_path).is_dir():
                    continue                 # settled while we waited, or nothing is left of it
                try:
                    await asyncio.to_thread(
                        wt.accept, task.repo_path, task.worktree_path, task.branch, task.base_branch,
                        task.base_commit, f"{task.title}\n\nCarma task {task.id}", "keep", self._worktrees_dir,
                    )
                    self._reviewed(task, Review.KEPT)
                    continue
                except wt.MergeRefused:
                    empty = True             # it made no changes: there is nothing to lose
                except Exception:
                    empty = False            # the repository is gone, or git will not have it
                if not (empty or discard):
                    stuck.append(task)
                elif Path(task.repo_path).is_dir():
                    await asyncio.to_thread(
                        wt.discard, task.repo_path, task.worktree_path, task.branch, self._worktrees_dir)
                if (empty or discard) and Path(task.worktree_path).exists():
                    await asyncio.to_thread(wt.drop_folder, task.worktree_path, self._worktrees_dir)
        return stuck

    def forget_project(self, project_id: str) -> list[str]:
        """Forget every task of a project; returns their ids. None may be running."""
        ids = [task.id for task in self.store.tasks_of_project(project_id)]
        self.store.delete_tasks(ids)
        for task_id in ids:
            self._emitters.pop(task_id, None)
        return ids

    def reply(self, task_id: str, content: str, answers: list[dict] | None = None) -> Task:
        self.get(task_id)
        emitter = self._emitters.get(task_id)
        if emitter is None:
            raise TaskConflictError("Task is not running")
        emitter.submit_reply(content, answers)
        return self.get(task_id)

    async def cancel(self, task_id: str) -> Task:
        self.get(task_id)
        run = self._runs.get(task_id)
        if run is None:
            raise TaskConflictError("Task is not running")
        run.cancel()
        await asyncio.wait([run])
        return self.get(task_id)

    async def subscribe(self, task_id: str, after_seq: int = 0) -> AsyncIterator[dict]:
        """Yield stored events after `after_seq`, then live ones until the task ends.

        Stored events carry an increasing `seq`; pass the last one seen as
        `after_seq` to resume without gaps or repeats. Live-only events
        (token, agent_partial) have `seq` None.
        """
        self.get(task_id)
        emitter = self._emitters.get(task_id)
        # Register before replaying so nothing emitted in between is lost;
        # anything that arrives both ways is dropped by the seq check below.
        queue = emitter.add_subscriber() if emitter else None
        try:
            last = after_seq
            for event in self.store.list_events(task_id, after_seq):
                last = event["seq"]
                yield event
            if emitter is None or queue is None:
                return
            for event in emitter.partial_snapshots():
                yield event
            while True:
                event = await queue.get()
                if event is None:
                    return
                if event["seq"] is not None:
                    if event["seq"] <= last:
                        continue
                    last = event["seq"]
                yield event
        finally:
            if emitter and queue:
                emitter.remove_subscriber(queue)

    async def shutdown(self) -> None:
        """Stop every running task; they are recorded as interrupted."""
        self._shutting_down = True
        runs = list(self._runs.values())
        for run in runs:
            run.cancel()
        if runs:
            await asyncio.wait(runs)
