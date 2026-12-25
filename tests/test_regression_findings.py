"""Three things a full regression run showed.

1. A folder that is not there was swapped for its parent without a word.
2. A question (a run with no executor) ended with a plan for an executor
   that never ran, so nobody wrote the answer.
3. One agent failing marked the whole run failed, result or not.
"""

from __future__ import annotations

import asyncio

import pytest

import agent_team.agents.runner as runner_module
from agent_team.agents.closing import ANSWER_INSTRUCTION, ANSWER_REVIEW_NOTE, CLOSING_FORMAT, LANGUAGE_RULE
from agent_team.agents.runner import AgentTeam
from agent_team.agents.task_graph import AgentConfig, TaskGraph, TaskNode
from agent_team.files.writer import _resolve_base_dir
from agent_team.tasks import TaskInputError, TaskManager, TaskStatus, TaskStore


@pytest.fixture
def store(tmp_path):
    s = TaskStore(tmp_path / "tasks.db")
    yield s
    s.close()


async def _finish(manager: TaskManager, task_id: str):
    for _ in range(200):
        task = manager.get(task_id)
        if not task.is_active:
            return task
        await asyncio.sleep(0.01)
    raise AssertionError("task did not finish")


async def nothing(emitter, task):
    return None


# ── 1. The folder ────────────────────────────────────────────────────────────


class TestAFolderThatIsNotThere:
    def test_is_refused_and_no_task_is_made(self, store, tmp_path):
        manager = TaskManager(store, nothing)
        with pytest.raises(TaskInputError, match="Folder not found"):
            manager.create("write hello.txt", execution_path=str(tmp_path / "missing"))
        assert manager.list_tasks() == []
        assert not (tmp_path / "missing").exists()

    def test_is_refused_for_a_plan_too(self, store, tmp_path):
        # Planning reads the folder: the parent would be read instead.
        manager = TaskManager(store, nothing)
        with pytest.raises(TaskInputError):
            manager.create("plan it", execution_path=str(tmp_path / "missing"), plan_only=True)

    def test_a_file_is_not_a_folder(self, store, tmp_path):
        target = tmp_path / "todo.py"
        target.write_text("x = 1\n")
        manager = TaskManager(store, nothing)
        with pytest.raises(TaskInputError, match="Not a folder"):
            manager.create("edit it", execution_path=str(target))

    @pytest.mark.asyncio
    async def test_a_real_folder_and_no_folder_still_start(self, store, tmp_path):
        manager = TaskManager(store, nothing)
        here = manager.create("a", execution_path=str(tmp_path))
        nowhere = manager.create("b")
        for task in (here, nowhere):
            assert (await _finish(manager, task.id)).status is TaskStatus.COMPLETED

    def test_writing_never_falls_back_to_the_parent(self, tmp_path):
        missing = tmp_path / "gone"
        assert _resolve_base_dir(str(missing)) == missing.resolve()
        # A file still means "beside this file".
        target = tmp_path / "notes.md"
        target.write_text("hi")
        assert _resolve_base_dir(str(target)) == tmp_path.resolve()
        assert _resolve_base_dir(str(tmp_path)) == tmp_path.resolve()


# ── 2. The answer ────────────────────────────────────────────────────────────


class Client:
    def __init__(self):
        self.events: list[dict] = []

    async def emit(self, event_type: str, data: dict) -> None:
        self.events.append({"type": event_type, **data})


@pytest.fixture
def calls(monkeypatch):
    seen: list[dict] = []

    async def fake_stream(system_prompt, messages, **kwargs):
        seen.append({"agent": kwargs.get("agent_name"), "system": system_prompt})
        return "ok"

    monkeypatch.setattr(runner_module, "stream_llm", fake_stream)
    return seen


def _system(calls: list[dict], agent: str) -> str:
    return next(c["system"] for c in calls if c["agent"] == agent)


