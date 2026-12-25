"""The rules a project already states: its rule files and its configuration.

Nothing here calls a model. Rule files (CLAUDE.md, AGENTS.md, .claude/rules)
are read where they lie, each time they are needed, and are never copied.
The rest is read literally out of configuration the project keeps anyway:
which command runs the tests, which files are generated, where secrets go.
Every extracted rule names the file it was read from.
"""
from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path, PurePosixPath

from agent_team.files.snapshot import _list_files
from agent_team.projects.types import Rule, RuleOrigin, RuleStatus

RULE_FILES = ("CLAUDE.md", "AGENTS.md", "CLAUDE.local.md")
RULE_DIR = ".claude/rules"
MAX_RULE_FILE_CHARS = 12_000      # a longer rule file is cut, and says so
MAX_MANIFEST_DEPTH = 3            # desktop/src-tauri/Cargo.toml, not vendored trees
MAX_MANIFESTS = 12

LOCK_FILES = (
    "uv.lock", "poetry.lock", "Pipfile.lock", "package-lock.json", "yarn.lock", "pnpm-lock.yaml",
    "Cargo.lock", "go.sum", "Gemfile.lock", "composer.lock",
)
ENV_EXAMPLES = (".env.example", ".env.sample", ".env.template", ".env.dist")
_LANGUAGES = {
    ".py": "Python", ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript",
    ".jsx": "JavaScript", ".rs": "Rust", ".go": "Go", ".java": "Java", ".kt": "Kotlin",
    ".swift": "Swift", ".rb": "Ruby", ".php": "PHP", ".cs": "C#", ".c": "C", ".h": "C",
    ".cpp": "C++", ".cc": "C++", ".hpp": "C++", ".sql": "SQL", ".sh": "Shell",
}
_FRONTMATTER = re.compile(r"\A---\s*\n(.*?)\n---\s*(?:\n|\Z)", re.DOTALL)
_MAKE_TARGET = re.compile(r"^([A-Za-z][\w.-]*)\s*:(?!=)", re.MULTILINE)


def list_files(root: str | Path) -> list[str]:
    """The project's files relative to its root; honours .gitignore in a repository."""
    return _list_files(Path(root))


def overview(files: list[str]) -> tuple[int, list[str]]:
    """How many files the project has, and its languages, most used first."""
    counts: dict[str, int] = {}
    for path in files:
        language = _LANGUAGES.get(PurePosixPath(path).suffix.lower())
        if language:
            counts[language] = counts.get(language, 0) + 1
    total = sum(counts.values())
    # A language with a handful of files (one shell script) is not what the project is in.
    main = [name for name, n in sorted(counts.items(), key=lambda kv: -kv[1]) if n * 20 >= total]
    return len(files), main[:4]


# ── rule files in the repository ────────────────────────────────────────


def _paths_of(front: str) -> list[str]:
    """The `paths:` of a rule file's front matter: a list, or one comma-separated line."""
    try:
        import yaml
        data = yaml.safe_load(front)
    except Exception:
        return []
    value = data.get("paths") if isinstance(data, dict) else None
    if isinstance(value, str):
        value = [part.strip() for part in value.split(",")]
    if not isinstance(value, list):
        return []
    return [str(item).strip() for item in value if str(item).strip()]


