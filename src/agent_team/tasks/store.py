"""SQLite persistence for tasks and their event logs.

Kept in its own file (data/tasks.db) rather than memory.db so the event log
never contends with the memory/search tables or the sqlite MCP server.
"""
import json
import sqlite3
from datetime import datetime
from pathlib import Path

from agent_team.config import TASKS_DB_PATH
from agent_team.tasks.types import ACTIVE_STATUSES, Review, Task, TaskStatus

_TASK_COLUMNS = (
    "id, title, prompt, mode, execution_path, plan_only, status, "
    "pending_question, error, created_at, updated_at, finished_at, "
    "repo_path, repo_subdir, worktree_path, branch, base_branch, base_commit, "
    "review, review_files, project_id, discussion_id, prior_plan"
)
_UPDATABLE = {
    "title", "status", "pending_question", "error", "finished_at",
    "worktree_path", "branch", "base_branch", "base_commit", "review", "review_files",
    "project_id",
}
# Columns added after the first release; older databases gain them on open.
_ADDED_COLUMNS = {
    "repo_path": "TEXT",
    "repo_subdir": "TEXT NOT NULL DEFAULT ''",
    "worktree_path": "TEXT",
    "branch": "TEXT",
    "base_branch": "TEXT",
    "base_commit": "TEXT",
    "review": "TEXT NOT NULL DEFAULT 'none'",
    "review_files": "INTEGER NOT NULL DEFAULT 0",
    "project_id": "TEXT",
    "discussion_id": "TEXT",
    "prior_plan": "TEXT",
}


def _now() -> str:
    return datetime.now().isoformat(timespec="milliseconds")


