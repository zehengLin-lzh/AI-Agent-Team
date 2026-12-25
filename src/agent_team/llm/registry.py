"""LLM provider registry — switch between Ollama, HuggingFace, OpenAI, Anthropic, etc."""
from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import TYPE_CHECKING

from agent_team.llm.base import LLMProvider, SessionTokenTracker
from agent_team.llm.rate_tracker import get_tracker

if TYPE_CHECKING:
    from agent_team.events import EventEmitter

logger = logging.getLogger(__name__)

# Providers covered by C2 Provider Industrialization (pre-call throttling,
# credential rotation, prompt caching, pricing). Other providers continue to
# use the unwrapped path.
INDUSTRIALIZED_PROVIDERS = frozenset({"anthropic", "openai", "openrouter"})

# Lazy-initialized providers
_providers: dict[str, LLMProvider] = {}
_local_names: list[str] = []

# A routed model is normally a model name. With the "auto" source the model
# depends on which source ends up answering, so the pipeline passes the tier
# instead, spelled "tier:fast" or "tier:reasoning".
TIER_PREFIX = "tier:"


# Providers that take an API key, in the order they are considered when
# nobody has chosen one. OpenRouter first: it has models that cost nothing.
KEYED = (
    "openrouter", "anthropic", "openai", "google", "deepseek",
    "mistral", "groq", "together", "cohere", "huggingface",
)
_BUILT_IN = ("auto", "ollama", *KEYED)

# The model a person chose for a source, for every agent. Without one, each
# agent uses the model of its tier.
_picked: dict[str, str] = {}
_unpicked: dict[str, str] = {}      # what each of those sources used before


def _choice_file() -> Path | None:
    """Where the source and model picked in the app are kept; None when off."""
    from agent_team import config
    if os.environ.get("AGENT_TEAM_REMEMBER_MODEL", "").strip().lower() in ("off", "0", "false", "no"):
        return None
    return config.DATA_DIR / "model_choice.json"


def _remembered() -> dict:
    path = _choice_file()
    try:
        saved = json.loads(path.read_text()) if path else {}
    except (OSError, ValueError):
        return {}
    return saved if isinstance(saved, dict) else {}


def remember_choice() -> None:
    """Keep the current source and picked models for the next start."""
    path = _choice_file()
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"provider": _active_provider, "models": _picked}, indent=2) + "\n")
    except OSError as exc:
        logger.warning("could not remember the chosen model: %s", exc)


def _local_provider_files() -> list[Path]:
    """Files in the local model-source folder, in a fixed order; [] when off."""
    from agent_team import config
    if os.environ.get(config.LOCAL_PROVIDERS_ENV, "").strip().lower() in ("off", "0", "false", "no"):
        return []
    folder = config.LOCAL_PROVIDERS_DIR
    if not folder.is_dir():
        return []
    return sorted(
        p for p in folder.glob("*.py")
        if not p.name.startswith(("_", "test_")) and p.name != "conftest.py"
    )


def _detect_default_provider() -> str:
    """Pick the source to start with, without any network call.

    The one chosen last time, if it is still there. With a model source of
    your own present: "auto", which tries it first and moves on to the
    others. Otherwise the first provider that has a key, else Ollama.
    """
    remembered = _remembered().get("provider")
    if remembered in _BUILT_IN or (remembered and _local_provider_files()):
        return remembered
    if _local_provider_files():
        return "auto"
    if os.environ.get("OPENROUTER_API_KEY"):
        return "openrouter"
    try:
        from agent_team.llm.keys import has_key
        for name in KEYED:
            if has_key(name):
                return name
    except Exception:
        pass
    return "ollama"

_active_provider: str = _detect_default_provider()


async def auto_fallback_provider() -> None:
    """Check if the active provider works; fall back to Ollama if it's rate-limited.

    Call this once at session start (not at import time) to avoid slow imports.
    """
    global _active_provider
    if _active_provider == "ollama":
        return  # Already local, nothing to fall back to
    try:
        provider = get_provider()
        health = await provider.health_check()
        status = health.get("status", "")
        error = health.get("error", "")
        if status != "ok" and ("429" in str(error) or "rate limit" in str(error).lower()):
            _active_provider = "ollama"
    except Exception:
        _active_provider = "ollama"


