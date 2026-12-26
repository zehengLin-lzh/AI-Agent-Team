"""The hosted LLM providers.

Each is a thin subclass of OpenAICompatProvider with its own address, models
and settings; Anthropic also overrides how a request is written and read.
"""
from __future__ import annotations

import logging
import time

from agent_team.llm.base import TokenStats
from agent_team.llm.openai_compat import OpenAICompatProvider, ProviderError

logger = logging.getLogger(__name__)


# ── OpenAI ───────────────────────────────────────────────────────────────────
#
# The model names below were checked against each provider's own documentation
# on 2026-12-25. They go out of date: when one is retired, the next listed
# model the provider still serves takes over (see OpenAICompatProvider), and
# the list shown in the app is always the provider's own.

class OpenAIProvider(OpenAICompatProvider):
    name = "openai"
    api_base = "https://api.openai.com/v1"
    key_provider = "openai"
    default_model = "gpt-6.2-sol"
    tier_models = {"fast": "gpt-6-luna", "reasoning": "gpt-6.2-sol"}
    max_tokens = 16000
    max_tokens_name = "max_completion_tokens"
    sends_sampling = False
    asks_for_usage = True
    models = [
        "gpt-6.2-sol",
        "gpt-6-luna",
        "gpt-6.1-terra",
        "gpt-6.3-astra",
    ]


# ── Anthropic ────────────────────────────────────────────────────────────────

class AnthropicProvider(OpenAICompatProvider):
    """Anthropic Claude — uses the Messages API (not OpenAI format).

    A different header (x-api-key), the system prompt in a field of its own,
    and events of its own when streaming. Current models always think before
    they answer and refuse sampling settings; the thinking counts towards
    max_tokens, so that leaves room for both.
    """
    name = "anthropic"
    api_base = "https://api.anthropic.com/v1"
    key_provider = "anthropic"
    default_model = "claude-sonnet-5-6"
    tier_models = {"fast": "claude-haiku-5-5", "reasoning": "claude-sonnet-5-6"}
    max_tokens = 16000
    sends_sampling = False
    models = [
        "claude-sonnet-5-6",
        "claude-haiku-5-5",
        "claude-opus-5-6",
        "claude-sonnet-5-5",
    ]

    def _get_headers(self) -> dict:
        return {
            "Content-Type": "application/json",
            "x-api-key": self._resolve_key() or "",
            "anthropic-version": "2023-06-01",
        }

    def _get_chat_url(self) -> str:
        return f"{self.api_base}/messages"

    def _models_url(self) -> str:
        return f"{self.api_base}/models?limit=100"

    def _payload(self, system_prompt: str, messages: list[dict], temperature: float,
                 model: str, stream: bool) -> dict:
        from agent_team.llm.prompt_cache import build_anthropic_system
        payload = {
            "model": model,
            "messages": [
                {"role": m.get("role", "user"), "content": m.get("content", "")} for m in messages
            ],
            "max_tokens": self.max_tokens,
            "stream": stream,
        }
        if system_prompt:
            payload["system"] = build_anthropic_system(system_prompt)
        return payload

    def _read_chunk(self, chunk: dict, stats: TokenStats) -> tuple[str, str | None]:
        kind = chunk.get("type", "")
        if kind == "error":
            return "", str((chunk.get("error") or {}).get("message") or "the stream ended with an error")
        if kind == "content_block_delta":
            return (chunk.get("delta") or {}).get("text") or "", None
        if kind == "message_start":
            usage = (chunk.get("message") or {}).get("usage") or {}
            stats.prompt_tokens = usage.get("input_tokens") or 0
            stats.cache_read_tokens = usage.get("cache_read_input_tokens") or 0
            stats.cache_write_tokens = usage.get("cache_creation_input_tokens") or 0
        elif kind == "message_delta":
            stats.completion_tokens = (chunk.get("usage") or {}).get("output_tokens") or stats.completion_tokens
            if (chunk.get("delta") or {}).get("stop_reason") == "refusal":
                return "", _REFUSED
        return "", None

    def _usage_of(self, data: dict) -> TokenStats:
        usage = data.get("usage") or {}
        prompt, completion = usage.get("input_tokens") or 0, usage.get("output_tokens") or 0
        return TokenStats(
            prompt, completion, prompt + completion,
            cache_read_tokens=usage.get("cache_read_input_tokens") or 0,
            cache_write_tokens=usage.get("cache_creation_input_tokens") or 0,
        )

    def _text_of(self, data: dict) -> str:
        if data.get("stop_reason") == "refusal":
            raise ProviderError(f"{self.name} API error: {_REFUSED}")
        return "".join(b.get("text", "") for b in data.get("content") or [] if b.get("type") == "text")


