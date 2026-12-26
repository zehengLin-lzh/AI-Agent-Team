"""Ollama LLM provider."""
from __future__ import annotations

import json
import httpx
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from agent_team.events import EventEmitter

from agent_team.config import OLLAMA_URL, OLLAMA_BASE_URL, PROVIDER_MODELS
from agent_team.llm.base import LLMProvider, TokenStats, SessionTokenTracker, note_usage

_shared_client: httpx.AsyncClient | None = None

# Installed models that turn text into numbers rather than answer.
_NOT_CHAT = ("embed", "bge-", "minilm", "rerank")


class OllamaError(RuntimeError):
    """Ollama cannot answer; the text says what to do about it."""


def _same(wanted: str, installed: str) -> bool:
    """"llama3" and "llama3:latest" are one model."""
    return installed == wanted or installed == f"{wanted}:latest" or f"{installed}:latest" == wanted


async def _get_client() -> httpx.AsyncClient:
    global _shared_client
    if _shared_client is None or _shared_client.is_closed:
        _shared_client = httpx.AsyncClient(
            timeout=300.0,
            limits=httpx.Limits(max_connections=4, max_keepalive_connections=2),
        )
    return _shared_client


class OllamaProvider(LLMProvider):
    name = "ollama"
    default_model = PROVIDER_MODELS["ollama"]["fast"]

    def __init__(self):
        self._active_model: str = self.default_model
        self._base_url: str = OLLAMA_BASE_URL
        self._chat_url: str = OLLAMA_URL

    def get_active_model(self) -> str:
        return self._active_model

    def set_active_model(self, model: str) -> None:
        self._active_model = model

    async def list_models(self) -> list[str]:
        try:
            client = await _get_client()
            r = await client.get(f"{self._base_url}/api/tags")
            return self._chat_models([m["name"] for m in r.json().get("models", [])])
        except Exception:
            return []

    def tiers_in_use(self, tiers: dict[str, str], installed: list[str]) -> dict[str, str]:
        """The models agents really get: the installed one that stands in for a missing one."""
        return {tier: self._best_of(model, installed) or model for tier, model in tiers.items()}

    @staticmethod
    def _chat_models(installed: list[str]) -> list[str]:
        return [m for m in installed if not any(word in m.lower() for word in _NOT_CHAT)]

    async def health_check(self) -> dict:
        try:
            client = await _get_client()
            r = await client.get(f"{self._base_url}/api/tags")
            models = [m["name"] for m in r.json().get("models", [])]
        except Exception as e:
            return {"status": "error", "provider": "ollama", "error": str(e) or type(e).__name__}
        usable = self._best_of(self._active_model, models)
        state = {
            "status": "ok" if usable else "no_model",
            "provider": "ollama",
            "model": usable or self._active_model,
            "model_available": any(_same(self._active_model, m) for m in models),
            "available_models": models,
        }
        if not usable:
            state["error"] = f"Ollama has no model yet. Run: ollama pull {self.default_model}"
        return state

    def _best_of(self, wanted: str, installed: list[str]) -> str | None:
        """The installed model to use when `wanted` is asked for."""
        chat = self._chat_models(installed)
        for choice in (wanted, self._active_model, *PROVIDER_MODELS["ollama"].values()):
            for model in chat:
                if _same(choice, model):
                    return model
        return chat[0] if chat else None

    async def _model_to_use(self, wanted: str | None) -> tuple[str, str]:
        """(a model that is installed, what to say about it or "").

        Few people have both of the models the agents ask for: asking for one
        that is not there is an error for every agent that wants it.
        """
        wanted = wanted or self._active_model
        try:
            client = await _get_client()
            r = await client.get(f"{self._base_url}/api/tags", timeout=5.0)
            installed = [m["name"] for m in r.json().get("models", [])]
        except httpx.HTTPError as exc:
            raise OllamaError(
                f"Ollama is not running ({type(exc).__name__}). Open the Ollama app, or run: ollama serve"
            ) from exc
        model = self._best_of(wanted, installed)
        if model is None:
            raise OllamaError(f"Ollama has no model yet. Run: ollama pull {self.default_model}")
        if _same(wanted, model):
            return model, ""
        return model, f"{wanted} is not installed in Ollama. Using {model} instead."

    @staticmethod
    def _calc_num_ctx(system_prompt: str, messages: list[dict], num_predict: int = 4096) -> int:
        """Calculate num_ctx based on actual prompt size.

        Using a fixed large num_ctx (e.g. 32768) causes Ollama to allocate
        a huge KV cache, which can timeout on 14B+ models.  Instead, size
        the context window to fit the actual prompt + generation headroom.
        """
        prompt_chars = len(system_prompt) + sum(
            len(m.get("content", "")) for m in messages
        )
        prompt_tokens = prompt_chars // 4  # rough estimate
        # prompt + generation + headroom, rounded up to nearest 2048
        needed = prompt_tokens + num_predict + 512
        aligned = ((needed + 2047) // 2048) * 2048
        return max(aligned, 4096)  # floor at 4096

    @staticmethod
    def _first_time(emitter, notice: str) -> bool:
        """Whether this run has not been told yet: several agents want the same model."""
        try:
            said = vars(emitter).setdefault("_ollama_said", set())
        except TypeError:
            return True
        if notice in said:
            return False
        said.add(notice)
        return True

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
        full_response = ""
        problem = notice = ""
        try:
            model, notice = await self._model_to_use(model_override)
        except OllamaError as exc:
            model, problem = model_override or self._active_model, str(exc)
        all_messages = [
            {"role": "system", "content": system_prompt},
            *messages,
        ]
        num_ctx = self._calc_num_ctx(system_prompt, messages)
        payload = {
            "model": model,
            "stream": True,
            "messages": all_messages,
            "options": {
                "temperature": temperature,
                "num_predict": 4096,
                "num_ctx": num_ctx,
                "top_p": 0.9,
            },
        }
        start_msg: dict = {
            "agent": agent_name,
            "color": agent_color,
            "model": model,
            "provider": "ollama",
        }
        if display_name:
            start_msg["display_name"] = display_name
        if notice and self._first_time(emitter, notice):
            await emitter.emit("status", {"phase": "setup", "message": notice})
        await emitter.emit("agent_start", start_msg)
        agent_stats = TokenStats()
        try:
            if problem:
                raise OllamaError(problem)
            client = await _get_client()
            async with client.stream("POST", self._chat_url, json=payload) as response:
                if response.status_code != 200:
                    error_body = ""
                    async for line in response.aiter_lines():
                        error_body += line
                    raise RuntimeError(
                        f"Ollama returned {response.status_code}: {error_body[:200]}"
                    )
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    try:
                        chunk = json.loads(line)
                        token = chunk.get("message", {}).get("content", "")
                        if token:
                            full_response += token
                            await emitter.emit("token", {
                                "agent": agent_name,
                                "content": token,
                            })
                        if chunk.get("done"):
                            agent_stats.prompt_tokens = chunk.get("prompt_eval_count", 0)
                            agent_stats.completion_tokens = chunk.get("eval_count", 0)
                            agent_stats.total_tokens = agent_stats.prompt_tokens + agent_stats.completion_tokens
                            agent_stats.eval_duration_ns = chunk.get("eval_duration", 0)
                    except json.JSONDecodeError:
                        continue
        except Exception as e:
            # Reported as an error, never returned as if the model had said
            # it: the pipeline would take it for this agent's answer.
            await emitter.emit("error", {
                "agent": agent_name,
                "content": str(e) if isinstance(e, OllamaError) else f"Ollama error: {str(e) or type(e).__name__}",
            })

        if token_tracker:
            token_tracker.record(agent_name, agent_stats)

        await emitter.emit("agent_done", {
            "agent": agent_name,
            "token_stats": {
                "prompt_tokens": agent_stats.prompt_tokens,
                "completion_tokens": agent_stats.completion_tokens,
                "total_tokens": agent_stats.total_tokens,
                "tokens_per_second": round(agent_stats.tokens_per_second, 1),
            },
        })
        return full_response

    async def call(
        self,
        system_prompt: str,
        messages: list[dict],
        temperature: float = 0.3,
        model_override: str | None = None,
    ) -> str:
        model, _ = await self._model_to_use(model_override)
        num_ctx = self._calc_num_ctx(system_prompt, messages)
        payload = {
            "model": model,
            "stream": False,
            "messages": [
                {"role": "system", "content": system_prompt},
                *messages,
            ],
            "options": {
                "temperature": temperature,
                "num_predict": 4096,
                "num_ctx": num_ctx,
                "top_p": 0.9,
            },
        }
        client = await _get_client()
        r = await client.post(self._chat_url, json=payload)
        r.raise_for_status()
        data = r.json()
        prompt, completion = data.get("prompt_eval_count") or 0, data.get("eval_count") or 0
        note_usage(TokenStats(prompt, completion, prompt + completion))
        return data.get("message", {}).get("content", "") or ""
