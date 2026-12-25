"""Agent Team configuration."""
import json
import os
from pathlib import Path

OLLAMA_URL = "http://localhost:11434/api/chat"
OLLAMA_BASE_URL = "http://localhost:11434"
EMBEDDING_MODEL = "nomic-embed-text"

# ── Provider-aware model defaults ──────────────────────────────────────────
# Each provider has different model name formats. Store both and select at runtime.

PROVIDER_MODELS = {
    "ollama": {"fast": "qwen2.5-coder:7b", "reasoning": "qwen3:14b"},
    "openrouter": {
        "fast": "nvidia/nemotron-3.5-lightning:free",
        "reasoning": "nvidia/nemotron-3-ultra-550b-a55b:free",
    },
}

DATA_HOME_ENV = "AGENT_TEAM_DATA_HOME"
_CODE_ROOT = Path(__file__).resolve().parent.parent.parent  # src/agent_team/ → repo root


def _state_root() -> Path:
    """Where files that get written live: API keys, mcp.json, databases, plans.

    The checkout itself by default. A packaged app keeps its code in a
    read-only bundle, so it points AGENT_TEAM_DATA_HOME somewhere writable.
    """
    home = os.environ.get(DATA_HOME_ENV, "").strip()
    return Path(home).expanduser().resolve() if home else _CODE_ROOT


def _detect_provider() -> str:
    """Quick provider detection for config-time defaults."""
    if os.environ.get("OPENROUTER_API_KEY"):
        return "openrouter"
    try:
        env_file = _state_root() / ".env"
        if env_file.exists():
            for line in env_file.read_text().splitlines():
                if line.startswith("OPENROUTER_API_KEY=") and line.split("=", 1)[1].strip():
                    return "openrouter"
    except Exception:
        pass
    return "ollama"

_PROVIDER = _detect_provider()
_models = PROVIDER_MODELS.get(_PROVIDER, PROVIDER_MODELS["ollama"])
MODEL = _models["fast"]
THINKING_MODEL = _models["reasoning"]

# ── Three-tier model routing ────────────────────────────────────────────────
FAST_MODEL = MODEL                  # Chat/ask/orchestrator — lightweight conversation
REASONING_MODEL = THINKING_MODEL    # Thinker/planner/reviewer — logical analysis
CODING_MODEL = THINKING_MODEL        # Executor — use reasoning model for stronger code output

MODEL_ROUTING: dict[str, str | None] = {
    # Legacy agents
    "ORCHESTRATOR": FAST_MODEL,
    "THINKER": REASONING_MODEL,
    "CHALLENGER": REASONING_MODEL,
    "THINKER_REFINED": REASONING_MODEL,
    "PLANNER": REASONING_MODEL,
    "EXECUTOR": CODING_MODEL,
    "REVIEWER": REASONING_MODEL,
    "chat": FAST_MODEL,
    "ask": FAST_MODEL,
    # Named agents (12-agent pipeline)
    "ORCH_LUMUSI": FAST_MODEL,
    "ORCH_IVOR": FAST_MODEL,
    "THINK_SOREN": REASONING_MODEL,
    "THINK_MIKA": REASONING_MODEL,
    "THINK_VERA": REASONING_MODEL,
    "PLAN_ATLAS": REASONING_MODEL,
    "PLAN_NORA": REASONING_MODEL,
    "EXEC_KAI": CODING_MODEL,
    "EXEC_DEV": CODING_MODEL,
    "EXEC_SAGE": CODING_MODEL,
    "REV_QUINN": REASONING_MODEL,
    "REV_LENA": REASONING_MODEL,
}

# ── Scan security ───────────────────────────────────────────────────────────
SENSITIVE_FILE_PATTERNS = [".env", "credentials", "secret", "service_account", "private_key"]
SENSITIVE_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"]
SENSITIVE_CONTENT_RE = r"(?i)(api[_-]?key|secret[_-]?key|password|token|auth[_-]?token|private[_-]?key)\s*[=:]\s*\S+"
# ── Simple-task model routing (all agents use fast model) ──────────────────
SIMPLE_MODEL_ROUTING: dict[str, str] = {
    "ORCHESTRATOR": FAST_MODEL,
    "PLANNER": FAST_MODEL,
    "EXECUTOR": FAST_MODEL,
    "REVIEWER": FAST_MODEL,
}

