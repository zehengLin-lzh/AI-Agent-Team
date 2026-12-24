"""TaskEmitter — an EventEmitter that persists events and fans them out.

The pipeline talks to this exactly as it talks to a WebSocketEmitter, but
nothing here depends on a client being connected: events are written to the
task's log, and any number of subscribers (zero included) receive them live.
"""
import asyncio
from datetime import datetime
from typing import Awaitable, Callable

from agent_team.tasks.store import TaskStore
from agent_team.tasks.types import TaskConflictError, TaskStatus

# Event types added by the task layer on top of the pipeline's own.
EVT_TASK_STATUS = "task_status"      # {"status", "error"?} — every status change
EVT_USER_MESSAGE = "user_message"    # {"content"} — the task's prompt
EVT_USER_REPLY = "user_reply"        # {"content"} — an answer to waiting_for_user
EVT_AGENT_TEXT = "agent_text"        # {"agent", "content"} — full streamed text
EVT_AGENT_PARTIAL = "agent_partial"  # {"agent", "content"} — live-only catch-up
EVT_TASK_REVIEW = "task_review"      # {"review", "files"?, "changes"?, "branch"?} — review state changed


def _now() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


class TaskEmitter:
    def __init__(self, task_id: str, store: TaskStore):
        self.task_id = task_id
        self._store = store
        self._seq = store.max_seq(task_id)
        self._subscribers: set[asyncio.Queue] = set()
        self._partials: dict[str, list[str]] = {}
        self._replies: asyncio.Queue[dict] = asyncio.Queue()
        self.waiting = False
        # Set by the task manager. A run that waits for the user's answer gives
        # up its run slot (on_wait) and takes one again before it goes on
        # (on_resume), so tasks that wait do not keep others queued.
        self.on_wait: Callable[[], None] | None = None
        self.on_resume: Callable[[], Awaitable[None]] | None = None
        # The last error an agent or the pipeline reported, and whether the
        # pipeline has reported the run complete since then.
        self.error: str | None = None
        self.completed = False
        self.closed = False

    # ── EventEmitter protocol ───────────────────────────────────────────

    async def emit(self, event_type: str, data: dict) -> None:
        agent = data.get("agent", "")

        if event_type == "token":
            # Too frequent to persist one by one: broadcast live, keep the
            # text in memory, and store it whole when the agent finishes.
            self._partials.setdefault(agent, []).append(str(data.get("content", "")))
            self._broadcast({"seq": None, "type": "token", "ts": _now(), "data": data})
            return

        if event_type == "agent_start":
            self._partials[agent] = []
        elif event_type == "agent_done":
            parts = self._partials.pop(agent, None)
            if parts:
                self.record(EVT_AGENT_TEXT, {"agent": agent, "content": "".join(parts)})
        elif event_type == "error":
            text = str(data.get("content") or data.get("message") or "error")
            if data.get("no_result") and self.error:
                # The pipeline's verdict on the whole run: keep the reason with it.
                text = f"{text} {self.error}"
            self.error = text
            self.completed = False
        elif event_type == "complete":
            self.completed = True

        self.record(event_type, data)

        if event_type == "waiting_for_user":
            self.waiting = True
            self.set_status(TaskStatus.WAITING_FOR_USER, pending_question=data)

    async def receive(self) -> dict:
        """The user's next reply. The run holds no run slot while it waits."""
        if self.on_wait:
            self.on_wait()
        reply = await self._replies.get()
        if self.on_resume:
            await self.on_resume()
        return reply

    # ── task-layer API ──────────────────────────────────────────────────

    def record(self, event_type: str, data: dict) -> dict:
        """Persist an event and broadcast it. Returns the stored event."""
        self._seq += 1
        event = {"seq": self._seq, "type": event_type, "ts": _now(), "data": data}
        self._store.append_event(self.task_id, self._seq, event_type, data, event["ts"])
        self._broadcast(event)
        return event

    def set_status(self, status: TaskStatus, *, pending_question: dict | None = None,
                   error: str | None = None, finished: bool = False) -> None:
        fields: dict = {"status": status, "pending_question": pending_question}
        if error is not None:
            fields["error"] = error
        if finished:
            fields["finished_at"] = _now()
        self._store.update_task(self.task_id, **fields)
        payload: dict = {"status": status.value}
        if error is not None:
            payload["error"] = error
        self.record(EVT_TASK_STATUS, payload)

    def submit_reply(self, content: str, answers: list[dict] | None = None) -> None:
        if not self.waiting:
            raise TaskConflictError("Task is not waiting for a reply")
        self.waiting = False
        event = {"content": content}
        if answers:
            event["answers"] = answers
        self.record(EVT_USER_REPLY, event)
        self.set_status(TaskStatus.RUNNING)
        self._replies.put_nowait({"content": content})

    def partial_snapshots(self) -> list[dict]:
        """Text streamed so far by agents that have not finished.

        Sent to a subscriber that joins mid-stream, since token events are
        not in the stored log.
        """
        ts = _now()
        return [
            {"seq": None, "type": EVT_AGENT_PARTIAL, "ts": ts,
             "data": {"agent": agent, "content": "".join(parts)}}
            for agent, parts in self._partials.items() if parts
        ]

    def add_subscriber(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue()
        self._subscribers.add(queue)
        return queue

    def remove_subscriber(self, queue: asyncio.Queue) -> None:
        self._subscribers.discard(queue)

    def close(self) -> None:
        """End every subscriber's stream. Call once the task has finished."""
        self.closed = True
        self._broadcast(None)

    def _broadcast(self, event: dict | None) -> None:
        for queue in self._subscribers:
            queue.put_nowait(event)
