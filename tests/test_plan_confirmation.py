"""The user accepts the plan before anything is built."""
import pytest

from agent_team.agents.runner import PLAN_ACCEPTED, PLAN_KEPT, AgentTeam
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
    assert asked["questions"][0]["options"] == [PLAN_ACCEPTED, PLAN_KEPT]     # a client that only knows questions can answer too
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
    (asked,) = client.of("waiting_for_user")
    assert asked["question"].startswith("No plan was written")
    assert asked["questions"][0]["options"] == [PLAN_ACCEPTED]     # there is no plan to keep


@pytest.mark.asyncio
async def test_the_plan_can_be_all_that_is_wanted():
    client = Client("Add the export", PLAN_KEPT)
    team, ran = team_with(client, {"PLANNER": ["1. A file", "1. A file\n2. Export"]}, confirm_plan=True)
    team._stage_names = ["thinker", "planner", "executor", "reviewer"]
    graph = graph_of("planner", "executor", "reviewer")
    await GraphExecutor(team, graph).execute()

    assert [name for name, _ in ran] == ["PLANNER", "PLANNER"]
    assert graph.stage_output("planner") == "1. A file\n2. Export"
    assert team.plan_only
    assert client.of("stages") == [{"type": "stages", "stages": ["thinker", "planner"]}]
    team._graph = graph
    assert team._stage_without_result() is None        # the plan is the result


@pytest.mark.asyncio
async def test_a_planner_whose_model_failed_ends_the_run():
    """With a wrong key every agent fails: asking whether to build without a plan led nowhere."""
    client = Client()
    team, ran = team_with(client, {"PLANNER": [""]}, confirm_plan=True)
    team._stage_names, team._failed_agents = ["planner", "executor", "reviewer"], {"PLANNER"}
    graph = team._graph = graph_of("planner", "executor", "reviewer")
    await GraphExecutor(team, graph).execute()

    assert client.of("waiting_for_user") == []
    assert [name for name, _ in ran] == ["PLANNER"]
    assert team._stage_without_result() == "planner"   # and so the run is reported as failed


@pytest.mark.asyncio
async def test_a_failed_turn_is_remembered_until_the_agent_succeeds(monkeypatch):
    from agent_team.agents import runner
    answers = [("", True), ("1. A file", False)]

    async def stream_llm(emitter=None, agent_name="", **_):
        text, failed = answers.pop(0)
        if failed:
            await emitter.emit("error", {"agent": agent_name, "content": "API error (401)"})
        return text

    monkeypatch.setattr(runner, "stream_llm", stream_llm)
    client = Client()
    team = AgentTeam(client)
    await team.run_agent("PLAN_ATLAS")
    assert team._failed_agents == {"PLAN_ATLAS"} and len(client.of("error")) == 1
    await team.run_agent("PLAN_ATLAS")
    assert team._failed_agents == set()


@pytest.mark.parametrize("request_text, language", [
    ("给 todo.py 加一个 complete(item_id) 函数，再补测试。", "Chinese"),
    ("只出计划：把待办改成存到 SQLite", "Chinese"),
    ("todo.py にタグを追加してテストも書いてください", "Japanese"),
    ("todo.py 에 태그 기능을 추가해 주세요", "Korean"),
    ("Translate the title '待办事项' into English and add a test for it", None),
    ("Add tags to todo.py", None),
    ("", None),
])
def test_the_language_to_write_in_is_named_when_the_script_tells(request_text, language):
    from agent_team.agents.closing import request_language, write_in
    assert request_language(request_text) == language
    assert (f"write in {language}" in write_in(request_text)) if language else write_in(request_text) == ""


@pytest.mark.asyncio
async def test_agents_are_told_the_language_except_those_that_may_ask_first(monkeypatch):
    from agent_team.agents import runner
    told = {}

    async def stream_llm(messages=None, agent_name="", **_):
        told[agent_name] = messages[-1]["content"]
        return "ok"

    monkeypatch.setattr(runner, "stream_llm", stream_llm)
    team = AgentTeam(Client())
    team.original_plan = "给 todo.py 加标签功能"
    for agent in ("ORCH_LUMUSI", "THINK_SOREN", "EXEC_KAI"):
        await team.run_agent(agent)
    assert "write in Chinese" in told["THINK_SOREN"] and "write in Chinese" in told["EXEC_KAI"]
    assert "write in Chinese" not in told["ORCH_LUMUSI"]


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
