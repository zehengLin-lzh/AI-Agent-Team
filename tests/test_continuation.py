"""An executor that stops before its files are all written is asked to carry on."""

from __future__ import annotations

import pytest

import agent_team.agents.runner as runner_module
from agent_team.agents.continuation import (
    MAX_CONTINUATIONS, Unfinished, files_named_in, join, unfinished,
)
from agent_team.agents.runner import AgentTeam
from agent_team.domains.base import file_artifacts

def paths(output: str) -> list[str]:
    """The files an answer hands over, as the writer will see them."""
    return [a.file_path for a in file_artifacts(output)]


WEEK = "--- FILE: plan/week1.md ---\n# Week 1\nRun.\n--- END FILE ---"
GEAR = "--- FILE: plan/gear.md ---\n# Gear\nShoes.\n--- END FILE ---"


class TestSpottingAnUnfinishedAnswer:
    def test_a_file_announced_and_not_written(self):
        assert unfinished(f"{WEEK}\n\nNext: plan/gear.md") == Unfinished(
            ("plan/week1.md",), announced="plan/gear.md",
        )

    def test_an_answer_cut_off_inside_a_file(self):
        assert unfinished(f"{WEEK}\n\nNext: plan/gear.md\n--- FILE: plan/gear.md ---\n# Gear\nSho") == Unfinished(
            ("plan/week1.md",), cut_off="plan/gear.md",
        )

    @pytest.mark.parametrize("ending", [
        "Next: all files complete", "Next: All files are complete.", "Next: none", "Next: done",
        "Next: 全部完成", "Next: 无", "", "That is everything.",
        "Next: plan/week1.md",          # a file it has already written
    ])
    def test_a_finished_answer(self, ending):
        assert unfinished(f"{WEEK}\n\n{GEAR}\n\n{ending}") is None

    def test_only_the_last_next_line_counts(self):
        assert unfinished(f"{WEEK}\n\nNext: plan/gear.md\n\n{GEAR}\n\nNext: all files complete") is None

    def test_an_answer_without_files_owes_nothing(self):
        """Prose that happens to hold a "Next:" line is not a file left unwritten."""
        assert unfinished("Here is the plan.\n\nNext: talk to three customers") is None

    def test_next_inside_a_file_is_the_files_own_text(self):
        document = "--- FILE: notes.md ---\nNext: buy shoes\n--- END FILE ---"
        assert unfinished(document) is None


class TestFilesTheRequestNames:
    def test_found_in_a_sentence_in_order_and_once(self):
        request = "写一份计划，保存成plan/week1.md，再写一份清单 plan/gear.md。week1.md 要有表格，见 ./data/log.csv"
        assert files_named_in(request) == ["plan/week1.md", "plan/gear.md", "data/log.csv"]

    def test_a_file_named_in_short_first_is_kept_under_its_fuller_path(self):
        assert files_named_in("Update gear.md (it is plan/gear.md)") == ["plan/gear.md"]

    @pytest.mark.parametrize("request_text", [
        "Summarise https://example.com/docs/guide.html for me",
        "Mail it to me at sam@notes.md",
        "Use version 2.5 and aim for a 80/20 split, e.g. something simple.",
        "Compare Node.js with Deno",
    ])
    def test_not_found_where_there_is_none(self, request_text):
        assert files_named_in(request_text) == []

    def test_an_answer_that_only_says_it_wrote_them(self):
        claim = "The task is already complete. I created `plan/week1.md` and `plan/gear.md`."
        assert unfinished(claim, ["plan/week1.md", "plan/gear.md"]) == Unfinished(
            (), unwritten=("plan/week1.md", "plan/gear.md"),
        )

    def test_one_written_and_one_forgotten_without_a_word(self):
        assert unfinished(WEEK, ["plan/week1.md", "plan/gear.md"]) == Unfinished(
            ("plan/week1.md",), unwritten=("plan/gear.md",),
        )

    def test_a_file_written_under_a_longer_or_shorter_path_counts(self):
        assert unfinished(f"{WEEK}\n\n{GEAR}", ["week1.md", "./plan/gear.md"]) is None