_REFUSED = "the model declined this request (refusal)"


# ── Google Gemini ────────────────────────────────────────────────────────────

class GoogleProvider(OpenAICompatProvider):
    """Google Gemini — uses OpenAI-compatible endpoint."""
    name = "google"
    api_base = "https://generativelanguage.googleapis.com/v1beta/openai"
    key_provider = "google"
    default_model = "gemini-3.8-flash"
    tier_models = {"fast": "gemini-3.5-flash-lite", "reasoning": "gemini-3.8-flash"}
    max_tokens = 16000
    sends_sampling = False
    models = [
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-3.6-flash",
        "gemini-3.1-flash-lite",
    ]


# ── Mistral ──────────────────────────────────────────────────────────────────

class MistralProvider(OpenAICompatProvider):
    name = "mistral"
    api_base = "https://api.mistral.ai/v1"
    key_provider = "mistral"
    default_model = "mistral-large-latest"
    tier_models = {"fast": "mistral-small-latest", "reasoning": "mistral-large-latest"}
    max_tokens = 16000
    models = [
        "mistral-large-latest",
        "mistral-small-latest",
        "mistral-medium-latest",
    ]


# ── Groq ─────────────────────────────────────────────────────────────────────

class GroqProvider(OpenAICompatProvider):
    """Groq — blazing fast inference."""
    name = "groq"
    api_base = "https://api.groq.com/openai/v1"
    key_provider = "groq"
    default_model = "openai/gpt-oss-120b"
    tier_models = {"fast": "openai/gpt-oss-20b", "reasoning": "openai/gpt-oss-120b"}
    # The limit asked for counts towards the free tier's tokens per minute.
    max_tokens = 8192
    models = [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "qwen/qwen3.8-27b",
    ]


# ── DeepSeek ─────────────────────────────────────────────────────────────────

class DeepSeekProvider(OpenAICompatProvider):
    name = "deepseek"
    api_base = "https://api.deepseek.com"
    key_provider = "deepseek"
    default_model = "deepseek-flash"
    tier_models = {"fast": "deepseek-flash", "reasoning": "deepseek-flash"}
    max_tokens = 16000
    asks_for_usage = True
    models = [
        "deepseek-flash",
        "deepseek-v4-pro",
    ]


# ── Cohere ───────────────────────────────────────────────────────────────────

class CohereProvider(OpenAICompatProvider):
    """Cohere Command — uses its OpenAI-compatible endpoint."""
    name = "cohere"
    api_base = "https://api.cohere.ai/compatibility/v1"
    key_provider = "cohere"
    default_model = "command-a-plus-05-2026"
    tier_models = {"fast": "command-a-plus-05-2026", "reasoning": "command-a-plus-05-2026"}
    max_tokens = 8192
    models = [
        "command-a-plus-05-2026",
        "command-a-03-2025",
    ]

    def _models_url(self) -> str:
        # The compatible endpoint does not list models; Cohere's own does.
        return "https://api.cohere.com/v1/models?endpoint=chat&page_size=100"


# ── Together AI ──────────────────────────────────────────────────────────────

