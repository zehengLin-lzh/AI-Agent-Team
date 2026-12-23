"""A run's token total counts every answer, not only each agent's last one."""

import pytest

from agent_team.llm.base import SessionTokenTracker, TokenStats
from agent_team.ollama import client as ollama_client


def stats(prompt, completion, seconds=1.0, cls=TokenStats):
    return cls(prompt_tokens=prompt, completion_tokens=completion,
               total_tokens=prompt + completion, eval_duration_ns=int(seconds * 1e9))


@pytest.mark.parametrize("tracker_cls, stats_cls", [
    (SessionTokenTracker, TokenStats),
    (ollama_client.SessionTokenTracker, ollama_client.TokenStats),
])
class TestSeveralRoundsOfOneAgent:
    def test_each_round_is_added(self, tracker_cls, stats_cls):
        """A reviewer answers three times in one run; the page showed the last only."""
        tracker = tracker_cls()
        tracker.record("REV_QUINN", stats(8790, 1682, cls=stats_cls))
        tracker.record("REV_QUINN", stats(12347, 1382, cls=stats_cls))
        tracker.record("REV_QUINN", stats(12121, 1749, cls=stats_cls))
        tracker.record("EXEC_KAI", stats(7060, 1366, cls=stats_cls))

        summary = tracker.summary()
        assert summary["per_agent"]["REV_QUINN"] == {
            "prompt": 33258, "completion": 4813, "total": 38071, "tokens_per_second": 1604.3,
        }
        assert summary["total_prompt"] == 40318
        assert summary["total_completion"] == 6179
        assert summary["total"] == 46497

    def test_the_caller_s_numbers_are_left_alone(self, tracker_cls, stats_cls):
        first = stats(100, 10, cls=stats_cls)
        tracker = tracker_cls()
        tracker.record("KAI", first)
        tracker.record("KAI", stats(200, 20, cls=stats_cls))
        assert (first.prompt_tokens, first.completion_tokens) == (100, 10)


def test_cache_tokens_are_added_too():
    tracker = SessionTokenTracker()
    tracker.record("KAI", TokenStats(prompt_tokens=1, cache_read_tokens=5, cache_write_tokens=2))
    tracker.record("KAI", TokenStats(prompt_tokens=1, cache_read_tokens=7, cache_write_tokens=1))
    assert (tracker.agents["KAI"].cache_read_tokens, tracker.agents["KAI"].cache_write_tokens) == (12, 3)
