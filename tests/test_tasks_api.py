"""HTTP + WebSocket tests for the Tasks API, using a fake pipeline."""
import time
from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from agent_team.server.tasks_api import API_TOKEN_ENV, router
from agent_team.tasks import TaskManager, TaskStore


async def asking_pipeline(emitter, task):
    """Streams a little, asks one question, then finishes."""
    await emitter.emit("agent_start", {"agent": "KAI"})
    await emitter.emit("token", {"agent": "KAI", "content": "hi"})
    await emitter.emit("agent_done", {"agent": "KAI"})
    if "ask" in task.prompt:
        await emitter.emit("waiting_for_user", {"question": "Proceed?", "agent": "ATLAS"})
        reply = await emitter.receive()
        await emitter.emit("status", {"message": f"got {reply['content']}"})
    await emitter.emit("complete", {})


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.delenv(API_TOKEN_ENV, raising=False)

    @asynccontextmanager
    async def lifespan(app):
        store = TaskStore(tmp_path / "tasks.db")
        app.state.task_manager = TaskManager(store, asking_pipeline)
        try:
            yield
        finally:
            await app.state.task_manager.shutdown()
            store.close()

    app = FastAPI(lifespan=lifespan)
    app.include_router(router)
    with TestClient(app) as c:
        yield c