class TestJoining:
    def test_a_new_file_follows_what_was_written(self):
        state = unfinished(f"{WEEK}\n\nNext: plan/gear.md\n")
        whole = join(f"{WEEK}\n\nNext: plan/gear.md\n", f"{GEAR}\n\nNext: all files complete", state)
        assert paths(whole) == ["plan/week1.md", "plan/gear.md"]
        assert unfinished(whole) is None

    def test_a_cut_off_file_resumes_at_the_very_character(self):
        half = "--- FILE: plan/gear.md ---\n# Gear\nSho"
        whole = join(half, "es and socks.\n--- END FILE ---\n\nNext: all files complete", unfinished(half))
        (gear,) = file_artifacts(whole)
        assert gear.content.strip() == "# Gear\nShoes and socks."

    def test_a_line_started_again_is_not_written_twice(self):
        """Seen with a real model: told to resume mid-line, it began that line again."""
        half = "--- FILE: gear.md ---\n| Item | Picks |\n| Belt | FlipBelt,"
        whole = join(half, "| Belt | FlipBelt, SPIbelt |\n| Bag | Any |\n--- END FILE ---", unfinished(half))
        (gear,) = file_artifacts(whole)
        assert gear.content.strip() == "| Item | Picks |\n| Belt | FlipBelt, SPIbelt |\n| Bag | Any |"

    def test_a_few_lines_started_again_are_not_written_twice(self):
        half = "--- FILE: app.py ---\nimport os\n\ndef main():\n    name = os.environ.get("
        again = "def main():\n    name = os.environ.get(\"USER\")\n    print(name)\n--- END FILE ---"
        (app,) = file_artifacts(join(half, again, unfinished(half)))
        assert app.content.strip() == "import os\n\ndef main():\n    name = os.environ.get(\"USER\")\n    print(name)"

    def test_a_line_that_merely_equals_the_one_before_is_kept(self):
        """Two closing braces in a row are two lines, not one written twice."""
        half = "--- FILE: a.js ---\nif (a) {\n  if (b) {\n    run();\n  }\n"
        (js,) = file_artifacts(join(half, "  }\n}\n--- END FILE ---", unfinished(half)))
        assert js.content.strip() == "if (a) {\n  if (b) {\n    run();\n  }\n  }\n}"

    def test_a_fence_put_around_the_rest_is_not_part_of_the_file(self):
        half = "--- FILE: app.py ---\nx = 1\ny ="
        whole = join(half, "```python\n 2\nprint(x)\n```\n--- END FILE ---", unfinished(half))
        (app,) = file_artifacts(whole)
        assert app.content.strip() == "x = 1\ny = 2\nprint(x)"

    def test_a_file_begun_again_replaces_the_half_written_copy(self):
        half = f"{WEEK}\n\n--- FILE: plan/gear.md ---\n# Gear\nSho"
        whole = join(half, f"{GEAR}\n\nNext: all files complete", unfinished(half))
        assert whole.count("--- FILE: plan/gear.md ---") == 1
        assert [a.content.strip() for a in file_artifacts(whole)] == ["# Week 1\nRun.", "# Gear\nShoes."]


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
    calls: list[list[dict]] = []

    async def fake_stream(system_prompt, messages, **kwargs):
        calls.append(messages)
        return answers.pop(0) if answers else ""

    monkeypatch.setattr(runner_module, "stream_llm", fake_stream)
    return answers, calls


def new_team() -> tuple[AgentTeam, Client]:
    client = Client()
    team = AgentTeam(client)
    team.original_plan = "Write a running plan and a gear list"
    return team, client


