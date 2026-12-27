"""Questions agents put to the user: the format, who may ask, and what happens to the answers."""
import asyncio
import json

import pytest

from agent_team.agents.roster import Roster
from agent_team.agents import runner as runner_module
from agent_team.agents.questions import (
    MAX_OPTIONS, MAX_QUESTIONS, NO_MORE_QUESTIONS, clarifications_text, parse_questions,
    questions_as_text, strip_questions,
)
from agent_team.agents.runner import AgentTeam
from agent_team.agents.task_graph import AgentConfig, GraphExecutor, TaskGraph, TaskNode
from agent_team.tasks import TaskManager, TaskStore

BLOCK = """Understanding: a startup idea.

---QUESTIONS---
Q: How much time can you put in?
TYPE: single
- Full time
- Part time
Q: Which markets?
TYPE: multi
- China
- Overseas
---END_QUESTIONS---
"""


class TestParsing:
    def test_reads_single_and_multiple_choice(self):
        assert parse_questions(BLOCK) == [
            {"id": "q1", "text": "How much time can you put in?", "multi": False, "options": ["Full time", "Part time"]},
            {"id": "q2", "text": "Which markets?", "multi": True, "options": ["China", "Overseas"]},
        ]

    @pytest.mark.parametrize("option", [
        "Other", "others", "Other (please specify)", "Other: please describe", "Other option",
        "Something else", "其他", "其它", "其他（请说明）", "其他方式（请直接输入）", "其他方案(自己写)",
        "其他，请说明", "其他。",
    ])
    def test_drops_an_other_choice_the_agent_added_anyway(self, option):
        """Every client already offers a way to type an answer; a second one is noise."""
        text = f"---QUESTIONS---\nQ: Which one?\nTYPE: single\n- First\n- Second\n- {option}\n---END_QUESTIONS---"
        assert parse_questions(text)[0]["options"] == ["First", "Second"]

    @pytest.mark.parametrize("option", [
        "Other files too", "Otherwise keep it", "其他文件也一起改", "其他人审过再合并", "其它模块暂时不动",
    ])
    def test_keeps_an_answer_that_only_starts_like_other(self, option):
        text = f"---QUESTIONS---\nQ: Which one?\nTYPE: single\n- First\n- {option}\n---END_QUESTIONS---"
        assert parse_questions(text)[0]["options"] == ["First", option]

    def test_forgives_the_ways_models_bend_the_format(self):
        text = (
            "--- QUESTIONS ---\n"
            "**Q1: 你能投入多少时间？**\n"
            "Type: Single\n"
            "* 全职\n"
            "a) 兼职\n"
            "- 其他（请说明）\n"
            "- Other\n"
            "\n"
            "Q2：预算？\n"
            "TYPE: text\n"
            "- ignored for a typed answer\n"
            "Q3. No type given\n"
            "1. One\n"
            "2. Two\n"
        )   # no closing marker: the model stopped there
        assert parse_questions(text) == [
            {"id": "q1", "text": "你能投入多少时间？", "multi": False, "options": ["全职", "兼职"]},
            {"id": "q2", "text": "预算？", "multi": False, "options": []},
            {"id": "q3", "text": "No type given", "multi": False, "options": ["One", "Two"]},
        ]

    def test_caps_how_much_can_be_asked(self):
        many = "---QUESTIONS---\n" + "".join(
            f"Q: Question {i}?\n" + "".join(f"- option {j}\n" for j in range(9)) for i in range(9)
        ) + "---END_QUESTIONS---"
        questions = parse_questions(many)
        assert len(questions) == MAX_QUESTIONS
        assert all(len(q["options"]) == MAX_OPTIONS for q in questions)

    def test_the_old_waiting_line_is_one_typed_question(self):
        assert parse_questions("Brief.\n\nWAITING_FOR_USER: Which database?\nAnd which port?\n\nMore.") == [
            {"id": "q1", "text": "Which database?\nAnd which port?", "multi": False, "options": []},
        ]

    def test_nothing_asked(self):
        assert parse_questions("Understanding: clear enough.\nUnknowns: none") == []
        assert parse_questions("---QUESTIONS---\n---END_QUESTIONS---") == []
        assert parse_questions("") == []

    def test_as_text_and_stripped(self):
        questions = parse_questions(BLOCK)
        assert questions_as_text(questions) == (
            "1. How much time can you put in?\n   - Full time\n   - Part time\n"
            "2. Which markets?\n   - China\n   - Overseas"
        )
        assert questions_as_text([{"id": "q1", "text": "Proceed?", "multi": False, "options": []}]) == "Proceed?"
        assert strip_questions(BLOCK) == "Understanding: a startup idea."
        assert strip_questions("Brief.\n\nWAITING_FOR_USER: Which?\n\n") == "Brief."

    def test_what_later_agents_are_told(self):
        rounds = [{"agent": "ORCH_IVOR", "questions": parse_questions(BLOCK), "answer": "Part time; China"}]
        text = clarifications_text(rounds, may_ask=True)
        assert "do not ask about them again" in text
        assert "1. How much time can you put in?" in text and "Part time; China" in text
        assert NO_MORE_QUESTIONS not in text
        assert clarifications_text(rounds, may_ask=False).endswith(NO_MORE_QUESTIONS)
        assert clarifications_text([], may_ask=True) == ""
        assert clarifications_text([], may_ask=False) == NO_MORE_QUESTIONS