class TestARunWithNoExecutor:
    @pytest.mark.asyncio
    async def test_the_planning_stage_is_told_it_writes_the_answer(self, calls):
        team = AgentTeam(Client())
        team.original_plan = "用三句话解释 git worktree"
        team.answers_in_words = True

        for agent in ("PLANNER", "PLAN_ATLAS", "REV_QUINN", "THINK_SOREN"):
            await team.run_agent(agent)

        assert ANSWER_INSTRUCTION in _system(calls, "PLANNER")
        assert ANSWER_INSTRUCTION in _system(calls, "PLAN_ATLAS")
        # The review is told what it is judging; nobody else is told anything new.
        assert ANSWER_REVIEW_NOTE in _system(calls, "REV_QUINN")
        assert ANSWER_INSTRUCTION not in _system(calls, "REV_QUINN")
        assert ANSWER_INSTRUCTION not in _system(calls, "THINK_SOREN")

    @pytest.mark.asyncio
    async def test_a_run_that_builds_or_only_plans_is_left_alone(self, calls):
        team = AgentTeam(Client())
        team.original_plan = "写 hello.txt"
        assert team.answers_in_words is False

        for agent in ("PLAN_ATLAS", "REV_QUINN"):
            await team.run_agent(agent)

        assert ANSWER_INSTRUCTION not in _system(calls, "PLAN_ATLAS")
        assert ANSWER_REVIEW_NOTE not in _system(calls, "REV_QUINN")

    def test_the_instruction_asks_for_the_users_language_and_no_handoff(self):
        assert "language of their request" in ANSWER_INSTRUCTION
        assert "EXECUTOR" in ANSWER_INSTRUCTION and "replaces the plan format" in ANSWER_INSTRUCTION


# ── 3. The outcome ───────────────────────────────────────────────────────────


class TestOneAgentFailing:
    @pytest.mark.asyncio
    async def test_does_not_fail_a_run_that_went_on_to_complete(self, store):
        async def stumbles(emitter, task):
            await emitter.emit("error", {"agent": "ORCH_IVOR", "content": "openrouter API error (502)"})
            await emitter.emit("complete", {"token_summary": {"total": 10}})

        manager = TaskManager(store, stumbles)
        done = await _finish(manager, manager.create("x").id)

        assert done.status is TaskStatus.COMPLETED
        assert done.error is None
        # What went wrong is still on record, where it happened.
        errors = [e for e in manager.events(done.id) if e["type"] == "error"]
        assert [e["data"]["agent"] for e in errors] == ["ORCH_IVOR"]

    @pytest.mark.asyncio
    async def test_a_run_that_says_it_has_no_result_fails_with_the_reason(self, store):
        async def empty_handed(emitter, task):
            await emitter.emit("error", {"agent": "EXEC_KAI", "content": "No model source could answer."})
            await emitter.emit("complete", {"token_summary": {"total": 10}})
            await emitter.emit("error", {
                "no_result": True, "content": "The run has no result: the executor stage produced nothing.",
            })

        manager = TaskManager(store, empty_handed)
        done = await _finish(manager, manager.create("x").id)

        assert done.status is TaskStatus.FAILED
        assert done.error == (
            "The run has no result: the executor stage produced nothing. No model source could answer."
        )

    @pytest.mark.asyncio
    async def test_an_error_with_no_completion_still_fails(self, store):
        async def breaks(emitter, task):
            await emitter.emit("error", {"content": "Team error: boom"})

        manager = TaskManager(store, breaks)
        done = await _finish(manager, manager.create("x").id)
        assert (done.status, done.error) == (TaskStatus.FAILED, "Team error: boom")


def graph_of(*nodes: tuple[str, str, str]) -> TaskGraph:
    """Nodes as (agent, stage, what it wrote)."""
    graph = TaskGraph()
    for index, (agent_id, stage, output) in enumerate(nodes):
        node = TaskNode(
            id=f"{stage}_{agent_id}_{index}",
            config=AgentConfig(agent_id=agent_id, stage=stage, model_tier="fast", temperature=0.3),
        )
        graph.add_node(node)
        graph.mark_complete(node.id, output)
    return graph


def team_with(graph: TaskGraph) -> AgentTeam:
    team = AgentTeam(Client())
    team._graph = graph
    team._stage_names = list(dict.fromkeys(node.config.stage for node in graph.nodes.values()))
    return team


