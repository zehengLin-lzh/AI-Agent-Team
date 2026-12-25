"""Tests for the task layer: TaskStore, TaskEmitter, TaskManager.

Pipelines here are small fakes that drive the emitter directly, so no LLM
is involved.
"""
import asyncio

import pytest

from agent_team.events import EventEmitter
from agent_team.tasks import (
    TaskConflictError, TaskEmitter, TaskManager, TaskNotFoundError,
    TaskStatus, TaskStore,
)


@pytest.fixture
def store(tmp_path):
    s = TaskStore(tmp_path / "tasks.db")
    yield s
    s.close()


async def _wait_for(predicate, timeout: float = 2.0):
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not reached in time")
        await asyncio.sleep(0.005)


async def _finish(manager: TaskManager, task_id: str):
    await _wait_for(lambda: not manager.get(task_id).is_active)
    return manager.get(task_id)


async def simple_pipeline(emitter, task):
    await emitter.emit("status", {"message": "starting", "phase": "setup"})
    await emitter.emit("agent_start", {"agent": "KAI"})
    for token in ("Hel", "lo ", "world"):
        await emitter.emit("token", {"agent": "KAI", "content": token})
    await emitter.emit("agent_done", {"agent": "KAI", "token_stats": {}})
    await emitter.emit("complete", {"model": "fake"})


def _types(events):
    return [e["type"] for e in events]


class TestEventLog:
    def test_protocol_compliance(self, store):
        assert isinstance(TaskEmitter("x", store), EventEmitter)

    @pytest.mark.asyncio
    async def test_events_persisted_with_increasing_seq(self, store):
        manager = TaskManager(store, simple_pipeline)
        task = manager.create("build a thing")
        done = await _finish(manager, task.id)

        assert done.status is TaskStatus.COMPLETED
        assert done.finished_at
        events = manager.events(task.id)
        assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
        assert _types(events) == [
            "user_message", "task_status", "status", "agent_start",
            "agent_text", "agent_done", "complete", "task_status",
        ]
        assert events[0]["data"] == {"content": "build a thing"}
        assert events[-1]["data"] == {"status": "completed"}

    @pytest.mark.asyncio
    async def test_tokens_not_stored_but_full_text_is(self, store):
        manager = TaskManager(store, simple_pipeline)
        task = manager.create("x")
        await _finish(manager, task.id)

        events = manager.events(task.id)
        assert "token" not in _types(events)
        text = next(e for e in events if e["type"] == "agent_text")
        assert text["data"] == {"agent": "KAI", "content": "Hello world"}

    @pytest.mark.asyncio
    async def test_events_after_seq(self, store):
        manager = TaskManager(store, simple_pipeline)
        task = manager.create("x")
        await _finish(manager, task.id)

        all_events = manager.events(task.id)
        tail = manager.events(task.id, after_seq=3)
        assert tail == all_events[3:]

    @pytest.mark.asyncio
    async def test_unknown_task(self, store):
        manager = TaskManager(store, simple_pipeline)
        with pytest.raises(TaskNotFoundError):
            manager.get("nope")
        with pytest.raises(TaskNotFoundError):
            manager.events("nope")


