"""Understanding a project: documents, diagrams and suggested rules, written by a model.

This is the part of adding a project that costs model calls and minutes, so
it only runs when the user asks. It reads a clean copy of the commit it
describes (never the user's uncommitted files), so what it writes is true
of that commit and of what a task will find in its worktree.

Whatever the model writes is checked against the files before it is kept:
a document that names a file the project does not have gets a warning, a
diagram that is not a diagram is dropped, and a suggested rule must point
at files that exist. Suggested rules are never active until the user
accepts them.
"""
from __future__ import annotations

import asyncio
import json
import re
import subprocess
import tarfile
import tempfile
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path

from agent_team.files.snapshot import build_project_snapshot
from agent_team.projects.context import files_in, glob_matches
from agent_team.projects.rules import list_files
from agent_team.projects.types import RULE_STAGES

# (system prompt, user prompt) -> the model's text
Model = Callable[[str, str], Awaitable[str]]
# (step, total, what is being done)
Progress = Callable[[int, int, str], None]

FILES_TOKENS = 6000        # project files shown to the model for one piece of writing
MAX_SUGGESTED_RULES = 8
MAX_RULE_FILES_CHARS = 12_000   # of the repository's own rule files, shown when rules are suggested
ARCHIVE_TIMEOUT_S = 120

LANGUAGES = {"zh": "Simplified Chinese", "en": "English"}

# What the user reads while it runs and on the documents, in their language.
WORDS = {
    "en": {
        "reading": "Reading the project", "brief": "Project brief", "writing": "Writing: {title}",
        "drawing": "Drawing: {title}", "rules": "Suggesting rules",
        "not_written": "{title} could not be written: {why}", "not_drawn": "{title} could not be drawn: {why}",
        "nothing": "the model returned nothing", "no_flowchart": "the model did not return a flowchart",
        "mentions": "{title} mentions {path}, which is not in the repository.",
        "no_rules": "Rules could not be suggested: {why}",
        "rules_unreadable": "the model's answer was not a list of rules",
        "no_files": "The project has no files to read.",
        "evidence_one": "1 evidence file exists", "evidence_many": "{n} evidence files exist",
        "scope_one": "; the scope matches 1 file", "scope_many": "; the scope matches {n} files",
        "overview": "Overview", "setup": "Setup and run", "development": "Development and testing",
        "modules": "Modules", "dataflow": "Data flow",
        "architecture": "High-level architecture", "components": "Component dependencies",
    },
    "zh": {
        "reading": "正在阅读项目", "brief": "项目简介", "writing": "正在写：{title}",
        "drawing": "正在画：{title}", "rules": "正在整理建议规则",
        "not_written": "「{title}」没有写成：{why}", "not_drawn": "「{title}」没有画成：{why}",
        "nothing": "模型没有返回内容", "no_flowchart": "模型返回的不是流程图",
        "mentions": "「{title}」提到了 {path}，但仓库里没有这个文件。",
        "no_rules": "没能给出建议规则：{why}",
        "rules_unreadable": "模型返回的不是规则列表",
        "no_files": "这个项目没有可读的文件。",
        "evidence_one": "1 个证据文件存在", "evidence_many": "{n} 个证据文件存在",
        "scope_one": "；适用范围匹配 1 个文件", "scope_many": "；适用范围匹配 {n} 个文件",
        "overview": "概览", "setup": "安装与运行", "development": "开发与测试",
        "modules": "模块", "dataflow": "数据流",
        "architecture": "整体架构", "components": "组件依赖",
    },
}

# key, group, what to read, what to write
SECTIONS = (
    ("overview", "onboarding",
     "readme overview purpose features what the project does",
     "What this project is and who uses it, its main parts in a sentence each, and where a newcomer "
     "should start reading. 150-250 words."),
    ("setup", "onboarding",
     "install setup run start requirements dependencies configuration environment variables .env",
     "How to install it and run it, step by step, with the exact commands the project's own files "
     "give. List the environment variables it reads and what each is for. Say what you could not "
     "find rather than guess."),
    ("development", "onboarding",
     "test tests lint typecheck build ci workflow contributing scripts",
     "How to work on it day to day: the commands that run the tests, the type check, the linter and "
     "the build; where tests live; conventions visible in the code that a contributor must keep."),
    ("modules", "architecture",
     "main entry server app module package core service manager store",
     "The main modules or packages: for each, its path in backticks and one or two sentences on "
     "what it is responsible for. A table or a list. Only modules that exist in the file list."),
    ("dataflow", "architecture",
     "request handler route api event stream database store queue pipeline",
     "How a typical request or job moves through the system, as numbered steps naming the "
     "modules it passes through, and where state is kept."),
)
DIAGRAMS = (
    ("architecture",
     "the main parts of the system and how they talk to each other (5 to 9 nodes)"),
    ("components",
     "which of the main modules depend on which (6 to 12 nodes, arrows point from the user of a "
     "module to the module it uses)"),
)
TOTAL_STEPS = 2 + len(SECTIONS) + len(DIAGRAMS) + 1   # read, brief, sections, diagrams, rules

