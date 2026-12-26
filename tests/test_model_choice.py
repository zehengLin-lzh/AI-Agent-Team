"""What each model source is really asked for, with no network.

Only the HTTP transport is replaced, so the request a provider builds, its
retries and its reading of the answer are the real ones.
"""
import json

import httpx
import pytest

from agent_team.llm.base import count_usage
from agent_team.agents.definitions import AGENT_REGISTRY_MAP
from agent_team.agents.runner import AgentTeam
from agent_team.events import CallbackEmitter
from agent_team.llm import keys, ollama_provider, openai_compat, registry
from agent_team.llm.ollama_provider import OllamaProvider

CLOUD = [name for name in registry.KEYED if name != "openrouter"]


def _sse(*events) -> httpx.Response:
    body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
    return httpx.Response(200, content=body.encode())


def _openai_answer(text="hello"):
    return _sse({"choices": [{"delta": {"content": text}}]},
                {"choices": [], "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7}})


def _claude_answer(text="hello"):
    return _sse(
        {"type": "message_start", "message": {"usage": {"input_tokens": 5}}},
        {"type": "content_block_delta", "delta": {"type": "thinking_delta", "thinking": ""}},
        {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}},
        {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 2}},
    )


def _answer(name, text="hello"):
    return _claude_answer(text) if name == "anthropic" else _openai_answer(text)


@pytest.fixture
def cloud(monkeypatch):
    """`cloud(name, handler, listed)`: that provider, with its web address replaced."""
    async def no_sleep(_seconds):
        return None

    monkeypatch.setattr("asyncio.sleep", no_sleep)
    monkeypatch.setattr(registry, "_providers", {})
    monkeypatch.setattr(registry, "_picked", {})
    monkeypatch.setattr(registry, "_unpicked", {})
    monkeypatch.setattr(registry, "_active_provider", "ollama")

    def use(name, handler=None, listed=None):
        monkeypatch.setenv(keys.PROVIDER_KEY_NAMES[name], "test-key-not-real")
        provider = registry.get_provider(name)
        registry.set_provider(name)
        provider.sent = []

        def dispatch(request):
            if request.method == "GET":
                if listed is None:
                    return httpx.Response(503)
                return httpx.Response(200, json={"data": [{"id": i} for i in listed]})
            body = json.loads(request.content)
            provider.sent.append(body)
            return handler(body) if handler else _answer(name)

        client = httpx.AsyncClient(transport=httpx.MockTransport(dispatch))
        monkeypatch.setitem(openai_compat._shared_clients, name, client)
        return provider

    return use


async def _say(provider, model=None, emitter=None):
    emitter = emitter or CallbackEmitter()
    text = await provider.stream("system", [{"role": "user", "content": "hi"}], emitter, "KAI", model_override=model)
    return text, emitter.events


def _errors(events):
    return [d["content"] for t, d in events if t == "error"]


class TestEveryAgentAsksForAModelTheSourceKnows:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("name", CLOUD)
    async def test_with_nothing_picked(self, cloud, name):
        """A colleague's own key is no use if the request names another provider's model."""
        provider = cloud(name)
        team = AgentTeam(CallbackEmitter())

        for agent in AGENT_REGISTRY_MAP:
            text, events = await _say(provider, team._get_model_for_agent(agent))
            assert text == "hello" and not _errors(events)
        assert {body["model"] for body in provider.sent} <= set(provider.models)

    @pytest.mark.asyncio
    @pytest.mark.parametrize("name", CLOUD)
    async def test_with_one_picked(self, cloud, name):
        provider = cloud(name)
        registry.pick_model("the/picked-one")
        team = AgentTeam(CallbackEmitter())

        for agent in AGENT_REGISTRY_MAP:
            await _say(provider, team._get_model_for_agent(agent))
        assert {body["model"] for body in provider.sent} == {"the/picked-one"}

    @pytest.mark.parametrize("name", [*CLOUD, "openrouter", "ollama"])
    def test_the_models_named_in_the_code_agree(self, cloud, name):
        provider = registry.get_provider(name)
        tiers = registry.tier_models_for(name) or {}
        known = getattr(provider, "models", None)
        if known:
            assert set(tiers.values()) | {provider.default_model} <= set(known)


