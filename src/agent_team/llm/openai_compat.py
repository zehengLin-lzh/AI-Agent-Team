"""OpenAI-compatible provider base.

Most frontier LLM APIs use the OpenAI chat completions format. This class
holds the request, streaming, retry and model-list logic for all of them; a
source whose wire format differs (Anthropic) overrides the small methods that
build a request and read an answer.
"""
from __future__ import annotations

import json
import re
import time
import httpx
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from agent_team.events import EventEmitter

from agent_team.llm.base import LLMProvider, TokenStats, SessionTokenTracker, note_usage
from agent_team.llm.keys import get_key, has_key, PROVIDER_KEY_URLS

_shared_clients: dict[str, httpx.AsyncClient] = {}

MAX_RETRIES = 4
LIST_TTL_S = 3600        # how long a fetched model list is reused
LIST_RETRY_S = 60        # how soon to look again after a failed fetch
RETRYABLE = (429, 503, 529)

# A model that is no longer served: 404 mostly, but some answer 400.
_MODEL_GONE = re.compile(
    r"model[^\n]{0,120}(?:not[ _]found|not exist|decommission|deprecat|retired|no longer|not available|unable to access)|"
    r"(?:unknown|invalid|unable to access)[ _]model",
    re.IGNORECASE,
)
# A 429 that waiting does not cure: the account has nothing left to spend.
_NO_CREDIT = re.compile(r"insufficient[_ ]quota|insufficient balance|billing|credit", re.IGNORECASE)
# Listed next to the chat models, but not something an agent can talk to.
_NOT_CHAT = re.compile(
    r"embed|tts|whisper|transcri|speech|audio|voice|realtime|-live|image|dall-e|imagen|veo|sora|video|"
    r"moderation|guard|rerank|ocr|orpheus|robotics|computer-use|aqa|babbage|davinci|instruct-0914",
    re.IGNORECASE,
)


class ProviderError(RuntimeError):
    """A source refused or failed a request. The text names the source and the HTTP status."""


async def _get_client(provider_name: str) -> httpx.AsyncClient:
    if provider_name not in _shared_clients or _shared_clients[provider_name].is_closed:
        _shared_clients[provider_name] = httpx.AsyncClient(
            timeout=300.0,
            limits=httpx.Limits(max_connections=4, max_keepalive_connections=2),
        )
    return _shared_clients[provider_name]