# ── Medium-task model routing (secondary agents use fast model) ────────────
MEDIUM_MODEL_ROUTING: dict[str, str] = {
    "ORCH_LUMUSI": FAST_MODEL,
    "ORCH_IVOR": FAST_MODEL,
    "THINK_SOREN": REASONING_MODEL,
    "PLAN_ATLAS": REASONING_MODEL,
    "EXEC_KAI": CODING_MODEL,
    "REV_QUINN": REASONING_MODEL,
    "REV_LENA": FAST_MODEL,   # lighter review for medium tasks
}

# ── Task graph routing (Phase 2) ───────────────────────────────────────────
USE_TASK_GRAPH = True   # Use TaskGraph executor; False falls back to legacy loop
DYNAMIC_ROUTING = False  # Use LLM-assisted routing (requires USE_TASK_GRAPH)

MAX_FIX_LOOPS = 3
MAX_TOOL_ROUNDS = 3  # Max tool-call → see-result → reason iterations per agent
MAX_SUBAGENTS_PER_AGENT = 1
SUBAGENT_MAX_INPUT_TOKENS = 2000
SUBAGENT_MAX_OUTPUT_TOKENS = 1000
DISCUSSION_MAX_OUTPUT_TOKENS = 2000
PLAN_DIR_ENV = "AGENT_TEAM_PLAN_DIR"
REPO_ROOT = _CODE_ROOT  # the code: read-only in a packaged app
STATE_ROOT = _state_root()  # everything that gets written
CONFIG_FILE = STATE_ROOT / "agent_team.config.json"
ENV_FILE = STATE_ROOT / ".env"
MCP_CONFIG_FILE = STATE_ROOT / "mcp.json"
# Model sources of your own: one Python file each, loaded when the backend
# starts. Never part of the repository or of a packaged app.
LOCAL_PROVIDERS_DIR = STATE_ROOT / "local_providers"
LOCAL_PROVIDERS_ENV = "AGENT_TEAM_LOCAL_PROVIDERS"  # "off" skips them
# How much of the project's existing files each agent is shown (see
# files/snapshot.py). Files are shown whole or not at all.
PROJECT_CONTEXT_MAX_TOKENS = 8000
DEFAULT_PLAN_DIR = STATE_ROOT / "plans"
DATA_DIR = STATE_ROOT / "data"
BUILTIN_SKILLS_DIR = REPO_ROOT / "skills"
# Skills learned or approved by the user; the same folder unless the code is read-only.
USER_SKILLS_DIR = STATE_ROOT / "skills"
# Where files go when a task names no project folder.
DEFAULT_OUTPUT_DIR = REPO_ROOT if STATE_ROOT == REPO_ROOT else STATE_ROOT / "output"
MEMORY_DB_PATH = DATA_DIR / "memory.db"
SESSIONS_DIR = DATA_DIR / "sessions"
TASKS_DB_PATH = Path(os.getenv("AGENT_TEAM_TASKS_DB") or DATA_DIR / "tasks.db")
# Projects: their rules, documents, artifacts and discussions.
PROJECTS_DB_PATH = Path(os.getenv("AGENT_TEAM_PROJECTS_DB") or DATA_DIR / "projects.db")
# Each isolated task gets a git worktree of the user's repository here.
WORKTREES_DIR = Path(os.getenv("AGENT_TEAM_WORKTREES_DIR") or DATA_DIR / "worktrees")
# Pipelines that may run at once; further tasks wait as "queued".
# Kept low by default because a local Ollama model serves them all.
MAX_CONCURRENT_TASKS = max(1, int(os.getenv("AGENT_TEAM_MAX_CONCURRENT_TASKS", "2")))
MAX_CONTEXT_TOKENS = 24000
MAX_INPUT_LENGTH = 50000
OLLAMA_NUM_CTX = 16384  # Ollama context window — must be set explicitly
                        # 32768 causes timeouts on 14B+ models; 16384 is safe for all

# --- Web search settings ---
WEB_SEARCH_SUMMARIZE: bool = True
WEB_SEARCH_TOP_K: int = 5
WEB_SEARCH_PER_BODY_CHARS: int = 600
WEB_SEARCH_TOTAL_BYTES: int = 3000