class TestClaude:
    @pytest.mark.asyncio
    async def test_no_sampling_settings_and_room_to_think(self, cloud):
        provider = cloud("anthropic")
        text, events = await _say(provider)

        body = provider.sent[0]
        assert not {"temperature", "top_p", "top_k"} & set(body)
        assert body["max_tokens"] >= 16000 and body["system"] == "system"
        assert text == "hello"
        assert next(d for t, d in events if t == "agent_done")["token_stats"]["total_tokens"] == 7

    @pytest.mark.asyncio
    async def test_an_error_partway_and_a_refusal_are_said(self, cloud):
        cloud("anthropic", lambda _: _sse({"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}))
        _, events = await _say(registry.get_provider("anthropic"))
        assert _errors(events) == ["anthropic API error: Overloaded"]

        provider = cloud("anthropic", lambda _: _sse(
            {"type": "message_delta", "delta": {"stop_reason": "refusal"}, "usage": {"output_tokens": 0}}))
        _, events = await _say(provider)
        assert "declined" in _errors(events)[0]

    @pytest.mark.asyncio
    async def test_a_whole_answer_says_what_it_took(self, cloud):
        provider = cloud("openai", lambda _: httpx.Response(200, json={
            "choices": [{"message": {"content": "yes"}}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 5, "total_tokens": 25},
        }))
        with count_usage() as used:
            for _ in range(2):
                assert await provider.call("system", [{"role": "user", "content": "hi"}]) == "yes"
        assert (used.prompt_tokens, used.completion_tokens, used.total_tokens) == (40, 10, 50)
        # Nobody counting is no trouble.
        await provider.call("system", [{"role": "user", "content": "hi"}])
        assert used.total_tokens == 50

    @pytest.mark.asyncio
    async def test_a_whole_answer_leaves_the_thinking_out(self, cloud):
        provider = cloud("anthropic", lambda _: httpx.Response(200, json={
            "stop_reason": "end_turn",
            "content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "yes"}],
            "usage": {"input_tokens": 12, "output_tokens": 3},
        }))
        with count_usage() as used:
            assert await provider.call("system", [{"role": "user", "content": "hi"}]) == "yes"
        assert (used.prompt_tokens, used.completion_tokens) == (12, 3)
        assert "temperature" not in provider.sent[0]


class TestWhenASourceChanges:
    @pytest.mark.asyncio
    async def test_a_retired_model_of_ours_is_replaced_and_remembered(self, cloud):
        def handler(body):
            if body["model"] == "gpt-6.2-sol":
                return httpx.Response(404, json={"error": {"message": "The model does not exist"}})
            return _openai_answer()

        provider = cloud("openai", handler, listed=["gpt-6-luna", "text-embedding-9", "gpt-9"])
        text, events = await _say(provider)
        assert text == "hello" and not _errors(events)
        assert "gpt-6.2-sol is unavailable" in next(d["message"] for t, d in events if t == "status")

        await _say(provider)
        assert [b["model"] for b in provider.sent] == ["gpt-6.2-sol", "gpt-6-luna", "gpt-6-luna"]

    @pytest.mark.asyncio
    async def test_a_model_someone_picked_is_never_swapped(self, cloud):
        provider = cloud("openai", lambda _: httpx.Response(404, json={"error": {"message": "no such model"}}))
        text, events = await _say(provider, "my-own-model")
        assert text == "" and [b["model"] for b in provider.sent] == ["my-own-model"]
        assert "404" in _errors(events)[0]

    @pytest.mark.asyncio
    async def test_a_setting_the_model_refuses_is_left_out_from_then_on(self, cloud):
        def handler(body):
            if "temperature" in body:
                return httpx.Response(400, json={"error": {"message": "Unsupported parameter: 'temperature'"}})
            if "max_tokens" in body:
                return httpx.Response(400, json={"error": {"message": "Use 'max_completion_tokens' instead of 'max_tokens'"}})
            return _openai_answer()

        provider = cloud("mistral", handler)
        assert (await _say(provider))[0] == "hello"
        assert (await _say(provider))[0] == "hello"
        assert len(provider.sent) == 4                       # three to learn it, one after
        assert "max_completion_tokens" in provider.sent[-1]

    @pytest.mark.asyncio
    async def test_the_list_offered_is_the_source_s_own_chat_models(self, cloud):
        provider = cloud("openai", listed=["whisper-9", "gpt-9", "text-embedding-9", "gpt-6-luna", "gpt-image-3"])
        assert await provider.list_models() == ["gpt-6-luna", "gpt-9"]
        assert await cloud("groq").list_models() == list(registry.get_provider("groq").models)

    @pytest.mark.asyncio
    async def test_an_empty_account_is_not_waited_for(self, cloud):
        provider = cloud("openai", lambda _: httpx.Response(429, json={"error": {"code": "insufficient_quota"}}))
        _, events = await _say(provider)
        assert len(provider.sent) == 1 and "429" in _errors(events)[0]

    @pytest.mark.asyncio
    async def test_an_answer_with_nothing_in_it_is_an_error(self, cloud):
        provider = cloud("deepseek", lambda _: _sse({"choices": [{"delta": {"reasoning_content": "hm"}, "finish_reason": "length"}]}))
        _, events = await _say(provider)
        assert "empty answer" in _errors(events)[0]


# ── Ollama ───────────────────────────────────────────────────────────────

@pytest.fixture
def ollama(monkeypatch):
    def use(*installed, up=True):
        provider = OllamaProvider()
        provider.sent = []

        def dispatch(request):
            if not up:
                raise httpx.ConnectError("refused")
            if request.method == "GET":
                return httpx.Response(200, json={"models": [{"name": m} for m in installed]})
            body = json.loads(request.content)
            provider.sent.append(body["model"])
            if body["model"] not in installed:
                return httpx.Response(404, json={"error": f"model '{body['model']}' not found"})
            return httpx.Response(200, content=json.dumps({"message": {"content": "hello"}, "done": True,
                                                                    "prompt_eval_count": 8, "eval_count": 2}).encode())

        monkeypatch.setattr(ollama_provider, "_shared_client",
                            httpx.AsyncClient(transport=httpx.MockTransport(dispatch)))
        return provider

    return use


class TestOllama:
    @pytest.mark.asyncio
    async def test_the_one_documented_model_serves_every_agent(self, ollama):
        provider = ollama("nomic-embed-text:latest", "qwen2.5-coder:7b")
        emitter = CallbackEmitter()
        for _ in range(3):
            text, _ = await _say(provider, "qwen3:14b", emitter)
            assert text == "hello"
        assert set(provider.sent) == {"qwen2.5-coder:7b"}
        said = [d["message"] for t, d in emitter.events if t == "status"]
        assert len(said) == 1 and "qwen3:14b is not installed" in said[0]     # once per run
        with count_usage() as used:
            assert await provider.call("s", [{"role": "user", "content": "hi"}], model_override="qwen3:14b") == "hello"
        assert (used.prompt_tokens, used.completion_tokens) == (8, 2)

    @pytest.mark.asyncio
    async def test_the_app_is_told_which_models_are_really_used(self, ollama):
        provider = ollama("nomic-embed-text:latest", "qwen2.5-coder:7b")
        listed = await provider.list_models()
        assert listed == ["qwen2.5-coder:7b"]                                 # one that only embeds cannot answer
        assert provider.tiers_in_use({"fast": "qwen2.5-coder:7b", "reasoning": "qwen3:14b"}, listed) == {
            "fast": "qwen2.5-coder:7b", "reasoning": "qwen2.5-coder:7b"}

    @pytest.mark.asyncio
    async def test_any_other_model_will_do_when_neither_is_there(self, ollama):
        provider = ollama("llama9:latest")
        assert (await _say(provider, "qwen3:14b"))[0] == "hello"
        assert (await _say(provider, "llama9"))[1][0][0] == "agent_start"      # same model, nothing to say

    @pytest.mark.asyncio
    @pytest.mark.parametrize("installed, up, hint", [
        ((), True, "ollama pull qwen2.5-coder:7b"),
        (("nomic-embed-text:latest",), True, "ollama pull"),
        ((), False, "Ollama is not running"),
    ])
    async def test_a_failure_is_an_error_and_never_an_answer(self, ollama, installed, up, hint):
        """Text returned here would be taken for the agent's answer, and the task for done."""
        text, events = await _say(ollama(*installed, up=up))
        assert text == "" and hint in _errors(events)[0]


# ── the source to use ────────────────────────────────────────────────────

class TestTheSourceInUse:
    @pytest.fixture
    def client(self, cloud, monkeypatch, tmp_path):
        from fastapi.testclient import TestClient
        from agent_team import config
        from agent_team.server.app import app

        for variable in keys.PROVIDER_KEY_NAMES.values():
            monkeypatch.delenv(variable, raising=False)
        monkeypatch.setattr(keys, "ENV_FILE", tmp_path / ".env")
        monkeypatch.setattr(config, "DATA_DIR", tmp_path / "data")
        monkeypatch.setenv("AGENT_TEAM_REMEMBER_MODEL", "on")
        return TestClient(app)

    def test_the_first_key_added_is_put_to_use(self, client, ollama):
        ollama(up=False)
        assert client.get("/setup-status").json()["active_provider"] == "ollama"
        client.put("/keys/openai", json={"key": "test-key-not-real"})
        body = client.get("/setup-status").json()
        assert body["active_provider"] == "openai" and body["ready"] is True

    def test_a_source_that_works_is_not_taken_away(self, client, ollama):
        ollama("qwen2.5-coder:7b")
        client.put("/keys/openai", json={"key": "test-key-not-real"})
        assert client.get("/setup-status").json()["active_provider"] == "ollama"

    def test_what_was_chosen_is_there_after_a_restart(self, client, cloud, monkeypatch):
        cloud("anthropic")
        client.post("/providers/switch", json={"provider": "anthropic"})
        assert client.post("/models/switch", json={"model": "claude-opus-5-6"}).status_code == 200

        assert registry._detect_default_provider() == "anthropic"
        monkeypatch.setattr(registry, "_providers", {})
        monkeypatch.setattr(registry, "_picked", {})
        monkeypatch.setattr(registry, "_unpicked", {})
        assert registry.picked_model("anthropic") == "claude-opus-5-6"
        assert registry.resolve_tier_model("fast") == "claude-opus-5-6"

        assert client.post("/models/switch", json={"default": True}).json()["active_model"] == "claude-sonnet-5-6"
        assert registry.resolve_tier_model("fast") == "claude-haiku-5-5"

    def test_a_key_alone_decides_the_starting_source(self, client, monkeypatch):
        assert registry._detect_default_provider() == "ollama"
        monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
        assert registry._detect_default_provider() == "anthropic"