class TestCarryingOn:
    @pytest.mark.asyncio
    async def test_the_executor_is_asked_for_the_file_it_announced(self, scripted):
        answers, calls = scripted
        answers.append(f"{GEAR}\n\nNext: all files complete")
        team, client = new_team()
        first = f"{WEEK}\n\nNext: plan/gear.md"

        whole = await team.finish_writing("EXEC_KAI", first, extra_instruction="Write documents.")

        assert paths(whole) == ["plan/week1.md", "plan/gear.md"]
        assert team.phase_outputs["EXEC_KAI"] == whole
        # It saw its own unfinished answer, then was told what is missing.
        assert calls[0][-2] == {"role": "assistant", "content": first}
        assert "plan/gear.md" in calls[0][-1]["content"] and calls[0][-1]["role"] == "user"
        assert "Write documents." in calls[0][-3]["content"]
        # The page is told to keep writing in the same block, then given the whole answer.
        assert client.of("agent_continues") == [
            {"type": "agent_continues", "agent": "EXEC_KAI", "resumes": False, "next": "plan/gear.md"},
        ]
        assert client.of("agent_whole")[-1]["content"] == whole
        assert not [s for s in client.of("status") if "missing" in s["message"]]

    @pytest.mark.asyncio
    async def test_an_answer_cut_off_inside_a_file_is_resumed(self, scripted):
        answers, _ = scripted
        answers.append("es.\n--- END FILE ---\n\nNext: all files complete")
        team, client = new_team()

        whole = await team.finish_writing("EXEC_KAI", f"{WEEK}\n\n--- FILE: plan/gear.md ---\n# Gear\nSho")

        assert [a.content.strip() for a in file_artifacts(whole)] == ["# Week 1\nRun.", "# Gear\nShoes."]
        assert client.of("agent_continues")[0]["resumes"] is True

    @pytest.mark.asyncio
    async def test_a_finished_answer_costs_no_further_call(self, scripted):
        _, calls = scripted
        team, client = new_team()
        done = f"{WEEK}\n\nNext: all files complete"
        assert await team.finish_writing("EXEC_KAI", done) == done
        assert calls == [] and client.events == []

    @pytest.mark.asyncio
    async def test_it_carries_on_file_after_file(self, scripted):
        answers, calls = scripted
        answers += [f"{GEAR}\n\nNext: plan/log.csv", "--- FILE: plan/log.csv ---\nday,km\n--- END FILE ---"]
        team, _ = new_team()
        whole = await team.finish_writing("EXEC_KAI", f"{WEEK}\n\nNext: plan/gear.md")
        assert paths(whole) == ["plan/week1.md", "plan/gear.md", "plan/log.csv"]
        assert len(calls) == 2

    @pytest.mark.asyncio
    async def test_it_gives_up_when_asking_brings_nothing_new_and_says_what_is_missing(self, scripted):
        answers, calls = scripted
        answers += ["I will write it next.\n\nNext: plan/gear.md"] * 3
        team, client = new_team()

        whole = await team.finish_writing("EXEC_KAI", f"{WEEK}\n\nNext: plan/gear.md")

        assert len(calls) == 1                       # asked once, not over and over
        assert paths(whole) == ["plan/week1.md"]
        assert client.of("status")[-1]["message"] == (
            "Stopped before every file was written. Still missing: plan/gear.md."
        )

    @pytest.mark.asyncio
    async def test_files_the_request_names_are_asked_for_when_the_answer_only_claims_them(
        self, scripted, tmp_path,
    ):
        answers, calls = scripted
        answers.append(f"{WEEK}\n\n{GEAR}\n\nNext: all files complete")
        team, client = new_team()
        team.execution_path = str(tmp_path)
        (tmp_path / "notes.md").write_text("what the user already has")
        team.original_plan = "Read notes.md, then write plan/week1.md and plan/gear.md"

        whole = await team.finish_writing("EXEC_KAI", "Both files are created. No further action needed.")

        assert paths(whole) == ["plan/week1.md", "plan/gear.md"]
        told = calls[0][-1]["content"]
        assert "plan/week1.md, plan/gear.md" in told
        assert "notes.md" not in told          # it exists: it was there to be read
        assert client.of("agent_continues")[0]["next"] == "plan/week1.md, plan/gear.md"

    @pytest.mark.asyncio
    async def test_a_named_file_the_executor_still_leaves_out_is_reported_once(self, scripted, tmp_path):
        answers, calls = scripted
        answers.append("That file is not needed for this request.")
        team, client = new_team()
        team.execution_path = str(tmp_path)
        team.original_plan = "Explain what main.py would look like"

        await team.finish_writing("EXEC_KAI", "It would hold the entry point.")

        assert len(calls) == 1
        assert client.of("status")[-1]["message"] == (
            "The request names main.py, and the answer does not write it."
        )

    @pytest.mark.asyncio
    async def test_it_does_not_carry_on_for_ever(self, scripted):
        answers, calls = scripted
        answers += [
            f"--- FILE: part{n}.md ---\ntext\n--- END FILE ---\n\nNext: part{n + 1}.md"
            for n in range(2, 40)
        ]
        team, client = new_team()
        await team.finish_writing("EXEC_KAI", "--- FILE: part1.md ---\ntext\n--- END FILE ---\n\nNext: part2.md")
        assert len(calls) == MAX_CONTINUATIONS
        assert "Still missing" in client.of("status")[-1]["message"]


class TestInThePipeline:
    @pytest.mark.asyncio
    async def test_the_executor_stage_hands_over_the_whole_answer(self, scripted):
        """What the reviewer and the file writer receive holds every file."""
        from agent_team.agents.task_graph import AgentConfig, GraphExecutor, TaskGraph, TaskNode

        answers, calls = scripted
        answers += [f"{WEEK}\n\nNext: plan/gear.md", f"{GEAR}\n\nNext: all files complete"]
        team, _ = new_team()
        graph = TaskGraph()
        graph.add_node(TaskNode(
            id="s0_EXEC_KAI",
            config=AgentConfig(agent_id="EXEC_KAI", stage="executor", model_tier="fast", temperature=0.3),
        ))

        await GraphExecutor(team, graph).execute()

        assert len(calls) == 2
        assert paths(graph.stage_output("executor")) == ["plan/week1.md", "plan/gear.md"]
        assert paths(team.phase_outputs["STAGE_EXECUTOR"]) == ["plan/week1.md", "plan/gear.md"]