class TaskStore:
    def __init__(self, db_path: Path | str | None = None):
        self.db_path = Path(db_path) if db_path else TASKS_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        # All access happens on the event-loop thread; check_same_thread is
        # relaxed only so tests and shutdown hooks can close the connection.
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.executescript("""
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                mode TEXT NOT NULL,
                execution_path TEXT,
                plan_only INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                pending_question TEXT,
                error TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                finished_at TEXT
            );
            CREATE TABLE IF NOT EXISTS task_events (
                task_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                type TEXT NOT NULL,
                data_json TEXT NOT NULL,
                ts TEXT NOT NULL,
                PRIMARY KEY (task_id, seq)
            );
        """)
        existing = {row["name"] for row in self.conn.execute("PRAGMA table_info(tasks)")}
        for name, definition in _ADDED_COLUMNS.items():
            if name not in existing:
                self.conn.execute(f"ALTER TABLE tasks ADD COLUMN {name} {definition}")
        self.conn.commit()

    # ── tasks ───────────────────────────────────────────────────────────

    @staticmethod
    def _row_to_task(row: sqlite3.Row) -> Task:
        pending = row["pending_question"]
        return Task(
            id=row["id"],
            title=row["title"],
            prompt=row["prompt"],
            mode=row["mode"],
            execution_path=row["execution_path"],
            plan_only=bool(row["plan_only"]),
            status=TaskStatus(row["status"]),
            pending_question=json.loads(pending) if pending else None,
            error=row["error"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            finished_at=row["finished_at"],
            repo_path=row["repo_path"],
            repo_subdir=row["repo_subdir"] or "",
            worktree_path=row["worktree_path"],
            branch=row["branch"],
            base_branch=row["base_branch"],
            base_commit=row["base_commit"],
            review=Review(row["review"] or "none"),
            review_files=row["review_files"] or 0,
            project_id=row["project_id"],
            discussion_id=row["discussion_id"],
            prior_plan=row["prior_plan"],
        )

    def create_task(self, task: Task) -> None:
        self.conn.execute(
            f"INSERT INTO tasks ({_TASK_COLUMNS}) VALUES ({','.join('?' * 23)})",
            (
                task.id, task.title, task.prompt, task.mode, task.execution_path,
                int(task.plan_only), task.status.value,
                json.dumps(task.pending_question) if task.pending_question else None,
                task.error, task.created_at, task.updated_at, task.finished_at,
                task.repo_path, task.repo_subdir, task.worktree_path, task.branch,
                task.base_branch, task.base_commit, task.review.value, task.review_files,
                task.project_id, task.discussion_id, task.prior_plan,
            ),
        )
        self.conn.commit()

    def get_task(self, task_id: str) -> Task | None:
        row = self.conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM tasks WHERE id = ?", (task_id,)
        ).fetchone()
        return self._row_to_task(row) if row else None

    def list_tasks(self, limit: int = 200) -> list[Task]:
        rows = self.conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM tasks ORDER BY created_at DESC, rowid DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [self._row_to_task(r) for r in rows]

    def list_active_tasks(self) -> list[Task]:
        marks = ",".join("?" for _ in ACTIVE_STATUSES)
        rows = self.conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM tasks WHERE status IN ({marks})",
            tuple(s.value for s in ACTIVE_STATUSES),
        ).fetchall()
        return [self._row_to_task(r) for r in rows]

    def tasks_of_project(self, project_id: str) -> list[Task]:
        rows = self.conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM tasks WHERE project_id = ?", (project_id,)
        ).fetchall()
        return [self._row_to_task(r) for r in rows]

    def delete_tasks(self, task_ids: list[str]) -> None:
        """Forget these tasks and everything recorded of their runs."""
        with self.conn:
            for table, column in (("task_events", "task_id"), ("tasks", "id")):
                self.conn.executemany(f"DELETE FROM {table} WHERE {column} = ?", [(i,) for i in task_ids])

    def tasks_without_project(self) -> list[Task]:
        """Tasks that have a folder but no project yet (from before projects existed)."""
        rows = self.conn.execute(
            f"SELECT {_TASK_COLUMNS} FROM tasks WHERE project_id IS NULL"
            " AND (execution_path IS NOT NULL OR repo_path IS NOT NULL)"
        ).fetchall()
        return [self._row_to_task(r) for r in rows]

    def update_task(self, task_id: str, **fields) -> None:
        unknown = set(fields) - _UPDATABLE
        if unknown:
            raise ValueError(f"Cannot update task fields: {sorted(unknown)}")
        if "status" in fields:
            fields["status"] = TaskStatus(fields["status"]).value
        if "review" in fields:
            fields["review"] = Review(fields["review"]).value
        if "pending_question" in fields and fields["pending_question"] is not None:
            fields["pending_question"] = json.dumps(fields["pending_question"])
        fields["updated_at"] = _now()
        assignments = ", ".join(f"{name} = ?" for name in fields)
        self.conn.execute(
            f"UPDATE tasks SET {assignments} WHERE id = ?",
            (*fields.values(), task_id),
        )
        self.conn.commit()

    # ── events ──────────────────────────────────────────────────────────

    def append_event(self, task_id: str, seq: int, event_type: str,
                     data: dict, ts: str) -> None:
        self.conn.execute(
            "INSERT INTO task_events (task_id, seq, type, data_json, ts) VALUES (?,?,?,?,?)",
            (task_id, seq, event_type, json.dumps(data, default=str), ts),
        )
        self.conn.commit()

    def list_events(self, task_id: str, after_seq: int = 0) -> list[dict]:
        rows = self.conn.execute(
            "SELECT seq, type, data_json, ts FROM task_events "
            "WHERE task_id = ? AND seq > ? ORDER BY seq",
            (task_id, after_seq),
        ).fetchall()
        return [
            {"seq": r["seq"], "type": r["type"], "ts": r["ts"],
             "data": json.loads(r["data_json"])}
            for r in rows
        ]

    def last_event(self, task_id: str, event_type: str) -> dict | None:
        """What the latest event of this type said, or None when there was none."""
        row = self.conn.execute(
            "SELECT data_json FROM task_events WHERE task_id = ? AND type = ? ORDER BY seq DESC LIMIT 1",
            (task_id, event_type),
        ).fetchone()
        return json.loads(row["data_json"]) if row else None

    def max_seq(self, task_id: str) -> int:
        row = self.conn.execute(
            "SELECT COALESCE(MAX(seq), 0) AS m FROM task_events WHERE task_id = ?",
            (task_id,),
        ).fetchone()
        return row["m"]

    def close(self) -> None:
        self.conn.close()