class TestSubscribe:
    @pytest.mark.asyncio
    async def test_finished_task_replays_then_ends(self, store):
        manager = TaskManager(store, simple_pipeline)
        task = manager.create("x")
        await _finish(manager, task.id)

        seen = [e async for e in manager.subscribe(task.id)]
        assert seen == manager.events(task.id)

    @pytest.mark.asyncio
    async def test_live_stream_includes_tokens_and_ends(self, store):
        gate = asyncio.Event()

        async def gated(emitter, task):
            await gate.wait()
            await simple_pipeline(emitter, task)

        manager = TaskManager(store, gated)
        task = manager.create("x")

        async def collect():
            return [e async for e in manager.subscribe(task.id)]

        collector = asyncio.create_task(collect())
        await asyncio.sleep(0.01)
        gate.set()
        seen = await asyncio.wait_for(collector, 2)

        assert [e["data"]["content"] for e in seen if e["type"] == "token"] == [
            "Hel", "lo ", "world",
        ]
        stored = [e for e in seen if e["seq"] is not None]
        assert stored == manager.events(task.id)

    @pytest.mark.asyncio
    async def test_reconnect_resumes_without_gaps_or_repeats(self, store):
        step = asyncio.Event()

        async def two_part(emitter, task):
            await emitter.emit("status", {"message": "one"})
            await emitter.emit("status", {"message": "two"})
            await step.wait()
            await emitter.emit("status", {"message": "three"})
            await emitter.emit("complete", {})

        manager = TaskManager(store, two_part)
        task = manager.create("x")
        await _wait_for(lambda: len(manager.events(task.id)) >= 4)

        # First connection: read what exists so far, then "drop".
        first = []
        stream = manager.subscribe(task.id)
        async for event in stream:
            first.append(event)
            if event["data"].get("message") == "two":
                break
        await stream.aclose()
        last_seq = first[-1]["seq"]

        async def resume():
            return [e async for e in manager.subscribe(task.id, after_seq=last_seq)]

        resumed_job = asyncio.create_task(resume())
        await asyncio.sleep(0.01)
        step.set()
        resumed = await asyncio.wait_for(resumed_job, 2)

        assert first + resumed == manager.events(task.id)
        assert all(e["seq"] > last_seq for e in resumed)

    @pytest.mark.asyncio
    async def test_joining_mid_stream_gets_partial_text(self, store):
        hold = asyncio.Event()

        async def streaming(emitter, task):
            await emitter.emit("agent_start", {"agent": "KAI"})
            await emitter.emit("token", {"agent": "KAI", "content": "half "})
            await hold.wait()
            await emitter.emit("token", {"agent": "KAI", "content": "done"})
            await emitter.emit("agent_done", {"agent": "KAI"})
            await emitter.emit("complete", {})

        manager = TaskManager(store, streaming)
        task = manager.create("x")
        await _wait_for(lambda: "agent_start" in _types(manager.events(task.id)))
        await asyncio.sleep(0.01)

        async def collect():
            return [e async for e in manager.subscribe(task.id)]

        job = asyncio.create_task(collect())
        await asyncio.sleep(0.01)
        hold.set()
        seen = await asyncio.wait_for(job, 2)

        partial = [e for e in seen if e["type"] == "agent_partial"]
        assert [p["data"] for p in partial] == [{"agent": "KAI", "content": "half "}]
        assert [e["data"]["content"] for e in seen if e["type"] == "token"] == ["done"]

    @pytest.mark.asyncio
    async def test_subscriber_removed_when_stream_closed(self, store):
        hold = asyncio.Event()

        async def waiting(emitter, task):
            await hold.wait()

        manager = TaskManager(store, waiting)
        task = manager.create("x")
        emitter = manager._emitters[task.id]
        stream = manager.subscribe(task.id)
        await stream.__anext__()
        assert len(emitter._subscribers) == 1
        await stream.aclose()
        assert len(emitter._subscribers) == 0
        hold.set()
        await _finish(manager, task.id)


class TestUserInput:
    @staticmethod
    async def asking(emitter, task):
        await emitter.emit("waiting_for_user", {"question": "Proceed?", "agent": "ATLAS"})
        reply = await emitter.receive()
        await emitter.emit("status", {"message": f"got {reply['content']}"})
        await emitter.emit("complete", {})

    @pytest.mark.asyncio
    async def test_wait_then_reply_resumes(self, store):
        manager = TaskManager(store, self.asking)
        task = manager.create("x")
        await _wait_for(
            lambda: manager.get(task.id).status is TaskStatus.WAITING_FOR_USER
        )
        assert manager.get(task.id).pending_question == {
            "question": "Proceed?", "agent": "ATLAS",
        }

        after_reply = manager.reply(task.id, "yes")
        assert after_reply.status is TaskStatus.RUNNING
        assert after_reply.pending_question is None

        done = await _finish(manager, task.id)
        assert done.status is TaskStatus.COMPLETED
        events = manager.events(task.id)
        assert {"content": "yes"} in [e["data"] for e in events if e["type"] == "user_reply"]
        assert "got yes" in [e["data"].get("message") for e in events]

    @pytest.mark.asyncio
    async def test_reply_when_not_waiting_is_rejected(self, store):
        hold = asyncio.Event()

        async def busy(emitter, task):
            await hold.wait()

        manager = TaskManager(store, busy)
        task = manager.create("x")
        await _wait_for(lambda: manager.get(task.id).status is TaskStatus.RUNNING)
        with pytest.raises(TaskConflictError):
            manager.reply(task.id, "hello")
        hold.set()
        await _finish(manager, task.id)
        with pytest.raises(TaskConflictError):
            manager.reply(task.id, "too late")