class Client:
    """The task's side of the conversation: records events, answers when asked."""

    def __init__(self, *answers: str):
        self.events: list[dict] = []
        self.answers = list(answers)
        self.asked = asyncio.Event()

    async def emit(self, event_type: str, data: dict) -> None:
        self.events.append({"type": event_type, **data})
        if event_type == "waiting_for_user":
            self.asked.set()

    async def receive(self) -> dict:
        return {"content": self.answers.pop(0)}

    def of(self, event_type: str) -> list[dict]:
        return [e for e in self.events if e["type"] == event_type]


def team_with(client: Client) -> tuple[AgentTeam, list[tuple[str, str]]]:
    """A team whose agents are not really run: each re-run is only recorded."""
    team = AgentTeam(client)
    reruns: list[tuple[str, str]] = []

    async def run_agent(agent_name, intra_stage_outputs=None, extra_instruction=""):
        reruns.append((agent_name, extra_instruction))
        return "redone"

    team.run_agent = run_agent
    return team, reruns


class TestAsking:
    @pytest.mark.asyncio
    async def test_asks_with_choices_then_reruns_the_agent(self):
        client = Client("Part time; China")
        team, reruns = team_with(client)

        handled = await team.handle_user_question(BLOCK, "ORCH_IVOR", extra_instruction="Review these.")

        assert handled is True
        (asked,) = client.of("waiting_for_user")
        assert asked["agent"] == "ORCH_IVOR"
        assert [q["text"] for q in asked["questions"]] == ["How much time can you put in?", "Which markets?"]
        assert asked["question"].startswith("1. How much time can you put in?")   # for text-only clients
        assert team.clarifications == [
            {"agent": "ORCH_IVOR", "questions": asked["questions"], "answer": "Part time; China"},
        ]
        assert reruns == [("ORCH_IVOR", "Review these.")]

    @pytest.mark.asyncio
    async def test_output_without_questions_is_left_alone(self):
        client = Client()
        team, reruns = team_with(client)
        assert await team.handle_user_question("Understanding: clear.", "ORCH_IVOR") is False
        assert client.events == [] and reruns == []

    @pytest.mark.asyncio
    async def test_two_agents_of_one_stage_ask_the_user_once(self):
        """Lumusi and Ivor work side by side and both ask: the user sees one ask."""
        client = Client("Part time")
        team, reruns = team_with(client)

        results = await asyncio.gather(
            team.handle_user_question(BLOCK, "ORCH_LUMUSI"),
            team.handle_user_question(BLOCK, "ORCH_IVOR"),
        )

        assert results == [True, True]
        assert len(client.of("waiting_for_user")) == 1
        assert len(team.clarifications) == 1
        # Both redo their work, now that the answer is known.
        assert sorted(name for name, _ in reruns) == ["ORCH_IVOR", "ORCH_LUMUSI"]

    @pytest.mark.asyncio
    async def test_a_later_round_of_the_same_stage_does_not_ask_again(self):
        client = Client("Part time")
        team, reruns = team_with(client)
        await team.handle_user_question(BLOCK, "ORCH_IVOR")
        assert team._may_ask("ORCH_LUMUSI") is False

        # The discussion round asks all the same: it is re-run with the answers instead.
        await team.handle_user_question(BLOCK, "ORCH_LUMUSI")
        assert len(client.of("waiting_for_user")) == 1

    @pytest.mark.asyncio
    async def test_only_the_stages_that_settle_the_work_may_ask(self):
        client = Client("a", "b")
        team, reruns = team_with(client)

        assert await team.handle_user_question(BLOCK, "THINK_SOREN") is False
        assert await team.handle_user_question(BLOCK, "REV_QUINN") is False
        assert client.events == [] and reruns == []

        assert await team.handle_user_question(BLOCK, "ORCH_IVOR") is True
        assert await team.handle_user_question(BLOCK, "PLAN_ATLAS") is True
        assert [e["agent"] for e in client.of("waiting_for_user")] == ["ORCH_IVOR", "PLAN_ATLAS"]
        # The task's allowance is used up.
        assert team._may_ask("PLANNER") is False and team._may_ask("ORCHESTRATOR") is False


