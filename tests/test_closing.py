"""A review's closing lines: read back, and asked of the reviewers only."""

import pytest

from agent_team.agents import runner as runner_module
from agent_team.agents.closing import CLOSING_FORMAT, parse_closing
from agent_team.agents.runner import AgentTeam


class TestParseClosing:
    def test_reads_the_summary_and_the_verdict(self):
        out = "Checked both files.\n\nSummary: Checkout now takes a discount code.\nVerdict: APPROVED\n"
        assert parse_closing(out) == {
            "summary": "Checkout now takes a discount code.", "verdict": "approved",
        }

    def test_needs_work(self):
        assert parse_closing("Summary: 写了两个文件。\nVerdict: NEEDS WORK")["verdict"] == "needs_work"

    def test_the_older_overall_line_still_counts(self):
        assert parse_closing("Overall: NEEDS WORK\nREVISION_REQUIRED:\n - x")["verdict"] == "needs_work"
        assert parse_closing("Overall: APPROVED")["verdict"] == "approved"

    def test_the_simple_reviewer_words(self):
        assert parse_closing("APPROVED")["verdict"] == "approved"
        assert parse_closing("FIX_REQUIRED: the import is missing")["verdict"] == "needs_work"

    def test_bold_labels_and_a_handoff_after(self):
        out = "**Summary:** Two documents were written.\n**Verdict:** APPROVED\n\n---HANDOFF---\nstatus: pass\n---END_HANDOFF---"
        assert parse_closing(out) == {"summary": "Two documents were written.", "verdict": "approved"}

    def test_the_last_of_each_wins(self):
        out = "Summary: first\nVerdict: NEEDS WORK\n\nSummary: second\nVerdict: APPROVED"
        assert parse_closing(out) == {"summary": "second", "verdict": "approved"}

    def test_nothing_to_read(self):
        assert parse_closing("Looks fine to me.") == {"summary": "", "verdict": ""}


class Client:
    async def emit(self, event_type: str, data: dict) -> None:
        pass


@pytest.fixture
def prompts(monkeypatch):
    """The system prompt of every call the team makes."""
    seen: list[str] = []

    async def fake_stream(system_prompt, messages, **kwargs):
        seen.append(system_prompt)
        return "Fine.\nSummary: Done.\nVerdict: APPROVED"

    monkeypatch.setattr(runner_module, "stream_llm", fake_stream)
    return seen


class TestWhoIsAsked:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("agent", ["REVIEWER", "REV_QUINN", "REV_LENA"])
    async def test_a_reviewer_is_asked_to_close_with_the_two_lines(self, prompts, agent):
        team = AgentTeam(Client())
        team.original_plan = "Add a discount code"
        await team.run_agent(agent)
        assert CLOSING_FORMAT in prompts[0]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("agent", ["EXEC_KAI", "PLAN_ATLAS", "ORCH_LUMUSI"])
    async def test_nobody_else_is(self, prompts, agent):
        team = AgentTeam(Client())
        team.original_plan = "Add a discount code"
        await team.run_agent(agent)
        assert CLOSING_FORMAT not in prompts[0]
