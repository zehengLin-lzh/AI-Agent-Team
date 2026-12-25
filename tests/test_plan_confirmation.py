"""The user accepts the plan before anything is built."""
import pytest

from agent_team.agents.runner import PLAN_ACCEPTED, AgentTeam
from agent_team.agents.task_graph import AgentConfig, GraphExecutor, TaskGraph, TaskNode
from tests.test_questions import Client


def graph_of(*stages: str) -> TaskGraph:
    graph, before = TaskGraph(), []
    for stage in stages:
        graph.add_node(TaskNode(id=stage, config=AgentConfig(agent_id=stage.upper(), stage=stage), depends_on=before))
        before = [stage]
    return graph


def team_with(client: Client, outputs: dict[str, list[str]], **options) -> tuple[AgentTeam, list[tuple[str, str]]]:
    """A team whose agents say what they are given, in turn."""
    team, ran = AgentTeam(client, **options), []

    async def run_agent(agent_name, intra_stage_outputs=None, extra_instruction=""):
        ran.append((agent_name, extra_instruction))
        text = outputs.get(agent_name, ["done"]).pop(0)
        team.phase_outputs[agent_name] = text
        return text

    async def as_it_is(agent, output, **_):
        return output

    team.run_agent = run_agent
    team.finish_writing = as_it_is
    return team, ran


@pytest.mark.asyncio
async def test_nothing_is_built_until_the_plan_is_accepted():
    client = Client(PLAN_ACCEPTED)
    team, ran = team_with(client, {"PLANNER": ["1. Add a file"]}, confirm_plan=True)
    before_answer = []
    receive = client.receive

    async def answer():
        before_answer.extend(name for name, _ in ran)
        return await receive()

    client.receive = answer
    await GraphExecutor(team, graph_of("planner", "executor", "reviewer")).execute()

    (asked,) = client.of("waiting_for_user")
    assert asked["about"] == "plan" and asked["agent"] == "PLANNER"
    assert asked["questions"][0]["options"] == [PLAN_ACCEPTED]     # a client that only knows questions can answer too
    assert before_answer == ["PLANNER"]
    assert [name for name, _ in ran] == ["PLANNER", "EXECUTOR", "REVIEWER"]
    assert team.clarifications == []


@pytest.mark.asyncio
async def test_a_change_has_the_plan_written_and_shown_again():
    client = Client("Leave out the {export}", PLAN_ACCEPTED)
    team, ran = team_with(client, {"PLANNER": ["1. Export", "1. No export"]}, confirm_plan=True)
    graph = graph_of("planner", "executor")
    await GraphExecutor(team, graph).execute()

    assert [name for name, _ in ran] == ["PLANNER", "PLANNER", "EXECUTOR"]
    assert "1. Export" in ran[1][1] and "Leave out the {export}" in ran[1][1]
    assert len(client.of("waiting_for_user")) == 2
    # What is built from is the new plan, and the later agents know what was asked for.
    assert graph.stage_output("planner") == team.phase_outputs["STAGE_PLANNER"] == "1. No export"
    assert team.clarifications[0]["answer"] == "Leave out the {export}"


@pytest.mark.asyncio
async def test_a_failed_rewrite_leaves_the_plan_as_it_was():
    client = Client("Shorter", PLAN_ACCEPTED)
    team, _ = team_with(client, {"PLANNER": ["1. Long", ""]}, confirm_plan=True)
    graph = graph_of("planner", "executor")
    await GraphExecutor(team, graph).execute()
    assert graph.stage_output("planner") == "1. Long"


@pytest.mark.asyncio
async def test_an_empty_plan_is_not_built_without_asking():
    client = Client(PLAN_ACCEPTED)
    team, _ = team_with(client, {"PLANNER": [""]}, confirm_plan=True)
    await GraphExecutor(team, graph_of("planner", "executor")).execute()
    assert client.of("waiting_for_user")[0]["question"].startswith("No plan was written")


@pytest.mark.asyncio
@pytest.mark.parametrize("stages, confirm", [
    (("planner", "executor"), False),       # the command line, which has no page to show it on
    (("executor", "reviewer"), True),       # a plan from a discussion was accepted there
    (("planner", "reviewer"), True),        # nothing is built
])
async def test_when_there_is_nothing_to_accept(stages, confirm):
    client = Client()
    team, _ = team_with(client, {}, confirm_plan=confirm)
    await GraphExecutor(team, graph_of(*stages)).execute()
    assert client.of("waiting_for_user") == []
    # Each stage is announced when it starts, before its agent has said anything.
    assert [e["stage"] for e in client.of("stage")] == list(stages)
