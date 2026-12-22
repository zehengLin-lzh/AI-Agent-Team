"""OpenRouter free-model defaults and fallback rotation, with no network.

Only the HTTP transport is replaced, so the provider's real request and
stream-parsing code runs.
"""
import json

import httpx
import pytest

from agent_team.config import PROVIDER_MODELS
from agent_team.events import CallbackEmitter
from agent_team.llm import openai_compat
from agent_team.llm.providers import OpenRouterProvider

RETIRED = "old/retired-model:free"


def _sse(text: str) -> bytes:
    chunk = {"choices": [{"delta": {"content": text}}]}
    return f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode()


@pytest.fixture
def provider(monkeypatch):
    """An OpenRouterProvider whose HTTP calls go to `provider.handler`."""
    monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")

    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr("asyncio.sleep", no_sleep)

    prov = OpenRouterProvider()
    prov.requested: list[str] = []

    def dispatch(request: httpx.Request) -> httpx.Response:
        model = json.loads(request.content)["model"]
        prov.requested.append(model)
        return prov.handler(model)

    client = httpx.AsyncClient(transport=httpx.MockTransport(dispatch))
    monkeypatch.setitem(openai_compat._shared_clients, "openrouter", client)
    return prov


async def _stream(prov, emitter, model):
    return await prov.stream(
        system_prompt="s", messages=[{"role": "user", "content": "hi"}],
        emitter=emitter, agent_name="KAI", agent_color="#fff",
        model_override=model,
    )


class TestDefaults:
    def test_routing_tiers_are_offered_by_the_provider(self):
        """A tier pointing at a model the provider does not list is a typo
        or a leftover from a model that was dropped."""
        for tier, model in PROVIDER_MODELS["openrouter"].items():
            assert model in OpenRouterProvider.models, tier

    def test_default_model_is_listed(self):
        assert OpenRouterProvider.default_model in OpenRouterProvider.models


class TestRetiredModelFallback:
    @pytest.mark.asyncio
    async def test_retired_free_model_rotates_to_next_free_model(self, provider):
        provider.handler = lambda model: (
            httpx.Response(404, json={"error": {"message": "unavailable for free"}})
            if model == RETIRED else httpx.Response(200, content=_sse("hello"))
        )
        emitter = CallbackEmitter()

        out = await _stream(provider, emitter, RETIRED)

        assert out == "hello"
        assert provider.requested == [RETIRED, OpenRouterProvider.models[0]]
        types = [t for t, _ in emitter.events]
        assert "error" not in types
        notice = next(d["message"] for t, d in emitter.events if t == "status")
        assert RETIRED in notice and OpenRouterProvider.models[0] in notice

    @pytest.mark.asyncio
    async def test_rate_limited_model_still_rotates(self, provider):
        first = OpenRouterProvider.models[0]
        provider.handler = lambda model: (
            httpx.Response(429, json={"error": {"message": "slow down"}})
            if model == first else httpx.Response(200, content=_sse("ok"))
        )
        emitter = CallbackEmitter()

        assert await _stream(provider, emitter, first) == "ok"
        assert provider.requested == [first, OpenRouterProvider.models[1]]
        notice = next(d["message"] for t, d in emitter.events if t == "status")
        assert notice.startswith("Rate limited")

    @pytest.mark.asyncio
    async def test_unknown_paid_model_is_an_error_not_a_silent_swap(self, provider):
        provider.handler = lambda model: httpx.Response(
            404, json={"error": {"message": "no such model"}}
        )
        emitter = CallbackEmitter()

        out = await _stream(provider, emitter, "vendor/typo-model")

        assert out == ""
        assert provider.requested == ["vendor/typo-model"]
        errors = [d["content"] for t, d in emitter.events if t == "error"]
        assert len(errors) == 1 and "404" in errors[0]

    @pytest.mark.asyncio
    async def test_gives_up_with_an_error_when_every_free_model_is_gone(self, provider):
        provider.handler = lambda model: httpx.Response(
            404, json={"error": {"message": "unavailable for free"}}
        )
        emitter = CallbackEmitter()

        out = await _stream(provider, emitter, RETIRED)

        assert out == ""
        free = [m for m in OpenRouterProvider.models if m.endswith(":free")]
        assert provider.requested[0] == RETIRED
        assert set(provider.requested[1:]) <= set(free)
        assert len(provider.requested) <= 5  # bounded: first try + 4 retries
        assert [t for t, _ in emitter.events].count("error") == 1
