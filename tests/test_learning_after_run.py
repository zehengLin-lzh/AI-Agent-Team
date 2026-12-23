"""Learning from a finished run does not hold the run open."""

from __future__ import annotations

import asyncio
import subprocess
import sys
import textwrap

import pytest

import agent_team.agents.runner as runner_module
import agent_team.learning.extractor as extractor


@pytest.fixture
def learning(monkeypatch):
    """Replace the model call behind learning; tells when it began and lets it end."""
    state = {"began": asyncio.Event(), "may_end": asyncio.Event(), "given": None, "fail": False}

    async def fake(**given):
        state["given"] = given
        state["began"].set()
        if state["fail"]:
            raise RuntimeError("the model is rate limited")
        await state["may_end"].wait()
        return {}

    monkeypatch.setattr(extractor, "extract_session_knowledge", fake)
    return state


class TestLearnInBackground:
    @pytest.mark.asyncio
    async def test_it_returns_before_the_learning_is_done(self, learning):
        task = runner_module.learn_in_background("say hi", "thinking", {"PLANNER": "a plan"})

        assert not task.done() and task in runner_module._learning
        await learning["began"].wait()
        assert learning["given"] == {
            "user_plan": "say hi", "mode": "thinking", "phase_outputs": {"PLANNER": "a plan"},
        }
        learning["may_end"].set()
        await task
        assert task not in runner_module._learning

    @pytest.mark.asyncio
    async def test_a_failure_is_swallowed(self, learning):
        learning["fail"] = True
        task = runner_module.learn_in_background("say hi", "thinking", {})
        await task
        assert task.exception() is None

    @pytest.mark.asyncio
    async def test_it_gives_up_after_a_while(self, learning, monkeypatch):
        monkeypatch.setattr(runner_module, "LEARNING_TIMEOUT_S", 0.01)
        task = runner_module.learn_in_background("say hi", "thinking", {})
        await asyncio.wait_for(task, 2)
        assert task.exception() is None and not runner_module._learning

    @pytest.mark.asyncio
    async def test_shutting_down_cancels_what_is_still_under_way(self, learning):
        task = runner_module.learn_in_background("say hi", "thinking", {})
        await learning["began"].wait()
        await runner_module.stop_learning()
        assert task.cancelled() and not runner_module._learning


def test_a_run_is_reported_complete_before_learning_starts(tmp_path):
    """The whole pipeline, in its own process with its own data folder."""
    script = textwrap.dedent("""
        import asyncio
        import agent_team.agents.runner as runner_module
        import agent_team.learning.extractor as extractor
        from agent_team.agents.runner import AgentTeam

        events, began = [], asyncio.Event()

        class Client:
            async def emit(self, event_type, data):
                events.append(event_type)
                if event_type == "complete":
                    events.append("learning had begun" if began.is_set() else "learning had not begun")

        async def slow(**given):
            began.set()
            await asyncio.sleep(30)

        async def answer(system_prompt, messages, **kwargs):
            return "A plan in one line."

        async def nothing(*args, **kwargs):
            return ""

        async def main():
            extractor.extract_session_knowledge = slow
            runner_module.stream_llm = answer
            runner_module.call_llm = nothing
            await asyncio.wait_for(AgentTeam(Client(), plan_only=True).run("say hi", "thinking"), 20)
            await asyncio.sleep(0.05)
            print(events[-2:], began.is_set(), len(runner_module._learning))
            await runner_module.stop_learning()

        asyncio.run(main())
    """)
    result = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=120,
        env={"AGENT_TEAM_DATA_HOME": str(tmp_path), "AGENT_TEAM_LOCAL_PROVIDERS": "off",
             "PATH": "/usr/bin:/bin", "HOME": str(tmp_path)},
    )
    assert result.returncode == 0, result.stderr[-800:]
    # complete came first; learning began only afterwards and was still going on.
    assert result.stdout.strip().splitlines()[-1] == "['complete', 'learning had not begun'] True 1"
