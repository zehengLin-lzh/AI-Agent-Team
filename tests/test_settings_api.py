"""Tests for the key-management endpoints, /meta and the CORS policy.

Keys are redirected to a temporary .env file; the real one is never touched.
"""
import pytest
from fastapi.testclient import TestClient

from agent_team.llm import keys
from agent_team.server.app import app
from agent_team.server.auth import API_TOKEN_ENV

SECRET = "sk-test-abcdefghijklmnopqrstuvwxyz0123"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(keys, "ENV_FILE", tmp_path / ".env")
    # setenv (not delenv) so pytest restores each variable afterwards even
    # though save_key writes os.environ directly.
    for env_var in keys.PROVIDER_KEY_NAMES.values():
        monkeypatch.setenv(env_var, "")
    monkeypatch.delenv(API_TOKEN_ENV, raising=False)
    return TestClient(app)


def _entry(body, provider):
    return next(k for k in body["keys"] if k["provider"] == provider)


class TestKeys:
    def test_lists_every_provider_as_unset(self, client):
        body = client.get("/keys").json()
        assert {k["provider"] for k in body["keys"]} == set(keys.PROVIDER_KEY_NAMES)
        assert all(k["set"] is False and k["masked"] is None for k in body["keys"])
        assert _entry(body, "openai")["url"].startswith("https://")

    def test_set_key_is_stored_but_never_returned(self, client, tmp_path):
        res = client.put("/keys/openai", json={"key": SECRET})
        assert res.status_code == 200
        assert SECRET not in res.text
        entry = _entry(res.json(), "openai")
        assert entry["set"] is True
        assert entry["masked"].startswith("sk-t") and entry["masked"].endswith("0123")
        assert "*" in entry["masked"]

        assert SECRET not in client.get("/keys").text
        assert f'OPENAI_API_KEY="{SECRET}"' in (tmp_path / ".env").read_text()

    def test_replace_then_delete(self, client, tmp_path):
        client.put("/keys/openai", json={"key": SECRET})
        client.put("/keys/openai", json={"key": "sk-second-key-0000000000"})
        text = (tmp_path / ".env").read_text()
        assert text.count("OPENAI_API_KEY=") == 1 and SECRET not in text

        res = client.delete("/keys/openai")
        assert res.status_code == 200
        assert _entry(res.json(), "openai")["set"] is False
        assert "OPENAI_API_KEY=" not in (tmp_path / ".env").read_text()

    def test_unknown_provider(self, client):
        assert client.put("/keys/nope", json={"key": SECRET}).status_code == 404
        assert client.delete("/keys/nope").status_code == 404

    @pytest.mark.parametrize("bad", [
        "", "short", "has space in it 12345",
        'quote"breaks-out-1234567',
        "line1-abcdefgh\nOTHER_VAR=injected",
        "x" * 600,
    ])
    def test_rejects_values_that_are_not_keys(self, client, tmp_path, bad):
        assert client.put("/keys/openai", json={"key": bad}).status_code == 422
        env = tmp_path / ".env"
        assert not env.exists() or "OTHER_VAR" not in env.read_text()

    def test_requires_token_when_configured(self, client, monkeypatch):
        monkeypatch.setenv(API_TOKEN_ENV, "s3cret")
        assert client.get("/keys").status_code == 401
        assert client.put("/keys/openai", json={"key": SECRET}).status_code == 401
        assert client.delete("/keys/openai").status_code == 401
        good = {"Authorization": "Bearer s3cret"}
        assert client.get("/keys", headers=good).status_code == 200


