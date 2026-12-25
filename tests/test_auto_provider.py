"""The "auto" model source, the local model-source folder and tier routing.

No network and no real keys: the registry is filled with stand-in sources.
"""
import logging
import textwrap
from types import SimpleNamespace

import pytest

from agent_team import config
from agent_team.events import CallbackEmitter
from agent_team.llm import auto_provider, registry
from agent_team.llm.auto_provider import AutoProvider
from agent_team.llm.base import LLMProvider


class Source(LLMProvider):
    """A model source that follows a script instead of calling a model."""

    def __init__(self, name, behaviour="ok", *, tiers=None, healthy=True, label=""):
        self.name = name
        self.behaviour = behaviour
        self.healthy = healthy
        self.asked_for: list[str | None] = []
        if tiers:
            self.tier_models = tiers
        if label:
            self.label = label

    async def stream(self, system_prompt, messages, emitter, agent_name, agent_color="#fff",
                     temperature=0.3, token_tracker=None, display_name="", model_override=None):
        self.asked_for.append(model_override)
        await emitter.emit("agent_start", {"agent": agent_name, "provider": self.name})
        if self.behaviour == "raise":
            raise RuntimeError("socket closed")
        if self.behaviour in ("ok", "partial"):
            await emitter.emit("token", {"agent": agent_name, "content": f"from {self.name}"})
        if self.behaviour in ("error", "partial"):
            await emitter.emit("error", {"agent": agent_name, "content": f"{self.name} API error (429): slow down"})
        await emitter.emit("agent_done", {"agent": agent_name, "token_stats": {}})
        if self.behaviour == "unstreamed":
            return "all at once"
        return f"from {self.name}" if self.behaviour in ("ok", "partial") else ""

    async def call(self, system_prompt, messages, temperature=0.3, model_override=None):
        self.asked_for.append(model_override)
        if self.behaviour == "raise":
            raise RuntimeError("socket closed")
        return f"from {self.name}" if self.behaviour == "ok" else ""

    async def list_models(self):
        return []

    def get_active_model(self):
        return f"{self.name}-model"

    def set_active_model(self, model):
        pass

    async def health_check(self):
        return {"status": "ok" if self.healthy else "error"}


@pytest.fixture
def sources(tmp_path, monkeypatch):
    """Install stand-in sources: `sources(a, b)` makes "auto" try a, then b."""
    monkeypatch.setattr(config, "CONFIG_FILE", tmp_path / "agent_team.config.json")
    monkeypatch.setattr(config, "LOCAL_PROVIDERS_DIR", tmp_path / "local_providers")
    monkeypatch.delenv(config.LOCAL_PROVIDERS_ENV, raising=False)
    monkeypatch.setattr(registry, "_providers", {})
    monkeypatch.setattr(registry, "_local_names", [])
    monkeypatch.setattr(registry, "_active_provider", "auto")
    monkeypatch.setattr(registry, "_picked", {})
    monkeypatch.setattr(registry, "_unpicked", {})

    def install(*given):
        auto = AutoProvider()
        registry._providers.update({s.name: s for s in given})
        registry._providers["auto"] = install.auto = auto
        config.CONFIG_FILE.write_text('{"auto_order": [%s]}' % ", ".join(f'"{s.name}"' for s in given))
        return auto

    return install


async def _stream(auto, model=None):
    emitter = CallbackEmitter()
    text = await auto.stream("system", [{"role": "user", "content": "hi"}], emitter, "KAI", model_override=model)
    return text, emitter.events


def _types(events):
    return [t for t, _ in events]