_WRITER = (
    "You write documentation for a software project from its actual files. You are shown the "
    "project's file list and the full text of some files. Write only what those files support: "
    "name real paths, real commands, real settings. Never invent a file, a command or an option. "
    "If something cannot be told from what you were shown, say so in one line. Write in {language}; "
    "keep code, paths and commands as they are. Output GitHub-flavoured markdown with no top-level "
    "heading and no preamble."
)
_FENCE = re.compile(r"\A\s*```[\w-]*\s*\n(.*?)\n?```\s*\Z", re.DOTALL)
_MERMAID_START = re.compile(r"\A(?:flowchart|graph)\s+(?:TB|TD|BT|LR|RL)\b")
_JSON_ARRAY = re.compile(r"\[.*\]", re.DOTALL)


@dataclass
class SuggestedRule:
    text: str
    detail: str = ""
    paths: list[str] = field(default_factory=list)
    stages: list[str] = field(default_factory=list)
    evidence: list[str] = field(default_factory=list)
    check: str = ""


@dataclass
class AnalysisResult:
    brief: str = ""
    sections: list[dict] = field(default_factory=list)
    diagrams: list[dict] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)
    rules: list[SuggestedRule] = field(default_factory=list)


class AnalysisError(RuntimeError):
    """The project could not be analysed at all (as opposed to one piece failing)."""


def is_clean(root: str | Path) -> bool:
    """Whether the folder holds exactly what its current commit holds."""
    result = subprocess.run(
        ["git", "-C", str(root), "status", "--porcelain"], capture_output=True, timeout=ARCHIVE_TIMEOUT_S,
    )
    return result.returncode == 0 and not result.stdout.strip()


def export_commit(root: str | Path, commit: str, into: str | Path) -> None:
    """Write the files of `commit` into the folder `into`, without touching the repository."""
    into = Path(into)
    packed = into.parent / (into.name + ".tar")
    try:
        result = subprocess.run(
            ["git", "-C", str(root), "archive", "--format=tar", "-o", str(packed), commit],
            capture_output=True, timeout=ARCHIVE_TIMEOUT_S,
        )
        if result.returncode != 0:
            raise AnalysisError(
                f"Could not read commit {commit[:8]}: {result.stderr.decode(errors='replace').strip()}")
        into.mkdir(parents=True, exist_ok=True)
        with tarfile.open(packed) as archive:
            for member in archive:
                try:
                    archive.extract(member, str(into), filter="data")
                except tarfile.FilterError:
                    continue        # e.g. a link that points outside the repository: not read
    finally:
        packed.unlink(missing_ok=True)


def _strip_fence(text: str) -> str:
    fenced = _FENCE.match(text or "")
    return (fenced.group(1) if fenced else (text or "")).strip()


# `click a "…"`, `click a call …`, `click a href …`.
_MERMAID_ACTION = re.compile(r"^\s*click\s", re.IGNORECASE)
# `a[run (fast)]`: a plain label holding a bracket. Not `a[(db)]`, `a[[sub]]` or `a[/in/]`, which are shapes.
_BARE_LABEL = re.compile(r"\[(?![\[(/\\\"])([^\[\]\"\n]*[(){}][^\[\]\"\n]*)\]")


def clean_mermaid(text: str) -> str | None:
    """The diagram's source if it is a flowchart a renderer can draw, else None."""
    source = _strip_fence(text)
    lines = [line.rstrip() for line in source.splitlines() if line.strip()]
    if not lines or not _MERMAID_START.match(lines[0].strip()):
        return None
    if len(lines) < 3 or len(lines) > 80:
        return None
    body = "\n".join(lines)
    if not ("-->" in body or "---" in body or "-.->" in body or "==>" in body):
        return None
    kept = []
    for line in lines:
        if _MERMAID_ACTION.match(line):
            continue                     # a link or a script on a node: nothing a document needs
        if line.count('"') % 2:
            return None                  # a label that never closes
        # A plain label with brackets inside it stops the renderer: quote it.
        kept.append(_BARE_LABEL.sub(lambda m: f'["{m.group(1).strip()}"]', line))
    body = "\n".join(kept)
    if len(kept) < 3:
        return None
    for opener, closer in ("[]", "()", "{}"):
        if body.count(opener) != body.count(closer):
            return None
    return body


