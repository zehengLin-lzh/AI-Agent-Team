"""What the app remembers about a project, beyond the tasks that ran in it.

A project is a folder the user works in: the top of a git repository, or a
plain folder. It owns rules (what the agents must keep to there), documents
written about it, the things its tasks produced, and discussions.
"""
from dataclasses import asdict, dataclass, field
from enum import Enum


class AnalysisStatus(str, Enum):
    NONE = "none"                # never asked for
    QUEUED = "queued"
    RUNNING = "running"
    DONE = "done"
    FAILED = "failed"
    INTERRUPTED = "interrupted"  # the backend stopped while it ran


ANALYSIS_ACTIVE = frozenset({AnalysisStatus.QUEUED, AnalysisStatus.RUNNING})


class RuleOrigin(str, Enum):
    REPO = "repo"                # a rule file in the repository; read where it lies, never stored
    EXTRACTED = "extracted"      # read literally from the project's configuration
    CARMA = "carma"              # inferred while writing the project's documents
    DISCUSSION = "discussion"    # agreed in a discussion
    MEETING = "meeting"          # decided in a meeting, and approved by the user
    USER = "user"                # typed by the user


class RuleStatus(str, Enum):
    ACTIVE = "active"
    PROPOSED = "proposed"        # waits for the user to accept it
    OFF = "off"                  # switched off by the user
    IGNORED = "ignored"          # a suggestion the user dismissed


# The stages a rule can be handed to. An empty list on a rule means all.
RULE_STAGES = ("planner", "executor", "reviewer")
# In the order the rules list shows them.
ORIGIN_ORDER = {origin: index for index, origin in enumerate(RuleOrigin)}


@dataclass
class Analysis:
    status: AnalysisStatus = AnalysisStatus.NONE
    step: int = 0
    total: int = 0
    message: str = ""
    commit: str | None = None
    finished_at: str | None = None
    error: str | None = None

    def to_dict(self) -> dict:
        return {**asdict(self), "status": self.status.value}


@dataclass
class Project:
    id: str
    name: str
    root: str
    is_repo: bool
    created_at: str
    source: str = "local"            # local | git
    git_url: str | None = None
    languages: list[str] = field(default_factory=list)
    files: int = 0
    analysis: Analysis = field(default_factory=Analysis)
    docs_version: int = 0
    # Whether its tests may be run before a review: "" (not asked yet) | "yes" | "no".
    run_tests: str = ""


@dataclass
class Rule:
    id: str
    project_id: str
    origin: RuleOrigin
    status: RuleStatus
    text: str
    created_at: str = ""
    detail: str = ""
    paths: list[str] = field(default_factory=list)
    stages: list[str] = field(default_factory=list)
    evidence: list[str] = field(default_factory=list)
    check: str = ""
    used_by: int = 0
    discussion_id: str | None = None
    # Stable name of an extracted rule, so reading the project again
    # updates the rule it found before rather than adding another.
    key: str | None = None
    # The user reworded a rule that was read from the project's files: reading
    # the files again leaves their wording alone.
    edited: bool = False
    # The read-only row standing for the file the app itself exported. A copy
    # of rules already in the list, so it is neither counted nor handed to agents.
    exported: bool = False

    @property
    def editable(self) -> bool:
        return self.origin is not RuleOrigin.REPO

    def to_dict(self) -> dict:
        d = asdict(self)
        d.pop("key")
        d.pop("edited")
        d["origin"] = self.origin.value
        d["status"] = self.status.value
        d["editable"] = self.editable
        return d


ARTIFACT_KINDS = ("plan", "answer", "document", "query", "meeting")


@dataclass
class ArtifactRecord:
    id: str
    project_id: str
    kind: str
    title: str
    content: str
    created_at: str
    agent: str = ""
    task_id: str | None = None
    discussion_id: str | None = None
    # Worked out when it is read, not stored: a plan that nothing stands built
    # of, and the task that built it when there is one.
    buildable: bool = False
    built_by: str | None = None

    def summary(self) -> dict:
        d = asdict(self)
        d.pop("content")
        return d

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Docs:
    project_id: str
    version: int = 0
    commit: str | None = None
    generated_at: str | None = None
    sections: list[dict] = field(default_factory=list)   # {key, group, title, markdown}
    diagrams: list[dict] = field(default_factory=list)   # {key, title, mermaid}
    warnings: list[str] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)
    brief: str = ""                                      # what a planner is told about the project


