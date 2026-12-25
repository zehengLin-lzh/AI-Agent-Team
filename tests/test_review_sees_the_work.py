"""A reviewer is shown everything that was built, or told what it was not shown."""
from agent_team.agents.context import WORK_CUT_NOTE, build_context_for_agent

# About as long as a small app written from nothing: 18 files, 100,000 characters.
WORK = "\n".join(f"--- FILE: part{i}.py ---\n" + "x = 1\n" * 930 for i in range(18)) + "\n--- FILE: README.md ---\nhow to start"
OUTPUTS = {"STAGE_ORCHESTRATOR": "brief", "STAGE_PLANNER": "plan " * 4000, "STAGE_EXECUTOR": WORK}


def shown(**options) -> str:
    return "\n".join(m["content"] for m in build_context_for_agent("REV_QUINN", OUTPUTS, "Make an app", **options))


def test_a_large_piece_of_work_is_shown_whole():
    assert len(WORK) > 100_000
    text = shown(max_work_tokens=120_000)
    assert WORK in text and "[truncated]" not in text


def test_work_that_has_to_be_cut_says_so():
    text = shown(max_work_tokens=1_000)
    assert "how to start" not in text and WORK_CUT_NOTE in text


def test_the_short_route_reviewer_is_shown_it_too():
    messages = build_context_for_agent("REVIEWER", {"EXECUTOR": WORK}, "Make an app", max_work_tokens=120_000)
    assert WORK in "\n".join(m["content"] for m in messages)