def _wait_status(client, task_id, status, timeout=3.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        task = client.get(f"/tasks/{task_id}").json()
        if task["status"] == status:
            return task
        time.sleep(0.01)
    raise AssertionError(f"task never reached {status}: {task}")


class TestHttp:
    def test_create_run_and_read_back(self, client):
        res = client.post("/tasks", json={"prompt": "Build a CLI\nwith tests", "plan_only": True})
        assert res.status_code == 201
        task = res.json()
        assert task["title"] == "Build a CLI"
        assert task["mode"] == "coding"

        done = _wait_status(client, task["id"], "completed")
        assert done["finished_at"]
        assert [t["id"] for t in client.get("/tasks").json()["tasks"]] == [task["id"]]

        events = client.get(f"/tasks/{task['id']}/events").json()["events"]
        assert events[0]["type"] == "user_message"
        assert events[-1] == {**events[-1], "type": "task_status",
                              "data": {"status": "completed"}}
        tail = client.get(f"/tasks/{task['id']}/events", params={"after": 2}).json()["events"]
        assert tail == events[2:]

    def test_reply_flow(self, client):
        task = client.post("/tasks", json={"prompt": "ask me", "plan_only": True}).json()
        waiting = _wait_status(client, task["id"], "waiting_for_user")
        assert waiting["pending_question"]["question"] == "Proceed?"

        res = client.post(f"/tasks/{task['id']}/reply", json={"content": "yes"})
        assert res.status_code == 200
        _wait_status(client, task["id"], "completed")
        # A second reply has nothing to answer.
        assert client.post(
            f"/tasks/{task['id']}/reply", json={"content": "again"}
        ).status_code == 409

    def test_reply_keeps_the_answers_question_by_question(self, client):
        answers = [{"question": "Proceed?", "answer": "Yes"}]
        task = client.post("/tasks", json={"prompt": "ask me", "plan_only": True}).json()
        _wait_status(client, task["id"], "waiting_for_user")
        res = client.post(f"/tasks/{task['id']}/reply", json={"content": "Yes", "answers": answers})
        assert res.status_code == 200
        _wait_status(client, task["id"], "completed")
        events = client.get(f"/tasks/{task['id']}/events").json()["events"]
        assert [e["data"] for e in events if e["type"] == "user_reply"] == [
            {"content": "Yes", "answers": answers},
        ]

        # The same over the stream; anything that is not an answer is dropped.
        task = client.post("/tasks", json={"prompt": "ask me again", "plan_only": True}).json()
        _wait_status(client, task["id"], "waiting_for_user")
        with client.websocket_connect(f"/tasks/{task['id']}/stream") as ws:
            ws.send_json({"type": "reply", "content": "Yes", "answers": answers + ["junk", {"answer": 3}]})
            while True:
                event = ws.receive_json()
                if event["type"] == "user_reply":
                    break
        assert event["data"] == {
            "content": "Yes", "answers": answers + [{"question": "", "answer": "3"}],
        }

    def test_cancel(self, client):
        task = client.post("/tasks", json={"prompt": "ask me", "plan_only": True}).json()
        _wait_status(client, task["id"], "waiting_for_user")
        res = client.post(f"/tasks/{task['id']}/cancel")
        assert res.status_code == 200
        assert res.json()["status"] == "cancelled"
        assert client.post(f"/tasks/{task['id']}/cancel").status_code == 409

    def test_errors(self, client, tmp_path):
        assert client.post("/tasks", json={"prompt": "   "}).status_code == 422
        # A folder that is not there, or a file given as the folder: refused, nothing queued.
        before = len(client.get("/tasks").json())
        missing = client.post("/tasks", json={"prompt": "x", "execution_path": str(tmp_path / "missing")})
        assert (missing.status_code, missing.json()["detail"].split(":")[0]) == (422, "Folder not found")
        (tmp_path / "a.txt").write_text("a")
        a_file = client.post("/tasks", json={"prompt": "x", "execution_path": str(tmp_path / "a.txt")})
        assert (a_file.status_code, a_file.json()["detail"].split(":")[0]) == (422, "Not a folder")
        assert len(client.get("/tasks").json()) == before
        assert client.get("/tasks/nope").status_code == 404
        assert client.get("/tasks/nope/events").status_code == 404
        assert client.post("/tasks/nope/reply", json={"content": "x"}).status_code == 404
        assert client.post("/tasks/nope/cancel").status_code == 404

        body = {"prompt": "ask me", "execution_path": str(tmp_path)}
        first = client.post("/tasks", json=body)
        assert first.status_code == 201
        assert client.post("/tasks", json=body).status_code == 409

    def test_a_task_that_writes_files_needs_a_folder(self, client, tmp_path):
        # The page refuses this; a caller that skipped the page got a run
        # that wrote files with nowhere chosen to put them.
        refused = client.post("/tasks", json={"prompt": "Build a CLI"})
        assert refused.status_code == 422
        assert "plan_only" in refused.json()["detail"]
        assert client.get("/tasks").json()["tasks"] == []
        assert client.post("/tasks", json={"prompt": "Build a CLI", "execution_path": "  "}).status_code == 422
        assert client.post("/tasks", json={"prompt": "Build a CLI", "plan_only": True}).status_code == 201
        assert client.post("/tasks", json={"prompt": "Build a CLI", "execution_path": str(tmp_path)}).status_code == 201


class TestStream:
    def test_stream_replays_then_closes_when_done(self, client):
        task = client.post("/tasks", json={"prompt": "quick", "plan_only": True}).json()
        _wait_status(client, task["id"], "completed")
        stored = client.get(f"/tasks/{task['id']}/events").json()["events"]

        with client.websocket_connect(f"/tasks/{task['id']}/stream") as ws:
            seen = [ws.receive_json() for _ in stored]
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()
        assert seen == stored

    def test_reply_over_stream_and_resume_with_after(self, client):
        task = client.post("/tasks", json={"prompt": "ask me", "plan_only": True}).json()
        _wait_status(client, task["id"], "waiting_for_user")

        # First connection reads up to the question, then drops.
        with client.websocket_connect(f"/tasks/{task['id']}/stream") as ws:
            first = []
            while True:
                event = ws.receive_json()
                first.append(event)
                if event["type"] == "task_status" and \
                        event["data"]["status"] == "waiting_for_user":
                    break
        last_seq = first[-1]["seq"]
        # The task did not care that the client went away.
        assert client.get(f"/tasks/{task['id']}").json()["status"] == "waiting_for_user"

        # Second connection resumes and answers over the socket.
        with client.websocket_connect(
            f"/tasks/{task['id']}/stream?after={last_seq}"
        ) as ws:
            ws.send_json({"type": "reply", "content": "yes"})
            resumed = []
            while True:
                event = ws.receive_json()
                resumed.append(event)
                if event["type"] == "task_status" and \
                        event["data"]["status"] == "completed":
                    break

        stored = client.get(f"/tasks/{task['id']}/events").json()["events"]
        assert first + resumed == stored
        assert "got yes" in [e["data"].get("message") for e in resumed]

    def test_unknown_task_closes(self, client):
        with client.websocket_connect("/tasks/nope/stream") as ws:
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
        assert exc.value.code == 4404


class TestToken:
    @pytest.fixture
    def secured(self, client, monkeypatch):
        monkeypatch.setenv(API_TOKEN_ENV, "s3cret")
        return client

    def test_http_requires_token(self, secured):
        assert secured.get("/tasks").status_code == 401
        assert secured.post("/tasks", json={"prompt": "x", "plan_only": True}).status_code == 401
        assert secured.get(
            "/tasks", headers={"Authorization": "Bearer wrong"}
        ).status_code == 401
        good = {"Authorization": "Bearer s3cret"}
        assert secured.get("/tasks", headers=good).status_code == 200
        assert secured.post("/tasks", json={"prompt": "x", "plan_only": True}, headers=good).status_code == 201

    def test_stream_accepts_header_or_first_message(self, secured):
        good = {"Authorization": "Bearer s3cret"}
        task = secured.post("/tasks", json={"prompt": "quick", "plan_only": True}, headers=good).json()

        with secured.websocket_connect(f"/tasks/{task['id']}/stream", headers=good) as ws:
            assert ws.receive_json()["type"] == "user_message"

        with secured.websocket_connect(f"/tasks/{task['id']}/stream") as ws:
            ws.send_json({"type": "auth", "token": "s3cret"})
            assert ws.receive_json()["type"] == "user_message"

    def test_stream_rejects_bad_token(self, secured):
        good = {"Authorization": "Bearer s3cret"}
        task = secured.post("/tasks", json={"prompt": "quick", "plan_only": True}, headers=good).json()

        with secured.websocket_connect(
            f"/tasks/{task['id']}/stream", headers={"Authorization": "Bearer nope"}
        ) as ws:
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
        assert exc.value.code == 4401

        with secured.websocket_connect(f"/tasks/{task['id']}/stream") as ws:
            ws.send_json({"type": "auth", "token": "nope"})
            with pytest.raises(WebSocketDisconnect) as exc:
                ws.receive_json()
        assert exc.value.code == 4401