class TestOutcomes:
    @pytest.mark.asyncio
    async def test_error_event_means_failed(self, store):
        async def reports_error(emitter, task):
            await emitter.emit("error", {"content": "Team error: boom"})

        manager = TaskManager(store, reports_error)
        task = manager.create("x")
        done = await _finish(manager, task.id)
        assert done.status is TaskStatus.FAILED
        assert done.error == "Team error: boom"

    @pytest.mark.asyncio
    async def test_exception_means_failed(self, store):
        async def raises(emitter, task):
            raise ValueError("kaput")

        manager = TaskManager(store, raises)
        task = manager.create("x")
        done = await _finish(manager, task.id)
        assert done.status is TaskStatus.FAILED
        assert done.error == "ValueError: kaput"
        assert "error" in _types(manager.events(task.id))

    @pytest.mark.asyncio
    async def test_cancel(self, store):
        async def forever(emitter, task):
            await emitter.emit("status", {"message": "working"})
            await asyncio.Event().wait()

        manager = TaskManager(store, forever)
        task = manager.create("x")
        await _wait_for(lambda: "status" in _types(manager.events(task.id)))

        cancelled = await manager.cancel(task.id)
        assert cancelled.status is TaskStatus.CANCELLED
        count = len(manager.events(task.id))
        await asyncio.sleep(0.02)
        assert len(manager.events(task.id)) == count
        assert manager.events(task.id)[-1]["data"] == {"status": "cancelled"}
        with pytest.raises(TaskConflictError):
            await manager.cancel(task.id)

    @pytest.mark.asyncio
    async def test_cancel_while_waiting_clears_question(self, store):
        manager = TaskManager(store, TestUserInput.asking)
        task = manager.create("x")
        await _wait_for(
            lambda: manager.get(task.id).status is TaskStatus.WAITING_FOR_USER
        )
        cancelled = await manager.cancel(task.id)
        assert cancelled.status is TaskStatus.CANCELLED
        assert cancelled.pending_question is None


class TestScheduling:
    @pytest.mark.asyncio
    async def test_concurrency_limit_queues_the_rest(self, store):
        release = asyncio.Event()

        async def blocked(emitter, task):
            await release.wait()

        manager = TaskManager(store, blocked, max_concurrent=2)
        tasks = [manager.create(f"task {i}") for i in range(3)]
        await _wait_for(
            lambda: sum(
                manager.get(t.id).status is TaskStatus.RUNNING for t in tasks
            ) == 2
        )
        await asyncio.sleep(0.02)
        statuses = sorted(manager.get(t.id).status.value for t in tasks)
        assert statuses == ["queued", "running", "running"]

        release.set()
        for t in tasks:
            assert (await _finish(manager, t.id)).status is TaskStatus.COMPLETED

    @pytest.mark.asyncio
    async def test_a_task_keeps_its_slot_until_it_is_no_longer_called_running(self, store, monkeypatch):
        # Collecting a finished task's changes takes a moment. The slot used
        # to be given back before that, so the next task was "running" while
        # the first still was: three at work on two slots, in the list.
        import time

        async def pipeline(emitter, task):
            store.update_task(task.id, worktree_path="/nowhere/tree")

        manager = TaskManager(store, pipeline, max_concurrent=1)
        monkeypatch.setattr(manager, "_collect_changes", lambda task: time.sleep(0.05) or [])
        monkeypatch.setattr(manager, "_record_changes", lambda *args: None)
        first, second = manager.create("first"), manager.create("second")
        seen = []
        await _wait_for(lambda: seen.append(manager.get(first.id).status) or manager.get(second.id).status is not TaskStatus.QUEUED)
        assert manager.get(first.id).status is TaskStatus.COMPLETED
        assert TaskStatus.RUNNING in seen
        assert (await _finish(manager, second.id)).status is TaskStatus.COMPLETED

    @pytest.mark.asyncio
    async def test_cancel_queued_task(self, store):
        release = asyncio.Event()

        async def blocked(emitter, task):
            await release.wait()

        manager = TaskManager(store, blocked, max_concurrent=1)
        first = manager.create("first")
        second = manager.create("second")
        await _wait_for(lambda: manager.get(first.id).status is TaskStatus.RUNNING)
        assert manager.get(second.id).status is TaskStatus.QUEUED

        assert (await manager.cancel(second.id)).status is TaskStatus.CANCELLED
        release.set()
        assert (await _finish(manager, first.id)).status is TaskStatus.COMPLETED

    @pytest.mark.asyncio
    async def test_same_execution_path_conflicts(self, store, tmp_path):
        release = asyncio.Event()

        async def blocked(emitter, task):
            await release.wait()

        manager = TaskManager(store, blocked)
        workdir = tmp_path / "proj"
        workdir.mkdir()
        first = manager.create("a", execution_path=str(workdir))
        with pytest.raises(TaskConflictError):
            manager.create("b", execution_path=str(workdir / "." ))
        # Different directory, plan-only, and no path are all fine.
        (tmp_path / "other").mkdir()
        other = manager.create("c", execution_path=str(tmp_path / "other"))
        planning = manager.create("d", execution_path=str(workdir), plan_only=True)
        nopath = manager.create("e")

        release.set()
        for t in (first, other, planning, nopath):
            await _finish(manager, t.id)
        # Once the first task is done the directory is free again.
        again = manager.create("f", execution_path=str(workdir))
        await _finish(manager, again.id)