class TestAutoStream:
    @pytest.mark.asyncio
    async def test_the_first_usable_source_answers(self, sources):
        first, second = Source("first"), Source("second")
        text, events = await _stream(sources(first, second))

        assert text == "from first"
        assert _types(events) == ["agent_start", "token", "agent_done"]
        assert second.asked_for == []

    @pytest.mark.asyncio
    async def test_a_source_that_fails_first_is_replaced_and_leaves_one_line(self, sources):
        limited = Source("limited", "error", label="Limited Cloud")
        backup = Source("backup", label="Backup")
        text, events = await _stream(sources(limited, backup))

        assert text == "from backup"
        # The failed attempt left no agent events and, above all, no error:
        # an "error" event fails the whole task.
        assert _types(events) == ["status", "agent_start", "token", "agent_done"]
        note = events[0][1]
        assert note["phase"] == "provider"
        assert "Limited Cloud" in note["message"] and "Backup" in note["message"] and "429" in note["message"]
        assert events[1][1]["provider"] == "backup"

    @pytest.mark.asyncio
    @pytest.mark.parametrize("behaviour", ["empty", "raise"])
    async def test_an_empty_answer_or_a_crash_counts_as_failing(self, sources, behaviour):
        text, events = await _stream(sources(Source("flaky", behaviour), Source("backup")))
        assert text == "from backup"
        assert "error" not in _types(events)

    @pytest.mark.asyncio
    async def test_when_every_source_fails_the_task_gets_the_last_error(self, sources):
        text, events = await _stream(sources(Source("a", "error"), Source("b", "error")))

        assert text == ""
        assert _types(events) == ["status", "error"]
        assert "b API error (429)" in events[-1][1]["content"]

    @pytest.mark.asyncio
    async def test_no_usable_source_is_an_error_that_says_so(self, sources):
        text, events = await _stream(sources(Source("down", healthy=False)))
        assert text == ""
        assert _types(events) == ["error"]
        assert "no model source is available" in events[0][1]["content"]

    @pytest.mark.asyncio
    async def test_a_source_that_is_not_usable_is_not_asked(self, sources):
        down, up = Source("down", healthy=False), Source("up")
        text, events = await _stream(sources(down, up))

        assert text == "from up"
        assert down.asked_for == []
        assert "status" not in _types(events)   # nothing was switched away from

    @pytest.mark.asyncio
    async def test_an_answer_cut_off_partway_is_closed_and_the_next_source_starts_over(self, sources):
        partial, backup = Source("partial", "partial", label="Partial"), Source("backup")
        text, events = await _stream(sources(partial, backup))

        assert text == "from backup"            # only the complete answer is handed on
        assert _types(events) == [
            "agent_start", "token", "agent_done",   # the cut-off block, closed
            "status",
            "agent_start", "token", "agent_done",   # the new one
        ]
        assert "Partial stopped partway" in events[3][1]["message"]
        # One cut-off answer is not a reason to avoid the source afterwards.
        assert [s.name for s in await sources.auto.candidates()] == ["partial", "backup"]

    @pytest.mark.asyncio
    async def test_a_cut_off_answer_from_the_last_source_fails_with_its_own_error(self, sources):
        text, events = await _stream(sources(Source("partial", "partial")))

        assert text == "from partial"
        assert _types(events) == ["agent_start", "token", "agent_done", "error"]
        assert events[-1][1]["content"] == "partial API error (429): slow down"

    @pytest.mark.asyncio
    async def test_text_returned_without_streaming_still_reaches_the_task(self, sources):
        text, events = await _stream(sources(Source("quiet", "unstreamed")))
        assert text == "all at once"
        assert _types(events) == ["agent_start", "token", "agent_done"]
        assert events[1][1]["content"] == "all at once"

    @pytest.mark.asyncio
    async def test_a_source_that_just_failed_goes_to_the_back_for_a_while(self, sources, monkeypatch):
        limited, backup = Source("limited", "error"), Source("backup")
        auto = sources(limited, backup)
        await _stream(auto)
        limited.behaviour = "ok"   # it has recovered, but auto does not know yet

        text, events = await _stream(auto)
        assert text == "from backup" and len(limited.asked_for) == 1

        clock = auto_provider.time.monotonic()
        monkeypatch.setattr(auto_provider.time, "monotonic", lambda: clock + auto_provider.COOLDOWN_S + 1)
        text, _ = await _stream(auto)
        assert text == "from limited"

    @pytest.mark.asyncio
    async def test_a_resting_source_is_still_tried_when_it_is_the_only_one(self, sources):
        only = Source("only", "error")
        auto = sources(only)
        await _stream(auto)
        only.behaviour = "ok"
        text, _ = await _stream(auto)
        assert text == "from only"


    @pytest.mark.asyncio
    async def test_with_every_source_resting_the_one_that_answered_last_goes_first(self, sources):
        """Out of quota on the first, one rate limit on the second: the first is
        not asked again before every single answer."""
        limited, backup = Source("limited", "error"), Source("backup")
        auto = sources(limited, backup)
        await _stream(auto)                       # limited fails, backup answers
        backup.behaviour = "error"
        await _stream(auto)                       # backup fails once: now both rest
        backup.behaviour = "ok"
        asked_before = len(limited.asked_for)

        text, events = await _stream(auto)

        assert text == "from backup"
        assert len(limited.asked_for) == asked_before     # not tried first again
        assert "status" not in _types(events)

    @pytest.mark.asyncio
    async def test_a_source_that_answers_is_no_longer_resting(self, sources):
        limited, backup = Source("limited", "error"), Source("backup")
        auto = sources(limited, backup)
        await _stream(auto)
        backup.behaviour = "error"
        limited.behaviour = "ok"
        await _stream(auto)                       # backup fails, limited answers again
        assert [s.name for s in await auto.candidates()] == ["limited", "backup"]

    @pytest.mark.asyncio
    async def test_one_run_is_told_of_a_switch_once(self, sources):
        """Agents working side by side all meet the same failed source."""
        limited, backup = Source("limited", "error", label="Limited"), Source("backup", label="Backup")
        auto = sources(limited, backup)
        run = CallbackEmitter()
        for _ in range(3):
            auto._resting.clear()                 # each agent started before the failure was known
            text = await auto.stream("system", [{"role": "user", "content": "hi"}], run, "KAI")
            assert text == "from backup"

        assert [t for t, _ in run.events].count("status") == 1

        another_run = CallbackEmitter()
        auto._resting.clear()
        await auto.stream("system", [{"role": "user", "content": "hi"}], another_run, "KAI")
        assert [t for t, _ in another_run.events].count("status") == 1

    @pytest.mark.asyncio
    async def test_every_cut_off_answer_is_still_explained(self, sources):
        """A block that stops partway is on the page; the line under it says why."""
        auto = sources(Source("partial", "partial", label="Partial"), Source("backup"))
        run = CallbackEmitter()
        for _ in range(2):
            await auto.stream("system", [{"role": "user", "content": "hi"}], run, "KAI")
        assert [t for t, _ in run.events].count("status") == 2