class TestTheStageThatHoldsTheResult:
    def test_is_the_executor_when_there_is_one(self):
        wrote = team_with(graph_of(
            ("ORCH_IVOR", "orchestrator", ""), ("PLAN_ATLAS", "planner", "plan"),
            ("EXEC_KAI", "executor", "--- FILE: a ---"), ("REV_QUINN", "reviewer", "fine"),
        ))
        assert wrote._stage_without_result() is None     # an early agent said nothing: no matter

        silent = team_with(graph_of(
            ("PLAN_ATLAS", "planner", "plan"), ("EXEC_KAI", "executor", "  "), ("REV_QUINN", "reviewer", "fine"),
        ))
        assert silent._stage_without_result() == "executor"

    def test_is_the_last_stage_before_the_review_otherwise(self):
        answered = team_with(graph_of(
            ("ORCH_IVOR", "orchestrator", "brief"), ("PLAN_ATLAS", "planner", "the answer"),
            ("REV_QUINN", "reviewer", ""),
        ))
        assert answered._stage_without_result() is None  # a review that failed is not a missing result

        unanswered = team_with(graph_of(("ORCH_IVOR", "orchestrator", "brief"), ("PLAN_ATLAS", "planner", "")))
        assert unanswered._stage_without_result() == "planner"

    def test_one_of_several_agents_in_the_stage_is_enough(self):
        team = team_with(graph_of(
            ("EXEC_KAI", "executor", ""), ("EXEC_DEV", "executor", "--- FILE: b ---"), ("EXEC_SAGE", "executor", ""),
        ))
        assert team._stage_without_result() is None

    def test_without_a_graph_it_reads_the_stage_outputs(self):
        team = AgentTeam(Client())
        team._stage_names = ["orchestrator", "planner", "executor", "reviewer"]
        assert team._stage_without_result() == "executor"
        team.phase_outputs["EXECUTOR"] = "--- FILE: a ---"
        assert team._stage_without_result() is None

    def test_a_run_whose_stages_are_unknown_is_not_judged(self):
        assert AgentTeam(Client())._stage_without_result() is None


# ── Found by the regression of 2026-12-24 ──────────────────────────────────

class TestTheDomainFollowsTheModeTheUserPicked:
    """"Add a search box" scored as research, whose executor writes no files."""

    @pytest.mark.parametrize("request_text", [
        "Add a search box that lets users find products by name",
        "给 todo.py 加上按标题搜索的功能：search(keyword) 返回标题里包含关键词的条目",
        "给这个项目加一个导出功能。",
        "Compare the two parsers and explain which is faster, then switch to it",
    ])
    def test_coding_mode_gets_the_coding_plugin(self, request_text):
        from agent_team.agents.definitions import AgentMode
        from agent_team.domains import get_domain_for_task

        assert get_domain_for_task(request_text, mode=AgentMode.CODING).name == "coding"
        assert get_domain_for_task(request_text, mode="coding").name == "coding"
        assert "--- FILE:" in get_domain_for_task(request_text, mode="coding").get_executor_prompt()

    def test_plain_data_work_keeps_its_plugin_in_coding_mode(self):
        from agent_team.domains import get_domain_for_task

        request_text = "Write a SQL query that joins the sales table to inventory and aggregates revenue by month"
        assert get_domain_for_task(request_text, mode="coding").name == "data"

    def test_execution_mode_never_gets_the_plugin_that_writes_no_files(self):
        from agent_team.domains import get_domain_for_task

        request_text = "Research and compare the alternatives, then write the findings to notes.md"
        assert get_domain_for_task(request_text).name == "research"
        assert get_domain_for_task(request_text, mode="execution").name == "general"

    def test_the_other_modes_and_no_mode_are_scored_as_before(self):
        from agent_team.domains import get_domain_for_task

        request_text = "What is a git worktree? Explain and compare it with a second clone"
        assert get_domain_for_task(request_text, mode="thinking").name == "research"
        assert get_domain_for_task(request_text).name == "research"
        assert get_domain_for_task("fix the bug in the api server code", mode="thinking").name == "coding"


class TestTheLanguageOfWhatTheUserReads:
    @pytest.mark.asyncio
    async def test_the_agents_that_write_for_the_user_are_told_to_use_their_language(self, calls):
        team = AgentTeam(Client())
        team.original_plan = "给 todo.py 加一个 rename 函数"

        for agent in ("PLANNER", "EXECUTOR", "REVIEWER", "THINK_SOREN", "PLAN_ATLAS", "EXEC_KAI", "REV_QUINN"):
            await team.run_agent(agent)
            assert LANGUAGE_RULE in _system(calls, agent), agent

    @pytest.mark.asyncio
    async def test_the_agents_that_read_the_request_first_are_left_as_they_were(self, calls):
        # Their brief and questions already come out in the user's language.
        team = AgentTeam(Client())
        team.original_plan = "给 todo.py 加一个 rename 函数"

        for agent in ("ORCHESTRATOR", "ORCH_LUMUSI", "ORCH_IVOR"):
            await team.run_agent(agent)
            assert LANGUAGE_RULE not in _system(calls, agent), agent

    def test_the_rule_keeps_code_and_fixed_labels_as_they_are(self):
        assert "in the language the user wrote their\nrequest in" in LANGUAGE_RULE
        assert "fixed labels of your output format exactly as they are" in LANGUAGE_RULE
        assert "a\nrequest in Chinese gets a summary in Chinese" in CLOSING_FORMAT
        assert "Keep the two labels in English" in CLOSING_FORMAT


