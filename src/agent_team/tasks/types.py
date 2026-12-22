"""Task types — a task is one pipeline run that outlives any client connection."""
from dataclasses import asdict, dataclass
from enum import Enum


class TaskStatus(str, Enum):
    QUEUED = "queued"
    RUNNING = "running"
    WAITING_FOR_USER = "waiting_for_user"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"
    INTERRUPTED = "interrupted"  # backend stopped while the task was active


ACTIVE_STATUSES = frozenset({
    TaskStatus.QUEUED, TaskStatus.RUNNING, TaskStatus.WAITING_FOR_USER,
})


@dataclass
class Task:
    id: str
    title: str
    prompt: str
    mode: str
    status: TaskStatus
    created_at: str
    updated_at: str
    execution_path: str | None = None
    plan_only: bool = False
    pending_question: dict | None = None
    error: str | None = None
    finished_at: str | None = None

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_STATUSES

    def to_dict(self) -> dict:
        d = asdict(self)
        d["status"] = self.status.value
        return d


class TaskNotFoundError(KeyError):
    """No task with that id."""


class TaskConflictError(RuntimeError):
    """The request conflicts with the task's (or another task's) current state."""