@dataclass
class Message:
    id: str
    role: str                    # user | assistant
    content: str
    created_at: str
    agent: str = ""
    kind: str = "reply"          # reply | team
    read: list[str] = field(default_factory=list)
    # {"prompt", "completion"}: the tokens the reply took. None when not known: something the
    # user said, a source that does not report it, or a reply from before this was kept.
    usage: dict | None = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Discussion:
    id: str
    project_id: str | None       # None: a chat that belongs to no project
    title: str
    created_at: str
    updated_at: str
    pending: bool = False
    pending_note: str = ""
    error: str | None = None
    task_id: str | None = None
    plan: dict | None = None             # {title, steps, files, markdown}
    conventions: list[str] = field(default_factory=list)
    messages: list[Message] = field(default_factory=list)

    def summary(self) -> dict:
        return {
            "id": self.id, "project_id": self.project_id, "title": self.title,
            "created_at": self.created_at, "updated_at": self.updated_at,
            "pending": self.pending, "task_id": self.task_id,
        }

    def to_dict(self) -> dict:
        return {
            **self.summary(),
            "messages": [m.to_dict() for m in self.messages],
            "plan": self.plan, "conventions": self.conventions,
            "pending_note": self.pending_note, "error": self.error,
        }


class MeetingStatus(str, Enum):
    READING = "reading"          # its notes are being read
    READY = "ready"              # waits for the user to go through it
    FAILED = "failed"
    APPROVED = "approved"        # kept as an artifact, its lasting decisions as rules


class ItemStatus(str, Enum):
    PROPOSED = "proposed"        # a decision the user has not answered yet
    ACCEPTED = "accepted"
    REJECTED = "rejected"


@dataclass
class MeetingItem:
    id: str
    kind: str                    # decision | action | question
    text: str
    quote: str = ""              # the words in the notes it rests on
    quoted: bool = False         # those words were found in the notes
    who: str = ""
    due: str = ""                # as the notes say it
    standing: bool = False       # a decision that holds from now on: it becomes a rule
    status: ItemStatus = ItemStatus.PROPOSED
    rule_id: str | None = None   # the rule it became

    def to_dict(self) -> dict:
        return {**asdict(self), "status": self.status.value}


@dataclass
class Meeting:
    id: str
    project_id: str
    title: str
    notes: str
    created_at: str
    status: MeetingStatus = MeetingStatus.READING
    error: str | None = None
    summary: str = ""
    items: list[MeetingItem] = field(default_factory=list)
    artifact_id: str | None = None

    def overview(self) -> dict:
        return {
            "id": self.id, "project_id": self.project_id, "title": self.title,
            "created_at": self.created_at, "status": self.status.value,
        }

    def to_dict(self) -> dict:
        return {
            **self.overview(), "notes": self.notes, "error": self.error, "summary": self.summary,
            "items": [i.to_dict() for i in self.items], "artifact_id": self.artifact_id,
        }


class ProjectNotFoundError(KeyError):
    """No project, rule, artifact, discussion or meeting with that id."""


class _Worded:
    """An error whose sentence can be said in the user's language.

    Made from the English sentence and what goes in its {places}; str() is
    the English, worded() the sentence in the language of the request.
    """

    def __init__(self, message: str = "", **params):
        self.template, self.params = message, params
        super().__init__(message.format(**params) if params else message)

    def worded(self, language: str | None = None) -> str:
        from agent_team.projects.messages import say
        return say(self.template, language, **self.params)


class ProjectInputError(_Worded, ValueError):
    """The request names something that cannot be used, such as a folder that is not there."""


class ProjectConflictError(_Worded, RuntimeError):
    """The request conflicts with what the project is doing right now."""


class UnsavedChangesError(ProjectConflictError):
    """Removing the project would lose changes of these tasks that nobody has merged."""

    def __init__(self, titles: list[str]):
        super().__init__("Some changes could not be saved to the project's repository. "
                         "Removing the project deletes them.")
        self.titles = titles
