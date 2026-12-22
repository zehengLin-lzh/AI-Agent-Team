"""What the agents are told about the files already in the project.

Without this the pipeline only ever wrote into the folder: an agent asked to
change a file had never seen it, so it either refused or rewrote the file
from imagination. A snapshot lists the project's files and gives the full
text of the ones that matter for the request, as far as a token budget
allows. Every file is either shown complete or named as not shown, so an
agent always knows which files it can safely rewrite.
"""
from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from agent_team.config import SENSITIVE_EXTENSIONS, SENSITIVE_FILE_PATTERNS

MAX_LISTED = 400            # files named in the listing
MAX_READ = 400              # files opened to decide what to show
MAX_FILE_BYTES = 60_000     # larger files are never shown in full
MAX_NOT_SHOWN_LINES = 40    # how many unseen files are named one by one
CHARS_PER_TOKEN = 4         # the same rough measure as agents/context.py
GIT_TIMEOUT_S = 10

SKIPPED_DIRS = frozenset({
    ".git", ".hg", ".svn", "node_modules", "__pycache__", ".venv", "venv", "env",
    "dist", "build", "target", ".next", ".idea", ".vscode", ".pytest_cache", ".mypy_cache",
})
# Lock files and the like: large, generated, and never what a request is about.
GENERATED_NAMES = frozenset({
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "uv.lock", "poetry.lock", "cargo.lock",
})
# A literal that looks like a real credential. A file holding one is not
# shown at all: hiding just the value would hand the agents a file they
# might write back with the value blanked.
SECRET_RE = re.compile(
    r"""(?ix)
    (?:api[_-]?key|secret(?:[_-]?key)?|passw(?:or)?d|auth[_-]?token|access[_-]?token|private[_-]?key)
    ["']?\s*[:=]\s*["'][A-Za-z0-9_\-+/=.]{16,}["']
    | -----BEGIN\ [A-Z ]*PRIVATE\ KEY-----
    | \b(?:sk-[A-Za-z0-9_\-]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9\-]{10,})
    """
)
WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]{2,}")
COMMON_WORDS = frozenset("""
    the and for with that this from into add adds added make makes create creates update updates
    change changes file files function functions class classes method code should must keep
    unchanged return returns returning given new use using when then not all any one have has
    """.split())


@dataclass
class ProjectSnapshot:
    text: str = ""                                    # for the agents; "" when there is nothing to show
    listed: int = 0                                   # files in the project
    shown: list[str] = field(default_factory=list)    # shown complete
    not_shown: dict[str, str] = field(default_factory=dict)   # path -> why

    def saw_in_full(self, relative_path: str) -> bool:
        return relative_path in self.shown


def _is_sensitive(path: str) -> bool:
    name = path.rsplit("/", 1)[-1].lower()
    return any(p in name for p in SENSITIVE_FILE_PATTERNS) or any(name.endswith(e) for e in SENSITIVE_EXTENSIONS)


def _list_files(base: Path) -> list[str]:
    """The project's files, as paths relative to it. Honours .gitignore in a git repo."""
    try:
        out = subprocess.run(
            ["git", "-C", str(base), "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
            capture_output=True, timeout=GIT_TIMEOUT_S,
        )
        if out.returncode == 0:
            names = [n for n in out.stdout.decode(errors="replace").split("\0") if n]
            # A file deleted from the folder but still in the index is listed too.
            return sorted(n for n in names if (base / n).is_file()
                          and not SKIPPED_DIRS.intersection(n.split("/")[:-1]))
    except (OSError, subprocess.TimeoutExpired):
        pass
    found: list[str] = []
    for folder, dirs, files in os.walk(base):
        dirs[:] = sorted(d for d in dirs if d not in SKIPPED_DIRS and not d.startswith("."))
        for name in sorted(files):
            found.append((Path(folder) / name).relative_to(base).as_posix())
            if len(found) > 20 * MAX_LISTED:      # a home folder, not a project
                return sorted(found)
    return sorted(found)


def _read_text(path: Path) -> str | None:
    """The file's text, or None if it is not text."""
    try:
        data = path.read_bytes()
    except OSError:
        return None
    if b"\0" in data[:8192]:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _score(path: str, text: str, request_lower: str, words: set[str]) -> int:
    """How likely the request is about this file. Higher is shown first."""
    lower = path.lower()
    name = lower.rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0]
    score = 0
    if lower in request_lower or name in request_lower:
        score += 1000                                   # named in the request
    elif len(stem) >= 3 and re.search(rf"\b{re.escape(stem)}\b", request_lower):
        score += 300                                    # "the parser" for parser.py
    score += 40 * len(words.intersection(WORD_RE.findall(lower)))
    if words:
        body = set(w.lower() for w in WORD_RE.findall(text))
        score += 15 * len(words & body)
    if "/" not in path and name in ("readme.md", "pyproject.toml", "package.json", "cargo.toml", "go.mod"):
        score += 20                                     # says what the project is
    return score