class TestAnswersReachTheAgents:
    @pytest.fixture
    def calls(self, monkeypatch):
        seen: list[dict] = []

        async def fake_stream(system_prompt, messages, **kwargs):
            seen.append({"system": system_prompt, "messages": messages, "agent": kwargs.get("agent_name")})
            return "ok"

        monkeypatch.setattr(runner_module, "stream_llm", fake_stream)
        return seen

    @pytest.mark.asyncio
    async def test_an_agent_that_may_ask_is_told_how(self, calls):
        team = AgentTeam(Client())
        team.original_plan = "Give me a startup idea"
        await team.run_agent("ORCH_IVOR")

        assert "---QUESTIONS---" in calls[0]["system"]
        assert not any("USER'S ANSWERS" in m["content"] for m in calls[0]["messages"])

    @pytest.mark.asyncio
    async def test_every_later_agent_gets_the_answers_and_is_told_not_to_ask(self, calls):
        client = Client("Part time; China")
        team = AgentTeam(client)
        team.original_plan = "Give me a startup idea"

        # The orchestrator is re-run with the answer in front of it…
        await team.handle_user_question(BLOCK, "ORCH_IVOR")
        # …and so is everyone after it.
        await team.run_agent("THINK_SOREN")

        for call in calls:
            assert call["messages"][0] == {"role": "user", "content": "Give me a startup idea"}
            answers = call["messages"][1]
            assert answers["role"] == "system"
            assert "Part time; China" in answers["content"]
            assert "How much time can you put in?" in answers["content"]
            assert NO_MORE_QUESTIONS in answers["content"]
            assert "---QUESTIONS---" not in call["system"]
        assert [c["agent"] for c in calls] == ["ORCH_IVOR", "THINK_SOREN"]

    @pytest.mark.asyncio
    async def test_an_agent_that_may_never_ask_is_told_so_from_the_start(self, calls):
        team = AgentTeam(Client())
        team.original_plan = "x"
        await team.run_agent("THINK_SOREN")
        assert calls[0]["messages"][1] == {"role": "system", "content": NO_MORE_QUESTIONS}
        assert "---QUESTIONS---" not in calls[0]["system"]


class TestDiscussionRound:
    @pytest.mark.asyncio
    async def test_a_discussion_node_is_handed_what_its_peers_wrote(self):
        """It was told to "review all perspectives below" and given none."""
        seen: list[tuple[str, str]] = []

        class Team:
            phase_outputs: dict = {}
            roster = Roster()

            async def run_agent(self, agent_id, extra_instruction=""):
                seen.append((agent_id, extra_instruction))
                return f"{agent_id} says hi\n\n---QUESTIONS---\nQ: Which?\n- A\n---END_QUESTIONS---"

            async def handle_user_question(self, output, agent_id, extra_instruction=""):
                return False

            async def send_status(self, *args):
                pass

        graph = TaskGraph()
        for agent in ("ORCH_LUMUSI", "ORCH_IVOR"):
            graph.add_node(TaskNode(id=f"{agent}_think", config=AgentConfig(agent_id=agent, stage="orchestrator")))
        graph.add_node(TaskNode(
            id="discuss",
            config=AgentConfig(agent_id="ORCH_IVOR", stage="orchestrator", extra_instruction="Review all perspectives below."),
            depends_on=["ORCH_LUMUSI_think", "ORCH_IVOR_think"],
            peers=["ORCH_LUMUSI_think", "ORCH_IVOR_think"],
        ))
        await GraphExecutor(Team(), graph).execute()

        think, discuss = seen[:2], seen[2]
        assert [instruction for _, instruction in think] == ["", ""]
        assert discuss[1].startswith("Review all perspectives below.\n\nAll perspectives:\n")
        assert "[Lumusi]:\nORCH_LUMUSI says hi" in discuss[1]
        assert "[Ivor]:\nORCH_IVOR says hi" in discuss[1]
        assert "QUESTIONS" not in discuss[1]      # a peer's questions are not passed around


