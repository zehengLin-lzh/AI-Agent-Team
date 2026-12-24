"""A review that ends in NEEDS WORK is acted on: the executor fixes, once."""

from __future__ import annotations

import pytest

import agent_team.agents.runner as runner_module
from agent_team.agents.closing import CLOSING_FORMAT, REVIEW_FIX_ROUNDS
from agent_team.agents.runner import AgentTeam
from agent_team.agents.task_graph import AgentConfig, TaskGraph, TaskNode
from agent_team.domains.base import file_artifacts, latest_of_each_file

PACKING = "--- FILE: notes/packing.md ---\n# Packing\nWater: 6 litres\n--- END FILE ---"
SCHEDULE = "--- FILE: notes/schedule.md ---\n# Schedule\nDinner 18:30\n--- END FILE ---"
FIRST = f"{PACKING}\n\n{SCHEDULE}\n\nNext: all files complete"
REVISED = "--- FILE: notes/schedule.md ---\n# Schedule\nDinner 16:30\n--- END FILE ---\n\nNext: all files complete"
OBJECTION = "Dinner is after sunset (17:00).\n\nSummary: 写了两个文档，晚餐排在日落之后。\nVerdict: NEEDS WORK"
SATISFIED = "Dinner is now at 16:30: fixed.\n\nSummary: 写了两个文档，日程已改。\nVerdict: APPROVED"


class Client:
    def __init__(self):
        self.events: list[dict] = []

    async def emit(self, event_type: str, data: dict) -> None:
        self.events.append({"type": event_type, **data})

    def of(self, event_type: str) -> list[dict]:
        return [e for e in self.events if e["type"] == event_type]


@pytest.fixture
def scripted(monkeypatch):
    """The model's answers, in order; every call it received is kept."""
    answers: list[str] = []
    calls: list[dict] = []

    async def fake_stream(system_prompt, messages, **kwargs):
        calls.append({"agent": kwargs.get("agent_name"), "system": system_prompt, "messages": messages})
        return answers.pop(0) if answers else ""

    monkeypatch.setattr(runner_module, "stream_llm", fake_stream)
    return answers, calls


def graph_of(*agents: tuple[str, str, bool]) -> TaskGraph:
    graph = TaskGraph()
    for agent_id, stage, synthesis in agents:
        graph.add_node(TaskNode(
            id=f"{stage}_{agent_id}_{'synthesis' if synthesis else 'think'}",
            config=AgentConfig(agent_id=agent_id, stage=stage, model_tier="fast",
                               temperature=0.3, is_synthesis=synthesis),
        ))
    return graph


GRAPH = (("EXEC_KAI", "executor", False), ("REV_LENA", "reviewer", False),
         ("REV_QUINN", "reviewer", False), ("REV_QUINN", "reviewer", True))


def reviewed_team(review: str, **options) -> tuple[AgentTeam, Client]:
    client = Client()
    team = AgentTeam(client, **options)
    team.original_plan = "写 notes/packing.md 和 notes/schedule.md"
    team.phase_outputs["STAGE_EXECUTOR"] = FIRST
    team.phase_outputs["STAGE_REVIEWER"] = review
    return team, client


