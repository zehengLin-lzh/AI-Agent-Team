"""Asking the user before a project's tests are run, and telling the reviewer how they went."""
import asyncio
import json

import pytest

from agent_team.agents import runner
from agent_team.agents.definitions import AGENT_REGISTRY_MAP, COMPLEX_PHASE_ORDER, MEDIUM_PHASE_ORDER
from agent_team.agents.runner import TESTS_ALLOWED, TESTS_REFUSED, AgentTeam
from agent_team.agents.task_graph import AgentConfig, GraphExecutor, TaskGraph, TaskNode
from agent_team.domains import get_domain_for_task
from agent_team.files.testrun import TestReport, sandbox_works

pytestmark = pytest.mark.skipif(not sandbox_works(), reason="no macOS sandbox here")

WORK = ("--- FILE: calc.py ---\ndef add(a, b):\n    return a + b\n--- END FILE ---\n"
        "--- FILE: tests/test_calc.py ---\nimport unittest\nfrom calc import add\n\n"
        "class T(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(1, 2), 3)\n--- END FILE ---\n")


class Emitter:
    def __init__(self, *answers):
        self.events, self.answers = [], list(answers)

    async def emit(self, kind, data):
        self.events.append((kind, data))

    async def receive(self):
        return {"content": self.answers.pop(0)}

    def of(self, kind):
        return [data for k, data in self.events if k == kind]


class Consent:
    original = None

    def __init__(self, state=""):
        self.state = state

    def get(self):
        return self.state

    def set(self, answer):
        self.state = answer


def team_in(folder, emitter, consent, outputs, request="add two numbers"):
    team = AgentTeam(emitter, execution_path=str(folder), tests=consent)
    team._domain = get_domain_for_task("write code", mode=None)
    team.original_plan = request
    team.told = []

    async def run_agent(agent, extra_instruction="", **_):
        team.told.append((agent, extra_instruction))
        return outputs[agent]
    team.run_agent = run_agent
    return team


def run_graph(team):
    graph = TaskGraph()
    graph.add_node(TaskNode(id="e", config=AgentConfig(agent_id="EXEC_KAI", stage="executor")))
    graph.add_node(TaskNode(id="r", config=AgentConfig(agent_id="REV_QUINN", stage="reviewer"), depends_on=["e"]))
    asyncio.run(GraphExecutor(team, graph).execute())


OUT = {"EXEC_KAI": WORK, "REV_QUINN": "Summary: x\nVerdict: APPROVED"}


def test_asked_once_then_run_and_told_to_the_reviewer(tmp_path):
    emitter, consent = Emitter(TESTS_ALLOWED), Consent()
    team = team_in(tmp_path, emitter, consent, OUT)
    run_graph(team)
    [asked] = emitter.of("waiting_for_user")
    assert asked["about"] == "tests" and asked["questions"][0]["options"] == [TESTS_ALLOWED, TESTS_REFUSED]
    assert consent.state == "yes"
    assert [t["status"] for t in emitter.of("tests")] == ["running", "passed"]
    assert "PASSED (1 passed, 0 failed)" in dict(team.told)["REV_QUINN"]
    assert list(tmp_path.iterdir()) == []

    again = Emitter()
    run_graph(team_in(tmp_path, again, consent, OUT))
    assert not again.of("waiting_for_user") and again.of("tests")[-1]["status"] == "passed"


def test_asked_with_the_plan_when_the_request_speaks_of_tests(tmp_path):
    emitter = Emitter(TESTS_REFUSED)
    team = team_in(tmp_path, emitter, Consent(), OUT, request="加一个函数，再补测试")
    run_graph(team)
    kinds = [kind for kind, data in emitter.events if kind in ("waiting_for_user", "stage")]
    assert kinds[0] == "waiting_for_user"           # before the build, while the user is there


@pytest.mark.parametrize("answer", [TESTS_REFUSED, "嗯", ""])
def test_anything_but_a_yes_runs_nothing(tmp_path, monkeypatch, answer):
    async def never(self):
        raise AssertionError("the tests were run")
    monkeypatch.setattr(runner.TestRun, "run", never)
    emitter, consent = Emitter(answer), Consent()
    team = team_in(tmp_path, emitter, consent, OUT)
    run_graph(team)
    assert consent.state == "no"
    assert emitter.of("tests")[-1]["reason"] == "refused"
    assert "chose not to have them run" in dict(team.told)["REV_QUINN"]


def test_a_run_with_nobody_to_ask_never_runs_them(tmp_path):
    emitter = Emitter()
    team = team_in(tmp_path, emitter, None, OUT)
    run_graph(team)
    assert not emitter.of("tests") and dict(team.told)["REV_QUINN"] == ""


def test_the_second_look_gets_a_result_of_its_own(tmp_path):
    emitter = Emitter()
    broken = WORK.replace("a + b", "a - b")
    outputs = {"EXEC_KAI": broken, "REV_QUINN": "Verdict: NEEDS WORK\nFIX_REQUIRED: add"}
    team = team_in(tmp_path, emitter, Consent("yes"), outputs)
    graph = TaskGraph()
    graph.add_node(TaskNode(id="e", config=AgentConfig(agent_id="EXEC_KAI", stage="executor")))
    graph.add_node(TaskNode(id="r", config=AgentConfig(agent_id="REV_QUINN", stage="reviewer"), depends_on=["e"]))
    asyncio.run(GraphExecutor(team, graph).execute())
    outputs["EXEC_KAI"] = WORK
    fixed = asyncio.run(team.fix_after_review(graph, broken))
    assert "a + b" in fixed
    assert [t["status"] for t in emitter.of("tests")] == ["running", "failed", "running", "passed"]
    assert "FAILED" in team.told[1][1] and "PASSED" in team.told[-1][1]


def test_one_agent_reviews():
    for orders in (MEDIUM_PHASE_ORDER, COMPLEX_PHASE_ORDER):
        assert all(order[-1] == ["REV_QUINN"] for order in orders.values())
    assert "REV_LENA" in AGENT_REGISTRY_MAP      # old runs still show her name


def test_the_answer_belongs_to_the_project(tmp_path):
    from agent_team.projects.service import ProjectService
    from agent_team.projects.store import ProjectStore

    service = ProjectService(ProjectStore(tmp_path / "p.db"))
    (tmp_path / "shop").mkdir()
    project, _ = asyncio.run(service.add_local(str(tmp_path / "shop")))
    assert service.describe(project)["run_tests"] == ""

    class Task:
        project_id, repo_path, repo_subdir, execution_path = project.id, None, "", str(tmp_path / "shop")
    consent = service.test_consent(Task)
    consent.set("yes")
    assert service.describe(service.get(project.id))["run_tests"] == "yes"
    assert service.set_run_tests(project.id, False).run_tests == "no" and consent.get() == "no"
    service.store.delete_project(project.id)
    assert consent.get() == "no"
    Task.project_id = None
    assert service.test_consent(Task) is None
