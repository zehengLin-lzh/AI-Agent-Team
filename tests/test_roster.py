"""The team as the user set it up: what is kept, who runs, and what they are told."""
import json

import pytest
from fastapi.testclient import TestClient

from agent_team.agents import roster
from agent_team.agents.complexity import TaskClassification, TaskComplexity
from agent_team.agents.definitions import AgentMode, get_agent_prompt
from agent_team.agents.roster import TEAM, Roster, RosterError
from agent_team.agents.router import TaskRouter
from agent_team.agents.runner import AgentTeam
from agent_team.events import CallbackEmitter
from agent_team.projects import discussions as talk
from agent_team.server.app import app
from agent_team.server.auth import API_TOKEN_ENV


def off(*agents: str) -> Roster:
    team = Roster()
    for agent in agents:
        team = team.changed(agent, off=True)
    return team


def stages(team: Roster, complexity: TaskComplexity, mode=AgentMode.CODING, **options) -> dict[str, list[str]]:
    task = TaskClassification.__new__(TaskClassification)
    object.__setattr__(task, "complexity", complexity)
    graph = TaskRouter().route(task, mode, roster=team, **options)
    found: dict[str, list[str]] = {}
    for node in graph.nodes.values():
        agents = found.setdefault(node.config.stage, [])
        if node.config.agent_id not in agents:
            agents.append(node.config.agent_id)
    return found


class TestWhoRuns:
    def test_an_untouched_team_runs_as_before(self):
        assert stages(Roster(), TaskComplexity.MEDIUM) == {
            "orchestrator": ["ORCH_LUMUSI"], "thinker": ["THINK_SOREN"], "planner": ["PLAN_ATLAS"],
            "executor": ["EXEC_KAI"], "reviewer": ["REV_QUINN"],
        }

    def test_an_agent_that_is_off_is_left_out_of_a_large_task(self):
        ran = stages(off("THINK_MIKA", "THINK_VERA", "EXEC_SAGE"), TaskComplexity.COMPLEX)
        assert ran["thinker"] == ["THINK_SOREN"]
        assert ran["executor"] == ["EXEC_KAI", "EXEC_DEV"]

    def test_the_next_agent_takes_over_when_the_usual_one_is_off(self):
        ran = stages(off("THINK_SOREN", "EXEC_KAI"), TaskComplexity.MEDIUM)
        assert ran["thinker"] == ["THINK_MIKA"] and ran["executor"] == ["EXEC_DEV"]

    @pytest.mark.parametrize("complexity", [TaskComplexity.MEDIUM, TaskComplexity.COMPLEX])
    @pytest.mark.parametrize("mode", list(AgentMode))
    def test_no_stage_goes_missing_whoever_is_the_only_one_left(self, complexity, mode):
        whole = list(stages(Roster(), complexity, mode))
        for left in TEAM:
            team = off(*[a.id for a in TEAM if a.stage == left.stage and a.id != left.id])
            ran = stages(team, complexity, mode)
            assert list(ran) == whole
            if left.stage in ran:
                assert ran[left.stage] == [left.id]

    def test_a_plan_made_earlier_is_still_built(self):
        ran = stages(off("EXEC_KAI"), TaskComplexity.MEDIUM, reuse_plan=True)
        assert ran == {"executor": ["EXEC_DEV"], "reviewer": ["REV_QUINN"]}