def _ensure_providers():
    """Initialize all providers on first access."""
    global _active_provider
    if _providers:
        return

    # Load API keys from .env
    from agent_team.llm.keys import load_keys_into_env
    load_keys_into_env()

    # Local providers
    from agent_team.llm.ollama_provider import OllamaProvider
    from agent_team.llm.huggingface_provider import HuggingFaceProvider
    _providers["ollama"] = OllamaProvider()
    _providers["huggingface"] = HuggingFaceProvider()

    # Frontier providers
    from agent_team.llm.providers import (
        OpenAIProvider, AnthropicProvider, GoogleProvider,
        MistralProvider, GroqProvider, DeepSeekProvider,
        CohereProvider, TogetherProvider, OpenRouterProvider,
    )
    _providers["openai"] = OpenAIProvider()
    _providers["anthropic"] = AnthropicProvider()
    _providers["google"] = GoogleProvider()
    _providers["mistral"] = MistralProvider()
    _providers["groq"] = GroqProvider()
    _providers["deepseek"] = DeepSeekProvider()
    _providers["cohere"] = CohereProvider()
    _providers["together"] = TogetherProvider()
    _providers["openrouter"] = OpenRouterProvider()

    _load_local_providers()

    from agent_team.llm.auto_provider import AutoProvider
    _providers["auto"] = AutoProvider()

    if _active_provider not in _providers:
        # The remembered source was one of your own and is gone.
        _active_provider = "ollama"
    saved = _remembered().get("models")
    for name, model in (saved.items() if isinstance(saved, dict) else ()):
        if name in _providers and name != "auto" and isinstance(model, str) and model:
            pick_model(model, name)