class TogetherProvider(OpenAICompatProvider):
    """Together AI — run open-source models via API."""
    name = "together"
    api_base = "https://api.together.xyz/v1"
    key_provider = "together"
    default_model = "deepseek-ai/DeepSeek-V4.1-Flash"
    tier_models = {
        "fast": "deepseek-ai/DeepSeek-V4.1-Flash",
        "reasoning": "deepseek-ai/DeepSeek-V4.1-Flash",
    }
    max_tokens = 16000
    models = [
        "deepseek-ai/DeepSeek-V4.1-Flash",
        "zai-org/GLM-5.3",
        "Qwen/Qwen3.5-9B",
    ]


# ── OpenRouter ──────────────────────────────────────────────────────────────

class OpenRouterProvider(OpenAICompatProvider):
    """OpenRouter — unified API for 200+ models including free tiers.

    Free models (append `:free` to model name) have rate limits
    (~20 req/min, ~200/day) but are great for lightweight tasks
    like feedback judge calls and web-search summarization.

    Sign up: https://openrouter.ai  →  Keys  →  Create Key
    """
    name = "openrouter"
    api_base = "https://openrouter.ai/api/v1"
    key_provider = "openrouter"
    default_model = "nvidia/nemotron-3.5-lightning:free"
    max_tokens = 4096
    models = [
        # Free tier models (verified listed by OpenRouter 2026-12-22).
        # Free models come and go, so the list actually used is fetched
        # from OpenRouter (see live_free_models); this one is the order
        # of preference and what is used when that lookup fails.
        "nvidia/nemotron-3.5-lightning:free",
        "nvidia/nemotron-3-ultra-550b-a55b:free",
        "nvidia/nemotron-3.5-super-vl:free",
        "recursive/flint-v1.1:free",
        "google/gemma-4-31b-it:free",
        # Paid models (use your credits)
        "anthropic/claude-sonnet-5.6",
    ]

    FREE_LIST_TTL_S = 24 * 3600      # how long a fetched list is trusted
    FREE_LIST_RETRY_S = 300          # how soon to look again after a failed fetch
    _free_cache: tuple[float, list[str]] | None = None

    async def live_free_models(self) -> list[str]:
        """The free models OpenRouter lists right now, preferred ones first.

        The catalogue is public and needs no key. Falls back to the built-in
        list when it cannot be fetched; never raises.
        """
        from agent_team.llm.openai_compat import _get_client

        cls = type(self)
        builtin = [m for m in self.models if m.endswith(":free")]
        if cls._free_cache and time.time() < cls._free_cache[0]:
            return list(cls._free_cache[1])
        try:
            client = await _get_client(self.name)
            response = await client.get(f"{self.api_base}/models", timeout=6.0)
            response.raise_for_status()
            listed = {
                m["id"]: m.get("context_length") or 0
                for m in response.json()["data"]
                # "~maker/name-latest:free" entries are aliases of others.
                if m["id"].endswith(":free") and not m["id"].startswith("~")
            }
            if not listed:
                raise ValueError("no free models listed")
        except Exception as exc:
            logger.info("openrouter: could not fetch the free model list (%s)", exc)
            cls._free_cache = (time.time() + cls.FREE_LIST_RETRY_S, builtin)
            return builtin
        preferred = [m for m in builtin if m in listed]
        others = sorted((m for m in listed if m not in preferred), key=lambda m: (-listed[m], m))
        cls._free_cache = (time.time() + cls.FREE_LIST_TTL_S, preferred + others)
        return preferred + others

    def _check_url(self) -> str:
        # The model list is public, so it says nothing about the key.
        return f"{self.api_base}/key"

    async def _free_fallbacks_for(self, current: str) -> list[str]:
        return [m for m in await self.live_free_models() if m != current]

    async def list_models(self) -> list[str]:
        paid = [m for m in self.models if not m.endswith(":free")]
        return await self.live_free_models() + paid
