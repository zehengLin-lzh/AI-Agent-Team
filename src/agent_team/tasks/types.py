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


class Review(str, Enum):
    """Where an isolated task's changes stand with the user."""
    NONE = "none"            # not isolated, still running, or made no changes
    PENDING = "pending"      # changes wait in the task's worktree
    MERGED = "merged"        # merged back into the branch it started from
    KEPT = "kept"            # committed on the task's branch, left for the user
    DISCARDED = "discarded"  # worktree and branch deleted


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
    # Isolation. `execution_path` stays the folder the user chose; an
    # isolated task works in `worktree_path` on `branch` instead.
    repo_path: str | None = None       # set when the task is isolated
    repo_subdir: str = ""              # execution_path relative to repo_path
    worktree_path: str | None = None   # gone once the review is settled
    branch: str | None = None
    base_branch: str | None = None     # None if the repo was on a detached HEAD
    base_commit: str | None = None
    review: Review = Review.NONE
    review_files: int = 0              # changed files awaiting review
    # The project the task's folder belongs to; None for a task with no folder.
    project_id: str | None = None
    # Set when the task builds a plan made in a discussion: the plan is used
    # as it stands, and the planning stage is skipped.
    discussion_id: str | None = None
    prior_plan: str | None = None

    @property
    def is_active(self) -> bool:
        return self.status in ACTIVE_STATUSES

    @property
    def isolated(self) -> bool:
        return self.repo_path is not None

    def to_dict(self) -> dict:
        d = asdict(self)
        d["status"] = self.status.value
        d["review"] = self.review.value
        d["isolated"] = self.isolated
        d.pop("prior_plan")            # can be long, and clients read it from the discussion
        return d


class TaskNotFoundError(KeyError):
    """No task with that id."""


class TaskInputError(ValueError):
    """The request names something that cannot be worked on, such as a folder that is not there."""


class TaskConflictError(RuntimeError):
    """The request conflicts with the task's (or another task's) current state."""


class ReviewRefused(TaskConflictError):
    """Accepting a task's changes was refused; the user's repository is untouched.

    `code` is one of worktree.MergeRefused's codes, for clients to translate.
    """

    def __init__(self, code: str, message: str, files: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.files = files or []