class Flaky(Source):
    """Fails the first `failures` times with `message`, then answers."""

    def __init__(self, name, failures, message, **kw):
        super().__init__(name, **kw)
        self.failures, self.message = failures, message

    async def stream(self, system_prompt, messages, emitter, agent_name, **kw):
        self.asked_for.append(kw.get("model_override"))
        await emitter.emit("agent_start", {"agent": agent_name, "provider": self.name})
        if len(self.asked_for) <= self.failures:
            await emitter.emit("error", {"agent": agent_name, "content": self.message})
            return ""
        await emitter.emit("token", {"agent": agent_name, "content": f"from {self.name}"})
        await emitter.emit("agent_done", {"agent": agent_name, "token_stats": {}})
        return f"from {self.name}"

    async def call(self, system_prompt, messages, temperature=0.3, model_override=None):
        self.asked_for.append(model_override)
        if len(self.asked_for) <= self.failures:
            raise RuntimeError(self.message)
        return f"from {self.name}"


OVERLOADED = "The source stopped without an answer (exit 1): API Error: 529 overloaded"


class TestAskingAgain:
    """Seen in a real run: one overloaded reply from the only source failed the task."""

    @pytest.fixture(autouse=True)
    def no_waiting(self, monkeypatch):
        monkeypatch.setattr(auto_provider, "RETRY_WAITS_S", (0.0, 0.0))

    @pytest.mark.asyncio
    async def test_the_only_source_is_asked_again_after_a_passing_failure(self, sources):
        only = Flaky("only", 1, OVERLOADED, label="Only")
        text, events = await _stream(sources(only))

        assert text == "from only"
        assert len(only.asked_for) == 2
        # One line says what happened; the failed try leaves nothing else.
        assert _types(events) == ["status", "agent_start", "token", "agent_done"]
        assert "Only" in events[0][1]["message"] and "again" in events[0][1]["message"]
        assert "only" not in sources.auto._resting

    @pytest.mark.asyncio
    async def test_it_is_asked_again_before_a_slower_source_takes_over(self, sources):
        first, backup = Flaky("first", 2, OVERLOADED), Source("backup")
        text, _ = await _stream(sources(first, backup))
        assert text == "from first"
        assert backup.asked_for == []

    @pytest.mark.asyncio
    async def test_it_gives_up_on_a_source_after_the_waits_are_used(self, sources):
        first, backup = Flaky("first", 9, OVERLOADED), Source("backup")
        text, events = await _stream(sources(first, backup))
        assert text == "from backup"
        assert len(first.asked_for) == 3
        assert "error" not in _types(events)

    @pytest.mark.asyncio
    async def test_a_single_source_that_keeps_failing_still_reports_its_error(self, sources):
        text, events = await _stream(sources(Flaky("only", 9, OVERLOADED)))
        assert text == ""
        assert _types(events)[-1] == "error" and "529" in events[-1][1]["content"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("message", [
        "You've hit your usage limit",
        "limited API error (429): slow down",
        "Not logged in",
        "503 quota exceeded for this billing period",
    ])
    async def test_a_lasting_failure_is_not_asked_again(self, sources, message):
        first, backup = Flaky("first", 9, message), Source("backup")
        text, _ = await _stream(sources(first, backup))
        assert text == "from backup"
        assert len(first.asked_for) == 1

    @pytest.mark.asyncio
    async def test_an_answer_cut_off_partway_is_not_started_over_on_the_same_source(self, sources):
        cut = Source("cut", "partial")
        await _stream(sources(cut, Source("backup")))
        assert len(cut.asked_for) == 1

    @pytest.mark.asyncio
    async def test_call_asks_again_too(self, sources):
        only = Flaky("only", 1, "ReadTimeout: timed out")
        assert await sources(only).call("system", [{"role": "user", "content": "hi"}]) == "from only"
        assert len(only.asked_for) == 2

    def test_what_counts_as_passing(self):
        assert auto_provider.is_passing("API Error: 529 overloaded")
        assert auto_provider.is_passing("Connection reset by peer")
        assert auto_provider.is_passing("upstream request timed out")
        assert not auto_provider.is_passing("socket closed")
        assert not auto_provider.is_passing("it returned nothing")
        assert not auto_provider.is_passing("429 Too Many Requests, try again later")


class TestAutoModels:
    @pytest.mark.asyncio
    async def test_a_tier_becomes_each_source_s_own_model(self, sources):
        mine = Source("mine", "error", tiers={"fast": "small", "reasoning": "large"})
        plain = Source("plain")   # no tiers: it uses its own active model
        await _stream(sources(mine, plain), model="tier:reasoning")

        assert mine.asked_for == ["large"]
        assert plain.asked_for == [None]

    @pytest.mark.asyncio
    async def test_built_in_tiers_come_from_the_config_table(self, sources):
        openrouter = Source("openrouter")
        await _stream(sources(openrouter), model="tier:fast")
        assert openrouter.asked_for == [config.PROVIDER_MODELS["openrouter"]["fast"]]

    @pytest.mark.asyncio
    async def test_another_source_s_model_name_is_translated_by_its_tier(self, sources):
        """Some callers still pass a concrete model from the built-in table."""
        mine = Source("mine", tiers={"fast": "small", "reasoning": "large"})
        await _stream(sources(mine), model=config.PROVIDER_MODELS["ollama"]["reasoning"])
        assert mine.asked_for == ["large"]

    @pytest.mark.asyncio
    async def test_an_unknown_model_name_is_not_passed_on(self, sources):
        mine = Source("mine", tiers={"fast": "small", "reasoning": "large"})
        await _stream(sources(mine), model="someone/elses-model")
        assert mine.asked_for == [None]


class TestAutoCall:
    @pytest.mark.asyncio
    async def test_call_moves_on_too(self, sources):
        auto = sources(Source("a", "raise"), Source("b", "empty"), Source("c"))
        assert await auto.call("s", [{"role": "user", "content": "hi"}]) == "from c"

    @pytest.mark.asyncio
    async def test_call_raises_the_last_failure_when_nothing_answers(self, sources):
        auto = sources(Source("a", "raise"))
        with pytest.raises(RuntimeError, match="socket closed"):
            await auto.call("s", [{"role": "user", "content": "hi"}])


class TestAutoHealth:
    @pytest.mark.asyncio
    async def test_health_names_the_usable_sources_in_order(self, sources):
        auto = sources(Source("a", label="Alpha"), Source("down", healthy=False), Source("b"))
        health = await auto.health_check()
        assert health["status"] == "ok"
        assert health["sources"] == ["a", "b"]
        assert health["note"] == "Alpha → b"

    @pytest.mark.asyncio
    async def test_health_is_an_error_with_nothing_usable(self, sources):
        health = await sources(Source("down", healthy=False)).health_check()
        assert health["status"] == "error" and "API key" in health["error"]

    def test_default_order_is_local_sources_then_those_with_a_key_then_ollama(self, sources):
        auto = sources(Source("ollama"), Source("openrouter"), Source("mine"), Source("groq"))
        config.CONFIG_FILE.unlink()
        registry._local_names.append("mine")
        assert auto.order() == ["mine", "openrouter", "groq", "ollama"]


# ── the local model-source folder ────────────────────────────────────────

GOOD = textwrap.dedent('''
    from agent_team.llm.base import LLMProvider

    class Mine(LLMProvider):
        name = "{name}"
        label = "My Source"
        tier_models = {{"fast": "small", "reasoning": "large"}}
        async def stream(self, *a, **k): return ""
        async def call(self, *a, **k): return ""
        async def list_models(self): return ["small", "large"]
        def get_active_model(self): return "small"
        def set_active_model(self, model): pass
        async def health_check(self): return {{"status": "ok", "note": "ready"}}

    PROVIDER = Mine()
''')


@pytest.fixture
def folder(sources):
    sources(Source("openrouter"), Source("ollama"))
    config.LOCAL_PROVIDERS_DIR.mkdir()
    return config.LOCAL_PROVIDERS_DIR


class TestLocalFolder:
    def test_a_source_in_the_folder_is_registered(self, folder):
        (folder / "mine.py").write_text(GOOD.format(name="mine"))
        registry._load_local_providers()

        assert registry.list_local_providers() == ["mine"]
        assert registry.list_providers()[:2] == ["auto", "mine"]
        assert registry.tier_models_for("mine") == {"fast": "small", "reasoning": "large"}

    def test_no_folder_means_nothing_happens(self, sources):
        sources(Source("openrouter"))
        registry._load_local_providers()
        assert registry.list_local_providers() == []

    def test_a_broken_file_is_reported_and_the_rest_still_load(self, folder, caplog):
        (folder / "a_broken.py").write_text("this is not python (")
        (folder / "b_no_provider.py").write_text("x = 1\n")
        (folder / "c_clash.py").write_text(GOOD.format(name="openrouter"))
        (folder / "d_good.py").write_text(GOOD.format(name="mine"))
        with caplog.at_level(logging.WARNING):
            registry._load_local_providers()

        assert registry.list_local_providers() == ["mine"]
        assert isinstance(registry._providers["openrouter"], Source)   # not replaced
        skipped = [r.getMessage() for r in caplog.records]
        assert len(skipped) == 3
        assert any("a_broken.py" in m for m in skipped)
        assert any("b_no_provider.py" in m and "PROVIDER" in m for m in skipped)
        assert any("c_clash.py" in m and "already taken" in m for m in skipped)

    def test_tests_and_private_files_in_the_folder_are_not_loaded(self, folder):
        for name in ("test_mine.py", "_helpers.py", "conftest.py"):
            (folder / name).write_text("raise SystemExit('must not be imported')")
        registry._load_local_providers()
        assert registry.list_local_providers() == []

    def test_the_switch_turns_the_folder_off(self, folder, monkeypatch):
        (folder / "mine.py").write_text(GOOD.format(name="mine"))
        monkeypatch.setenv(config.LOCAL_PROVIDERS_ENV, "off")
        registry._load_local_providers()
        assert registry.list_local_providers() == []
        assert registry._detect_default_provider() != "auto"

    def test_having_a_local_source_makes_auto_the_starting_source(self, folder, monkeypatch):
        monkeypatch.setenv("OPENROUTER_API_KEY", "test-key")
        assert registry._detect_default_provider() == "openrouter"
        (folder / "mine.py").write_text(GOOD.format(name="mine"))
        assert registry._detect_default_provider() == "auto"


class TestTierRouting:
    def test_auto_is_given_the_tier_not_a_model(self, sources):
        sources(Source("openrouter"))
        assert registry.resolve_tier_model("reasoning") == "tier:reasoning"

    def test_a_source_with_its_own_tiers_uses_them(self, sources, monkeypatch):
        sources(Source("mine", tiers={"fast": "small", "reasoning": "large"}))
        monkeypatch.setattr(registry, "_active_provider", "mine")
        assert registry.resolve_tier_model("reasoning") == "large"
        assert registry.resolve_tier_model("fast") == "small"

    def test_a_source_without_tiers_keeps_its_active_model(self, sources, monkeypatch):
        sources(Source("groq"))
        monkeypatch.setattr(registry, "_active_provider", "groq")
        assert registry.resolve_tier_model("reasoning") is None

    def test_the_pipeline_asks_the_active_source_for_each_agent_s_tier(self, sources, monkeypatch):
        from agent_team.agents import runner

        sources(Source("mine", tiers={"fast": "small", "reasoning": "large"}))
        monkeypatch.setattr(registry, "_active_provider", "mine")
        team = SimpleNamespace(complexity=None, _model_overrides={})
        by_tier = {spec.model_tier: agent for agent, spec in runner.AGENT_REGISTRY_MAP.items()}

        assert runner.AgentTeam._get_model_for_agent(team, by_tier["fast"]) == "small"
        assert runner.AgentTeam._get_model_for_agent(team, by_tier["reasoning"]) == "large"
        assert runner._fast_model() == "small"


# ── endpoints ────────────────────────────────────────────────────────────

@pytest.fixture
def client(sources):
    from fastapi.testclient import TestClient
    from agent_team.server.app import app

    return TestClient(app)


class TestEndpoints:
    def test_providers_lists_auto_first_with_labels_and_notes(self, client, sources):
        sources(Source("mine", label="My Source"), Source("openrouter"), Source("down", healthy=False))
        registry._local_names.append("mine")

        body = client.get("/providers").json()
        by_name = {p["name"]: p for p in body["providers"]}

        assert [p["name"] for p in body["providers"]][:2] == ["auto", "mine"]
        assert body["active"] == "auto"
        assert by_name["auto"]["label"] == "Auto"
        assert by_name["auto"]["note"] == "My Source → openrouter"
        assert by_name["mine"]["label"] == "My Source" and by_name["mine"]["local"] is True
        assert by_name["openrouter"]["label"] == "openrouter" and by_name["openrouter"]["local"] is False

    def test_switching_to_a_source_with_its_own_tiers_leaves_its_model_alone(self, client, sources):
        mine = Source("mine", tiers={"fast": "small", "reasoning": "large"})
        mine.set_active_model = lambda model: setattr(mine, "chosen", model)
        sources(mine)

        body = client.post("/providers/switch", json={"provider": "mine"}).json()
        assert body["status"] == "ok" and body["model"] == "mine-model"
        assert not hasattr(mine, "chosen")
        assert client.post("/providers/switch", json={"provider": "auto"}).json()["model"] == "auto"

    def test_a_picked_model_is_used_by_every_agent_until_it_is_taken_back(self, client, sources):
        async def models():
            return ["small", "large", "huge"]

        cloud = Source("cloud", tiers={"fast": "small", "reasoning": "large"})
        cloud.list_models = models
        sources(cloud)
        client.post("/providers/switch", json={"provider": "cloud"})
        assert client.get("/models").json()["tiers"] == {"fast": "small", "reasoning": "large"}
        assert client.get("/models").json()["picked"] is False

        client.post("/models/switch", json={"model": "huge"})
        assert client.get("/models").json()["picked"] is True
        assert [registry.resolve_tier_model(t) for t in ("fast", "reasoning")] == ["huge", "huge"]

        # It still counts after a look at another source, and "auto" is not affected.
        client.post("/providers/switch", json={"provider": "auto"})
        assert registry.resolve_tier_model("fast") == "tier:fast"
        client.post("/providers/switch", json={"provider": "cloud"})
        assert registry.resolve_tier_model("fast") == "huge"

        assert client.post("/models/switch", json={"default": True}).json()["status"] == "ok"
        assert [registry.resolve_tier_model(t) for t in ("fast", "reasoning")] == ["small", "large"]

    def test_switching_to_a_source_that_does_not_exist_is_an_error_not_a_success(self, client, sources):
        sources(Source("mine"))

        refused = client.post("/providers/switch", json={"provider": "nosuch"})
        assert refused.status_code == 404
        # Both clients can read it: the CLI looks for "error", the app for "detail".
        assert "nosuch" in refused.json()["error"] and refused.json()["detail"] == refused.json()["error"]
        assert registry.get_active_provider_name() == "auto"

        for body in ({}, {"provider": ""}, {"provider": None}):
            assert client.post("/providers/switch", json=body).status_code == 422

    def test_switching_to_a_model_the_source_does_not_have_is_an_error(self, client, sources):
        mine = Source("mine")

        async def models():
            return ["small", "large"]

        mine.list_models = models
        mine.set_active_model = lambda model: setattr(mine, "chosen", model)
        sources(mine)
        client.post("/providers/switch", json={"provider": "mine"})

        refused = client.post("/models/switch", json={"model": "huge"})
        assert refused.status_code == 404 and refused.json()["available"] == ["small", "large"]
        assert client.post("/models/switch", json={}).status_code == 422
        assert client.post("/models/switch", json={"model": "large"}).json()["status"] == "ok"
        assert mine.chosen == "large"

    def test_setup_says_whether_the_active_source_takes_a_key(self, client, sources):
        keyed = Source("keyed")
        keyed.key_provider = "openrouter"
        sources(Source("up"), keyed)

        assert client.get("/setup-status").json()["needs_key"] is False
        client.post("/providers/switch", json={"provider": "keyed"})
        assert client.get("/setup-status").json()["needs_key"] is True

    def test_setup_is_ready_under_auto_when_one_source_is_usable(self, client, sources):
        sources(Source("down", healthy=False), Source("up"))
        assert client.get("/setup-status").json()["ready"] is True

    def test_setup_is_not_ready_under_auto_with_nothing_usable(self, client, sources):
        sources(Source("down", healthy=False))
        body = client.get("/setup-status").json()
        assert body["ready"] is False and body["active_provider"] == "auto"

    def test_setup_asks_a_local_source_whether_it_is_set_up(self, client, sources, monkeypatch):
        mine = Source("mine", healthy=False)
        sources(mine)
        registry._local_names.append("mine")
        monkeypatch.setattr(registry, "_active_provider", "mine")

        assert client.get("/setup-status").json()["ready"] is False
        mine.healthy = True
        assert client.get("/setup-status").json()["ready"] is True
