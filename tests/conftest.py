"""Shared test setup.

The suite must behave the same on every machine, so it never loads the
developer's own model sources from local_providers/ (which would also make
"auto" the starting source). Set before anything imports the registry.
"""
import os

import pytest

os.environ["AGENT_TEAM_LOCAL_PROVIDERS"] = "off"
# Nor may it read or replace the model the developer last picked in the app.
os.environ["AGENT_TEAM_REMEMBER_MODEL"] = "off"


@pytest.fixture(autouse=True)
def _default_team(tmp_path, monkeypatch):
    """Nor may the developer's own team of agents show up in a test, or be replaced by one."""
    from agent_team.agents import roster
    monkeypatch.setattr(roster, "_file", lambda: tmp_path / "team.json")