class TestATaskThatWaitsForAnAnswerHoldsNoRunSlot:
    """Two tasks waiting for answers kept every other task "queued" for good."""

    @staticmethod
    async def _until(check, what: str):
        for _ in range(300):
            if check():
                return
            await asyncio.sleep(0.01)
        raise AssertionError(f"never happened: {what}")

    @pytest.mark.asyncio
    async def test_other_tasks_run_while_one_waits_and_it_goes_on_after_the_reply(self, store):
        async def pipeline(emitter, task):
            if task.prompt == "asks":
                await emitter.emit("waiting_for_user", {"question": "Which?"})
                reply = await emitter.receive()
                await emitter.emit("agent_text", {"agent": "PLANNER", "content": reply["content"]})

        manager = TaskManager(store, pipeline, max_concurrent=1)
        asking = manager.create("asks")
        await self._until(lambda: manager.get(asking.id).status == TaskStatus.WAITING_FOR_USER, "the first task asks")

        other = manager.create("plain")
        assert (await _finish(manager, other.id)).status == TaskStatus.COMPLETED
        assert manager.get(asking.id).status == TaskStatus.WAITING_FOR_USER

        manager.reply(asking.id, "JSON")
        done = await _finish(manager, asking.id)
        assert done.status == TaskStatus.COMPLETED
        assert any(e["type"] == "agent_text" and e["data"]["content"] == "JSON" for e in store.list_events(asking.id))
        await manager.shutdown()

    @pytest.mark.asyncio
    async def test_after_the_reply_it_waits_for_a_free_slot_and_says_so(self, store):
        release = asyncio.Event()

        async def pipeline(emitter, task):
            if task.prompt == "asks":
                await emitter.emit("waiting_for_user", {"question": "Which?"})
                await emitter.receive()
            else:
                await release.wait()

        manager = TaskManager(store, pipeline, max_concurrent=1)
        asking = manager.create("asks")
        await self._until(lambda: manager.get(asking.id).status == TaskStatus.WAITING_FOR_USER, "the first task asks")
        busy = manager.create("busy")
        await self._until(lambda: manager.get(busy.id).status == TaskStatus.RUNNING, "the second task runs")

        manager.reply(asking.id, "JSON")
        await self._until(
            lambda: any(e["type"] == "status" and e["data"].get("phase") == "queue" for e in store.list_events(asking.id)),
            "the first task says it waits for a slot",
        )
        assert manager.get(asking.id).is_active
        # "Running" was what the page showed for a task that was doing nothing.
        await self._until(lambda: manager.get(asking.id).status == TaskStatus.QUEUED, "it shows as queued")

        release.set()
        assert (await _finish(manager, busy.id)).status == TaskStatus.COMPLETED
        assert (await _finish(manager, asking.id)).status == TaskStatus.COMPLETED
        statuses = [e["data"]["status"] for e in store.list_events(asking.id) if e["type"] == "task_status"]
        assert statuses == ["running", "waiting_for_user", "running", "queued", "running", "completed"]
        await manager.shutdown()

    @pytest.mark.asyncio
    async def test_with_a_slot_free_the_reply_goes_straight_on(self, store):
        async def pipeline(emitter, task):
            await emitter.emit("waiting_for_user", {"question": "Which?"})
            await emitter.receive()

        manager = TaskManager(store, pipeline, max_concurrent=1)
        asking = manager.create("asks")
        await self._until(lambda: manager.get(asking.id).status == TaskStatus.WAITING_FOR_USER, "the task asks")
        manager.reply(asking.id, "JSON")
        assert (await _finish(manager, asking.id)).status == TaskStatus.COMPLETED
        statuses = [e["data"]["status"] for e in store.list_events(asking.id) if e["type"] == "task_status"]
        assert "queued" not in statuses
        await manager.shutdown()

    @pytest.mark.asyncio
    async def test_cancelling_a_waiting_task_does_not_hand_out_a_slot_twice(self, store):
        async def pipeline(emitter, task):
            if task.prompt == "asks":
                await emitter.emit("waiting_for_user", {"question": "Which?"})
                await emitter.receive()

        manager = TaskManager(store, pipeline, max_concurrent=1)
        asking = manager.create("asks")
        await self._until(lambda: manager.get(asking.id).status == TaskStatus.WAITING_FOR_USER, "the task asks")
        assert (await manager.cancel(asking.id)).status == TaskStatus.CANCELLED
        assert manager._slots._value == 1
        await manager.shutdown()