class TestWhatTheyAreTold:
    def test_name_and_persona_reach_the_prompt_and_the_file_format_stays(self):
        spec = Roster().changed("EXEC_KAI", name="小凯", persona="Write large, clear text.").spec("EXEC_KAI")
        prompt = get_agent_prompt("EXEC_KAI", AgentMode.CODING, spec=spec)
        assert prompt.startswith("Your name is 小凯. Write large, clear text.")
        assert "END FILE" in prompt and "Kai" not in prompt

    @pytest.mark.parametrize("role", ["ORCHESTRATOR", "PLANNER", "EXECUTOR", "REVIEWER"])
    def test_a_small_task_is_said_to_the_agent_too_once_it_was_changed(self, role):
        plain = get_agent_prompt(role, AgentMode.CODING, "simple")
        assert Roster().stand_in(role) is None
        lead = Roster().lead(role.lower())
        spec = Roster().changed(lead.id, persona="Mind the budget.").stand_in(role)
        assert get_agent_prompt(role, AgentMode.CODING, "simple", spec).startswith(
            f"Your name is {lead.name}. Mind the budget.")
        assert get_agent_prompt(role, AgentMode.CODING, "simple", None) == plain

    @pytest.mark.asyncio
    async def test_a_run_shows_the_name_and_keeps_the_team_it_started_with(self, monkeypatch):
        roster.save(Roster().changed("EXEC_KAI", name="Robin", persona="Prefer short files."))
        team, seen = AgentTeam(CallbackEmitter(on_event=lambda *_: None)), []
        roster.save(Roster())

        async def stream(**asked):
            seen.append(asked)
            return "done"

        monkeypatch.setattr("agent_team.agents.runner.stream_llm", stream)
        for team.complexity, agent in ((TaskComplexity.SIMPLE, "EXECUTOR"), (TaskComplexity.MEDIUM, "EXEC_KAI")):
            await team.run_agent(agent)
        for asked in seen:
            assert asked["display_name"] == "Robin"
            assert "Prefer short files." in asked["system_prompt"]
            assert "Please proceed as Robin." in asked["messages"][-1]["content"]

    def test_discussions_are_answered_by_the_planner_under_their_name(self):
        name, system = talk.system_for(Roster(), in_project=True)
        assert name == "Atlas" and system.startswith("You are Atlas,") and "{agent}" not in system
        name, system = talk.system_for(
            Roster().changed("PLAN_ATLAS", name="May", persona="Think of the cost."), in_project=False)
        assert name == "May" and system.startswith("You are May,") and "Think of the cost." in system
        assert talk.system_for(off("PLAN_ATLAS"), in_project=False)[0] == "Nora"


class TestKept:
    def test_a_team_comes_back_as_it_was_saved(self):
        team = Roster().changed("EXEC_KAI", name="Dev 2").changed("THINK_VERA", off=True)
        roster.save(team)
        assert roster.load() == team

    def test_two_agents_that_swapped_names_are_both_kept(self):
        team = (Roster().changed("EXEC_KAI", name="x").changed("EXEC_DEV", name="Kai").changed("EXEC_KAI", name="Dev"))
        for changes in (team.changes, dict(reversed(team.changes.items()))):
            roster.save(Roster(changes))
            assert roster.load().changes == team.changes

    @pytest.mark.parametrize("text", ["", "{", "[]", '{"NOBODY": {"off": true}, "EXEC_KAI": 3, "EXEC_DEV": {"name": 5}}'])
    def test_a_broken_file_counts_as_no_changes(self, text):
        roster._file().write_text(text)
        assert roster.load() == Roster()

    def test_a_file_that_empties_a_step_is_not_believed(self):
        roster._file().write_text(json.dumps({"REV_QUINN": {"off": True, "name": "Q"}}))
        assert roster.load().changes == {"REV_QUINN": {"name": "Q"}}

    def test_the_last_agent_of_a_step_cannot_be_turned_off(self):
        with pytest.raises(RosterError, match="at least one"):
            off("PLAN_ATLAS", "PLAN_NORA")

    @pytest.mark.parametrize("name", ["Atlas", "atlas", "Team", "[x]", "n" * 25])
    def test_a_name_that_would_confuse_is_refused(self, name):
        with pytest.raises(RosterError):
            Roster().changed("EXEC_KAI", name=name)

    def test_going_back_to_a_name_someone_took_is_refused(self):
        team = Roster().changed("EXEC_KAI", name="Robin").changed("EXEC_DEV", name="Kai")
        with pytest.raises(RosterError):
            team.changed("EXEC_KAI")


class TestApi:
    @pytest.fixture
    def client(self, monkeypatch):
        monkeypatch.delenv(API_TOKEN_ENV, raising=False)
        return TestClient(app)

    def test_change_read_and_reset(self, client):
        assert client.get("/team").json() == {"changes": {}}
        kept = {"changes": {"EXEC_KAI": {"name": "小凯"}}}
        assert client.put("/team/EXEC_KAI", json={"name": " 小凯 "}).json() == kept
        assert client.get("/team").json() == kept
        assert client.delete("/team").json() == client.get("/team").json() == {"changes": {}}

    def test_what_is_refused_changes_nothing(self, client):
        assert client.put("/team/REV_QUINN", json={"off": True}).status_code == 422
        assert client.put("/team/EXEC_KAI", json={"persona": "x" * 1201}).status_code == 422
        assert client.put("/team/REV_LENA", json={"off": True}).status_code == 404
        assert client.get("/team").json() == {"changes": {}}

    def test_the_token_is_needed(self, client, monkeypatch):
        monkeypatch.setenv(API_TOKEN_ENV, "t")
        assert client.get("/team").status_code == 401
        assert client.delete("/team").status_code == 401