def missing_files(markdown: str, files: set[str]) -> list[str]:
    """Paths a document names that the project does not have."""
    folders = {f.rsplit("/", 1)[0] for f in files if "/" in f}
    missing = []
    for path in sorted(files_in(markdown)):
        if path in files or path.rstrip("/") in folders:
            continue
        # "manager.py" for src/tasks/manager.py is a short name, not an invention.
        if "/" not in path and any(f.endswith("/" + path) for f in files):
            continue
        if "/" in path and any(f.endswith("/" + path) for f in files):
            continue
        missing.append(path)
    return missing


def parse_rules(text: str) -> list[dict] | None:
    """The model's rule suggestions, as dictionaries. None when it wrote no usable JSON."""
    source = _strip_fence(text)
    found = _JSON_ARRAY.search(source)
    if not found:
        return None
    try:
        data = json.loads(found.group(0))
    except ValueError:
        return None
    return [item for item in data if isinstance(item, dict)] if isinstance(data, list) else None


def check_rule(raw: dict, files: list[str], language: str = "en") -> SuggestedRule | None:
    """Keep a suggestion only if what it points at exists; None drops it."""
    text = " ".join(str(raw.get("text", "")).split())
    if not 12 <= len(text) <= 240:
        return None
    file_set = set(files)

    def strings(value) -> list[str]:
        return [str(v).strip().removeprefix("./") for v in value if str(v).strip()] if isinstance(value, list) else []

    evidence = [path for path in strings(raw.get("evidence")) if path in file_set]
    if not evidence:
        return None                      # a rule nobody can trace is a guess
    paths, matched = [], 0
    for glob in strings(raw.get("paths")):
        hits = sum(1 for f in files if glob_matches(glob, f))
        if hits:
            paths.append(glob)
            matched += hits
    if strings(raw.get("paths")) and not paths:
        return None                      # scoped to files that do not exist
    stages = [s for s in strings(raw.get("stages")) if s in RULE_STAGES]
    words = WORDS.get(language, WORDS["en"])
    check = words["evidence_one" if len(evidence) == 1 else "evidence_many"].format(n=len(evidence))
    if paths:
        check += words["scope_one" if matched == 1 else "scope_many"].format(n=matched)
    return SuggestedRule(
        text=text, detail=" ".join(str(raw.get("detail", "")).split())[:600],
        paths=paths, stages=stages, evidence=evidence[:6], check=check,
    )


