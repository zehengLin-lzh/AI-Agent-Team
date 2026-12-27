"""What a run changed, counted by the program rather than told by an agent.

The result page explains a change to someone who will not read the code. An
agent says what changed, why, and what it may affect; how big the change is,
which lines it touched, which other files use them and what happened to the
tests are counted here, so a large change cannot be described as a small one.
"""
from __future__ import annotations

import difflib
import re
from pathlib import Path, PurePosixPath

from agent_team.files.snapshot import GENERATED_NAMES, _list_files

MAX_SCANNED = 5_000             # files looked at for lines and for uses
MAX_SCANNED_BYTES = 400_000     # a larger file is data or generated
MAX_USERS = 8                   # files named as using a changed one
MAX_PLACES = 12                 # places named per file
_NEAR = 3                       # changes this many lines apart are one place

_CODE = frozenset(
    ".py .pyi .js .jsx .ts .tsx .mjs .cjs .vue .svelte .go .rs .java .kt .swift .rb .php .c .h .cc .cpp .hpp "
    ".cs .scala .sh .sql .html .css .scss .less".split()
)
_DEFINED = re.compile(
    r"^\s*(?:(?:export|default|async|public|private|protected|static|final|abstract|pub(?:\([^)]*\))?|override)\s+)*"
    r"(?:(?:def|class|function\*?|func|fn|interface|struct|enum|trait|type)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)"
    r"|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>))"
)
_TEST_FILE = re.compile(
    r"(?:^|/)(?:tests?|__tests__|specs?)/|(?:^|/)(?:test_[^/]+|conftest\.py|[^/]+(?:_test|_spec|\.test|\.spec)\.[^/]+)$",
    re.IGNORECASE,
)


def is_test_file(path: str) -> bool:
    return bool(_TEST_FILE.search(path))


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip())


def _names_at(lines: list[str], start: int, end: int) -> list[str]:
    """The functions and classes that lines start..end (1-based) define or stand in."""
    names: list[str] = []
    first = next((n for n in range(start, end + 1) if n <= len(lines) and lines[n - 1].strip()), start)
    if first <= len(lines) and not _DEFINED.match(lines[first - 1]):
        depth = _indent(lines[first - 1])
        for number in range(first - 1, 0, -1):
            line = lines[number - 1]
            if not line.strip() or _indent(line) >= depth:
                continue
            if found := _DEFINED.match(line):
                names.append(found[1] or found[2])
                break
            depth = _indent(line)
            if depth == 0:
                break
    for number in range(start, min(end, len(lines)) + 1):
        if (found := _DEFINED.match(lines[number - 1])) and (found[1] or found[2]) not in names:
            names.append(found[1] or found[2])
    return names


def _places(old: list[str], new: list[str]) -> tuple[list[dict], int, int]:
    """Where `new` differs from `old`, in line numbers of `new`, and the lines added and removed."""
    added = removed = 0
    spans: list[list[int]] = []
    for op, a, b, c, d in difflib.SequenceMatcher(None, old, new).get_opcodes():
        if op == "equal":
            continue
        added += d - c
        removed += b - a
        start, end = c + 1, max(d, c + 1)
        while start < end and not new[start - 1].strip():
            start += 1
        while end > start and not new[end - 1].strip():
            end -= 1
        if new:
            start, end = min(start, len(new)), min(end, len(new))
        if spans and start - spans[-1][1] <= _NEAR:
            spans[-1][1] = max(end, spans[-1][1])
        else:
            spans.append([start, end])
    return [{"start": s, "end": e, "names": _names_at(new, s, e)} for s, e in spans[:MAX_PLACES]], added, removed


def _read(path: Path) -> str | None:
    try:
        if path.stat().st_size > MAX_SCANNED_BYTES:
            return None
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def _imports(path: str) -> re.Pattern | None:
    """Matches a line that brings in the file at `path`, however it is written."""
    file = PurePosixPath(path)
    if file.suffix not in _CODE:
        return None
    name = file.stem
    if name in ("__init__", "index", "mod"):
        name = file.parent.name
    if not name:
        return None
    word = re.escape(name)
    if file.suffix in (".py", ".pyi"):
        return re.compile(
            rf"^\s*(?:from\s+[\w.]*(?<![\w]){word}\s+import\b|import\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*(?:[\w]+\.)*{word}(?![\w])"
            rf"|from\s+[\w.]+\s+import\s+[^#\n]*(?<![\w]){word}(?![\w]))", re.MULTILINE)
    # A quoted path that ends in the file's name: import, require, src, href, @import, #include.
    return re.compile(
        rf"^.*(?:import|require|from|src|href|include|url|use).*[\"'(<](?:[^\"'()<>\s]*/)?{word}(?:\.\w+)?[\"')>]", re.MULTILINE)


