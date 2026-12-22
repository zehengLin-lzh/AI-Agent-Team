"""TaskManager — runs pipelines as background tasks that outlive connections."""
import asyncio
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import datetime
from pathlib import Path

from agent_team.config import MAX_CONCURRENT_TASKS
from agent_team.tasks.emitter import EVT_USER_MESSAGE, TaskEmitter
from agent_team.tasks.store import TaskStore
from agent_team.tasks.types import (
    Task, TaskConflictError, TaskNotFoundError, TaskStatus,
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
                 max_concurrent: int = MAX_CONCURRENT_TASKS):
        self.store = store
        self._pipeline = pipeline
        self._slots = asyncio.Semaphore(max_concurrent)
        self._emitters: dict[str, TaskEmitter] = {}
        self._runs: dict[str, asyncio.Task] = {}
        self._shutting_down = False

    def recover(self) -> int:
        """Mark tasks left active by a previous process as interrupted.

        Call once at startup, before creating tasks. The change is written
        to each task's event log too, so a replay ends on the true status.
        """
        leftovers = self.store.list_active_tasks()
        for task in leftovers:
            TaskEmitter(task.id, self.store).set_status(
                TaskStatus.INTERRUPTED, finished=True,
            )
        return len(leftovers)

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
               execution_path: str | None = None, plan_only: bool = False) -> Task:
        """Create a task and start it in the background. Needs a running loop."""
        execution_path = execution_path or None
        # Until each task gets its own worktree, two tasks writing into the
        # same directory would overwrite each other's files.
        target = _normalize_path(execution_path)
        if target and not plan_only:
            for other in self.store.list_active_tasks():
                if not other.plan_only and _normalize_path(other.execution_path) == target:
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
        )
        self.store.create_task(task)
        emitter = TaskEmitter(task.id, self.store)
        emitter.record(EVT_USER_MESSAGE, {"content": prompt})
        self._emitters[task.id] = emitter
        self._runs[task.id] = asyncio.create_task(
            self._run(task, emitter), name=f"task-{task.id}"
        )
        return task

    async def _run(self, task: Task, emitter: TaskEmitter) -> None:
        final, error = TaskStatus.COMPLETED, None
        try:
            async with self._slots:
                emitter.set_status(TaskStatus.RUNNING)
                await self._pipeline(emitter, task)
            # The pipeline reports its own failures as an "error" event and
            # then returns normally, so that is what decides the outcome.
            if emitter.error:
                final, error = TaskStatus.FAILED, emitter.error
        except asyncio.CancelledError:
            final = TaskStatus.INTERRUPTED if self._shutting_down else TaskStatus.CANCELLED
            raise
        except Exception as exc:
            final, error = TaskStatus.FAILED, f"{type(exc).__name__}: {exc}"
            emitter.record("error", {"content": error})
        finally:
            emitter.set_status(final, error=error, finished=True)
            emitter.close()
            self._emitters.pop(task.id, None)
            self._runs.pop(task.id, None)

    def reply(self, task_id: str, content: str) -> Task:
        self.get(task_id)
        emitter = self._emitters.get(task_id)
        if emitter is None:
            raise TaskConflictError("Task is not running")
        emitter.submit_reply(content)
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
