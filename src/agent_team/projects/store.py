"""SQLite persistence for projects: rules, documents, artifacts, discussions.

Its own file (data/projects.db) beside tasks.db, for the same reason
tasks.db is apart from memory.db: none of them waits on another's writes.
"""
import json
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path

from agent_team.config import PROJECTS_DB_PATH
from agent_team.projects.types import (
    ANALYSIS_ACTIVE, ORIGIN_ORDER, Analysis, AnalysisStatus, ArtifactRecord, Discussion, Docs,
    ItemStatus, Meeting, MeetingItem, MeetingStatus, Message, Project, Rule, RuleOrigin, RuleStatus,
)

_SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    root TEXT NOT NULL UNIQUE,
    is_repo INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'local',
    git_url TEXT,
    languages TEXT NOT NULL DEFAULT '[]',
    files INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    analysis_status TEXT NOT NULL DEFAULT 'none',
    analysis_step INTEGER NOT NULL DEFAULT 0,
    analysis_total INTEGER NOT NULL DEFAULT 0,
    analysis_message TEXT NOT NULL DEFAULT '',
    analysis_commit TEXT,
    analysis_finished_at TEXT,
    analysis_error TEXT,
    docs_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS rules (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    status TEXT NOT NULL,
    key TEXT,
    text TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    paths TEXT NOT NULL DEFAULT '[]',
    stages TEXT NOT NULL DEFAULT '[]',
    evidence TEXT NOT NULL DEFAULT '[]',
    check_note TEXT NOT NULL DEFAULT '',
    used_by INTEGER NOT NULL DEFAULT 0,
    discussion_id TEXT,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS rules_key ON rules (project_id, key) WHERE key IS NOT NULL;
CREATE TABLE IF NOT EXISTS docs (
    project_id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    commit_sha TEXT,
    generated_at TEXT,
    sections TEXT NOT NULL DEFAULT '[]',
    diagrams TEXT NOT NULL DEFAULT '[]',
    warnings TEXT NOT NULL DEFAULT '[]',
    sources TEXT NOT NULL DEFAULT '[]',
    brief TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    task_id TEXT,
    discussion_id TEXT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    agent TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS artifacts_project ON artifacts (project_id, created_at);
CREATE TABLE IF NOT EXISTS discussions (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    pending INTEGER NOT NULL DEFAULT 0,
    pending_note TEXT NOT NULL DEFAULT '',
    error TEXT,
    task_id TEXT,
    plan TEXT,
    conventions TEXT NOT NULL DEFAULT '[]'
);
CREATE TABLE IF NOT EXISTS discussion_messages (
    id TEXT PRIMARY KEY,
    discussion_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    agent TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'reply',
    content TEXT NOT NULL,
    read_files TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS discussion_messages_of ON discussion_messages (discussion_id, seq);
CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    title TEXT NOT NULL,
    notes TEXT NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    summary TEXT NOT NULL DEFAULT '',
    items TEXT NOT NULL DEFAULT '[]',
    artifact_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meetings_project ON meetings (project_id, created_at);
"""

_PROJECT_FIELDS = {"name", "is_repo", "source", "git_url", "languages", "files", "docs_version",
                   "run_tests"}
_ANALYSIS_FIELDS = {"status", "step", "total", "message", "commit", "finished_at", "error"}
_RULE_FIELDS = {"status", "text", "detail", "paths", "stages", "evidence", "check", "discussion_id",
                "edited"}
# Columns added after the first release: (table, column, declaration).
_ADDED_COLUMNS = (
    ("rules", "edited", "INTEGER NOT NULL DEFAULT 0"),
    ("projects", "run_tests", "TEXT NOT NULL DEFAULT ''"),
    ("discussion_messages", "usage", "TEXT"),
)
_MEETING_FIELDS = {"title", "status", "error", "summary", "items", "artifact_id"}
_DISCUSSION_FIELDS = {"title", "pending", "pending_note", "error", "task_id", "plan", "conventions"}


def now() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


def new_id() -> str:
    return uuid.uuid4().hex


class ProjectStore:
    def __init__(self, db_path: Path | str | None = None):
        self.db_path = Path(db_path) if db_path else PROJECTS_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        # Only the event loop's thread uses it (the service reads git and
        # files in worker threads, never this); relaxed only so tests and
        # shutdown hooks can close the connection.
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.executescript(_SCHEMA)
        for table, column, declaration in _ADDED_COLUMNS:
            if column not in {row["name"] for row in self.conn.execute(f"PRAGMA table_info({table})")}:
                self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    # ── projects ────────────────────────────────────────────────────────

    @staticmethod
    def _project(row: sqlite3.Row) -> Project:
        return Project(
            id=row["id"], name=row["name"], root=row["root"], is_repo=bool(row["is_repo"]),
            created_at=row["created_at"], source=row["source"], git_url=row["git_url"],
            languages=json.loads(row["languages"]), files=row["files"],
            docs_version=row["docs_version"], run_tests=row["run_tests"],
            analysis=Analysis(
                status=AnalysisStatus(row["analysis_status"]), step=row["analysis_step"],
                total=row["analysis_total"], message=row["analysis_message"],
                commit=row["analysis_commit"], finished_at=row["analysis_finished_at"],
                error=row["analysis_error"],
            ),
        )

    def add_project(self, project: Project) -> None:
        self.conn.execute(
            "INSERT INTO projects (id, name, root, is_repo, source, git_url, languages, files, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?)",
            (project.id, project.name, project.root, int(project.is_repo), project.source,
             project.git_url, json.dumps(project.languages), project.files, project.created_at),
        )
        self.conn.commit()

    def get_project(self, project_id: str) -> Project | None:
        row = self.conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        return self._project(row) if row else None

    def project_at(self, root: str) -> Project | None:
        row = self.conn.execute("SELECT * FROM projects WHERE root = ?", (root,)).fetchone()
        return self._project(row) if row else None

    def list_projects(self) -> list[Project]:
        rows = self.conn.execute("SELECT * FROM projects ORDER BY created_at DESC, rowid DESC")
        return [self._project(r) for r in rows]

    def update_project(self, project_id: str, **fields) -> None:
        unknown = set(fields) - _PROJECT_FIELDS
        if unknown:
            raise ValueError(f"Cannot update project fields: {sorted(unknown)}")
        if "languages" in fields:
            fields["languages"] = json.dumps(fields["languages"])
        if "is_repo" in fields:
            fields["is_repo"] = int(fields["is_repo"])
        self._update("projects", project_id, fields)

    def set_analysis(self, project_id: str, **fields) -> None:
        unknown = set(fields) - _ANALYSIS_FIELDS
        if unknown:
            raise ValueError(f"Cannot update analysis fields: {sorted(unknown)}")
        if "status" in fields:
            fields["status"] = AnalysisStatus(fields["status"]).value
        self._update("projects", project_id, {f"analysis_{name}": value for name, value in fields.items()})

    def interrupt_analyses(self) -> int:
        """Analyses a previous process left running are over; say so. Returns how many."""
        marks = ",".join("?" for _ in ANALYSIS_ACTIVE)
        done = self.conn.execute(
            f"UPDATE projects SET analysis_status = ?, analysis_message = '' WHERE analysis_status IN ({marks})",
            (AnalysisStatus.INTERRUPTED.value, *(s.value for s in ANALYSIS_ACTIVE)),
        )
        self.conn.commit()
        return done.rowcount

    def delete_project(self, project_id: str) -> None:
        self.conn.execute(
            "DELETE FROM discussion_messages WHERE discussion_id IN "
            "(SELECT id FROM discussions WHERE project_id = ?)", (project_id,),
        )
        for table, column in (
            ("discussions", "project_id"), ("artifacts", "project_id"), ("docs", "project_id"),
            ("rules", "project_id"), ("meetings", "project_id"), ("projects", "id"),
        ):
            self.conn.execute(f"DELETE FROM {table} WHERE {column} = ?", (project_id,))
        self.conn.commit()

    def forget_tasks(self, task_ids: list[str]) -> None:
        """Chats that belong to no project stay, but no longer point at tasks that are gone."""
        with self.conn:
            self.conn.executemany("UPDATE discussions SET task_id = NULL WHERE task_id = ?", [(i,) for i in task_ids])

    def counts(self, project_id: str) -> dict:
        def count(sql: str) -> int:
            return self.conn.execute(sql, (project_id,)).fetchone()[0]
        return {
            "rules_active": count("SELECT COUNT(*) FROM rules WHERE project_id = ? AND status = 'active'"),
            "rules_proposed": count("SELECT COUNT(*) FROM rules WHERE project_id = ? AND status = 'proposed'"),
            "rules_extracted": count("SELECT COUNT(*) FROM rules WHERE project_id = ? AND status = 'active'"
                                     " AND origin = 'extracted'"),
            "artifacts": count("SELECT COUNT(*) FROM artifacts WHERE project_id = ?"),
            "discussions": count("SELECT COUNT(*) FROM discussions WHERE project_id = ?"),
            "meetings": count("SELECT COUNT(*) FROM meetings WHERE project_id = ?"),
            "meetings_ready": count("SELECT COUNT(*) FROM meetings WHERE project_id = ? AND status = 'ready'"),
        }

    def _update(self, table: str, row_id: str, fields: dict) -> None:
        if not fields:
            return
        assignments = ", ".join(f"{name} = ?" for name in fields)
        key = "project_id" if table == "docs" else "id"
        self.conn.execute(f"UPDATE {table} SET {assignments} WHERE {key} = ?", (*fields.values(), row_id))
        self.conn.commit()

    # ── rules ───────────────────────────────────────────────────────────

    @staticmethod
    def _rule(row: sqlite3.Row) -> Rule:
        return Rule(
            id=row["id"], project_id=row["project_id"], origin=RuleOrigin(row["origin"]),
            status=RuleStatus(row["status"]), text=row["text"], created_at=row["created_at"],
            detail=row["detail"], paths=json.loads(row["paths"]), stages=json.loads(row["stages"]),
            evidence=json.loads(row["evidence"]), check=row["check_note"], used_by=row["used_by"],
            discussion_id=row["discussion_id"], key=row["key"], edited=bool(row["edited"]),
        )

    def add_rule(self, rule: Rule) -> Rule:
        rule.id = rule.id or new_id()
        rule.created_at = rule.created_at or now()
        self.conn.execute(
            "INSERT INTO rules (id, project_id, origin, status, key, text, detail, paths, stages,"
            " evidence, check_note, used_by, discussion_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (rule.id, rule.project_id, rule.origin.value, rule.status.value, rule.key, rule.text,
             rule.detail, json.dumps(rule.paths), json.dumps(rule.stages), json.dumps(rule.evidence),
             rule.check, rule.used_by, rule.discussion_id, rule.created_at),
        )
        self.conn.commit()
        return rule

    def get_rule(self, rule_id: str) -> Rule | None:
        row = self.conn.execute("SELECT * FROM rules WHERE id = ?", (rule_id,)).fetchone()
        return self._rule(row) if row else None

    def rule_with_key(self, project_id: str, key: str) -> Rule | None:
        row = self.conn.execute(
            "SELECT * FROM rules WHERE project_id = ? AND key = ?", (project_id, key),
        ).fetchone()
        return self._rule(row) if row else None

    def list_rules(self, project_id: str) -> list[Rule]:
        rows = self.conn.execute(
            "SELECT * FROM rules WHERE project_id = ? ORDER BY created_at, rowid", (project_id,),
        )
        rules = [self._rule(r) for r in rows]
        rules.sort(key=lambda rule: ORIGIN_ORDER[rule.origin])    # stable: oldest first within
        return rules

    def update_rule(self, rule_id: str, **fields) -> None:
        unknown = set(fields) - _RULE_FIELDS
        if unknown:
            raise ValueError(f"Cannot update rule fields: {sorted(unknown)}")
        if "status" in fields:
            fields["status"] = RuleStatus(fields["status"]).value
        for name in ("paths", "stages", "evidence"):
            if name in fields:
                fields[name] = json.dumps(fields[name])
        if "check" in fields:
            fields["check_note"] = fields.pop("check")
        if "edited" in fields:
            fields["edited"] = int(bool(fields["edited"]))
        self._update("rules", rule_id, fields)

    def delete_rule(self, rule_id: str) -> None:
        self.conn.execute("DELETE FROM rules WHERE id = ?", (rule_id,))
        self.conn.commit()

    def count_rules_used(self, rule_ids: list[str]) -> None:
        self.conn.executemany(
            "UPDATE rules SET used_by = used_by + 1 WHERE id = ?", [(rule_id,) for rule_id in rule_ids],
        )
        self.conn.commit()

    # ── documents ───────────────────────────────────────────────────────

    def get_docs(self, project_id: str) -> Docs:
        row = self.conn.execute("SELECT * FROM docs WHERE project_id = ?", (project_id,)).fetchone()
        if row is None:
            return Docs(project_id=project_id)
        return Docs(
            project_id=project_id, version=row["version"], commit=row["commit_sha"],
            generated_at=row["generated_at"], sections=json.loads(row["sections"]),
            diagrams=json.loads(row["diagrams"]), warnings=json.loads(row["warnings"]),
            sources=json.loads(row["sources"]), brief=row["brief"],
        )

    def save_docs(self, docs: Docs) -> None:
        self.conn.execute(
            "INSERT INTO docs (project_id, version, commit_sha, generated_at, sections, diagrams,"
            " warnings, sources, brief) VALUES (?,?,?,?,?,?,?,?,?)"
            " ON CONFLICT(project_id) DO UPDATE SET version = excluded.version,"
            " commit_sha = excluded.commit_sha, generated_at = excluded.generated_at,"
            " sections = excluded.sections, diagrams = excluded.diagrams, warnings = excluded.warnings,"
            " sources = excluded.sources, brief = excluded.brief",
            (docs.project_id, docs.version, docs.commit, docs.generated_at, json.dumps(docs.sections),
             json.dumps(docs.diagrams), json.dumps(docs.warnings), json.dumps(docs.sources), docs.brief),
        )
        self.conn.execute(
            "UPDATE projects SET docs_version = ? WHERE id = ?", (docs.version, docs.project_id),
        )
        self.conn.commit()

    # ── artifacts ───────────────────────────────────────────────────────

    @staticmethod
    def _artifact(row: sqlite3.Row) -> ArtifactRecord:
        return ArtifactRecord(
            id=row["id"], project_id=row["project_id"], kind=row["kind"], title=row["title"],
            content=row["content"], created_at=row["created_at"], agent=row["agent"],
            task_id=row["task_id"], discussion_id=row["discussion_id"],
        )

    def add_artifact(self, artifact: ArtifactRecord) -> ArtifactRecord:
        artifact.id = artifact.id or new_id()
        artifact.created_at = artifact.created_at or now()
        self.conn.execute(
            "INSERT INTO artifacts (id, project_id, task_id, discussion_id, kind, title, agent, content,"
            " created_at) VALUES (?,?,?,?,?,?,?,?,?)",
            (artifact.id, artifact.project_id, artifact.task_id, artifact.discussion_id, artifact.kind,
             artifact.title, artifact.agent, artifact.content, artifact.created_at),
        )
        self.conn.commit()
        return artifact

    def get_artifact(self, artifact_id: str) -> ArtifactRecord | None:
        row = self.conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
        return self._artifact(row) if row else None

    def plan_of_discussion(self, project_id: str, discussion_id: str, content: str) -> ArtifactRecord | None:
        """The plan artifact already kept for this discussion with exactly this text, if any."""
        row = self.conn.execute(
            "SELECT * FROM artifacts WHERE project_id = ? AND discussion_id = ? AND kind = 'plan'"
            " AND content = ? ORDER BY rowid DESC LIMIT 1", (project_id, discussion_id, content),
        ).fetchone()
        return self._artifact(row) if row else None

    def set_artifact_task(self, artifact_id: str, task_id: str) -> None:
        self.conn.execute("UPDATE artifacts SET task_id = ? WHERE id = ?", (task_id, artifact_id))
        self.conn.commit()

    def list_artifacts(self, project_id: str) -> list[ArtifactRecord]:
        rows = self.conn.execute(
            "SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at DESC, rowid DESC",
            (project_id,),
        )
        return [self._artifact(r) for r in rows]

    # ── meetings ────────────────────────────────────────────────────────

    @staticmethod
    def _meeting(row: sqlite3.Row) -> Meeting:
        return Meeting(
            id=row["id"], project_id=row["project_id"], title=row["title"], notes=row["notes"],
            created_at=row["created_at"], status=MeetingStatus(row["status"]), error=row["error"],
            summary=row["summary"], artifact_id=row["artifact_id"],
            items=[MeetingItem(**{**item, "status": ItemStatus(item["status"])})
                   for item in json.loads(row["items"])],
        )

    def add_meeting(self, project_id: str, title: str, notes: str) -> Meeting:
        meeting = Meeting(id=new_id(), project_id=project_id, title=title, notes=notes, created_at=now())
        self.conn.execute(
            "INSERT INTO meetings (id, project_id, title, notes, status, created_at) VALUES (?,?,?,?,?,?)",
            (meeting.id, project_id, title, notes, meeting.status.value, meeting.created_at),
        )
        self.conn.commit()
        return meeting

    def get_meeting(self, meeting_id: str) -> Meeting | None:
        row = self.conn.execute("SELECT * FROM meetings WHERE id = ?", (meeting_id,)).fetchone()
        return self._meeting(row) if row else None

    def list_meetings(self, project_id: str) -> list[Meeting]:
        rows = self.conn.execute(
            "SELECT * FROM meetings WHERE project_id = ? ORDER BY created_at DESC, rowid DESC", (project_id,),
        )
        return [self._meeting(r) for r in rows]

    def update_meeting(self, meeting_id: str, **fields) -> None:
        unknown = set(fields) - _MEETING_FIELDS
        if unknown:
            raise ValueError(f"Cannot update meeting fields: {sorted(unknown)}")
        if "status" in fields:
            fields["status"] = MeetingStatus(fields["status"]).value
        if "items" in fields:
            fields["items"] = json.dumps([item.to_dict() for item in fields["items"]])
        self._update("meetings", meeting_id, fields)

    def delete_meeting(self, meeting_id: str) -> None:
        self.conn.execute("DELETE FROM meetings WHERE id = ?", (meeting_id,))
        self.conn.commit()

    def end_unread_meetings(self) -> None:
        """Notes a previous process was still reading will not be read by it; say so."""
        self.conn.execute(
            "UPDATE meetings SET status = 'failed', error = 'The app was closed before the notes were read.'"
            " WHERE status = 'reading'",
        )
        self.conn.commit()

    # ── discussions ─────────────────────────────────────────────────────

    def _discussion(self, row: sqlite3.Row, with_messages: bool) -> Discussion:
        discussion = Discussion(
            # "" is how a chat that belongs to no project is stored.
            id=row["id"], project_id=row["project_id"] or None, title=row["title"],
            created_at=row["created_at"], updated_at=row["updated_at"], pending=bool(row["pending"]),
            pending_note=row["pending_note"], error=row["error"], task_id=row["task_id"],
            plan=json.loads(row["plan"]) if row["plan"] else None,
            conventions=json.loads(row["conventions"]),
        )
        if with_messages:
            rows = self.conn.execute(
                "SELECT * FROM discussion_messages WHERE discussion_id = ? ORDER BY seq", (row["id"],),
            )
            discussion.messages = [
                Message(id=m["id"], role=m["role"], content=m["content"], created_at=m["created_at"],
                        agent=m["agent"], kind=m["kind"], read=json.loads(m["read_files"]),
                        usage=json.loads(m["usage"]) if m["usage"] else None)
                for m in rows
            ]
        return discussion

    def add_discussion(self, project_id: str | None, title: str) -> Discussion:
        """A discussion in a project, or with no project a chat that belongs to none."""
        stamp = now()
        discussion = Discussion(id=new_id(), project_id=project_id, title=title,
                                created_at=stamp, updated_at=stamp)
        self.conn.execute(
            "INSERT INTO discussions (id, project_id, title, created_at, updated_at) VALUES (?,?,?,?,?)",
            (discussion.id, project_id or "", title, stamp, stamp),
        )
        self.conn.commit()
        return discussion

    def get_discussion(self, discussion_id: str) -> Discussion | None:
        row = self.conn.execute("SELECT * FROM discussions WHERE id = ?", (discussion_id,)).fetchone()
        return self._discussion(row, with_messages=True) if row else None

    def list_discussions(self, project_id: str | None = None) -> list[Discussion]:
        if project_id is None:
            rows = self.conn.execute("SELECT * FROM discussions ORDER BY updated_at DESC, rowid DESC")
        else:
            rows = self.conn.execute(
                "SELECT * FROM discussions WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC",
                (project_id,),
            )
        return [self._discussion(r, with_messages=False) for r in rows]

    def update_discussion(self, discussion_id: str, **fields) -> None:
        unknown = set(fields) - _DISCUSSION_FIELDS
        if unknown:
            raise ValueError(f"Cannot update discussion fields: {sorted(unknown)}")
        if "pending" in fields:
            fields["pending"] = int(fields["pending"])
        if "plan" in fields:
            fields["plan"] = json.dumps(fields["plan"]) if fields["plan"] else None
        if "conventions" in fields:
            fields["conventions"] = json.dumps(fields["conventions"])
        fields["updated_at"] = now()
        self._update("discussions", discussion_id, fields)

    def add_message(self, discussion_id: str, role: str, content: str, *, agent: str = "",
                    kind: str = "reply", read: list[str] | None = None,
                    usage: dict | None = None) -> Message:
        seq = self.conn.execute(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM discussion_messages WHERE discussion_id = ?",
            (discussion_id,),
        ).fetchone()[0]
        message = Message(id=new_id(), role=role, content=content, created_at=now(),
                          agent=agent, kind=kind, read=read or [], usage=usage)
        self.conn.execute(
            "INSERT INTO discussion_messages (id, discussion_id, seq, role, agent, kind, content,"
            " read_files, usage, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (message.id, discussion_id, seq, role, agent, kind, content,
             json.dumps(message.read), json.dumps(usage) if usage else None, message.created_at),
        )
        self.conn.execute(
            "UPDATE discussions SET updated_at = ? WHERE id = ?", (message.created_at, discussion_id),
        )
        self.conn.commit()
        return message

    def end_pending_discussions(self) -> int:
        """Replies a previous process was still writing will never arrive; say so."""
        done = self.conn.execute(
            "UPDATE discussions SET pending = 0, pending_note = '',"
            " error = 'The app was closed before the reply was written.' WHERE pending = 1",
        )
        self.conn.commit()
        return done.rowcount

    def delete_discussion(self, discussion_id: str) -> None:
        self.conn.execute("DELETE FROM discussion_messages WHERE discussion_id = ?", (discussion_id,))
        self.conn.execute("DELETE FROM discussions WHERE id = ?", (discussion_id,))
        self.conn.commit()