async def analyse(base: str | Path, model: Model, *, language: str = "en",
                  progress: Progress | None = None, known_rules: list[str] | None = None,
                  rule_files: list[tuple[str, str]] | None = None) -> AnalysisResult:
    """Write the project's documents from the files under `base`.

    `known_rules` are the rules kept for the project, and `rule_files` the
    repository's own rule files (name, text): neither is suggested again.
    """
    base = Path(base)
    tell = progress or (lambda step, total, message: None)
    language_name = LANGUAGES.get(language, LANGUAGES["en"])
    words = WORDS.get(language, WORDS["en"])
    system = _WRITER.format(language=language_name)
    result = AnalysisResult()
    step = 0

    def advance(message: str) -> None:
        nonlocal step
        step += 1
        tell(step, TOTAL_STEPS, message)

    advance(words["reading"])
    files = await asyncio.to_thread(list_files, base)
    if not files:
        raise AnalysisError(words["no_files"])
    file_set = set(files)
    sources: set[str] = set()

    async def material(query: str) -> str:
        # Reads files: off the event loop, so tasks keep streaming meanwhile.
        snapshot = await asyncio.to_thread(build_project_snapshot, base, query, FILES_TOKENS)
        sources.update(snapshot.shown)
        return snapshot.text

    async def write(task: str, query: str) -> str:
        return (await model(system, f"{await material(query)}\n\n---\n\nWrite: {task}")).strip()

    advance(words["writing"].format(title=words["brief"]))
    result.brief = await write(
        "a brief of this project for an engineer about to change it, in at most 200 words: what it "
        "is, its main parts with their paths, the commands that run and test it, and the conventions "
        "that matter most. Plain short paragraphs or a short list.",
        "readme overview main entry architecture test run",
    )
    if not result.brief:
        raise AnalysisError("The model returned nothing for the project brief.")
    result.sections.append({
        "key": "brief", "group": "context", "title": words["brief"], "markdown": result.brief,
    })

    for key, group, query, task in SECTIONS:
        title = words[key]
        advance(words["writing"].format(title=title))
        try:
            markdown = await write(task, query)
        except Exception as exc:   # one section failing must not lose the others
            result.warnings.append(words["not_written"].format(title=title, why=exc))
            continue
        if not markdown:
            result.warnings.append(words["not_written"].format(title=title, why=words["nothing"]))
            continue
        result.sections.append({"key": key, "group": group, "title": title, "markdown": markdown})
        for path in missing_files(markdown, file_set)[:5]:
            result.warnings.append(words["mentions"].format(title=title, path=path))

    diagram_system = (
        "You draw one Mermaid flowchart of a software project from its actual files. Output only "
        "the Mermaid source, starting with `flowchart LR` or `flowchart TD`. Use short node ids "
        "(letters only) and labels in square brackets, e.g. `api[API server]`. Put any label that "
        f"contains punctuation in double quotes. Labels in {language_name}. No styling, no "
        "subgraphs, no comments, no code fence."
    )
    for key, what in DIAGRAMS:
        title = words[key]
        advance(words["drawing"].format(title=title))
        try:
            raw = await model(
                diagram_system,
                f"{await material('main entry server app module package core')}\n\n---\n\n"
                f"Project brief:\n{result.brief}\n\nDraw: {what}.",
            )
        except Exception as exc:
            result.warnings.append(words["not_drawn"].format(title=title, why=exc))
            continue
        mermaid = clean_mermaid(raw)
        if mermaid is None:
            result.warnings.append(words["not_drawn"].format(title=title, why=words["no_flowchart"]))
            continue
        result.diagrams.append({"key": key, "title": title, "mermaid": mermaid})

    advance(words["rules"])
    already = "\n".join(f"- {text}" for text in (known_rules or [])) or "(none)"
    written = "\n\n".join(f"### {name}\n{text}" for name, text in (rule_files or []))[:MAX_RULE_FILES_CHARS]
    if written:
        already += f"\n\nThe repository's own rule files, which are in force as they are:\n\n{written}"
    try:
        raw = await model(
            "You read a software project and propose rules that an engineer or coding agent working "
            "in it must follow: conventions the code visibly keeps, and boundaries between its parts. "
            "Only rules the shown files support, each with the files that show it. Not generic advice, "
            "not commands for running tests (those are already known). Answer with a JSON array only. "
            'Each item: {"text": one sentence, imperative, at most 200 characters, in ' + language_name + ', '
            '"detail": one or two sentences on why or how, "paths": globs relative to the repository '
            'root that the rule applies to ([] for the whole project), "stages": a subset of '
            '["planner","executor","reviewer"] ([] for all), "evidence": 1-3 file paths from the file '
            "list that show the convention}. At most "
            f"{MAX_SUGGESTED_RULES} items; fewer is fine; [] if nothing is clear.",
            f"{await material('convention style pattern i18n component route test config')}\n\n---\n\n"
            f"Project brief:\n{result.brief}\n\nRules the project already has. Do not suggest one again, whether whole, in part "
            f"or in other words:\n{already}",
        )
        seen = {text.casefold() for text in (known_rules or [])}
        suggested = parse_rules(raw)
        if suggested is None:
            raise ValueError(words["rules_unreadable"])
        for item in suggested:
            rule = check_rule(item, files, language)
            if rule and rule.text.casefold() not in seen:
                seen.add(rule.text.casefold())
                result.rules.append(rule)
            if len(result.rules) >= MAX_SUGGESTED_RULES:
                break
    except Exception as exc:
        result.warnings.append(words["no_rules"].format(why=exc))

    result.sources = sorted(sources)
    return result


async def analyse_commit(root: str | Path, commit: str | None, model: Model, **options) -> AnalysisResult:
    """Analyse the project as of `commit`; with no commit, the folder as it is."""
    # Nothing uncommitted: the folder is the commit, and copying it would only cost time.
    if not commit or await asyncio.to_thread(is_clean, root):
        return await analyse(root, model, **options)
    with tempfile.TemporaryDirectory(prefix="agent-team-analysis-") as folder:
        files = Path(folder) / "files"
        await asyncio.to_thread(export_commit, root, commit, files)
        return await analyse(files, model, **options)