def _load_local_providers() -> None:
    """Register the model sources found in the local folder.

    Each file sets PROVIDER to an LLMProvider instance. A file that fails
    to load is reported and skipped: one broken file must not stop the
    backend from starting.
    """
    import importlib.util

    _local_names.clear()
    for path in _local_provider_files():
        try:
            spec = importlib.util.spec_from_file_location(f"agent_team_local_provider_{path.stem}", path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            provider = getattr(module, "PROVIDER", None)
            if not isinstance(provider, LLMProvider):
                raise TypeError("it must set PROVIDER to an LLMProvider instance")
            if provider.name in _providers:
                raise ValueError(f"the name '{provider.name}' is already taken")
        except Exception as exc:
            logger.warning("Skipped local model source %s: %s", path.name, exc)
            continue
        _providers[provider.name] = provider
        _local_names.append(provider.name)


def list_local_providers() -> list[str]:
    """Names of the sources that came from the local folder, in load order."""
    _ensure_providers()
    return list(_local_names)


def tier_models_for(name: str) -> dict | None:
    """The {"fast": ..., "reasoning": ...} models of a source, if it has tiers.

    A source may carry its own `tier_models`; the built-in ones are listed
    in config.PROVIDER_MODELS.
    """
    from agent_team.config import PROVIDER_MODELS
    _ensure_providers()
    own = getattr(_providers.get(name), "tier_models", None)
    return dict(own) if own else PROVIDER_MODELS.get(name)


def pick_model(model: str | None, name: str | None = None) -> None:
    """Use `model` for every agent with a source; None goes back to its tiers."""
    _ensure_providers()
    name = name or _active_provider
    provider = _providers[name]
    if model:
        _unpicked.setdefault(name, provider.get_active_model())
        _picked[name] = model
        provider.set_active_model(model)
    elif _picked.pop(name, None):
        provider.set_active_model(_unpicked.pop(name))


def picked_model(name: str | None = None) -> str | None:
    """The model a person chose for a source, if any."""
    _ensure_providers()
    return _picked.get(name or _active_provider)


def resolve_tier_model(tier: str) -> str | None:
    """What to pass as the model for a tier with the active source.

    None means "the source's own active model" (it has no tiers).
    """
    _ensure_providers()
    name = get_active_provider_name()
    if name == "auto":
        return f"{TIER_PREFIX}{tier}"
    # A source of your own is told of the choice and builds its tiers from it.
    if name in _picked and name not in _local_names:
        return _picked[name]
    models = tier_models_for(name)
    return (models.get(tier) or models.get("fast")) if models else None


def get_provider(name: str | None = None) -> LLMProvider:
    """Get a provider by name, or the active provider."""
    _ensure_providers()
    if (name or _active_provider) not in _providers:
        raise ValueError(f"Unknown provider '{name or _active_provider}'. Available: {list(_providers.keys())}")
    return _providers[name or _active_provider]


def set_provider(name: str) -> None:
    """Switch the active provider."""
    global _active_provider
    _ensure_providers()
    if name not in _providers:
        raise ValueError(f"Unknown provider '{name}'. Available: {list(_providers.keys())}")
    _active_provider = name


def get_active_provider_name() -> str:
    return _active_provider


def list_providers() -> list[str]:
    """Every source, the automatic one and your own first."""
    _ensure_providers()
    first = ["auto", *_local_names]
    return first + [name for name in _providers if name not in first]


# ── Convenience functions (match the old API) ────────────────────────────────

def get_active_model() -> str:
    return get_provider().get_active_model()


def set_active_model(model: str) -> None:
    get_provider().set_active_model(model)


async def _wait_if_throttled(provider_name: str) -> None:
    """Pre-call throttle check; sleeps if provider is near its rate limit."""
    if provider_name not in INDUSTRIALIZED_PROVIDERS:
        return
    tracker = get_tracker(provider_name)
    need_wait, wait_s = tracker.should_throttle()
    if need_wait and wait_s > 0:
        logger.info(
            "rate_tracker: %s near limit, sleeping %.1fs", provider_name, wait_s,
        )
        await asyncio.sleep(min(wait_s, 30.0))  # cap sleep to keep UX sane


async def stream_llm(
    system_prompt: str,
    messages: list[dict],
    emitter: EventEmitter,
    agent_name: str,
    agent_color: str = "#ffffff",
    temperature: float = 0.3,
    token_tracker: SessionTokenTracker | None = None,
    display_name: str = "",
    model_override: str | None = None,
    # Legacy alias — callers using ws= keyword will still work
    ws: object | None = None,
) -> str:
    """Stream via the active provider."""
    # Support legacy ws= keyword for backward compat during migration
    target = emitter if emitter is not None else ws
    provider = get_provider()
    await _wait_if_throttled(provider.name)
    result = await provider.stream(
        system_prompt=system_prompt,
        messages=messages,
        emitter=target,
        agent_name=agent_name,
        agent_color=agent_color,
        temperature=temperature,
        token_tracker=token_tracker,
        display_name=display_name,
        model_override=model_override,
    )
    _record_usage(provider.name, agent_name, token_tracker, model_override)
    return result


async def call_llm(
    system_prompt: str,
    messages: list[dict],
    temperature: float = 0.3,
    model_override: str | None = None,
) -> str:
    """Non-streaming call via the active provider."""
    provider = get_provider()
    await _wait_if_throttled(provider.name)
    return await provider.call(
        system_prompt=system_prompt,
        messages=messages,
        temperature=temperature,
        model_override=model_override,
    )


def _record_usage(
    provider_name: str,
    agent_name: str,
    token_tracker: SessionTokenTracker | None,
    model_override: str | None,
) -> None:
    if provider_name not in INDUSTRIALIZED_PROVIDERS or token_tracker is None:
        return
    stats = token_tracker.agents.get(agent_name)
    if stats is None:
        return
    total = stats.prompt_tokens + stats.completion_tokens
    if total > 0:
        get_tracker(provider_name).record(total)
    try:
        from agent_team.llm.pricing import current_session_usage
        provider = _providers.get(provider_name)
        model = model_override or (provider.get_active_model() if provider else "")
        current_session_usage().record(
            provider_name,
            model,
            prompt_tokens=stats.prompt_tokens,
            completion_tokens=stats.completion_tokens,
            cache_read_tokens=getattr(stats, "cache_read_tokens", 0),
            cache_write_tokens=getattr(stats, "cache_write_tokens", 0),
        )
    except Exception as e:  # pragma: no cover — never break the request path
        logger.debug("pricing.record failed: %s", e)