class TestCheckKey:
    """A key can be tried before it is kept."""

    @pytest.fixture
    def answer(self, monkeypatch):
        """Stand in for the provider: say what it answers, and see what it was sent."""
        import httpx

        from agent_team.llm import openai_compat
        sent = []

        def use(status=200, body=None, fail=False):
            def handle(request):
                sent.append(request)
                if fail:
                    raise httpx.ConnectError("no route")
                return httpx.Response(status, json=body or {})

            async def client(_name):
                return httpx.AsyncClient(transport=httpx.MockTransport(handle))
            monkeypatch.setattr(openai_compat, "_get_client", client)
            return sent
        return use

    def check(self, client, provider="openai", key=SECRET):
        return client.post(f"/keys/{provider}/check", json={"key": key})

    @pytest.mark.parametrize("provider", list(keys.PROVIDER_KEY_NAMES))
    def test_a_good_key_is_sent_and_not_stored(self, client, tmp_path, answer, provider):
        sent = answer(200, {"data": []})
        assert self.check(client, provider).json() == {"status": "ok", "detail": ""}
        assert any(SECRET in value for value in sent[0].headers.values())
        assert not (tmp_path / ".env").exists()
        assert _entry(client.get("/keys").json(), provider)["set"] is False

    @pytest.mark.parametrize("status,body,verdict", [
        (401, {"error": "Incorrect API key"}, "rejected"),
        (400, {"error": "API key not valid. Please pass a valid API key."}, "rejected"),
        (403, {"error": "Country, region, or territory not supported"}, "blocked"),
        (500, {"error": "oops"}, "unsure"),
        (400, {"error": "bad request"}, "unsure"),
    ])
    def test_says_what_is_wrong(self, client, answer, status, body, verdict):
        answer(status, body)
        assert self.check(client).json()["status"] == verdict

    def test_unreachable(self, client, answer):
        answer(fail=True)
        assert self.check(client).json()["status"] == "unreachable"

    def test_never_returns_the_key(self, client, answer):
        answer(401, {"error": f"Incorrect API key provided: {SECRET}"})
        assert SECRET not in self.check(client).text

    def test_refuses_what_is_not_a_key(self, client, answer):
        sent = answer()
        assert self.check(client, key="has space in it 12345").status_code == 422
        assert self.check(client, "nope").status_code == 404
        assert not sent

    def test_requires_token_when_configured(self, client, monkeypatch, answer):
        answer()
        monkeypatch.setenv(API_TOKEN_ENV, "s3cret")
        assert self.check(client).status_code == 401


class TestMeta:
    def test_meta(self, client, monkeypatch):
        body = client.get("/meta").json()
        assert body["modes"] == ["thinking", "coding", "brainstorming", "architecture", "execution"]
        assert body["token_required"] is False
        assert body["version"]

        monkeypatch.setenv(API_TOKEN_ENV, "s3cret")
        # /meta stays open so a UI can find out that it needs a token.
        assert client.get("/meta").json()["token_required"] is True


class TestCors:
    @staticmethod
    def _preflight(client, origin, method="PUT", path="/keys/openai"):
        return client.options(path, headers={
            "Origin": origin,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "content-type,authorization",
        })

    @pytest.mark.parametrize("origin", [
        "http://localhost:5173", "http://127.0.0.1:8000", "http://localhost",
        "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost",
    ])
    def test_local_origins_allowed(self, client, origin):
        res = self._preflight(client, origin)
        assert res.status_code == 200
        assert res.headers["access-control-allow-origin"] == origin

    @pytest.mark.parametrize("origin", [
        "https://evil.example", "http://localhost.evil.example",
        "http://evil.example:5173", "https://127.0.0.1.evil.example",
        "http://notlocalhost:3000", "null",
    ])
    def test_other_origins_refused(self, client, origin):
        for method, path in (("PUT", "/keys/openai"), ("POST", "/tasks")):
            res = self._preflight(client, origin, method, path)
            assert res.status_code == 400
            assert "access-control-allow-origin" not in res.headers

    def test_response_to_foreign_origin_is_not_readable(self, client):
        res = client.get("/keys", headers={"Origin": "https://evil.example"})
        assert "access-control-allow-origin" not in res.headers

    def test_a_request_the_browser_does_not_ask_about_is_refused_too(self, client):
        """A body with no content type is sent without a preflight, and FastAPI reads it as JSON."""
        body = b"[]"                 # JSON, but not what the route takes
        for origin in ("https://evil.example", "http://localhost.evil.example", "null"):
            assert client.put("/keys/openai", content=body, headers={"Origin": origin}).status_code == 403
        # Let through, and refused for what it says.
        for headers in ({"Origin": "http://localhost:5173"}, {"Origin": "tauri://localhost"}, {}):
            assert client.put("/keys/openai", content=body, headers=headers).status_code == 422

    def test_no_origin_clients_unaffected(self, client):
        assert client.get("/meta").status_code == 200


class TestParentWatchdog:
    """The backend stops itself when the app that started it disappears."""

    def test_reports_a_live_and_a_dead_process(self):
        import os
        import subprocess
        import sys

        from agent_team.server.app import _process_alive

        assert _process_alive(os.getpid())
        child = subprocess.Popen([sys.executable, "-c", "pass"])
        child.wait()
        assert not _process_alive(child.pid)

    def test_signals_itself_once_the_parent_is_gone(self, monkeypatch):
        import asyncio
        import signal

        from agent_team.server import app as app_module

        alive = iter([True, True, False])
        sent = []
        monkeypatch.setattr(app_module, "_process_alive", lambda pid: next(alive))
        monkeypatch.setattr(app_module.os, "kill", lambda pid, sig: sent.append((pid, sig)))

        asyncio.run(app_module._exit_when_parent_dies(4242, interval=0))

        assert sent == [(app_module.os.getpid(), signal.SIGTERM)]