class TestReplyCarriesAnswers:
    @pytest.mark.asyncio
    async def test_answers_are_kept_with_the_reply(self, tmp_path):
        async def asking(emitter, task):
            await emitter.emit("waiting_for_user", {
                "question": "1. Time?", "agent": "ORCH_IVOR", "questions": parse_questions(BLOCK),
            })
            reply = await emitter.receive()
            await emitter.emit("status", {"message": json.dumps(reply)})
            await emitter.emit("complete", {})

        manager = TaskManager(TaskStore(tmp_path / "tasks.db"), asking)
        task = manager.create("x")
        for _ in range(200):
            if manager.get(task.id).pending_question:
                break
            await asyncio.sleep(0.01)
        assert [q["text"] for q in manager.get(task.id).pending_question["questions"]] == [
            "How much time can you put in?", "Which markets?",
        ]

        answers = [{"question": "How much time can you put in?", "answer": "Part time"}]
        manager.reply(task.id, "Part time", answers)
        for _ in range(200):
            if manager.get(task.id).status.value == "completed":
                break
            await asyncio.sleep(0.01)

        events = manager.events(task.id)
        (reply,) = [e["data"] for e in events if e["type"] == "user_reply"]
        assert reply == {"content": "Part time", "answers": answers}
        # The pipeline itself only needs the text.
        assert json.loads([e["data"]["message"] for e in events if e["type"] == "status"][0]) == {"content": "Part time"}


class TestForReaders:
    """What is kept or shown outside a task's own page is the agent's text, not its notes to the pipeline."""

    PLAN = (
        "[Atlas]\n\n**Execution plan:**\n\nStep 1: Change `todo.py` -> todo.py (MODIFY) -> Executor: EXECUTOR\n\n"
        "---HANDOFF---\n{\n  \"assumptions\": [\"due is a date\"]\n}\n---END_HANDOFF---\n"
    )

    def test_drops_the_handoff_and_the_agents_own_name(self):
        from agent_team.agents.questions import for_readers

        text = for_readers(self.PLAN)
        assert text.startswith("**Execution plan:**")
        assert "HANDOFF" not in text and "assumptions" not in text and "[Atlas]" not in text
        assert "Step 1: Change `todo.py`" in text            # the plan itself is all there

    def test_drops_a_handoff_that_was_cut_off_and_a_questions_block(self):
        from agent_team.agents.questions import for_readers

        assert for_readers("The plan.\n\n---HANDOFF---\n{\"a\": 1") == "The plan."
        assert for_readers("The plan.\n\n--- HANDOFF ---\n{}\n--- END_HANDOFF ---\nAfter.") == "The plan.\n\n\nAfter."
        assert for_readers("Before.\n---QUESTIONS---\nQ: Which?\n- a\n- b\n---END_QUESTIONS---") == "Before."

    def test_drops_the_line_that_says_who_works_next(self):
        from agent_team.agents.questions import for_readers

        assert for_readers("The plan.\n\n-> Routing to: EXECUTOR\n") == "The plan."
        assert for_readers("The plan.\n→ Routing to：EXECUTOR\n\nAfter.") == "The plan.\n\nAfter."
        kept = "Requests are sent on by `router.py`, Routing to: the nearest host."
        assert for_readers(kept) == kept

    @pytest.mark.parametrize("text", [
        "[x] done\n[ ] not done",                       # a checklist is not a name
        "[Read more](https://example.com) first",       # nor is a link
        "See [Atlas] for the plan.",                    # nor a name inside a sentence
        "A plain answer.",
        "",
    ])
    def test_leaves_everything_else_as_it_was(self, text):
        from agent_team.agents.questions import for_readers

        assert for_readers(text) == text

