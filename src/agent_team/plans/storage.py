"""Plan storage and retrieval."""
import json
import os
import re
from datetime import datetime
from pathlib import Path
from agent_team.config import PLAN_DIR_ENV, CONFIG_FILE, DEFAULT_PLAN_DIR

def _get_plan_dir() -> Path:
    env_dir = os.getenv(PLAN_DIR_ENV)
    if env_dir:
        return Path(env_dir).expanduser()
    if CONFIG_FILE.exists():
        try:
            data = json.loads(CONFIG_FILE.read_text())
            plan_dir = data.get("plan_dir")
            if plan_dir:
                return Path(plan_dir).expanduser()
        except Exception:
            pass
    return DEFAULT_PLAN_DIR

def _slugify_title(title: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", title.strip().lower()).strip("-")
    return slug[:80] or "plan"

def save_plan_markdown(
    title: str,
    plan_text: str,
    execution_path: str | None,
    mode: str,
) -> Path:
    plan_dir = _get_plan_dir()
    plan_dir.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    slug = _slugify_title(title)
    filename = f"{timestamp}_{slug}.md"
    path = plan_dir / filename
    iso_ts = datetime.now().isoformat(timespec="seconds")
    header = [
        f"# {title}",
        "",
        f"- Timestamp: {iso_ts}",
        f"- Mode: {mode}",
        f'- Execution path: {execution_path or "(none)"}',
        "",
        "---",
        "",
    ]
    content = "\n".join(header) + plan_text
    path.write_text(content)
    return path
