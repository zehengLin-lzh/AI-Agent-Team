"""AGENT_TEAM_DATA_HOME moves everything that gets written out of the code folder."""
import importlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parent.parent

PROBE = """
import json
from agent_team import config
from agent_team.llm import keys
from agent_team.mcp.config import MCPConfig
from agent_team.skills.registry import SkillRegistry
from agent_team.plans.storage import _get_plan_dir
from agent_team.files.writer import _resolve_base_dir

keys.save_key("groq", "test-value-not-a-real-key")
registry = SkillRegistry()
print(json.dumps({
    "state": str(config.STATE_ROOT),
    "repo": str(config.REPO_ROOT),
    "env": str(keys.ENV_FILE),
    "mcp": str(MCPConfig().config_path),
    "data": str(config.DATA_DIR),
    "tasks_db": str(config.TASKS_DB_PATH),
    "worktrees": str(config.WORKTREES_DIR),
    "memory_db": str(config.MEMORY_DB_PATH),
    "plans": str(_get_plan_dir()),
    "skills": str(registry.skills_dir),
    "builtin": str(registry.builtin_dir),
    "skill_names": sorted(registry.skills),
    "output": str(_resolve_base_dir(None)),
}))
"""


def _probe(tmp_path, home: Path | None) -> dict:
    env = {
        "PATH": "/usr/bin:/bin",
        "PYTHONPATH": str(REPO / "src"),
        "HOME": str(tmp_path / "home"),
    }
    if home is not None:
        env["AGENT_TEAM_DATA_HOME"] = str(home)
    out = subprocess.run(
        [sys.executable, "-c", PROBE], env=env, capture_output=True, text=True, check=True
    )
    return json.loads(out.stdout.strip().splitlines()[-1])


class TestDataHome:
    def test_everything_written_goes_to_the_data_home(self, tmp_path):
        home = tmp_path / "state"
        got = _probe(tmp_path, home)
        home = home.resolve()

        assert got["state"] == str(home)
        assert got["repo"] == str(REPO)
        assert got["env"] == str(home / ".env")
        assert got["mcp"] == str(home / "mcp.json")
        assert got["data"] == str(home / "data")
        assert got["tasks_db"] == str(home / "data" / "tasks.db")
        assert got["worktrees"] == str(home / "data" / "worktrees")
        assert got["memory_db"] == str(home / "data" / "memory.db")
        assert got["plans"] == str(home / "plans")
        assert got["skills"] == str(home / "skills")
        assert got["output"] == str(home / "output")
        # The key was saved there, not in the checkout.
        assert "GROQ_API_KEY=" in (home / ".env").read_text()

    def test_builtin_skills_still_load_from_the_code(self, tmp_path):
        got = _probe(tmp_path, tmp_path / "state")
        assert got["builtin"] == str(REPO / "skills")
        assert len(got["skill_names"]) >= 5

    def test_a_user_skill_overrides_a_builtin_of_the_same_name(self, tmp_path):
        from agent_team.skills.registry import SkillRegistry
        from agent_team.skills.types import Skill

        builtin, user = tmp_path / "builtin", tmp_path / "user"
        mine = Skill(name="shared", description="mine", mode="all", instructions="x", allowed_agents=["EXECUTOR"])
        theirs = Skill(name="shared", description="shipped", mode="all", instructions="y", allowed_agents=["EXECUTOR"])
        SkillRegistry(skills_dir=builtin).stage_candidate(theirs)
        SkillRegistry(skills_dir=builtin).approve_pending("shared")
        SkillRegistry(skills_dir=user).stage_candidate(mine)
        SkillRegistry(skills_dir=user).approve_pending("shared")

        registry = SkillRegistry(skills_dir=user, builtin_dir=builtin)
        assert registry.skills["shared"].description == "mine"
        assert SkillRegistry(skills_dir=builtin).skills["shared"].description == "shipped"


class TestDefaultsUnchanged:
    def test_without_the_variable_state_lives_in_the_checkout(self, monkeypatch):
        monkeypatch.delenv("AGENT_TEAM_DATA_HOME", raising=False)
        from agent_team import config

        fresh = importlib.reload(config)
        try:
            assert fresh.STATE_ROOT == REPO
            assert fresh.ENV_FILE == REPO / ".env"
            assert fresh.MCP_CONFIG_FILE == REPO / "mcp.json"
            assert fresh.DATA_DIR == REPO / "data"
            assert fresh.DEFAULT_PLAN_DIR == REPO / "plans"
            assert fresh.USER_SKILLS_DIR == fresh.BUILTIN_SKILLS_DIR == REPO / "skills"
            assert fresh.DEFAULT_OUTPUT_DIR == REPO
        finally:
            importlib.reload(config)

    def test_registry_reads_one_folder_by_default(self):
        from agent_team.skills.registry import SkillRegistry

        registry = SkillRegistry()
        assert registry.skills_dir == REPO / "skills"
        assert registry.builtin_dir is None