def read_rule_files(root: str | Path) -> list[Rule]:
    """The repository's own rule files, as read-only rules. Reads the working files."""
    base = Path(root)
    names = [name for name in RULE_FILES if (base / name).is_file()]
    rule_dir = base / RULE_DIR
    if rule_dir.is_dir():
        names += sorted(
            path.relative_to(base).as_posix() for path in rule_dir.rglob("*.md") if path.is_file()
        )
    rules = []
    for name in names:
        try:
            text = (base / name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        paths: list[str] = []
        front = _FRONTMATTER.match(text)
        if front:
            paths = _paths_of(front.group(1))
            text = text[front.end():]
        text = text.strip()
        if not text:
            continue
        if len(text) > MAX_RULE_FILE_CHARS:
            text = text[:MAX_RULE_FILE_CHARS] + "\n… [the rest of this file is not shown]"
        rules.append(Rule(
            id=f"repo:{name}", project_id="", origin=RuleOrigin.REPO, status=RuleStatus.ACTIVE,
            text=name, detail=text, paths=paths, evidence=[name],
        ))
    return rules


# ── rules read out of configuration ─────────────────────────────────────


def _depth(path: str) -> int:
    return path.count("/") + 1


def _folder(path: str) -> str:
    """The folder of a manifest, "" for the project root."""
    parent = PurePosixPath(path).parent.as_posix()
    return "" if parent == "." else parent


def _scope(folder: str) -> list[str]:
    return [f"{folder}/**"] if folder else []


def _where(folder: str) -> str:
    return f" in `{folder}/`" if folder else ""


def _rule(key: str, text: str, evidence: list[str], *, paths: list[str] | None = None,
          stages: list[str] | None = None, detail: str = "", check: str = "") -> Rule:
    return Rule(
        id="", project_id="", origin=RuleOrigin.EXTRACTED, status=RuleStatus.ACTIVE, key=key,
        text=text, detail=detail, paths=paths or [], stages=stages or [], evidence=evidence,
        check=check or f"Read from {', '.join(evidence)}",
    )


def _python_rules(base: Path, manifest: str, files: set[str]) -> list[Rule]:
    try:
        data = tomllib.loads((base / manifest).read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError, UnicodeDecodeError):
        return []
    folder = _folder(manifest)
    prefix = f"{folder}/" if folder else ""
    project = data.get("project") if isinstance(data.get("project"), dict) else {}
    tool = data.get("tool") if isinstance(data.get("tool"), dict) else {}
    rules = []

    pytest_options = (tool.get("pytest") or {}).get("ini_options") if isinstance(tool.get("pytest"), dict) else None
    declared = json.dumps(data, default=str)
    has_tests = any(f.startswith(f"{prefix}tests/") for f in files)
    if pytest_options is not None or ("pytest" in declared and has_tests):
        if f"{prefix}uv.lock" in files:
            command = "uv run pytest"
        elif f"{prefix}poetry.lock" in files:
            command = "poetry run pytest"
        else:
            command = "pytest"
        if folder:
            command = f"cd {folder} && {command}"
        text = f"Run the Python tests{_where(folder)} with `{command}`"
        testpaths = (pytest_options or {}).get("testpaths")
        if isinstance(testpaths, list) and testpaths:
            text += f"; it runs only {', '.join(f'`{prefix}{p}/`' for p in testpaths)}"
        rules.append(_rule(f"python-tests:{folder}", text, [manifest], paths=_scope(folder)))

    requires = project.get("requires-python")
    src = f"{prefix}src/"
    packages = sorted({
        f[len(src):].split("/")[0] for f in files
        if f.startswith(src) and f.endswith("/__init__.py") and f[len(src):].count("/") == 1
    })
    if isinstance(requires, str) and requires.strip():
        text = f"Python {requires.strip()}{_where(folder)}"
        if packages:
            text += f"; the package lives in `{prefix}src/{packages[0]}`"
        rules.append(_rule(
            f"python-version:{folder}", text, [manifest],
            paths=[f"{prefix}src/**"] if packages else _scope(folder),
        ))
    return rules


_NODE_LOCKS = (("pnpm", "pnpm-lock.yaml"), ("yarn", "yarn.lock"), ("npm", "package-lock.json"))


def _node_rules(base: Path, manifest: str, files: set[str]) -> list[Rule]:
    try:
        data = json.loads((base / manifest).read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return []
    scripts = data.get("scripts") if isinstance(data, dict) else None
    if not isinstance(scripts, dict):
        return []
    folder = _folder(manifest)
    # The lock file says which package manager: the package's own, or in a
    # workspace the one in a folder above it, where the only lock file is.
    above = [folder] if folder else [""]
    while above[-1]:
        above.append(above[-1].rpartition("/")[0])
    manager = next((name for parent in above for name, lock in _NODE_LOCKS
                    if f"{parent}/{lock}".lstrip("/") in files), "npm")
    if manager == "pnpm":
        run = f"pnpm --dir {folder} " if folder else "pnpm "
        test_command, script = f"{run}test", lambda name: f"{run}run {name}"
    elif manager == "yarn":
        run = f"yarn --cwd {folder} " if folder else "yarn "
        test_command, script = f"{run}test", lambda name: f"{run}{name}"
    else:
        run = f"npm --prefix {folder} " if folder else "npm "
        test_command, script = f"{run}test", lambda name: f"{run}run {name}"

    parts = []
    if isinstance(scripts.get("test"), str) and "no test specified" not in scripts["test"]:
        parts.append(f"tests `{test_command}`")
    for name, label in (("typecheck", "type check"), ("lint", "lint"), ("build", "build")):
        if isinstance(scripts.get(name), str):
            parts.append(f"{label} `{script(name)}`")
    if not parts:
        return []
    subject = f"`{folder}/`" if folder else "The JavaScript project"
    return [_rule(f"node-scripts:{folder}", f"{subject}: {', '.join(parts)}", [manifest], paths=_scope(folder))]


def _make_rules(base: Path, manifest: str) -> list[Rule]:
    try:
        text = (base / manifest).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []
    targets = set(_MAKE_TARGET.findall(text))
    wanted = [name for name in ("test", "lint", "check", "fmt", "format", "build") if name in targets]
    if not wanted:
        return []
    folder = _folder(manifest)
    make = f"make -C {folder}" if folder else "make"
    return [_rule(
        f"make:{folder}", f"Make targets{_where(folder)}: {', '.join(f'`{make} {name}`' for name in wanted)}",
        [manifest], paths=_scope(folder),
    )]


def extract_rules(root: str | Path, files: list[str] | None = None) -> list[Rule]:
    """What the project's configuration says, as rules. Each has a stable key."""
    base = Path(root)
    listed = files if files is not None else list_files(base)
    file_set = set(listed)
    manifests = [f for f in listed if _depth(f) <= MAX_MANIFEST_DEPTH]

    def named(name: str) -> list[str]:
        found = [f for f in manifests if PurePosixPath(f).name == name]
        return sorted(found, key=lambda f: (_depth(f), f))[:MAX_MANIFESTS]

    rules: list[Rule] = []
    for manifest in named("pyproject.toml"):
        rules += _python_rules(base, manifest, file_set)
    for manifest in named("package.json"):
        rules += _node_rules(base, manifest, file_set)
    for manifest in named("Makefile"):
        rules += _make_rules(base, manifest)
    for manifest in named("Cargo.toml"):
        folder = _folder(manifest)
        command = f"cargo test --manifest-path {manifest}" if folder else "cargo test"
        rules.append(_rule(f"rust-tests:{folder}", f"Run the Rust tests{_where(folder)} with `{command}`",
                           [manifest], paths=_scope(folder)))
    for manifest in named("go.mod"):
        folder = _folder(manifest)
        command = f"cd {folder} && go test ./..." if folder else "go test ./..."
        rules.append(_rule(f"go-tests:{folder}", f"Run the Go tests{_where(folder)} with `{command}`",
                           [manifest], paths=_scope(folder)))

    locks = [f for f in manifests if PurePosixPath(f).name in LOCK_FILES]
    if locks:
        shown = ", ".join(f"`{f}`" for f in locks[:6]) + (" and others" if len(locks) > 6 else "")
        rules.append(_rule(
            "lock-files", f"Do not edit lock files by hand: {shown}", locks[:6],
            stages=["executor", "reviewer"],
            detail="They are written by the package manager. Change the dependency list and let it update them.",
            check=f"{len(locks)} lock file{'s' if len(locks) != 1 else ''} found",
        ))

    examples = [f for f in manifests if PurePosixPath(f).name in ENV_EXAMPLES]
    if examples:
        example = examples[0]
        rules.append(_rule(
            "env-example",
            f"Secrets go in `.env`, which is not committed; add every new variable to `{example}`",
            [example],
        ))
    return rules
