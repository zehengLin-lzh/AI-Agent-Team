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

    # The fetched list of free models is kept on the class between calls.
    monkeypatch.setattr(OpenRouterProvider, "_free_cache", None)

    prov = OpenRouterProvider()
    prov.requested: list[str] = []
    prov.catalogue_requests = 0
    # What OpenRouter's public model list answers; by default it is unreachable.
    prov.catalogue = lambda: httpx.Response(503)

    def dispatch(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            assert request.url.path.endswith("/models")
            prov.catalogue_requests += 1
            return prov.catalogue()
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


def _catalogue(*entries):
    """A model-list response: (id, context_length) pairs."""
    return lambda: httpx.Response(200, json={
        "data": [{"id": model, "context_length": ctx} for model, ctx in entries],
    })


class TestLiveFreeModels:
    """The free models in use are the ones OpenRouter lists today."""

    @pytest.mark.asyncio
    async def test_listed_models_are_used_preferred_ones_first(self, provider):
        kept = OpenRouterProvider.models[1]          # a built-in one that is still listed
        provider.catalogue = _catalogue(
            ("new/big:free", 1_000_000), ("new/small:free", 8_000), (kept, 100),
            ("~new/alias-latest:free", 1_000_000),   # an alias of another entry
            ("paid/model", 1_000_000),
        )
        assert await provider.live_free_models() == [kept, "new/big:free", "new/small:free"]

    @pytest.mark.asyncio
    async def test_a_model_that_was_never_built_in_can_take_over(self, provider):
        provider.catalogue = _catalogue(("new/only:free", 32_000))
        provider.handler = lambda model: (
            httpx.Response(200, content=_sse("hi")) if model == "new/only:free"
            else httpx.Response(404, json={"error": {"message": "unavailable for free"}})
        )
        emitter = CallbackEmitter()

        assert await _stream(provider, emitter, RETIRED) == "hi"
        assert provider.requested == [RETIRED, "new/only:free"]

    @pytest.mark.asyncio
    async def test_the_list_is_not_fetched_when_the_first_model_answers(self, provider):
        provider.handler = lambda model: httpx.Response(200, content=_sse("ok"))
        await _stream(provider, CallbackEmitter(), OpenRouterProvider.models[0])
        assert provider.catalogue_requests == 0

    @pytest.mark.asyncio
    async def test_the_list_is_fetched_once_and_reused(self, provider):
        provider.catalogue = _catalogue(("new/only:free", 32_000))
        await provider.live_free_models()
        await provider.live_free_models()
        assert provider.catalogue_requests == 1

    @pytest.mark.asyncio
    @pytest.mark.parametrize("answer", [
        lambda: httpx.Response(503),
        lambda: httpx.Response(200, json={"data": []}),
        lambda: httpx.Response(200, content=b"not json"),
    ])
    async def test_the_built_in_list_is_used_when_the_fetch_fails(self, provider, answer):
        provider.catalogue = answer
        builtin = [m for m in OpenRouterProvider.models if m.endswith(":free")]

        assert await provider.live_free_models() == builtin
        await provider.live_free_models()
        assert provider.catalogue_requests == 1      # and it does not ask again straight away

    @pytest.mark.asyncio
    async def test_listing_models_offers_the_live_free_ones_and_the_paid_ones(self, provider):
        provider.catalogue = _catalogue(("new/only:free", 32_000))
        models = await provider.list_models()
        assert models[0] == "new/only:free"
        assert "anthropic/claude-sonnet-5.6" in models
        assert OpenRouterProvider.models[0] not in models   # no longer listed as free