class TestSeededMcpConfig:
    def _seed(self, monkeypatch, tmp_path, example: dict | None):
        from agent_team import config
        from agent_team.mcp import config as mcp_config

        code, state = tmp_path / "code", tmp_path / "state"
        code.mkdir()
        if example is not None:
            (code / "mcp.json.example").write_text(json.dumps(example))
        monkeypatch.setattr(config, "REPO_ROOT", code)
        monkeypatch.setattr(config, "STATE_ROOT", state)
        monkeypatch.setattr(config, "MCP_CONFIG_FILE", state / "mcp.json")
        return mcp_config, state / "mcp.json"

    EXAMPLE = {"mcpServers": {
        "sqlite": {"command": "uvx", "args": ["mcp-server-sqlite"], "enabled": True},
        "git": {"command": "uvx", "args": ["mcp-server-git"], "enabled": False},
        "filesystem": {"command": "npx", "args": ["-y", "x"], "enabled": True},
        "local-db": {"command": "uv", "args": ["run", "--directory", "/path/to/your/x"]},
        "needs-key": {"command": "uvx", "args": ["y"], "env": {"SOME_KEY": "${SOME_KEY}"}},
    }}

    def test_a_new_install_gets_the_servers_it_can_run(self, monkeypatch, tmp_path):
        mcp_config, target = self._seed(monkeypatch, tmp_path, self.EXAMPLE)
        assert mcp_config.seed_default_config() is True
        servers = json.loads(target.read_text())["mcpServers"]
        assert set(servers) == {"sqlite", "git"}
        assert servers["git"]["enabled"] is False
        loaded = mcp_config.MCPConfig()
        assert set(loaded.servers) == {"sqlite", "git"}

    def test_an_existing_config_is_left_alone(self, monkeypatch, tmp_path):
        mcp_config, target = self._seed(monkeypatch, tmp_path, self.EXAMPLE)
        target.parent.mkdir()
        target.write_text('{"mcpServers": {}}')
        assert mcp_config.seed_default_config() is False
        assert target.read_text() == '{"mcpServers": {}}'

    def test_nothing_is_seeded_in_a_checkout(self, monkeypatch, tmp_path):
        from agent_team import config

        mcp_config, target = self._seed(monkeypatch, tmp_path, self.EXAMPLE)
        monkeypatch.setattr(config, "STATE_ROOT", config.REPO_ROOT)
        assert mcp_config.seed_default_config() is False
        assert not target.exists()

    def test_no_example_means_no_config(self, monkeypatch, tmp_path):
        mcp_config, target = self._seed(monkeypatch, tmp_path, None)
        assert mcp_config.seed_default_config() is False
        assert not target.exists()


class TestSetupStatus:
    @pytest.fixture
    def client(self):
        from fastapi.testclient import TestClient
        from agent_team.server.app import app

        return TestClient(app)

    def _ollama(self, monkeypatch, up: bool, models=("qwen2.5-coder:7b",)):
        import httpx

        class Fake:
            def __init__(self, *a, **k): pass
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False
            is_closed = False
            async def get(self, url, **k):
                if not up:
                    raise httpx.ConnectError("refused")
                return httpx.Response(200, json={"models": [{"name": m} for m in models]})

        monkeypatch.setattr("agent_team.llm.ollama_provider._shared_client", Fake())

    def test_ollama_active_and_running_is_ready(self, client, monkeypatch):
        self._ollama(monkeypatch, True)
        monkeypatch.setattr("agent_team.server.app.get_active_provider_name", lambda: "ollama")
        body = client.get("/setup-status").json()
        assert body["ready"] is True and body["ollama_running"] is True

    def test_ollama_running_without_a_single_model_is_not_ready(self, client, monkeypatch):
        self._ollama(monkeypatch, True, models=())
        monkeypatch.setattr("agent_team.server.app.get_active_provider_name", lambda: "ollama")
        body = client.get("/setup-status").json()
        assert body["ready"] is False and body["ollama_running"] is True and body["ollama_empty"] is True

    def test_ollama_active_but_not_running_is_not_ready(self, client, monkeypatch):
        self._ollama(monkeypatch, False)
        monkeypatch.setattr("agent_team.server.app.get_active_provider_name", lambda: "ollama")
        body = client.get("/setup-status").json()
        assert body["ready"] is False and body["active_provider"] == "ollama"

    def test_a_cloud_provider_needs_its_key(self, client, monkeypatch):
        from agent_team.llm import keys

        self._ollama(monkeypatch, False)

        class Cloud:
            key_provider = "groq"
            async def health_check(self): return {"status": "error"}

        monkeypatch.setattr("agent_team.server.app.get_active_provider_name", lambda: "groq")
        monkeypatch.setattr("agent_team.server.app.get_provider", lambda *a: Cloud())
        monkeypatch.setattr(keys, "has_key", lambda p: False)
        assert client.get("/setup-status").json()["ready"] is False
        monkeypatch.setattr(keys, "has_key", lambda p: p == "groq")
        body = client.get("/setup-status").json()
        assert body["ready"] is True and body["has_any_key"] is True
