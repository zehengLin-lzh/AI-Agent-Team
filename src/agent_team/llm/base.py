"""Abstract LLM provider interface."""
from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field, fields, replace
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from agent_team.events import EventEmitter


@dataclass
class TokenStats:
    """Token usage statistics from an LLM response."""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    eval_duration_ns: int = 0  # nanoseconds
    cache_read_tokens: int = 0
    cache_write_tokens: int = 0

    @property
    def tokens_per_second(self) -> float:
        if self.eval_duration_ns > 0:
            return self.completion_tokens / (self.eval_duration_ns / 1e9)
        return 0.0


@dataclass
class SessionTokenTracker:
    """Tracks cumulative token usage across a session."""
    agents: dict[str, TokenStats] = field(default_factory=dict)

    @property
    def total_prompt(self) -> int:
        return sum(s.prompt_tokens for s in self.agents.values())

    @property
    def total_completion(self) -> int:
        return sum(s.completion_tokens for s in self.agents.values())

    @property
    def total(self) -> int:
        return self.total_prompt + self.total_completion

    def record(self, agent: str, stats: TokenStats) -> None:
        """Add one call's usage. An agent that answers in several rounds is
        counted for each of them, not only for its last."""
        seen = self.agents.get(agent)
        if seen is None:
            self.agents[agent] = replace(stats)
            return
        for counted in fields(stats):
            setattr(seen, counted.name, getattr(seen, counted.name) + getattr(stats, counted.name))

    def summary(self) -> dict:
        return {
            "total_prompt": self.total_prompt,
            "total_completion": self.total_completion,
            "total": self.total,
            "per_agent": {
                name: {
                    "prompt": s.prompt_tokens,
                    "completion": s.completion_tokens,
                    "total": s.prompt_tokens + s.completion_tokens,
                    "tokens_per_second": round(s.tokens_per_second, 1),
                }
                for name, s in self.agents.items()
            },
        }

    def estimate_cost(self, model: str = "") -> dict:
        """Estimate API cost based on known pricing (per 1K tokens)."""
        # Pricing per 1K tokens (input, output) — update as needed
        pricing = {
            "gpt-4o": (0.0025, 0.01),
            "gpt-4o-mini": (0.00015, 0.0006),
            "gpt-4.1": (0.002, 0.008),
            "gpt-4.1-mini": (0.0004, 0.0016),
            "claude-sonnet-4-20250514": (0.003, 0.015),
            "claude-opus-4-20250514": (0.015, 0.075),
            "claude-haiku-4-20250514": (0.0008, 0.004),
        }
        in_price, out_price = pricing.get(model, (0.0, 0.0))
        input_cost = (self.total_prompt / 1000) * in_price
        output_cost = (self.total_completion / 1000) * out_price
        return {
            "model": model,
            "input_cost": round(input_cost, 4),
            "output_cost": round(output_cost, 4),
            "total_cost": round(input_cost + output_cost, 4),
        }


_counting: ContextVar[TokenStats | None] = ContextVar("agent_team_llm_usage", default=None)


@contextmanager
def count_usage() -> Iterator[TokenStats]:
    """Add up what the model calls made inside it used.

    A streamed answer reports its usage as it ends; `call` returns only the
    text, so a source hands the numbers over with `note_usage` instead. Zero
    when the source did not say.
    """
    used = TokenStats()
    token = _counting.set(used)
    try:
        yield used
    finally:
        _counting.reset(token)


def note_usage(stats: TokenStats) -> None:
    """Count one call for whoever is counting (see `count_usage`)."""
    used = _counting.get()
    if used is None:
        return
    for counted in fields(stats):
        setattr(used, counted.name, getattr(used, counted.name) + getattr(stats, counted.name))


class LLMProvider(ABC):
    """Abstract base for LLM providers (Ollama, HuggingFace, etc.)."""

    name: str = "base"

    @abstractmethod
    async def stream(
        self,
        system_prompt: str,
        messages: list[dict],
        emitter: EventEmitter,
        agent_name: str,
        agent_color: str = "#ffffff",
        temperature: float = 0.3,
        token_tracker: SessionTokenTracker | None = None,
        display_name: str = "",
        model_override: str | None = None,
    ) -> str:
        """Stream a response, emitting tokens via EventEmitter. Returns full response."""
        ...

    @abstractmethod
    async def call(
        self,
        system_prompt: str,
        messages: list[dict],
        temperature: float = 0.3,
        model_override: str | None = None,
    ) -> str:
        """Non-streaming call. Returns full response text."""
        ...

    @abstractmethod
    async def list_models(self) -> list[str]:
        """List available models for this provider."""
        ...

    @abstractmethod
    def get_active_model(self) -> str:
        """Get the currently active model name."""
        ...

    @abstractmethod
    def set_active_model(self, model: str) -> None:
        """Set the active model."""
        ...

    @abstractmethod
    async def health_check(self) -> dict:
        """Check provider health. Returns status dict."""
        ...