class TestRoundFourFindings:
    """One more full regression round: what the page showed right, the API let through."""

    def test_the_old_routes_take_the_token_too(self, monkeypatch):
        # /ask, /chat and /ws run a model, the two switches change which one:
        # with a token set they answered callers that had none.
        from fastapi.testclient import TestClient
        from starlette.websockets import WebSocketDisconnect
        from agent_team.server.app import app
        from agent_team.server.auth import API_TOKEN_ENV, client_headers

        monkeypatch.setenv(API_TOKEN_ENV, "test-token-for-this-test")
        client = TestClient(app)
        for path, body in (
            ("/ask", {}), ("/chat", {}),
            ("/models/switch", {"model": "x"}), ("/providers/switch", {"provider": "auto"}),
        ):
            assert client.post(path, json=body).status_code == 401, path
            wrong = client.post(path, json=body, headers={"Authorization": "Bearer wrong"})
            assert wrong.status_code == 401, path
        # With the token the request gets as far as its own checks.
        assert client.post("/models/switch", json={}, headers=client_headers()).status_code == 422
        assert client.post("/ask", json={}, headers=client_headers()).status_code == 422
        # Reading state stays open: the page asks these before it has a token.
        for path in ("/health", "/setup-status", "/providers", "/meta"):
            assert client.get(path).status_code == 200, path

        with pytest.raises(WebSocketDisconnect) as closed:
            with client.websocket_connect("/ws") as ws:
                ws.send_text('{"type": "start", "content": "anything"}')
                ws.receive_text()
        assert closed.value.code == 4401

    def test_without_a_token_set_the_old_routes_work_as_before(self, monkeypatch):
        from fastapi.testclient import TestClient
        from agent_team.server.app import app
        from agent_team.server.auth import API_TOKEN_ENV, client_headers

        monkeypatch.delenv(API_TOKEN_ENV, raising=False)
        assert client_headers() == {}
        client = TestClient(app)
        assert client.post("/models/switch", json={}).status_code == 422
        assert client.post("/ask", json={}).status_code == 422

    def test_no_model_can_be_set_under_the_automatic_source(self, monkeypatch):
        from fastapi.testclient import TestClient
        from agent_team.llm import registry
        from agent_team.server.app import app
        from agent_team.server.auth import API_TOKEN_ENV

        monkeypatch.delenv(API_TOKEN_ENV, raising=False)
        before = registry.get_active_provider_name()
        client = TestClient(app)
        try:
            assert client.post("/providers/switch", json={"provider": "auto"}).status_code == 200
            model_before = client.get("/providers").json().get("active_model")
            refused = client.post("/models/switch", json={"model": "no-such-model"})
            assert refused.status_code == 409
            assert "source" in refused.json()["detail"]
            assert client.get("/providers").json().get("active_model") == model_before
        finally:
            registry.set_provider(before)

    def test_the_key_file_is_readable_by_its_owner_only(self, tmp_path, monkeypatch):
        import stat
        from agent_team.llm import keys

        env = tmp_path / ".env"
        env.write_text('OTHER="kept"\n')
        env.chmod(0o644)
        monkeypatch.setattr(keys, "ENV_FILE", env)
        monkeypatch.delenv("MISTRAL_API_KEY", raising=False)

        keys.save_key("mistral", "made-up-value-0123456789")
        assert stat.S_IMODE(env.stat().st_mode) == 0o600
        assert 'OTHER="kept"' in env.read_text() and "MISTRAL_API_KEY" in env.read_text()

        env.chmod(0o644)
        keys.remove_key("mistral")
        assert stat.S_IMODE(env.stat().st_mode) == 0o600
        assert "MISTRAL_API_KEY" not in env.read_text() and 'OTHER="kept"' in env.read_text()

        env.unlink()
        keys.save_key("mistral", "made-up-value-0123456789")
        assert stat.S_IMODE(env.stat().st_mode) == 0o600
        monkeypatch.delenv("MISTRAL_API_KEY", raising=False)

    def test_the_agents_that_read_the_request_are_told_to_keep_its_language(self):
        from agent_team.agents.closing import BRIEF_LANGUAGE_RULE, LANGUAGE_RULE

        assert "after the user" in BRIEF_LANGUAGE_RULE and "language" in BRIEF_LANGUAGE_RULE
        # Shorter than the general rule, and says nothing about asking or not asking.
        assert len(BRIEF_LANGUAGE_RULE) < len(LANGUAGE_RULE) + 120
        assert "ask" not in BRIEF_LANGUAGE_RULE.lower().replace("answered", "")