def build_project_snapshot(base_dir: str | Path, request: str, max_tokens: int = 8000) -> ProjectSnapshot:
    """Describe the project in `base_dir` for a task that asks for `request`."""
    base = Path(base_dir).expanduser().resolve()
    if not base.is_dir():
        return ProjectSnapshot()
    paths = _list_files(base)
    if not paths:
        return ProjectSnapshot()

    snapshot = ProjectSnapshot(listed=len(paths))
    request_lower = request.lower()
    words = {w.lower() for w in WORD_RE.findall(request)} - COMMON_WORDS

    candidates: list[tuple[int, int, str, str]] = []    # (-score, size, path, text)
    for path in paths[:MAX_READ]:
        name = path.rsplit("/", 1)[-1]
        if _is_sensitive(path):
            snapshot.not_shown[path] = "may hold secrets"
            continue
        if name.lower() in GENERATED_NAMES:
            snapshot.not_shown[path] = "generated file"
            continue
        full = base / path
        try:
            size = full.stat().st_size
        except OSError:
            continue
        if size > MAX_FILE_BYTES:
            snapshot.not_shown[path] = f"too large ({size // 1000} KB)"
            continue
        text = _read_text(full)
        if text is None:
            snapshot.not_shown[path] = "not a text file"
            continue
        if SECRET_RE.search(text):
            snapshot.not_shown[path] = "looks like it holds a secret"
            continue
        candidates.append((-_score(path, text, request_lower, words), size, path, text))
    for path in paths[MAX_READ:]:
        snapshot.not_shown[path] = "not read (large project)"

    listing = paths[:MAX_LISTED]
    head = [
        "## Repository Context",
        f"Project folder: {base.name} ({len(paths)} file{'s' if len(paths) != 1 else ''}). "
        "This is the project as it is right now.",
        "",
        "## Directory Structure",
        *listing,
    ]
    if len(paths) > MAX_LISTED:
        head.append(f"... and {len(paths) - MAX_LISTED} more files")

    # Room is kept for the closing list of files that were not shown, so
    # the whole text stays inside the budget whatever ends up in that list.
    closing = 300 + sum(len(p) + 40 for p in paths[:MAX_NOT_SHOWN_LINES])
    budget = max_tokens * CHARS_PER_TOKEN - sum(len(line) + 1 for line in head) - closing
    blocks: list[str] = []
    for _, _, path, text in sorted(candidates):
        lines = text.count("\n") + (0 if text.endswith("\n") or not text else 1)
        block = f"=== CURRENT CONTENT OF {path} ({lines} line{'s' if lines != 1 else ''}) ===\n{text}"
        if not block.endswith("\n"):
            block += "\n"
        block += f"=== END OF {path} ===\n"
        if len(block) <= budget:
            blocks.append(block)
            budget -= len(block)
            snapshot.shown.append(path)
        else:
            snapshot.not_shown[path] = "did not fit"

    parts = head
    if blocks:
        parts += [
            "",
            "## File Contents",
            "Each file below is complete and current.",
            "",
            *blocks,
        ]
    if snapshot.not_shown:
        parts += ["", "## Files Not Shown", "You have NOT seen the contents of these files:"]
        reasons = sorted(snapshot.not_shown.items())
        parts += [f"- {path}: {why}" for path, why in reasons[:MAX_NOT_SHOWN_LINES]]
        if len(reasons) > MAX_NOT_SHOWN_LINES:
            parts.append(f"- ... and {len(reasons) - MAX_NOT_SHOWN_LINES} more")
    snapshot.shown.sort()
    snapshot.text = "\n".join(parts).rstrip() + "\n"
    return snapshot


PROJECT_FILES_LABEL = (
    "PROJECT FILES — the files that already exist in the project, read just now. "
    "Base your work on them, and refer to real names and lines from them.\n"
    "- To change a file shown under \"File Contents\", output that WHOLE file with your change "
    "applied and every other line kept exactly as it is.\n"
    "- Never rewrite a file listed under \"Files Not Shown\" or one whose contents are not below: "
    "you would be inventing its contents. Say which file you need to see instead.\n"
    "- A path that is not in the listing does not exist yet."
)