def measure(base: Path, written: dict[Path, str | None]) -> dict:
    """The facts about a change. `written` maps each written file to what it held before; None for a new one."""
    base = base.resolve()
    files: list[dict] = []
    for path, old in written.items():
        try:
            name = path.resolve().relative_to(base).as_posix()
            new = path.read_text(errors="replace")
        except (OSError, ValueError):
            continue
        if old == new:
            continue
        places, added, removed = _places((old or "").splitlines(), new.splitlines())
        # An empty file was only put there ahead of the work.
        files.append({"path": name, "is_new": not old, "added": added, "removed": removed, "places": places})
    if not files:
        return {}

    changed = {f["path"] for f in files}
    patterns = [p for f in files if not f["is_new"] and not is_test_file(f["path"]) and (p := _imports(f["path"]))]
    total, others, users = 0, 0, []
    for name in _list_files(base)[:MAX_SCANNED]:
        file = PurePosixPath(name)
        if file.suffix not in _CODE or file.name.lower() in GENERATED_NAMES:
            continue
        text = _read(base / name)
        if text is None:
            continue
        if not is_test_file(name):
            total += len(text.splitlines())
        if name in changed:
            continue
        others += 1
        # Nobody imports on a line this long; it is minified code, and slow to search.
        text = "\n".join(line for line in text.splitlines() if len(line) < 400)
        if not is_test_file(name) and any(p.search(text) for p in patterns):
            users.append(name)

    # Tests are left out of the size: many of them make a change safer, not larger.
    work = [f for f in files if not is_test_file(f["path"])]
    lines = sum(max(f["added"], f["removed"]) for f in work)
    touched = sum(max(f["added"], f["removed"]) for f in work if PurePosixPath(f["path"]).suffix in _CODE)
    fresh = not others and all(f["is_new"] for f in files)
    # Of the project's code as it is now, without tests; says nothing about a new project.
    percent = None if fresh or not total or not touched else min(100.0, round(100 * touched / total, 1))
    if len(files) > 10 or lines > 400 or len(users) > 10:
        level = "large"
    elif len(work) <= 3 and lines <= 80 and len(users) <= 3 and (lines <= 20 or (percent or 0) < 25):
        level = "small"
    else:
        level = "medium"
    return {
        "files": files,
        "size": {
            "level": level, "files": len(files),
            "added": sum(f["added"] for f in files), "removed": sum(f["removed"] for f in files),
            "percent": percent, "new_project": fresh,
        },
        "used_by": sorted(users)[:MAX_USERS], "used_by_count": len(users),
        # A test file that only gained lines still tests what it did before.
        "tests_added": [f["path"] for f in files if not f["removed"] and is_test_file(f["path"])],
        "tests_changed": [f["path"] for f in files if f["removed"] and is_test_file(f["path"])],
    }


def locate(where: str, files: list[dict]) -> list[dict]:
    """The places a reviewer named ("todo.py: add, show; app.js"), as far as this change really holds them."""
    found: list[dict] = []
    for part in re.split(r"[;；]", where):
        path, _, rest = part.partition(":") if ":" in part else part.partition("：")
        path = path.strip(" `*./").strip()
        file = next((f for f in files if f["path"].lstrip("./") == path), None) or next(
            (f for f in files if path and f["path"].endswith("/" + path)), None)
        if file is None or any(p["path"] == file["path"] for p in found):
            continue
        wanted = set(re.findall(r"[A-Za-z_$][\w$]*", rest))
        places = [p for p in file["places"] if wanted & set(p["names"])] or file["places"]
        found.append({
            "path": file["path"], "is_new": file["is_new"],
            "places": [{**p, "names": [n for n in p["names"] if n in wanted] or p["names"]} for p in places],
        })
    return found