class TestAReviewThatAsksForChanges:
    @pytest.mark.asyncio
    async def test_the_executor_revises_and_the_review_is_checked_again(self, scripted):
        answers, calls = scripted
        answers += [REVISED, SATISFIED]
        team, client = reviewed_team(OBJECTION)

        fixed = await team.fix_after_review(graph_of(*GRAPH), FIRST)

        assert [c["agent"] for c in calls] == ["EXEC_KAI", "REV_QUINN"]   # the lead reviewer, once
        # The executor saw its own work, then the review's objection.
        assert calls[0]["messages"][-2] == {"role": "assistant", "content": FIRST}
        assert "Dinner is after sunset" in calls[0]["messages"][-1]["content"]
        # The reviewer was shown its objection and what changed, and still closes with the two lines.
        recheck = calls[1]["messages"][-1]["content"]
        assert "Dinner is after sunset" in recheck and "Dinner 16:30" in recheck
        assert recheck.index("Dinner is after sunset") < recheck.index("Dinner 16:30")
        assert CLOSING_FORMAT in calls[1]["system"]

        # What gets written: the untouched file as first written, the other as revised.
        written = {a.file_path: a.content.strip() for a in latest_of_each_file(file_artifacts(fixed))}
        assert written == {
            "notes/packing.md": "# Packing\nWater: 6 litres",
            "notes/schedule.md": "# Schedule\nDinner 16:30",
        }
        assert team.phase_outputs["STAGE_EXECUTOR"] == team.phase_outputs["EXECUTOR"] == fixed
        # The run now ends on the second review's words.
        assert runner_module.parse_closing(team.phase_outputs["STAGE_REVIEWER"]) == {
            "summary": "写了两个文档，日程已改。", "verdict": "approved",
        }
        # One line for the page, in a phase it shows under the review.
        assert [(s["phase"], s["message"]) for s in client.of("status")] == [
            ("fix", "The review asked for changes. Fixing them (one round)."),
        ]

    @pytest.mark.asyncio
    async def test_one_round_only(self, scripted):
        answers, calls = scripted
        answers += [REVISED, OBJECTION]            # the second review still objects
        team, _ = reviewed_team(OBJECTION)
        graph = graph_of(*GRAPH)

        fixed = await team.fix_after_review(graph, FIRST)
        again = await team.fix_after_review(graph, fixed)

        assert REVIEW_FIX_ROUNDS == 1 and len(calls) == 2 and again == fixed
        assert runner_module.parse_closing(team.phase_outputs["STAGE_REVIEWER"])["verdict"] == "needs_work"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("review, options", [
        ("Summary: 写了两个文档。\nVerdict: APPROVED", {}),
        ("Both files read well.", {}),                 # no verdict at all
        (OBJECTION, {"plan_only": True}),
        ("", {}),
    ])
    async def test_nothing_happens_without_an_objection(self, scripted, review, options):
        _, calls = scripted
        team, client = reviewed_team(review, **options)

        assert await team.fix_after_review(graph_of(*GRAPH), FIRST) == FIRST
        assert calls == [] and client.events == []

    @pytest.mark.asyncio
    async def test_an_executor_that_answers_nothing_keeps_its_first_work(self, scripted):
        _, calls = scripted                           # no answers: the revision comes back empty
        team, _ = reviewed_team(OBJECTION)

        assert await team.fix_after_review(graph_of(*GRAPH), FIRST) == FIRST
        assert [c["agent"] for c in calls] == ["EXEC_KAI"]     # nothing to check again
        assert team.phase_outputs["STAGE_REVIEWER"] == OBJECTION
        assert team.phase_outputs["EXEC_KAI"] == FIRST

    @pytest.mark.asyncio
    async def test_a_run_with_no_reviewer_is_left_alone(self, scripted):
        _, calls = scripted
        team, _ = reviewed_team(OBJECTION)
        assert await team.fix_after_review(graph_of(("EXEC_KAI", "executor", False)), FIRST) == FIRST
        assert calls == []


ANSWER = "假设：你想独立发布。\n\n1. 先确认收益。\n2. 再拆模块。\n\n说明：这是通用做法。"
SHORTER = "1. 先确认收益。\n2. 再拆模块。"
TOO_LONG = "加上开头的假设和结尾的说明，超过了两句。\n\nSummary: 给出了分阶段建议，但超过了两句话。\nVerdict: NEEDS WORK"
NOW_FINE = "现在正好两句。\n\nSummary: 用两句话给出了分阶段建议。\nVerdict: APPROVED"
ANSWER_GRAPH = (("PLAN_ATLAS", "planner", False), ("REV_LENA", "reviewer", False),
                ("REV_QUINN", "reviewer", True))


def answered_team(review: str) -> tuple[AgentTeam, Client]:
    client = Client()
    team = AgentTeam(client)
    team.original_plan = "用两句话说怎么拆微服务"
    team.phase_outputs["STAGE_PLANNER"] = ANSWER
    team.phase_outputs["STAGE_REVIEWER"] = review
    return team, client


