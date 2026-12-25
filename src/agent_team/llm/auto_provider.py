"""The "auto" model source: tries the others in order and moves on when one
cannot answer.

It never talks to a model itself. For each request it hands the work to the
first source that is usable; when that one fails (rate limit, quota used up,
not running, not signed in, or an answer cut off partway) it leaves a line
in the task's timeline and tries the next. A failure that usually passes in
seconds (overloaded, a dropped connection) gets the same source asked again
first. A source that failed before
producing any text is left alone for a while, so a task does not keep paying
the same failure.

Order: your own sources (see registry._load_local_providers), then every
provider that has a key (OpenRouter's free models first), then Ollama. `"auto_order": ["name", ...]` in
agent_team.config.json replaces it.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import TYPE_CHECKING

from agent_team.llm.base import LLMProvider, SessionTokenTracker

if TYPE_CHECKING:
    from agent_team.events import EventEmitter

logger = logging.getLogger(__name__)

COOLDOWN_S = 600.0          # how long a source that failed is skipped
HEALTH_CACHE_S = 30.0       # how long a source's "usable" answer is reused
RETRY_WAITS_S = (2.0, 6.0)  # waits before asking the same source again after a passing failure

# A failure that usually clears by itself within seconds: the service is
# overloaded or restarting, or the connection dropped. Asking the same source
# again is quicker than moving to a slower one, and with a single source it is
# the difference between an answer and a failed task.
_PASSING = re.compile(
    r"overload|\b(?:500|502|503|504|529)\b|timed?[ -]?out|temporar|try again|"
    r"connection (?:reset|refused|error|closed|aborted)|server disconnected",
    re.IGNORECASE,
)
# Waiting a few seconds does not help these, whatever else the message says.
_LASTING = re.compile(
    r"usage limit|quota|rate.?limit|\b(?:401|403|429)\b|not (?:logged|signed) in|"
    r"api key|credit|billing",
    re.IGNORECASE,
)


def is_passing(error: str) -> bool:
    """Whether a failure is worth one more try at the same source."""
    return bool(_PASSING.search(error)) and not _LASTING.search(error)



def label_of(provider: LLMProvider) -> str:
    """The name to show people for a source."""
    return getattr(provider, "label", "") or provider.name


class _Attempt:
    """Stands between one source and the task while that source tries.

    The opening and closing agent events are held back until the source has
    produced text, so a source that fails first leaves no trace in the task.
    An "error" event is always held back: it would fail the whole task, and
    whether it should is for AutoProvider to decide once it knows if another
    source can take over.
    """

    def __init__(self, inner: EventEmitter) -> None:
        self._inner = inner
        self._start: dict | None = None
        self._done: dict | None = None
        self.streamed = False
        self.error: str | None = None

    async def emit(self, event_type: str, data: dict) -> None:
        if event_type == "error":
            self.error = str(data.get("content") or "error")
        elif self.streamed:
            await self._inner.emit(event_type, data)
        elif event_type == "agent_start":
            self._start = data
        elif event_type == "agent_done":
            self._done = data
        elif event_type == "token":
            await self._open()
            await self._inner.emit(event_type, data)
        else:
            await self._inner.emit(event_type, data)

    async def _open(self) -> None:
        self.streamed = True
        if self._start is not None:
            await self._inner.emit("agent_start", self._start)

    async def deliver_unstreamed(self, agent_name: str, text: str) -> None:
        """For a source that returned its text without streaming any of it."""
        if self.streamed:
            return
        await self._open()
        await self._inner.emit("token", {"agent": agent_name, "content": text})
        await self._inner.emit("agent_done", self._done or {"agent": agent_name, "token_stats": {}})

    def __getattr__(self, name: str):
        # receive() and anything else a source may ask of the task's emitter.
        return getattr(self._inner, name)


def _first_time(emitter, switch: tuple[str, str]) -> bool:
    """Whether this run has not yet been told about this switch.

    Agents that work side by side all meet the same failed source, and so
    does every agent after them while the fallback is resting too.
    """
    try:
        said = vars(emitter).setdefault("_auto_switches_said", set())
    except TypeError:        # an emitter without attributes of its own
        return True
    if switch in said:
        return False
    said.add(switch)
    return True


class AutoProvider(LLMProvider):
    name = "auto"
    label = "Auto"

    def __init__(self) -> None:
        self._resting: dict[str, float] = {}             # name -> monotonic time it may be tried again
        self._worked: dict[str, float] = {}              # name -> monotonic time it last answered
        self._usable_cache: dict[str, tuple[float, bool]] = {}

    # ── which sources, in which order ────────────────────────────────────

    def order(self) -> list[str]:
        from agent_team import config
        from agent_team.llm.registry import KEYED, list_local_providers, list_providers

        known = set(list_providers()) - {self.name}
        try:
            wanted = json.loads(config.CONFIG_FILE.read_text()).get("auto_order")
        except (OSError, ValueError, AttributeError):
            wanted = None
        if not (isinstance(wanted, list) and wanted):
            wanted = [*list_local_providers(), *KEYED, "ollama"]
        return [name for name in dict.fromkeys(wanted) if name in known]

    async def _usable(self, name: str) -> bool:
        """Whether a source could answer right now, without spending anything."""
        from agent_team.llm.keys import has_key
        from agent_team.llm.registry import get_provider

        provider = get_provider(name)
        key_name = getattr(provider, "key_provider", None)
        if key_name:
            # Asking each one would hold up every answer; having a key is enough.
            return has_key(key_name)
        cached = self._usable_cache.get(name)
        if cached and time.monotonic() - cached[0] < HEALTH_CACHE_S:
            return cached[1]
        try:
            ok = (await provider.health_check()).get("status") == "ok"
        except Exception:
            ok = False
        self._usable_cache[name] = (time.monotonic(), ok)
        return ok

    async def candidates(self) -> list[LLMProvider]:
        """Usable sources in order; ones that failed recently go last, not away."""
        from agent_team.llm.registry import get_provider

        now = time.monotonic()
        fresh, resting = [], []
        for name in self.order():
            if not await self._usable(name):
                continue
            (resting if self._resting.get(name, 0) > now else fresh).append(get_provider(name))
        # With nothing fresh left, start from the one that answered most
        # recently: a source that is out of quota would otherwise be asked
        # again before every single answer.
        resting.sort(key=lambda source: -self._worked.get(source.name, 0.0))
        return fresh + resting

    def _rest(self, name: str) -> None:
        self._resting[name] = time.monotonic() + COOLDOWN_S

    def _answered(self, name: str) -> None:
        """It works again, whatever went wrong before."""
        self._worked[name] = time.monotonic()
        self._resting.pop(name, None)

    # ── which model to ask a source for ──────────────────────────────────

    @staticmethod
    def _model_for(source: LLMProvider, wanted: str | None) -> str | None:
        """Translate the pipeline's request into this source's own model name."""
        from agent_team.config import PROVIDER_MODELS
        from agent_team.llm.registry import TIER_PREFIX, tier_models_for

        if not wanted:
            return None
        if wanted.startswith(TIER_PREFIX):
            tier = wanted[len(TIER_PREFIX):]
        else:
            # A concrete model name from one source: find which tier it is.
            tier = next(
                (t for models in PROVIDER_MODELS.values() for t, m in models.items() if m == wanted),
                None,
            )
        models = tier_models_for(source.name)
        if not (tier and models):
            return None
        return models.get(tier) or models.get("fast")

    # ── LLMProvider ──────────────────────────────────────────────────────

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
        sources = await self.candidates()
        last_error, partial = "no model source is available", ""
        for index, source in enumerate(sources):
            for wait in (*RETRY_WAITS_S, None):
                attempt = _Attempt(emitter)
                try:
                    text = await source.stream(
                        system_prompt=system_prompt,
                        messages=messages,
                        emitter=attempt,
                        agent_name=agent_name,
                        agent_color=agent_color,
                        temperature=temperature,
                        token_tracker=token_tracker,
                        display_name=display_name,
                        model_override=self._model_for(source, model_override),
                    )
                except Exception as exc:  # a source should report, not raise; some do
                    text, attempt.error = "", attempt.error or f"{type(exc).__name__}: {exc}"

                failed_before_text = bool(attempt.error) and not attempt.streamed
                if wait is None or not (failed_before_text and is_passing(attempt.error or "")):
                    break
                logger.info("auto: %s failed (%s); asking it again", source.name, attempt.error)
                await emitter.emit("status", {
                    "phase": "provider",
                    "message": (
                        f"{label_of(source)} could not answer ({_brief(attempt.error or '')}). "
                        f"Trying it again in {wait:g} s."
                    ),
                })
                await asyncio.sleep(wait)

            if text and not attempt.error:
                self._answered(source.name)
                await attempt.deliver_unstreamed(agent_name, text)  # no-op if it streamed
                return text

            last_error = attempt.error or "it returned nothing"
            partial = text if attempt.streamed else ""
            if not attempt.streamed:
                # Failing before any text is how a rate limit, a used-up quota
                # or a source that is down looks: leave it alone for a while.
                # One answer cut off partway says little about the next.
                self._rest(source.name)
            logger.info("auto: %s could not answer: %s", source.name, last_error)
            if index + 1 < len(sources):
                # A cut-off answer stays in the timeline as its own closed
                # block; the next source starts a new one.
                what = "stopped partway" if attempt.streamed else "could not answer"
                switch = (source.name, sources[index + 1].name)
                if not attempt.streamed and not _first_time(emitter, switch):
                    continue   # this run was told already; once is enough
                await emitter.emit("status", {
                    "phase": "provider",
                    "message": (
                        f"{label_of(source)} {what} ({_brief(last_error)}). "
                        f"Switching to {label_of(sources[index + 1])}."
                    ),
                })

        if partial:
            # The last source got partway: report its own error, as it would alone.
            await emitter.emit("error", {"agent": agent_name, "content": last_error})
            return partial
        await emitter.emit("error", {
            "agent": agent_name,
            "content": f"No model source could answer. Last error: {last_error}",
        })
        return ""

    async def call(
        self,
        system_prompt: str,
        messages: list[dict],
        temperature: float = 0.3,
        model_override: str | None = None,
    ) -> str:
        last: Exception | None = None
        for source in await self.candidates():
            for wait in (*RETRY_WAITS_S, None):
                try:
                    text = await source.call(
                        system_prompt=system_prompt,
                        messages=messages,
                        temperature=temperature,
                        model_override=self._model_for(source, model_override),
                    )
                    break
                except Exception as exc:
                    last = exc
                    text = ""
                    if wait is None or not is_passing(f"{type(exc).__name__}: {exc}"):
                        break
                    await asyncio.sleep(wait)
            if text:
                self._answered(source.name)
                return text
            self._rest(source.name)
        if last:
            raise last
        return ""

    async def list_models(self) -> list[str]:
        return []  # the model depends on the source that answers

    def get_active_model(self) -> str:
        return "auto"

    def set_active_model(self, model: str) -> None:
        pass

    async def health_check(self) -> dict:
        from agent_team.llm.registry import get_provider

        usable = [get_provider(n) for n in self.order() if await self._usable(n)]
        if not usable:
            return {
                "status": "error",
                "provider": self.name,
                "error": "No model source is available: add an API key in Settings, or start Ollama.",
            }
        return {
            "status": "ok",
            "provider": self.name,
            "sources": [s.name for s in usable],
            "note": " → ".join(label_of(s) for s in usable),
        }


def _brief(text: str, limit: int = 140) -> str:
    one_line = " ".join(str(text).split())
    return one_line if len(one_line) <= limit else one_line[: limit - 1] + "…"