class OpenAICompatProvider(LLMProvider):
    """Base class for OpenAI-compatible API providers."""

    name: str = "openai_compat"
    label: str = ""
    api_base: str = ""
    default_model: str = ""
    # The models named here are the ones known to suit the agents, best first.
    # The list shown to people is what the source says it serves right now.
    models: list[str] = []
    # Light agents use "fast", the ones that think and write use "reasoning".
    tier_models: dict[str, str] = {}
    key_provider: str = ""  # key name in PROVIDER_KEY_NAMES
    max_tokens: int = 4096
    # Reasoning models refuse sampling settings, and count their thinking
    # towards the limit under a different name.
    sends_sampling: bool = True
    max_tokens_name: str = "max_tokens"
    # Whether usage has to be asked for when streaming.
    asks_for_usage: bool = False

    def __init__(self):
        self._active_model: str = self.default_model
        self._refused: set[str] = set()                 # request fields this source said no to
        self._gone: dict[str, str] = {}                 # retired model -> what is used instead
        self._listed: tuple[float, str, list[str]] | None = None   # (good until, for which key, ids)

    def get_active_model(self) -> str:
        return self._active_model

    def set_active_model(self, model: str) -> None:
        self._active_model = model

    # ── which models there are ───────────────────────────────────────────

    def _models_url(self) -> str:
        return f"{self.api_base}/models"

    def _ids_in(self, data) -> list[str]:
        """The model ids in a model-list answer."""
        entries = data if isinstance(data, list) else data.get("data") or data.get("models") or []
        ids = [str(e.get("id") or e.get("name") or "") for e in entries if isinstance(e, dict)]
        return [i.removeprefix("models/") for i in ids if i]

    async def _served(self) -> list[str]:
        """Chat models the source lists right now; [] when it cannot be asked."""
        key = self._resolve_key() or ""
        now = time.monotonic()
        if self._listed and self._listed[0] > now and self._listed[1] == key:
            return self._listed[2]
        ids: list[str] = []
        if key or not self.key_provider:
            try:
                client = await _get_client(self.name)
                r = await client.get(self._models_url(), headers=self._get_headers(), timeout=6.0)
                r.raise_for_status()
                ids = [i for i in self._ids_in(r.json()) if not _NOT_CHAT.search(i)]
            except Exception:
                ids = []
        self._listed = (now + (LIST_TTL_S if ids else LIST_RETRY_S), key, ids)
        return ids

    async def list_models(self) -> list[str]:
        served = await self._served()
        if not served:
            return list(self.models)
        # A known model that is not listed may still be an alias, but offering
        # only what is listed never offers one that has been shut down.
        known = [m for m in self.models if m in served]
        return known + sorted(m for m in served if m not in known)

    async def _fallbacks_for(self, current: str) -> list[str]:
        """What to use when `current` is gone or, for free models, busy.

        Only a model this app chose is replaced. One a person typed or picked
        is theirs: that it does not exist is an error they should see.
        """
        if current not in self.models:
            return []
        served = await self._served()
        known = [m for m in self.models if m != current and m not in self._gone]
        return [m for m in known if m in served] if served else known

    async def _free_fallbacks_for(self, current: str) -> list[str]:
        """Free models to move to when `current` is rate limited or retired."""
        return [m for m in self.models if m.endswith(":free") and m != current]

    # ── the request ──────────────────────────────────────────────────────

    def _resolve_key(self) -> str | None:
        """Return the API key, consulting the credential pool when eligible.

        For providers in INDUSTRIALIZED_PROVIDERS, the pool performs
        round-robin across ``PROVIDER_API_KEY``, ``PROVIDER_API_KEY_2``, ...
        and skips keys currently cooling down. Falls back to ``get_key`` for
        single-key providers.
        """
        try:
            from agent_team.llm.registry import INDUSTRIALIZED_PROVIDERS
            if self.key_provider in INDUSTRIALIZED_PROVIDERS:
                from agent_team.llm.credential_pool import get_pool
                pool = get_pool(self.key_provider)
                pool.refresh()
                if pool.size() > 1:
                    pooled = pool.get_key()
                    if pooled:
                        return pooled
        except Exception:
            pass
        return get_key(self.key_provider)

    def _has_key(self) -> bool:
        return has_key(self.key_provider)

    def _no_key_message(self) -> str:
        return (
            f"No API key for {self.name}. "
            f"Run /key {self.key_provider} <your-key> to configure, "
            f"or get one at: {PROVIDER_KEY_URLS.get(self.key_provider, '')}"
        )

    def _get_headers(self) -> dict:
        headers = {"Content-Type": "application/json"}
        key = self._resolve_key()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        return headers

    def _get_chat_url(self) -> str:
        return f"{self.api_base}/chat/completions"

    def _payload(self, system_prompt: str, messages: list[dict], temperature: float,
                 model: str, stream: bool) -> dict:
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                *({"role": m.get("role", "user"), "content": m.get("content", "")} for m in messages),
            ],
            self.max_tokens_name: self.max_tokens,
            "stream": stream,
        }
        if self.sends_sampling:
            payload.update(temperature=temperature, top_p=0.9)
        if stream and self.asks_for_usage:
            payload["stream_options"] = {"include_usage": True}
        for name in self._refused:
            payload.pop(name, None)
        return payload

    def _without_refused(self, payload: dict, error: str) -> bool:
        """Take out of the request whatever a 400 names. True when that changed it.

        Which settings a model takes changes from one model to the next, and
        an unwanted one is the difference between an answer and no answer.
        """
        for name in ("temperature", "top_p", "stream_options"):
            if name in payload and name in error:
                payload.pop(name)
                self._refused.add(name)
                return True
        if "max_tokens" in payload and "max_completion_tokens" in error:
            payload["max_completion_tokens"] = payload.pop("max_tokens")
            self.max_tokens_name = "max_completion_tokens"
            return True
        return False

    # ── the answer ───────────────────────────────────────────────────────

    def _read_chunk(self, chunk: dict, stats: TokenStats) -> tuple[str, str | None]:
        """One streamed event: (text in it, what went wrong or None)."""
        if chunk.get("error"):
            return "", _message_of(chunk["error"])
        usage = chunk.get("usage")
        if usage:
            stats.prompt_tokens = usage.get("prompt_tokens") or 0
            stats.completion_tokens = usage.get("completion_tokens") or 0
            stats.total_tokens = usage.get("total_tokens") or 0
        choices = chunk.get("choices") or []
        if not choices:
            return "", None
        return (choices[0].get("delta") or {}).get("content") or "", None

    def _usage_of(self, data: dict) -> TokenStats:
        """The tokens of a whole, unstreamed answer."""
        usage = data.get("usage") or {}
        prompt, completion = usage.get("prompt_tokens") or 0, usage.get("completion_tokens") or 0
        return TokenStats(prompt, completion, usage.get("total_tokens") or prompt + completion)

    def _text_of(self, data: dict) -> str:
        """The text of a whole, unstreamed answer."""
        choices = data.get("choices") or []
        return (choices[0].get("message") or {}).get("content") or "" if choices else ""

    def _failed(self, status: int, body: str) -> str:
        return f"{self.name} API error ({status}): {body[:500]}"

    async def health_check(self) -> dict:
        """Whether the key is accepted. Asks for the model list, which costs nothing."""
        if self.key_provider and not self._has_key():
            return {
                "status": "no_key",
                "provider": self.name,
                "error": f"API key not set. Get one at: {PROVIDER_KEY_URLS.get(self.key_provider, '')}",
                "hint": f"Run /key {self.key_provider} <your-key> to configure",
            }
        try:
            client = await _get_client(self.name)
            r = await client.get(self._check_url(), headers=self._get_headers(), timeout=6.0)
        except Exception as e:
            return {"status": "error", "provider": self.name, "error": str(e) or type(e).__name__}
        if r.status_code == 200:
            return {"status": "ok", "provider": self.name, "model": self._active_model}
        return {
            "status": "error",
            "provider": self.name,
            "error": f"HTTP {r.status_code}: {r.text[:200]}",
        }

    def _check_url(self) -> str:
        """An address that answers 200 only to a good key, and is free to ask."""
        return self._models_url()

    # ── LLMProvider ──────────────────────────────────────────────────────

    async def _next_attempt(self, payload: dict, status: int, body: str, attempt: int,
                            fallbacks: list[str] | None) -> tuple[bool, float, str, list[str] | None]:
        """What to do about a refused request: (try again, after how long, what to tell, models left)."""
        if attempt >= MAX_RETRIES:
            return False, 0, "", fallbacks
        if status in (400, 422) and self._without_refused(payload, body):
            return True, 0, "", fallbacks
        model = payload["model"]
        free = model.endswith(":free")
        gone = status == 404 or (status == 400 and bool(_MODEL_GONE.search(body)))
        if gone or status in RETRYABLE:
            if fallbacks is None:
                fallbacks = await (self._free_fallbacks_for(model) if free else self._fallbacks_for(model))
        if gone:
            if not fallbacks:
                return False, 0, "", fallbacks
            payload["model"], rest = fallbacks[0], fallbacks[1:]
            self._gone[model] = payload["model"]
            return True, 1, f"{model} is unavailable → switching to {payload['model']}", rest
        if status in RETRYABLE:
            if status == 429 and _NO_CREDIT.search(body):
                return False, 0, "", fallbacks
            # Free models have tight limits of their own, so another one may
            # well answer. A paid account's limit covers all of its models.
            if free and fallbacks:
                payload["model"], rest = fallbacks[0], fallbacks[1:]
                return True, 1, f"Rate limited → switching to {payload['model']}", rest
            wait = 5 * (attempt + 1)  # 5s, 10s, 15s, 20s
            return True, wait, f"Rate limited, waiting {wait}s... ({attempt + 1}/{MAX_RETRIES})", fallbacks
        return False, 0, "", fallbacks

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
        import asyncio

        model = model_override or self._active_model
        model = self._gone.get(model, model)
        full_response = ""
        payload = self._payload(system_prompt, messages, temperature, model, stream=True)

        start_msg: dict = {
            "agent": agent_name,
            "color": agent_color,
            "model": model,
            "provider": self.name,
        }
        if display_name:
            start_msg["display_name"] = display_name
        await emitter.emit("agent_start", start_msg)

        agent_stats = TokenStats()
        start_time = time.monotonic_ns()
        problem: str | None = None

        try:
            if self.key_provider and not self._has_key():
                problem = self._no_key_message()
            else:
                client = await _get_client(self.name)
                fallbacks: list[str] | None = None  # looked up only when needed
                for attempt in range(MAX_RETRIES + 1):
                    problem = None
                    async with client.stream(
                        "POST", self._get_chat_url(), json=payload, headers=self._get_headers(),
                    ) as response:
                        if response.status_code == 200:
                            async for line in response.aiter_lines():
                                if not line.startswith("data:"):
                                    continue
                                data_str = line[5:].strip()
                                if data_str == "[DONE]":
                                    break
                                try:
                                    chunk = json.loads(data_str)
                                except json.JSONDecodeError:
                                    continue
                                token, wrong = self._read_chunk(chunk, agent_stats)
                                if token:
                                    full_response += token
                                    await emitter.emit("token", {"agent": agent_name, "content": token})
                                if wrong:
                                    problem = f"{self.name} API error: {wrong[:500]}"
                                    break
                            break
                        body = (await response.aread()).decode("utf-8", errors="replace")
                        status = response.status_code
                    problem = self._failed(status, body)
                    again, wait, notice, fallbacks = await self._next_attempt(
                        payload, status, body, attempt, fallbacks,
                    )
                    if not again:
                        break
                    if notice:
                        await emitter.emit("status", {"message": notice, "phase": "retry"})
                    if wait:
                        await asyncio.sleep(wait)
        except Exception as e:
            problem = f"{self.name} error: {str(e) or type(e).__name__}"

        if not problem and not full_response.strip():
            problem = f"{self.name} returned an empty answer. It may have used all of its room for thinking."
        if problem:
            await emitter.emit("error", {"agent": agent_name, "content": problem})

        elapsed_ns = time.monotonic_ns() - start_time
        if agent_stats.completion_tokens == 0 and full_response:
            agent_stats.completion_tokens = max(1, len(full_response) // 4)
        agent_stats.total_tokens = agent_stats.prompt_tokens + agent_stats.completion_tokens
        agent_stats.eval_duration_ns = elapsed_ns

        if token_tracker and agent_stats.total_tokens:
            token_tracker.record(agent_name, agent_stats)

        await emitter.emit("agent_done", {
            "agent": agent_name,
            "token_stats": {
                "prompt_tokens": agent_stats.prompt_tokens,
                "completion_tokens": agent_stats.completion_tokens,
                "total_tokens": agent_stats.total_tokens,
                "tokens_per_second": round(agent_stats.tokens_per_second, 1),
            } if agent_stats.total_tokens else {},
        })
        return full_response

    async def call(
        self,
        system_prompt: str,
        messages: list[dict],
        temperature: float = 0.3,
        model_override: str | None = None,
    ) -> str:
        import asyncio

        if self.key_provider and not self._has_key():
            raise ProviderError(self._no_key_message())
        model = model_override or self._active_model
        payload = self._payload(
            system_prompt, messages, temperature, self._gone.get(model, model), stream=False,
        )
        client = await _get_client(self.name)
        fallbacks: list[str] | None = None
        attempt = 0
        while True:
            r = await client.post(self._get_chat_url(), json=payload, headers=self._get_headers())
            if r.status_code == 200:
                data = r.json()
                if data.get("error"):
                    raise ProviderError(f"{self.name} API error: {_message_of(data['error'])[:500]}")
                note_usage(self._usage_of(data))
                return self._text_of(data)
            again, wait, _, fallbacks = await self._next_attempt(
                payload, r.status_code, r.text, attempt, fallbacks,
            )
            if not again:
                raise ProviderError(self._failed(r.status_code, r.text))
            attempt += 1
            if wait:
                await asyncio.sleep(wait)


def _message_of(error) -> str:
    """The readable part of an error object, or all of it."""
    if isinstance(error, dict):
        return str(error.get("message") or error)
    return str(error)