class TestRestart:
    @pytest.mark.asyncio
    async def test_recover_marks_leftovers_interrupted(self, tmp_path):
        db = tmp_path / "tasks.db"
        store = TaskStore(db)

        async def forever(emitter, task):
            await asyncio.Event().wait()

        manager = TaskManager(store, forever, max_concurrent=1)
        running = manager.create("running")
        queued = manager.create("queued")
        await _wait_for(lambda: manager.get(running.id).status is TaskStatus.RUNNING)
        assert manager.get(queued.id).status is TaskStatus.QUEUED
        # Simulate a crash: the database is left exactly as it is now and the
        # process goes away without running any cleanup.
        leftovers = list(manager._runs.values())
        store.close()

        store2 = TaskStore(db)
        manager2 = TaskManager(store2, simple_pipeline)
        assert manager2.recover() == 2
        for task_id in (running.id, queued.id):
            task = manager2.get(task_id)
            assert task.status is TaskStatus.INTERRUPTED
            assert task.finished_at
            assert manager2.events(task_id)[-1]["data"] == {"status": "interrupted"}
        # History is still readable, and new tasks run normally.
        assert _types(manager2.events(running.id))[0] == "user_message"
        fresh = manager2.create("new")
        assert (await _finish(manager2, fresh.id)).status is TaskStatus.COMPLETED
        store2.close()

        # Tidy up the abandoned coroutines; their store is closed, so the
        # status write they attempt on the way out fails, as it would in a
        # dead process.
        for run in leftovers:
            run.cancel()
        await asyncio.gather(*leftovers, return_exceptions=True)

    @pytest.mark.asyncio
    async def test_shutdown_marks_running_interrupted(self, store):
        async def forever(emitter, task):
            await asyncio.Event().wait()

        manager = TaskManager(store, forever)
        task = manager.create("x")
        await _wait_for(lambda: manager.get(task.id).status is TaskStatus.RUNNING)
        await manager.shutdown()
        assert manager.get(task.id).status is TaskStatus.INTERRUPTED


class TestRealPipelineCancellation:
    @pytest.mark.asyncio
    async def test_cancelling_agent_team_run_is_reported_as_cancelled(self, store):
        """AgentTeam.run must let cancellation through.

        Its `except WebSocketDisconnect` clause once named a class the module
        never imported, so a cancellation (or any error) reaching it became
        a NameError and the task ended as "failed".
        """
        from agent_team.agents.runner import AgentTeam

        reached = asyncio.Event()

        class StallingEmitter:
            """Forwards to the task emitter, then stalls on the first status."""

            def __init__(self, inner):
                self.inner = inner

            async def emit(self, event_type, data):
                await self.inner.emit(event_type, data)
                if event_type == "status":
                    reached.set()
                    await asyncio.Event().wait()

            async def receive(self):
                return await self.inner.receive()

        async def real_pipeline(emitter, task):
            await AgentTeam(StallingEmitter(emitter)).run(task.prompt, mode=task.mode)

        manager = TaskManager(store, real_pipeline)
        task = manager.create("Explain what a mutex is")
        await asyncio.wait_for(reached.wait(), 10)

        cancelled = await manager.cancel(task.id)
        assert cancelled.status is TaskStatus.CANCELLED
        assert cancelled.error is None
        assert "error" not in _types(manager.events(task.id))
