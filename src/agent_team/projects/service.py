"""ProjectService — everything the app does with a project, in one place.

It finds or makes the project for a folder, keeps its rules, starts and
follows the analysis that writes its documents, records what its tasks
produced, and runs its discussions. The task manager, the routes and the
agent pipeline all come here instead of touching the store themselves.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import shutil
import subprocess
from collections.abc import Awaitable, Callable
from pathlib import Path

from agent_team.agents import roster
from agent_team.agents.questions import for_readers
from agent_team.files.snapshot import build_project_snapshot
from agent_team.llm.base import TokenStats, count_usage
from agent_team.projects import discussions as talk
from agent_team.projects.analysis import TOTAL_STEPS, WORDS, AnalysisResult, analyse_commit
from agent_team.projects.context import LOCAL_PROVIDERS, ProjectContext
from agent_team.projects.meetings import Meetings
from agent_team.projects.messages import say
from agent_team.projects.rules import extract_rules, list_files, overview, read_rule_files
from agent_team.projects.store import ProjectStore, new_id, now
from agent_team.projects.types import (
    ANALYSIS_ACTIVE, AnalysisStatus, ArtifactRecord, Discussion, Docs, Project,
    ProjectConflictError, ProjectInputError, ProjectNotFoundError, Rule, RuleOrigin, RuleStatus,
    UnsavedChangesError,
)
from agent_team.tasks import worktree as wt
from agent_team.tasks.types import Review, TaskStatus

# (system prompt, messages, temperature) -> the model's text
Llm = Callable[[str, list[dict], float], Awaitable[str]]
# (request, project folder or None, on_status) -> what the team concluded
TeamRound = Callable[[str, str | None, Callable[[str], None]], Awaitable[str]]

CLONE_TIMEOUT_S = 900
EXPORT_FILE = ".claude/rules/agent-team.md"
EXPORTED_RULE = "repo:" + EXPORT_FILE
# What `git clone` may be given: a web, ssh or git address, or a folder on this machine.
# How long what was read from a project's files is trusted before reading them again.
REFRESH_EVERY_S = 2.0
# Suggestions: the only rules that can wait to be accepted.
_SUGGESTED = (RuleOrigin.CARMA, RuleOrigin.DISCUSSION)
# "https://name:secret@host/…": what stands between the scheme and the host of an http(s) address.
_USERINFO = re.compile(r"(\bhttps?://)[^/@\s]+@")
_GIT_URL = re.compile(r"^(?:https?://|ssh://|git://|file://|[\w.-]+@[\w.-]+:)\S+$")
_READ_SHOWN = 6            # files named on a reply as "read"
# How a request for no more than a plan begins: "只出计划，先不要写任何文件：…",
# "Plan only, write no files: …". What follows the colon is the work itself.
_PLAN_ONLY_ASK = re.compile(
    r"^\s*(?:请|先)?(?:只|先)(?:出|要|做|写|给)(?:我)?(?:一?[份个])?(?:计划|方案)[^：:\n]{0,30}[：:]\s*"
    r"|^\s*(?:plan only|(?:write |make |give me )?only (?:write |make )?(?:a |the )?plan)\b[^:\n]{0,50}:\s*",
    re.I,
)


def _usage(used: TokenStats) -> dict | None:
    """What a reply took, for keeping with it; None when the source did not say."""
    if not used.prompt_tokens and not used.completion_tokens:
        return None
    return {"prompt": used.prompt_tokens, "completion": used.completion_tokens}


async def _default_llm(system: str, messages: list[dict], temperature: float) -> str:
    from agent_team.llm import call_llm
    return await call_llm(system_prompt=system, messages=messages, temperature=temperature)


def _local_model() -> bool:
    try:
        from agent_team.llm.registry import get_active_provider_name
        return get_active_provider_name() in LOCAL_PROVIDERS
    except Exception:
        return False


def _normalize(path: str) -> str:
    return str(Path(path).expanduser().resolve())


class TestConsent:
    """Whether one project's tests may be run, read when it matters and kept once answered.

    The tests run code an agent has just written, so nothing is run until the
    user has said yes for that project. Two tasks may be at work in it at once:
    the answer given to one holds for the other.
    """
    __test__ = False        # not a test class, whatever its name says to pytest

    def __init__(self, store: ProjectStore, project_id: str, original: Path):
        self._store = store
        self._project_id = project_id
        self.original = original        # the user's own copy of the folder the task works in

    def get(self) -> str:
        """"" (not asked yet), "yes" or "no". A project taken off the list meanwhile is a no."""
        project = self._store.get_project(self._project_id)
        return project.run_tests if project else "no"

    def set(self, answer: str) -> None:
        if self._store.get_project(self._project_id) is not None:
            self._store.update_project(self._project_id, run_tests="yes" if answer == "yes" else "no")


class ProjectService:
    def __init__(self, store: ProjectStore, tasks=None, *, llm: Llm | None = None,
                 team_round: TeamRound | None = None):
        self.store = store
        self.tasks = tasks                      # the TaskManager; None in tests that need no tasks
        self._llm = llm or _default_llm
        self._team_round = team_round
        self._jobs: dict[str, asyncio.Task] = {}        # project id -> its analysis
        self._replies: dict[str, asyncio.Task] = {}     # discussion id -> the reply being written
        # One analysis at a time: each is a dozen model calls.
        self._analysis_turn = asyncio.Lock()
        self._read_at: dict[str, float] = {}            # project id -> when its files were last read
        self.meetings = Meetings(self)

    async def ask_model(self, system: str, messages: list[dict], temperature: float) -> str:
        return await self._llm(system, messages, temperature)

    # ── projects ────────────────────────────────────────────────────────

    def get(self, project_id: str) -> Project:
        project = self.store.get_project(project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        return project

    def ensure(self, path: str | None) -> Project | None:
        """The project a folder belongs to, made on first sight. None for no folder.

        A folder inside a git repository belongs to the repository's top
        folder, so tasks started anywhere in one repository share a project.
        """
        if not path:
            return None
        folder = _normalize(path)
        info = wt.inspect(folder)
        root = info.root or folder
        existing = self.store.project_at(root)
        if existing:
            return existing
        project = Project(
            id=new_id(), name=Path(root).name or root, root=root, is_repo=info.is_repo,
            created_at=now(),
        )
        self.store.add_project(project)
        if info.exists:
            self.read_configuration(project)
        return self.get(project.id)

    @staticmethod
    def scan(root: str) -> tuple[int, list[str], list[Rule]] | None:
        """What a folder's own files say: its size, languages and basic rules.

        Reads files and touches nothing else, so it can run off the event loop.
        """
        try:
            files = list_files(root)
            count, languages = overview(files)
            return count, languages, extract_rules(root, files)
        except Exception:
            return None

    def read_configuration(self, project: Project, scanned=None) -> None:
        """Keep what the project's own files say: its size, languages and basic rules.

        No model is involved, and it takes well under a second, so it runs
        whenever a project is added. Rules found before keep their state
        (switched off stays off); rules whose source is gone are removed.
        """
        scanned = scanned or self.scan(project.root)
        if scanned is None:
            return
        count, languages, found = scanned
        self.store.update_project(project.id, files=count, languages=languages)
        keys = set()
        for rule in found:
            keys.add(rule.key)
            known = self.store.rule_with_key(project.id, rule.key)
            if known and known.edited:
                # The user reworded it: their words stay, what it rests on is kept current.
                self.store.update_rule(known.id, evidence=rule.evidence, check=rule.check)
            elif known:
                self.store.update_rule(known.id, text=rule.text, detail=rule.detail, paths=rule.paths,
                                       stages=rule.stages, evidence=rule.evidence, check=rule.check)
            else:
                rule.project_id = project.id
                self.store.add_rule(rule)
        for rule in self.store.list_rules(project.id):
            if rule.origin is RuleOrigin.EXTRACTED and rule.key not in keys:
                self.store.delete_rule(rule.id)

    async def refresh(self, project_id: str, *, wait_s: float | None = None) -> Project:
        """Read the project's own files again, so what was read from them follows them.

        Cheap (no model, well under a second), so it runs whenever the rules
        are about to be shown or handed to a task, though not more often than
        every `wait_s` seconds. A folder that has since become a git
        repository is noticed here too.
        """
        project = self.get(project_id)
        loop = asyncio.get_running_loop()
        if loop.time() - self._read_at.get(project_id, -1e9) < (REFRESH_EVERY_S if wait_s is None else wait_s):
            return project
        self._read_at[project_id] = loop.time()
        info = await asyncio.to_thread(wt.inspect, project.root)
        if not info.exists:
            return project                       # the folder is gone: keep what was known
        scanned = await asyncio.to_thread(self.scan, project.root)
        project = self.store.get_project(project_id)
        if project is None:
            raise ProjectNotFoundError(project_id)
        is_repo = bool(info.is_repo and info.root and _normalize(info.root) == project.root)
        if is_repo != project.is_repo:
            self.store.update_project(project_id, is_repo=is_repo)
        self.read_configuration(project, scanned)
        return self.get(project_id)

    @staticmethod
    def head_of(project: Project) -> str | None:
        """The commit the project's repository is on now. Asks git: call it off the event loop."""
        return wt.inspect(project.root).head if project.is_repo else None

    def describe(self, project: Project, head: str | None | bool = False) -> dict:
        """The project as clients see it, with where its repository stands now.

        `head` is what head_of() returned, when the caller already asked.
        """
        if head is False:
            head = self.head_of(project)
        analysis = project.analysis
        return {
            "id": project.id, "name": project.name, "root": project.root, "is_repo": project.is_repo,
            "source": project.source, "git_url": project.git_url, "created_at": project.created_at,
            "head": head[:8] if head else None,
            "stale": bool(project.docs_version and analysis.commit and head and head != analysis.commit),
            "languages": project.languages, "files": project.files, "run_tests": project.run_tests,
            "analysis": {**analysis.to_dict(), "commit": analysis.commit[:8] if analysis.commit else None},
            "counts": self._counts(project),
        }

    def _counts(self, project: Project) -> dict:
        counts = self.store.counts(project.id)
        counts["rules_active"] += sum(1 for r in read_rule_files(project.root) if r.id != EXPORTED_RULE)
        return counts

    def list(self) -> list[Project]:
        return self.store.list_projects()

    async def add_local(self, path: str, *, analyze: bool = False, language: str = "en") -> tuple[Project, bool]:
        """Add a folder as a project. Returns it and whether it is new."""
        folder = Path(path.strip()).expanduser() if path and path.strip() else None
        if folder is None:
            raise ProjectInputError("Choose a folder.")
        if not folder.exists():
            raise ProjectInputError("Folder not found: {path}", path=folder)
        if not folder.is_dir():
            raise ProjectInputError("Not a folder: {path}", path=folder)
        # Git and the files are read off the event loop; the store is only touched on it.
        info = await asyncio.to_thread(wt.inspect, str(folder))
        root = info.root if info.is_repo and info.root else _normalize(str(folder))
        project = self.store.project_at(root)
        created = project is None
        if created:
            scanned = await asyncio.to_thread(self.scan, root)
            project = self.store.project_at(root)            # someone else may have added it meanwhile
            created = project is None
            if created:
                project = Project(id=new_id(), name=Path(root).name or root, root=root,
                                  is_repo=info.is_repo, created_at=now())
                self.store.add_project(project)
                self.read_configuration(project, scanned)
                project = self.get(project.id)
        if not created:
            # Adding a folder again reads it again: its files may have changed since.
            project = await self.refresh(project.id, wait_s=0)
        if analyze and project.analysis.status not in ANALYSIS_ACTIVE and (created or not project.docs_version):
            self.start_analysis(project.id, language)
        return self.get(project.id), created

    async def add_new(self, path: str, *, language: str = "en") -> tuple[Project, bool]:
        """Make an empty folder and add it as a project."""
        folder = Path(path.strip()).expanduser() if path and path.strip() else None
        if folder is None or not folder.is_absolute():
            raise ProjectInputError("Choose where to put the new project: a full path.")
        if folder.exists() and (not folder.is_dir() or any(folder.iterdir())):
            raise ProjectInputError("{path} already exists and is not empty.", path=folder)
        if not folder.parent.is_dir():
            raise ProjectInputError("Folder not found: {path}", path=folder.parent)
        around = await asyncio.to_thread(wt.inspect, str(folder.parent))
        if around.root:
            # The folder would be a part of that repository, and so would the project be.
            raise ProjectInputError(
                "{path} is inside the Git repository {root}. Choose a place outside it.",
                path=folder, root=around.root,
            )
        try:
            folder.mkdir(exist_ok=True)
        except OSError as failure:
            raise ProjectInputError("Could not make the folder {path}.", path=folder) from failure
        # Nothing to read in it yet, so nothing is analysed.
        return await self.add_local(str(folder), language=language)

    async def add_git(self, url: str, dest: str, *, analyze: bool = False,
                      language: str = "en") -> tuple[Project, bool]:
        """Clone a repository and add it as a project."""
        url, dest = (url or "").strip(), (dest or "").strip()
        local = Path(url).expanduser() if url and not url.startswith("-") else None
        if not url or url.startswith("-") or not (_GIT_URL.match(url) or (local and local.is_dir())):
            raise ProjectInputError("That is not a git address.")
        if not dest:
            raise ProjectInputError("Choose where to clone it.")
        target = Path(dest).expanduser()
        if target.exists() and (not target.is_dir() or any(target.iterdir())):
            raise ProjectInputError("{path} already exists and is not empty.", path=target)
        if not target.parent.is_dir():
            raise ProjectInputError("Folder not found: {path}", path=target.parent)
        await asyncio.to_thread(self._clone, url, target)
        project, created = await self.add_local(str(target), analyze=analyze, language=language)
        # The address is kept to show where the project came from, never with a password or token in it.
        self.store.update_project(project.id, source="git", git_url=_without_secret(url))
        return self.get(project.id), created

    @staticmethod
    def _clone(url: str, target: Path) -> None:
        if not wt.git_runs():
            raise ProjectInputError("Git is not installed on this computer. Install it first (on a Mac: xcode-select --install).")
        made = not target.exists()
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}   # fail, never wait for a password
        try:
            result = subprocess.run(
                ["git", "clone", "--", url, str(target)], env=env, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=CLONE_TIMEOUT_S,
            )
        except subprocess.TimeoutExpired:
            result = None
        except OSError as exc:
            raise ProjectInputError("Could not run git: {reason}", reason=exc) from exc
        if result is None or result.returncode != 0:
            if made:
                shutil.rmtree(target, ignore_errors=True)   # only what the failed clone itself made
            if result is None:
                raise ProjectInputError("The clone took too long and was stopped.")
            lines = [ln for ln in (result.stderr or result.stdout).splitlines() if ln.strip()]
            raise ProjectInputError("git clone failed: {reason}",
                                    reason=_without_secret(" ".join(lines[-2:])) or "unknown error")

    async def delete(self, project_id: str, discard: bool = False) -> None:
        """Take a project off the list, with its tasks, discussions, meetings, rules, docs and artifacts.

        Its folder is not touched. Changes nobody has merged are first saved
        on their task's branch there; if that cannot be done the project
        stays, unless `discard` says that they may be lost.
        """
        self._not_at_work(project_id)
        if self.tasks:
            stuck = await self.tasks.settle_project(project_id, discard)
            if stuck:
                raise UnsavedChangesError([t.title for t in stuck])
            self._not_at_work(project_id)        # a task may have started while git was working
        jobs = [self._jobs.pop(project_id, None)]
        jobs += [self._replies.pop(d.id, None) for d in self.store.list_discussions(project_id)]
        for job in jobs:
            if job:
                job.cancel()
        self.meetings.forget_project(project_id)
        if self.tasks:
            self.store.forget_tasks(self.tasks.forget_project(project_id))
        self.store.delete_project(project_id)
        self._read_at.pop(project_id, None)

    def _not_at_work(self, project_id: str) -> None:
        self.get(project_id)
        if self.tasks and any(t.project_id == project_id for t in self.tasks.store.list_active_tasks()):
            raise ProjectConflictError("A task of this project is still running.")

    # ── rules ───────────────────────────────────────────────────────────

    def rules(self, project_id: str) -> list[Rule]:
        """Every rule of the project: its rule files first, then the stored ones."""
        project = self.get(project_id)
        from_files = read_rule_files(project.root)
        for rule in from_files:
            rule.project_id = project.id
            if rule.id == EXPORTED_RULE:
                rule.exported = True
                rule.check = say("Exported from the rules below, for other tools. "
                                 "Agents here are given the rules themselves, not this copy.")
        return from_files + self.store.list_rules(project.id)

    def _stored_rule(self, project_id: str, rule_id: str) -> Rule:
        self.get(project_id)
        if rule_id.startswith("repo:"):
            raise ProjectInputError("Rule files are changed in the repository, not here.")
        rule = self.store.get_rule(rule_id)
        if rule is None or rule.project_id != project_id:
            raise ProjectNotFoundError(rule_id)
        return rule

    def add_rule(self, project_id: str, text: str, paths: list[str] | None = None,
                 detail: str = "") -> Rule:
        self.get(project_id)
        text = " ".join((text or "").split())
        if not text:
            raise ProjectInputError("A rule needs some text.")
        paths = _clean_paths(paths)
        if any(r.text.casefold() == text.casefold() and r.paths == paths and r.status is not RuleStatus.IGNORED
               for r in self.store.list_rules(project_id)):
            raise ProjectConflictError("That is already one of this project's rules.")
        return self.store.add_rule(Rule(
            id="", project_id=project_id, origin=RuleOrigin.USER, status=RuleStatus.ACTIVE, text=text,
            detail=(detail or "").strip(), paths=paths,
        ))

    def update_rule(self, project_id: str, rule_id: str, *, status: str | None = None,
                    text: str | None = None, paths: list[str] | None = None,
                    detail: str | None = None) -> Rule:
        rule = self._stored_rule(project_id, rule_id)
        fields: dict = {}
        if status is not None:
            try:
                fields["status"] = RuleStatus(status)
            except ValueError:
                raise ProjectInputError("Unknown rule status: {status}", status=status) from None
            if fields["status"] is RuleStatus.PROPOSED and rule.origin not in _SUGGESTED:
                raise ProjectInputError("Only a suggestion can wait to be accepted.")
        if text is not None:
            text = " ".join(text.split())
            if not text:
                raise ProjectInputError("A rule needs some text.")
            fields["text"] = text
        if paths is not None:
            fields["paths"] = _clean_paths(paths)
        if detail is not None:
            fields["detail"] = detail.strip()
        if rule.origin is RuleOrigin.EXTRACTED and any(
            name in fields and fields[name] != getattr(rule, name) for name in ("text", "paths", "detail")
        ):
            fields["edited"] = True          # their wording now: reading the files again leaves it
        if fields:
            self.store.update_rule(rule.id, **fields)
        return self.store.get_rule(rule.id)

    def delete_rule(self, project_id: str, rule_id: str) -> None:
        rule = self._stored_rule(project_id, rule_id)
        if rule.origin is RuleOrigin.EXTRACTED:
            # It would come straight back the next time the project is read.
            raise ProjectInputError("This rule is read from the project's files. Switch it off instead.")
        if rule.origin in _SUGGESTED:
            # Removed outright it would be suggested again by the next reading:
            # kept as ignored, it stays away, and can be brought back.
            self.store.update_rule(rule.id, status=RuleStatus.IGNORED)
            return
        self.store.delete_rule(rule.id)

    def accept_all(self, project_id: str, discussion_id: str | None = None) -> list[Rule]:
        self.get(project_id)
        for rule in self.store.list_rules(project_id):
            if rule.status is RuleStatus.PROPOSED and (discussion_id is None or rule.discussion_id == discussion_id):
                self.store.update_rule(rule.id, status=RuleStatus.ACTIVE)
        return self.rules(project_id)

    def export_rules(self, project_id: str) -> tuple[str, int]:
        """Write the active rules kept here into the project as a rule file.

        The file is left uncommitted in the user's folder, for them to read
        and commit. Rule files the repository already has are not repeated.
        """
        project = self.get(project_id)
        if not Path(project.root).is_dir():
            # Writing would make the folder anew, holding nothing but this file.
            raise ProjectInputError("Folder not found: {path}", path=project.root)
        rules = [r for r in self.store.list_rules(project_id) if r.status is RuleStatus.ACTIVE]
        if not rules:
            raise ProjectConflictError("There are no active rules to export.")
        lines = [
            "# Project rules",
            "",
            "Exported by Carma from this project's rule list, for other tools that read rule",
            "files. Change the rules in the app and export again: edits made here are not read back.",
            "",
        ]
        for rule in rules:
            scope = f" _(applies to {', '.join(f'`{p}`' for p in rule.paths)})_" if rule.paths else ""
            lines.append(f"- {rule.text}{scope}")
            if rule.detail:
                lines.append(f"  {rule.detail}")
        target = Path(project.root) / EXPORT_FILE
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return str(target), len(rules)

    # ── analysis (documents, diagrams, suggested rules) ─────────────────

    def start_analysis(self, project_id: str, language: str = "en") -> Project:
        project = self.get(project_id)
        if project.analysis.status in ANALYSIS_ACTIVE:
            raise ProjectConflictError("The project is already being analysed.")
        self.store.set_analysis(project_id, status=AnalysisStatus.QUEUED, step=0, total=TOTAL_STEPS,
                                message="", error=None)
        self._jobs[project_id] = asyncio.create_task(
            self._analyse(project_id, language), name=f"analysis-{project_id}",
        )
        return self.get(project_id)

    async def _analyse(self, project_id: str, language: str) -> None:
        store = self.store
        try:
            async with self._analysis_turn:
                slots = getattr(self.tasks, "_slots", None) if _local_model() else None
                if slots is not None:
                    # A local model serves the tasks too: wait for a run slot like one of them.
                    await slots.acquire()
                try:
                    await self._analyse_now(project_id, language)
                finally:
                    if slots is not None:
                        slots.release()
        except asyncio.CancelledError:
            if store.get_project(project_id):
                store.set_analysis(project_id, status=AnalysisStatus.INTERRUPTED, message="")
            raise
        except Exception as exc:
            if store.get_project(project_id):
                store.set_analysis(project_id, status=AnalysisStatus.FAILED, message="",
                                   error=str(exc) or type(exc).__name__)
        finally:
            self._jobs.pop(project_id, None)

    async def _analyse_now(self, project_id: str, language: str) -> None:
        project = self.get(project_id)
        self.store.set_analysis(project_id, status=AnalysisStatus.RUNNING,
                                message=WORDS.get(language, WORDS["en"])["reading"])
        info = await asyncio.to_thread(wt.inspect, project.root)
        if not info.exists:
            raise RuntimeError(say("Folder not found: {path}", language, path=project.root))
        self.read_configuration(project, await asyncio.to_thread(self.scan, project.root))
        known = [r.text for r in self.store.list_rules(project_id) if r.status is not RuleStatus.PROPOSED]

        # The exported file is a copy of the rules already named above.
        rule_files = [(r.text, r.detail) for r in read_rule_files(project.root) if r.id != EXPORTED_RULE]

        async def model(system: str, user: str) -> str:
            return await self._llm(system, [{"role": "user", "content": user}], 0.2)

        def progress(step: int, total: int, message: str) -> None:
            self.store.set_analysis(project_id, step=step, total=total, message=message)

        result = await analyse_commit(project.root, info.head, model, language=language,
                                      progress=progress, known_rules=known, rule_files=rule_files)
        if self.store.get_project(project_id) is None:
            return                              # removed while it was being analysed
        self._keep(project, info.head, result)
        self.store.set_analysis(project_id, status=AnalysisStatus.DONE, step=TOTAL_STEPS,
                                total=TOTAL_STEPS, message="", commit=info.head, finished_at=now(),
                                error=None)

    def _keep(self, project: Project, commit: str | None, result: AnalysisResult) -> None:
        previous = self.store.get_docs(project.id)
        self.store.save_docs(Docs(
            project_id=project.id, version=previous.version + 1, commit=commit, generated_at=now(),
            sections=result.sections, diagrams=result.diagrams, warnings=result.warnings,
            sources=result.sources, brief=result.brief,
        ))
        suggested = set()
        for rule in result.rules:
            key = "carma:" + hashlib.sha1(rule.text.casefold().encode()).hexdigest()[:12]
            suggested.add(key)
            known = self.store.rule_with_key(project.id, key)
            if known:
                self.store.update_rule(known.id, evidence=rule.evidence, check=rule.check)
                continue
            self.store.add_rule(Rule(
                id="", project_id=project.id, origin=RuleOrigin.CARMA, status=RuleStatus.PROPOSED,
                key=key, text=rule.text, detail=rule.detail, paths=rule.paths, stages=rule.stages,
                evidence=rule.evidence, check=rule.check,
            ))
        # A suggestion nobody took up, and that this reading no longer makes, is dropped.
        for rule in self.store.list_rules(project.id):
            if (rule.origin is RuleOrigin.CARMA and rule.status is RuleStatus.PROPOSED
                    and rule.key not in suggested):
                self.store.delete_rule(rule.id)

    def docs(self, project_id: str, head: str | None | bool = False) -> dict:
        project = self.get(project_id)
        docs = self.store.get_docs(project_id)
        described = self.describe(project, head)
        return {
            "analysis": described["analysis"], "version": docs.version,
            "generated_at": docs.generated_at, "sections": docs.sections, "diagrams": docs.diagrams,
            "warnings": docs.warnings, "sources": docs.sources,
        }

    # ── what a run is told, and what it leaves ──────────────────────────

    def context_for_task(self, task) -> ProjectContext | None:
        """The rules and brief for one task's run; None when it has no project."""
        project = self.store.get_project(task.project_id) if task.project_id else None
        if project is None:
            return None
        if task.repo_path:
            subdir = task.repo_subdir
        else:
            try:
                subdir = Path(_normalize(task.execution_path)).relative_to(project.root).as_posix()
            except (ValueError, TypeError):
                subdir = ""
        # The exported file is a copy of rules already in this list: once is enough.
        rules = [r for r in self.rules(project.id) if r.id != EXPORTED_RULE and (r.status is RuleStatus.ACTIVE or (
            # What was agreed in the discussion this task implements holds for
            # the task even before the user makes it a standing rule.
            r.status is RuleStatus.PROPOSED and task.discussion_id and r.discussion_id == task.discussion_id
        ))]
        return ProjectContext(
            project_id=project.id, root=project.root, rules=rules,
            brief=self.store.get_docs(project.id).brief, subdir="" if subdir == "." else subdir,
            local_model=_local_model(),
        )

    def test_consent(self, task) -> "TestConsent | None":
        """What the user said about running the tests of a task's project; None without a project."""
        project = self.store.get_project(task.project_id) if task.project_id else None
        if project is None:
            return None
        folder = Path(task.repo_path) / task.repo_subdir if task.repo_path else Path(_normalize(task.execution_path))
        return TestConsent(self.store, project.id, folder)

    def set_run_tests(self, project_id: str, allowed: bool) -> Project:
        project = self.get(project_id)
        self.store.update_project(project.id, run_tests="yes" if allowed else "no")
        return self.get(project_id)

    def record_run(self, task, team) -> None:
        """Keep what a finished run produced, and count the rules it carried."""
        context = getattr(team, "project", None)
        if context is not None:
            try:
                self.store.count_rules_used(context.stored_rule_ids_used())
            except Exception:
                pass
        if not task.project_id or self.store.get_project(task.project_id) is None:
            return
        named = getattr(getattr(team, "complexity", None), "value", "") != "simple"

        def who(role: str, unnamed: str) -> str:
            lead = team.roster.lead(role.lower())
            return lead.name if named or team.roster.stand_in(role) else unnamed

        # Kept as a person reads it: the planner's handoff to the executor is not part of the plan.
        plan = for_readers(team.phase_outputs.get("PLANNER") or "")
        if plan and not getattr(team, "reuse_plan", False):
            self.store.add_artifact(ArtifactRecord(
                id="", project_id=task.project_id, task_id=task.id, created_at="",
                kind="answer" if team.answers_in_words else "plan", title=task.title,
                content=plan, agent=who("PLANNER", "Planner"),
            ))
        produced = getattr(team, "artifact_store", None)
        for artifact in (produced.all() if produced else []):
            kind = {"document": "document", "query": "query"}.get(getattr(artifact.type, "value", ""))
            if not kind or not artifact.content.strip():
                continue
            self.store.add_artifact(ArtifactRecord(
                id="", project_id=task.project_id, task_id=task.id, created_at="", kind=kind,
                title=artifact.title or artifact.file_path or task.title, content=artifact.content,
                agent=who("EXECUTOR", "Executor"),
            ))

    def artifacts(self, project_id: str) -> list[ArtifactRecord]:
        self.get(project_id)
        artifacts = self.store.list_artifacts(project_id)
        self._note_building(artifacts)
        return artifacts

    def artifact(self, project_id: str, artifact_id: str) -> ArtifactRecord:
        self.get(project_id)
        artifact = self.store.get_artifact(artifact_id)
        if artifact is None or artifact.project_id != project_id:
            raise ProjectNotFoundError(artifact_id)
        self._note_building([artifact])
        return artifact

    def _note_building(self, artifacts: list[ArtifactRecord]) -> None:
        """Say of each plan whether it can be built, and which task has built it.

        That goes for a plan its task stopped at, or whose changes were thrown
        away. The plan of a discussion is built from the discussion, which then
        points to the task and suggests what was agreed as rules.
        """
        plans = [a for a in artifacts if a.kind == "plan" and a.task_id and not a.discussion_id]
        if not plans or self.tasks is None:
            return
        built = {t.prior_plan: t.id for t in reversed(self.tasks.store.list_tasks())
                 if t.prior_plan and t.project_id == plans[0].project_id and self._stands(t)}
        for plan in plans:
            plan.built_by = built.get(plan.content)
            plan.buildable = plan.built_by is None and self._stopped_at_plan(plan.task_id)

    @staticmethod
    def _stands(task) -> bool:
        """The task is at work, or what it wrote is there: waiting, accepted, or in the folder itself."""
        return task.is_active or task.review in (Review.PENDING, Review.MERGED, Review.KEPT) or (
            task.status == TaskStatus.COMPLETED and not task.isolated)

    def _stopped_at_plan(self, task_id: str) -> bool:
        task = self.tasks.store.get_task(task_id)
        if task is None or task.review == Review.DISCARDED:
            return True
        if task.is_active:
            return False
        ran = self.tasks.store.last_event(task.id, "stages") or {}
        return task.plan_only or bool(ran) and "executor" not in ran.get("stages", [])

    def build_plan(self, project_id: str, artifact_id: str):
        """Start a coding task that builds a plan kept from an earlier task, as it stands."""
        artifact = self.artifact(project_id, artifact_id)
        if artifact.kind != "plan":
            raise ProjectInputError("Only a plan can be built.")
        if self.tasks is None:
            raise ProjectConflictError("Tasks are not available here.")
        if not artifact.buildable:
            raise ProjectConflictError("This plan has been built already, or belongs to a discussion.")
        project = self.get(project_id)
        source = self.tasks.store.get_task(artifact.task_id) if artifact.task_id else None
        asked = (source.prompt if source else artifact.title).strip()
        # The old request often says "only a plan, write no files". It is still
        # what the work is checked against, so it is quoted, after a line that
        # says this part is over.
        title = say("Build the plan: {title}", title=_PLAN_ONLY_ASK.sub("", asked).strip().split("\n")[0][:70] or artifact.title)
        prompt = "\n\n".join((
            title,
            say("The plan below is accepted: build it now and write the files. "
                "It was made for this request, and a wish there for only a plan is done:"),
            "> " + asked[:4000].replace("\n", "\n> "),
        ))
        return self.tasks.create(prompt, mode="coding", execution_path=project.root, prior_plan=artifact.content)

    # ── discussions ─────────────────────────────────────────────────────

    def discussion(self, discussion_id: str) -> Discussion:
        discussion = self.store.get_discussion(discussion_id)
        if discussion is None:
            raise ProjectNotFoundError(discussion_id)
        return discussion

    def discussions(self) -> list[Discussion]:
        return self.store.list_discussions()

    def start_discussion(self, project_id: str, content: str) -> Discussion:
        self.get(project_id)
        content = (content or "").strip()
        if not content:
            raise ProjectInputError("Say what you want to discuss.")
        discussion = self.store.add_discussion(project_id, talk.title_from(content))
        return self.say(discussion.id, content)

    def start_chat(self, content: str) -> Discussion:
        """Start a chat that belongs to no project: for ideas and questions that need no repository."""
        content = (content or "").strip()
        if not content:
            raise ProjectInputError("Say what you want to talk about.")
        discussion = self.store.add_discussion(None, talk.title_from(content))
        return self.say(discussion.id, content)

    def say(self, discussion_id: str, content: str, team: bool = False) -> Discussion:
        """Add the user's message and start writing the reply in the background.

        With no content, and a last message that never got its reply, the
        reply is asked for again without saying the message twice.
        """
        discussion = self.discussion(discussion_id)
        if discussion.pending:
            raise ProjectConflictError("A reply is still being written.")
        content = (content or "").strip()
        unanswered = bool(discussion.messages) and discussion.messages[-1].role == "user"
        if not content and not team and not unanswered:
            # Nothing new is fine only when the last message still waits for its
            # reply (the one before failed): that asks for the reply again.
            raise ProjectInputError("Say something first.")
        if team and self._team_round is None:
            raise ProjectConflictError("The team is not available here.")
        if content:
            self.store.add_message(discussion_id, "user", content)
        self.store.update_discussion(discussion_id, pending=True, pending_note="", error=None)
        self._replies[discussion_id] = asyncio.create_task(
            self._reply(discussion_id, team), name=f"discussion-{discussion_id}",
        )
        return self.discussion(discussion_id)

    async def _reply(self, discussion_id: str, team: bool) -> None:
        error = None
        try:
            if team:
                await self._team_reply(discussion_id)
            else:
                await self._agent_reply(discussion_id)
        except asyncio.CancelledError:
            error = "The reply was stopped."
            raise
        except Exception as exc:
            error = str(exc) or type(exc).__name__
        finally:
            self._replies.pop(discussion_id, None)
            if self.store.get_discussion(discussion_id):
                self.store.update_discussion(discussion_id, pending=False, pending_note="", error=error)

    async def _agent_reply(self, discussion_id: str) -> None:
        discussion = self.discussion(discussion_id)
        shown: list[str] = []
        if discussion.project_id is None:
            # A chat with no project: nothing is read, and the agent is told so.
            name, system = talk.system_for(roster.load(), in_project=False)
            about = talk.material(rules=[], brief="", files_text="", plan=discussion.plan,
                                  conventions=discussion.conventions)
        else:
            project = self.get(discussion.project_id)
            asked = next((m.content for m in reversed(discussion.messages) if m.role == "user"), "")
            snapshot = await asyncio.to_thread(build_project_snapshot, project.root, asked, talk.FILES_TOKENS)
            shown = snapshot.shown
            rules = [
                f"{r.text} (a rule file in the repository)" if r.origin is RuleOrigin.REPO else r.text
                for r in self.rules(project.id) if r.status is RuleStatus.ACTIVE and r.id != EXPORTED_RULE
            ]
            name, system = talk.system_for(roster.load(), in_project=True)
            if not Path(project.root).is_dir():
                system += ("\n\nNOTE: this project's folder could not be read just now, so you were shown "
                           "none of its files. Say so when an answer depends on them.")
            about = talk.material(
                rules=rules, brief=self.store.get_docs(project.id).brief, files_text=snapshot.text,
                plan=discussion.plan, conventions=discussion.conventions,
            )
        if about:
            system += "\n\n" + about
        with count_usage() as used:
            text = await self._llm(system, talk.history(discussion.messages), 0.4)
        reply = talk.parse_reply(text)
        if not reply.content and not reply.plan:
            raise RuntimeError("The model returned nothing.")
        if self.store.get_discussion(discussion_id) is None:
            return                              # deleted while the reply was written
        content = reply.content or reply.plan["title"]
        # Of the files it was shown, name the ones the reply talks about.
        read = [p for p in shown if p.rsplit("/", 1)[-1] in content][:_READ_SHOWN]
        self.store.add_message(discussion_id, "assistant", content, agent=name, read=read,
                               usage=_usage(used))
        if reply.plan:
            self.store.update_discussion(discussion_id, plan=reply.plan, conventions=reply.conventions)

    async def _team_reply(self, discussion_id: str) -> None:
        discussion = self.discussion(discussion_id)
        folder = self.get(discussion.project_id).root if discussion.project_id else None
        asked = discussion.messages[-1].content if discussion.messages and discussion.messages[-1].role == "user" else ""
        request = talk.TEAM_REQUEST.format(
            transcript=talk.transcript(discussion.messages),
            ask=f"\n## What the user asks the team now\n{asked}" if asked else "",
        )

        def note(message: str) -> None:
            if self.store.get_discussion(discussion_id):
                self.store.update_discussion(discussion_id, pending_note=message[:200])

        with count_usage() as used:
            text = (await self._team_round(request, folder, note) or "").strip()
        if not text:
            raise RuntimeError("The team returned nothing.")
        if self.store.get_discussion(discussion_id) is None:
            return
        reply = talk.parse_reply(text)
        self.store.add_message(discussion_id, "assistant", reply.content or text, agent=talk.TEAM, kind="team",
                               usage=_usage(used))
        if reply.plan:
            self.store.update_discussion(discussion_id, plan=reply.plan, conventions=reply.conventions)

    def save_plan(self, discussion_id: str, task_id: str | None = None,
                  project_id: str | None = None) -> ArtifactRecord:
        """Keep the discussion's plan among a project's artifacts: its own project's, or the one named."""
        discussion = self.discussion(discussion_id)
        if not discussion.plan:
            raise ProjectConflictError("This discussion has no plan yet.")
        project_id = discussion.project_id or project_id
        if not project_id:
            raise ProjectConflictError("This chat belongs to no project, so there is nowhere to keep its plan.")
        self.get(project_id)
        # Saving the same plan again keeps the one copy.
        kept = self.store.plan_of_discussion(project_id, discussion.id, discussion.plan["markdown"])
        if kept:
            if task_id and not kept.task_id:
                self.store.set_artifact_task(kept.id, task_id)
            return self.store.get_artifact(kept.id)
        return self.store.add_artifact(ArtifactRecord(
            id="", project_id=project_id, task_id=task_id, discussion_id=discussion.id,
            kind="plan", title=discussion.plan["title"], content=discussion.plan["markdown"],
            created_at="", agent=roster.load().lead("planner").name,
        ))

    def implement(self, discussion_id: str, project_id: str | None = None):
        """Start a coding task that builds the discussion's plan as it stands.

        A chat that belongs to no project is built in the project named; it
        stays a chat, and what it agreed becomes that project's suggestions.
        """
        discussion = self.discussion(discussion_id)
        if discussion.pending:
            raise ProjectConflictError("A reply is still being written.")
        if not discussion.plan:
            raise ProjectConflictError("This discussion has no plan yet.")
        if self.tasks is None:
            raise ProjectConflictError("Tasks are not available here.")
        if not (discussion.project_id or project_id):
            raise ProjectInputError("Choose the project to build this in.")
        project = self.get(discussion.project_id or project_id)
        if discussion.task_id and any(t.id == discussion.task_id for t in self.tasks.store.list_active_tasks()):
            # One click too many, or two windows: the plan is already being built.
            raise ProjectConflictError("The task this plan started is still running.")
        asks = [m.content for m in discussion.messages if m.role == "user"][-6:]
        # The title, then what the user said, quoted: the user reads this as the task's request.
        prompt = discussion.plan["title"] + "\n\n" + "\n".join(
            "> " + ask[:800].replace("\n", "\n> ") for ask in asks
        )
        task = self.tasks.create(
            prompt, mode="coding", execution_path=project.root,
            prior_plan=discussion.plan["markdown"], discussion_id=discussion.id,
        )
        self.save_plan(discussion.id, task_id=task.id, project_id=project.id)
        # Already a rule, or already suggested; or a suggestion from this very
        # discussion that the user dismissed. A rule switched off elsewhere does
        # not silence what was agreed here.
        known = {
            r.text.casefold() for r in self.store.list_rules(project.id)
            if r.status in (RuleStatus.ACTIVE, RuleStatus.PROPOSED) or r.discussion_id == discussion.id
        }
        agreed_in = ("Agreed in the discussion “{title}”" if discussion.project_id
                     else "Agreed in the chat “{title}”")
        for convention in discussion.conventions:
            text = " ".join(convention.split())
            if text and text.casefold() not in known:
                known.add(text.casefold())
                self.store.add_rule(Rule(
                    id="", project_id=project.id, origin=RuleOrigin.DISCUSSION,
                    status=RuleStatus.PROPOSED, text=text, discussion_id=discussion.id,
                    check=say(agreed_in, title=discussion.title),
                ))
        self.store.update_discussion(discussion.id, task_id=task.id)
        return task, self.discussion(discussion.id)

    def delete_discussion(self, discussion_id: str) -> None:
        self.discussion(discussion_id)
        reply = self._replies.pop(discussion_id, None)
        self.store.delete_discussion(discussion_id)
        if reply:
            reply.cancel()

    # ── start and stop ──────────────────────────────────────────────────

    def recover(self) -> None:
        """Put right what a previous process left behind. Call once at startup."""
        self.store.interrupt_analyses()
        self.store.end_pending_discussions()
        self.store.end_unread_meetings()
        if self.tasks is None:
            return
        # Tasks from before projects existed: give each the project of its folder.
        for task in self.tasks.store.tasks_without_project():
            try:
                project = self.ensure(task.repo_path or task.execution_path)
            except Exception:
                continue
            if project:
                self.tasks.store.update_task(task.id, project_id=project.id)

    async def shutdown(self) -> None:
        running = [*self._jobs.values(), *self._replies.values(), *self.meetings.readings.values()]
        for job in running:
            job.cancel()
        if running:
            await asyncio.wait(running)


def _without_secret(text: str) -> str:
    """A git address, or git's own words about one, with any name, password or token taken out."""
    return _USERINFO.sub(lambda m: m.group(1), text or "")


def _clean_paths(paths: list[str] | None) -> list[str]:
    return [p.strip() for p in (paths or []) if isinstance(p, str) and p.strip()]
