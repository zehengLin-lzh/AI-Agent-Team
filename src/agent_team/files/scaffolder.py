"""Plan path scaffolding -- create directory/file structure from PLANNER output."""
import re
from pathlib import Path
from agent_team.files.writer import _resolve_base_dir, resolve_inside

# "Step 3: … → src/app/main.py → …"
_STEP_PATH = re.compile(r"Step\s+\d+:.*?\u2192\s*([^\s\u2192,]+)\s*\u2192")
# A line of a drawn file tree: "│   ├── src/app/main.py". The line has to
# start with a tree character; ordinary prose that happens to contain a
# slash ("80/20", "weekly/monthly") is not a path.
_TREE_PATH = re.compile(
    r"^[ \t]*[\u2502\u251c\u2514][\u2502\u251c\u2514\u2500 \t]*([\w.\-/]+(?:/[\w.\-/]+)+/?)",
    re.MULTILINE,
)
_HAS_EXTENSION = re.compile(r"\.\w{1,8}$")


def _looks_like_path(candidate: str) -> bool:
    """A file with an extension, or a folder written with its closing slash."""
    if "/" not in candidate.strip("/"):
        return False
    segments = [seg for seg in candidate.split("/") if seg]
    if any(len(seg) < 2 or seg in ("..",) for seg in segments):
        return False
    return candidate.endswith("/") or bool(_HAS_EXTENSION.search(segments[-1]))


def extract_plan_file_paths(planner_output: str) -> list[str]:
    paths: list[str] = []
    for pattern in (_STEP_PATH, _TREE_PATH):
        for match in pattern.finditer(planner_output):
            candidate = match.group(1).strip()
            if _looks_like_path(candidate) and candidate not in paths:
                paths.append(candidate)
    return paths


def scaffold_plan_paths(
    planner_output: str,
    execution_path: str | None = None,
) -> tuple[list[Path], list[Path]]:
    base_dir = _resolve_base_dir(execution_path)
    created: list[Path] = []
    existing: list[Path] = []
    for raw in extract_plan_file_paths(planner_output):
        target = resolve_inside(base_dir, raw)
        if target is None:
            continue  # would land outside the task's folder
        if target.exists():
            existing.append(target)
        else:
            if raw.endswith("/"):
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.touch()
            created.append(target)
    return created, existing