class TestAnAnswerTheReviewSendsBack:
    """Seen in two real runs: a question ended on "needs work" with nobody acting on it."""

    @pytest.mark.asyncio
    async def test_the_answer_is_written_again_and_checked_again(self, scripted):
        answers, calls = scripted
        answers += [SHORTER, NOW_FINE]
        team, client = answered_team(TOO_LONG)

        final = await team.revise_answer_after_review(graph_of(*ANSWER_GRAPH), ANSWER)

        assert final == SHORTER                      # the new answer replaces the first
        assert [c["agent"] for c in calls] == ["PLAN_ATLAS", "REV_QUINN"]
        # Its writer saw its own answer, then the objection, and is told the new one stands alone.
        assert calls[0]["messages"][-2] == {"role": "assistant", "content": ANSWER}
        told = calls[0]["messages"][-1]["content"]
        assert "超过了两句" in told and "stand on its own" in told
        # The reviewer checks the new answer against its own objection.
        recheck = calls[1]["messages"][-1]["content"]
        assert recheck.index("超过了两句") < recheck.index(SHORTER)
        assert team.phase_outputs["STAGE_PLANNER"] == team.phase_outputs["PLANNER"] == SHORTER
        assert runner_module.parse_closing(team.phase_outputs["STAGE_REVIEWER"]) == {
            "summary": "用两句话给出了分阶段建议。", "verdict": "approved",
        }
        assert [(s["phase"], s["message"]) for s in client.of("status")] == [
            ("fix", "The review asked for changes. Writing the answer again (one round)."),
        ]

    @pytest.mark.asyncio
    async def test_one_round_only(self, scripted):
        answers, calls = scripted
        answers += [SHORTER, TOO_LONG, "never asked for"]
        team, _ = answered_team(TOO_LONG)
        graph = graph_of(*ANSWER_GRAPH)

        again = await team.revise_answer_after_review(graph, ANSWER)
        assert await team.revise_answer_after_review(graph, again) == SHORTER
        assert len(calls) == 2
        assert runner_module.parse_closing(team.phase_outputs["STAGE_REVIEWER"])["verdict"] == "needs_work"

    @pytest.mark.asyncio
    async def test_an_approved_answer_is_left_alone(self, scripted):
        _, calls = scripted
        team, client = answered_team(NOW_FINE)
        assert await team.revise_answer_after_review(graph_of(*ANSWER_GRAPH), ANSWER) == ANSWER
        assert calls == [] and client.of("status") == []

    @pytest.mark.asyncio
    async def test_a_writer_that_answers_nothing_keeps_the_first_answer(self, scripted):
        answers, calls = scripted
        answers += ["  "]
        team, _ = answered_team(TOO_LONG)
        assert await team.revise_answer_after_review(graph_of(*ANSWER_GRAPH), ANSWER) == ANSWER
        assert len(calls) == 1
        assert team.phase_outputs["STAGE_REVIEWER"] == TOO_LONG

    @pytest.mark.asyncio
    async def test_a_run_with_no_reviewer_is_left_alone(self, scripted):
        _, calls = scripted
        team, _ = answered_team(TOO_LONG)
        graph = graph_of(("PLAN_ATLAS", "planner", False))
        assert await team.revise_answer_after_review(graph, ANSWER) == ANSWER
        assert calls == []


class TestOneArtifactPerFile:
    def test_the_last_version_of_a_file_is_the_one_kept(self):
        kept = latest_of_each_file(file_artifacts(f"{PACKING}\n\n{SCHEDULE}\n\n{REVISED}"))
        assert [(a.file_path, "16:30" in a.content) for a in kept] == [
            ("notes/packing.md", False), ("notes/schedule.md", True),
        ]

    def test_files_written_once_keep_their_order(self):
        kept = latest_of_each_file(file_artifacts(FIRST))
        assert [a.file_path for a in kept] == ["notes/packing.md", "notes/schedule.md"]


def test_reviewers_are_told_the_files_are_saved_after_the_review():
    """A reviewer cannot see the disk; it used to report the files as not written."""
    assert "saved into the project by the system" in CLOSING_FORMAT
