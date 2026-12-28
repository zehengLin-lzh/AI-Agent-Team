"""HTTP tests for projects, and one run of the real pipeline through them."""
from __future__ import annotations

import json
import subprocess
import sys
import textwrap
import time
from contextlib import asynccontextmanager
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from agent_team.projects import ProjectService, ProjectStore
from agent_team.projects.types import ArtifactRecord
from agent_team.server.auth import API_TOKEN_ENV
from agent_team.server.projects_api import discussions_router, router
from agent_team.server.tasks_api import router as tasks_router
from agent_team.tasks import TaskManager, TaskStore
from agent_team.tasks import worktree as wt
from agent_team.tasks.types import Review, TaskStatus

DIAGRAM = "flowchart LR\n  ui[UI] --> api[API]\n  api --> store[Store]"
PLAN_REPLY = ("Totals live in cart.py.\n\n<plan>\ntitle: Add discounts\nsteps:\n- Add apply() to cart.py\n"
              "files:\n- cart.py\nconventions:\n- Money is always integer cents\n</plan>")


def git(root, *args):
    subprocess.run(
        ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        check=True, capture_output=True,
    )


def make_repo(root):
    root.mkdir(parents=True)
    (root / "pyproject.toml").write_text(
        '[project]\nname = "shop"\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n')
    (root / "cart.py").write_text("def subtotal(items):\n    return 0\n")
    (root / "README.md").write_text("# shop\n")
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "first")
    return root


async def quick_pipeline(emitter, task):
    await emitter.emit("agent_start", {"agent": "KAI"})
    if "wait" in task.prompt:
        await emitter.emit("waiting_for_user", {"question": "Go on?", "agent": "ATLAS"})
        await emitter.receive()
    await emitter.emit("complete", {})


@pytest.fixture
def repo(tmp_path):
    return make_repo(tmp_path / "shop")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.delenv(API_TOKEN_ENV, raising=False)
    answers: list = []

    async def llm(system, messages, temperature):
        answer = answers.pop(0) if answers else "Written about `README.md`."
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def team_round(request, folder, on_status):
        return "The team says: keep it simple."

    @asynccontextmanager
    async def lifespan(app):
        tasks = TaskStore(tmp_path / "tasks.db")
        manager = TaskManager(tasks, quick_pipeline)
        store = ProjectStore(tmp_path / "projects.db")
        projects = ProjectService(store, manager, llm=llm, team_round=team_round)
        manager.projects = projects
        projects.recover()
        app.state.task_manager, app.state.projects = manager, projects
        try:
            yield
        finally:
            await manager.shutdown()
            await projects.shutdown()
            tasks.close()
            store.close()

    app = FastAPI(lifespan=lifespan)
    for r in (router, discussions_router, tasks_router):
        app.include_router(r)
    with TestClient(app) as c:
        c.answers = answers
        yield c


def until(read, done, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = read()
        if done(value):
            return value
        time.sleep(0.01)
    raise AssertionError(f"never happened: {value}")


def add(client, repo, **body):
    res = client.post("/projects", json={"source": "local", "path": str(repo), **body})
    assert res.status_code in (200, 201), res.text
    return res.json()


class TestProjects:
    def test_add_read_list_delete(self, client, repo):
        res = client.post("/projects", json={"source": "local", "path": str(repo)})
        assert res.status_code == 201
        project = res.json()
        assert project["name"] == "shop" and project["is_repo"] and project["source"] == "local"
        assert project["analysis"]["status"] == "none" and project["stale"] is False
        assert project["counts"] == {"rules_active": 1, "rules_proposed": 0, "rules_extracted": 1,
                                     "artifacts": 0, "discussions": 0,
                                     "meetings": 0, "meetings_ready": 0}
        assert project["files"] == 3 and project["languages"] == ["Python"]

        assert client.post("/projects", json={"path": str(repo)}).status_code == 200      # already there
        assert [p["id"] for p in client.get("/projects").json()["projects"]] == [project["id"]]
        assert client.get(f"/projects/{project['id']}").json()["id"] == project["id"]

        assert client.delete(f"/projects/{project['id']}").status_code == 204
        assert client.get(f"/projects/{project['id']}").status_code == 404
        assert repo.exists()

    def test_what_cannot_be_added(self, client, repo, tmp_path):
        for body in ({"path": ""}, {"path": str(tmp_path / "missing")}, {"path": str(repo / "README.md")},
                     {"source": "git", "url": "", "dest": str(tmp_path / "x")},
                     {"source": "git", "url": "-oops", "dest": str(tmp_path / "x")},
                     {"source": "git", "url": str(repo), "dest": str(repo)}):
            res = client.post("/projects", json=body)
            assert res.status_code == 422 and res.json()["detail"], body
        assert client.post("/projects", json={"source": "svn", "path": "x"}).status_code == 422
        assert client.post("/projects", json={"path": str(repo), "surprise": 1}).status_code == 422
        assert client.get("/projects").json() == {"projects": []}

    def test_clone_from_git(self, client, repo, tmp_path):
        res = client.post("/projects", json={"source": "git", "url": str(repo), "dest": str(tmp_path / "copy")})
        assert res.status_code == 201, res.text
        project = res.json()
        assert project["source"] == "git" and project["git_url"] == str(repo)
        assert project["root"] == str((tmp_path / "copy").resolve()) and (tmp_path / "copy" / "cart.py").exists()

    def test_a_token_is_required_when_one_is_set(self, client, repo, monkeypatch):
        monkeypatch.setenv(API_TOKEN_ENV, "secret")
        assert client.get("/projects").status_code == 401
        assert client.get("/discussions").status_code == 401
        assert client.post("/projects", json={"path": str(repo)}).status_code == 401
        assert client.get("/projects", headers={"Authorization": "Bearer secret"}).status_code == 200

    def test_a_task_started_in_a_folder_joins_its_project(self, client, repo):
        task = client.post("/tasks", json={"prompt": "Tidy up", "execution_path": str(repo)}).json()
        (project,) = client.get("/projects").json()["projects"]
        assert task["project_id"] == project["id"] and task["discussion_id"] is None
        assert "prior_plan" not in task
        loose = client.post("/tasks", json={"prompt": "What is a monad?", "mode": "thinking", "plan_only": True}).json()
        assert loose["project_id"] is None

    def test_a_project_with_a_task_under_way_cannot_be_deleted(self, client, repo):
        task = client.post("/tasks", json={"prompt": "wait for me", "execution_path": str(repo)}).json()
        until(lambda: client.get(f"/tasks/{task['id']}").json(), lambda t: t["status"] == "waiting_for_user")
        assert client.delete(f"/projects/{task['project_id']}").status_code == 409
        client.post(f"/tasks/{task['id']}/reply", json={"content": "yes"})
        until(lambda: client.get(f"/tasks/{task['id']}").json(),
              lambda t: t["status"] in ("completed", "failed"))
        assert client.delete(f"/projects/{task['project_id']}").status_code == 204


class TestRemovingAProject:
    """Everything Carma keeps about it goes; nothing in the user's folder does."""

    def ended(self, client, repo, prompt="Tidy up"):
        task = client.post("/tasks", json={"prompt": prompt, "execution_path": str(repo)}).json()
        return until(lambda: client.get(f"/tasks/{task['id']}").json(), lambda t: t["status"] == "completed")

    def unmerged(self, client, repo, tmp_path, title="Add tax"):
        """A finished task whose changes wait, uncommitted, in its worktree."""
        task = self.ended(client, repo, title)
        manager = client.app.state.task_manager
        manager._worktrees_dir = tmp_path / "trees"
        tree = wt.create(repo, task["id"], title, worktrees_dir=tmp_path / "trees")
        (Path(tree.path) / "tax.py").write_text("RATE = 7\n")
        manager.store.update_task(task["id"], worktree_path=tree.path, branch=tree.branch, review="pending",
                                  review_files=1, base_branch="main", base_commit=tree.base_commit)
        return client.get(f"/tasks/{task['id']}").json()

    def test_its_tasks_and_discussions_go_and_others_stay(self, client, repo, tmp_path):
        other = make_repo(tmp_path / "blog")
        gone, kept = self.ended(client, repo), self.ended(client, other)
        talk = client.post(f"/projects/{gone['project_id']}/discussions", json={"content": "Why?"}).json()
        chat = client.post("/discussions", json={"content": "Hello"}).json()
        client.app.state.projects.store.update_discussion(chat["id"], task_id=gone["id"])
        before = sorted(str(p) for p in repo.rglob("*"))

        assert client.delete(f"/projects/{gone['project_id']}").status_code == 204
        assert [t["id"] for t in client.get("/tasks").json()["tasks"]] == [kept["id"]]
        assert [p["id"] for p in client.get("/projects").json()["projects"]] == [kept["project_id"]]
        assert client.get(f"/discussions/{talk['id']}").status_code == 404
        assert client.get(f"/discussions/{chat['id']}").json()["task_id"] is None
        assert client.app.state.task_manager.store.list_events(gone["id"]) == []
        assert client.app.state.task_manager.store.list_events(kept["id"])
        assert sorted(str(p) for p in repo.rglob("*")) == before
        # Adding the folder again starts afresh.
        assert add(client, repo)["id"] != gone["project_id"]

    def test_unmerged_changes_are_saved_on_their_branch(self, client, repo, tmp_path):
        task = self.unmerged(client, repo, tmp_path)
        assert client.delete(f"/projects/{task['project_id']}").status_code == 204
        shown = subprocess.run(["git", "-C", str(repo), "show", f"{task['branch']}:tax.py"], capture_output=True, text=True)
        assert shown.stdout == "RATE = 7\n"
        assert not Path(task["worktree_path"]).exists() and not (repo / "tax.py").exists()

    def test_changes_that_cannot_be_saved_need_a_second_yes(self, client, repo, tmp_path):
        task = self.unmerged(client, repo, tmp_path)
        repo.rename(tmp_path / "moved")
        url = f"/projects/{task['project_id']}"
        refused = client.delete(url, headers={"Accept-Language": "zh"})
        assert refused.status_code == 409
        detail = refused.json()["detail"]
        assert (detail["code"], detail["files"]) == ("unsaved_changes", ["Add tax"]) and "改动" in detail["message"]
        assert (Path(task["worktree_path"]) / "tax.py").exists() and client.get(url).status_code == 200

        assert client.delete(f"{url}?discard=true").status_code == 204
        assert not Path(task["worktree_path"]).exists() and client.get("/tasks").json()["tasks"] == []
        assert (tmp_path / "moved" / "cart.py").exists()

    def test_a_project_whose_folder_is_gone_can_be_removed(self, client, repo, tmp_path):
        task = self.ended(client, repo)
        repo.rename(tmp_path / "moved")
        assert client.delete(f"/projects/{task['project_id']}").status_code == 204
        assert client.get("/projects").json() == {"projects": []}


class TestRules:
    def test_the_whole_life_of_a_rule(self, client, repo):
        (repo / "CLAUDE.md").write_text("Be careful.\n")
        project = add(client, repo)
        base = f"/projects/{project['id']}/rules"

        rules = client.get(base).json()["rules"]
        assert [(r["origin"], r["status"], r["editable"]) for r in rules] == [
            ("repo", "active", False), ("extracted", "active", True)]
        assert "key" not in rules[1] and rules[1]["evidence"] == ["pyproject.toml"]

        made = client.post(base, json={"text": "Keep handlers thin", "paths": ["*.py"]})
        assert made.status_code == 201
        mine = made.json()
        assert (mine["origin"], mine["status"], mine["editable"], mine["paths"]) == ("user", "active", True, ["*.py"])
        assert client.post(base, json={"text": "  "}).status_code == 422

        off = client.patch(f"{base}/{mine['id']}", json={"status": "off"})
        assert off.status_code == 200 and off.json()["status"] == "off"
        assert client.patch(f"{base}/{mine['id']}", json={"status": "bogus"}).status_code == 422
        assert client.patch(f"{base}/{mine['id']}", json={"text": "Keep them thinner"}).json()["text"] == "Keep them thinner"
        # A rule file's id has a path in it, and it is not changed from here.
        assert client.patch(f"{base}/repo:CLAUDE.md", json={"status": "off"}).status_code == 422
        assert client.patch(f"{base}/nope", json={"status": "off"}).status_code == 404
        assert client.delete(f"{base}/{rules[1]['id']}").status_code == 422        # extracted: switch off instead

        assert client.delete(f"{base}/{mine['id']}").status_code == 204
        assert client.delete(f"{base}/{mine['id']}").status_code == 404
        assert client.get("/projects/nope/rules").status_code == 404

    def test_export(self, client, repo):
        project = add(client, repo)
        base = f"/projects/{project['id']}/rules"
        client.post(base, json={"text": "Keep handlers thin"})

        res = client.post(f"{base}/export")

        assert res.status_code == 200 and res.json()["rules"] == 2
        assert res.json()["path"].endswith(".claude/rules/agent-team.md")
        assert "Keep handlers thin" in (repo / ".claude" / "rules" / "agent-team.md").read_text()
        # ...and "export" and "accept-all" are not mistaken for rule ids.
        assert client.post(f"{base}/accept-all").status_code == 200


class TestAnalysis:
    SUGGESTED = json.dumps([{"text": "Keep cart maths in cart.py.", "evidence": ["cart.py"], "paths": ["*.py"]}])

    def test_documents_and_suggestions(self, client, repo):
        project = add(client, repo)
        pid = project["id"]
        assert client.get(f"/projects/{pid}/docs").json()["sections"] == []
        client.answers += ["A shop.", "o", "s", "d", "m", "f", DIAGRAM, DIAGRAM, self.SUGGESTED]

        started = client.post(f"/projects/{pid}/analysis", headers={"Accept-Language": "zh-CN"})
        assert started.status_code == 202 and started.json()["analysis"]["status"] in ("queued", "running")

        done = until(lambda: client.get(f"/projects/{pid}").json(), lambda p: p["analysis"]["status"] == "done")
        assert done["analysis"]["step"] == done["analysis"]["total"] and done["counts"]["rules_proposed"] == 1
        docs = client.get(f"/projects/{pid}/docs").json()
        assert docs["version"] == 1 and docs["generated_at"]
        assert [s["group"] for s in docs["sections"]] == [
            "context", "onboarding", "onboarding", "onboarding", "architecture", "architecture"]
        assert [d["mermaid"] for d in docs["diagrams"]] == [DIAGRAM, DIAGRAM]

        rules = client.get(f"/projects/{pid}/rules").json()["rules"]
        suggestion = next(r for r in rules if r["origin"] == "carma")
        assert suggestion["status"] == "proposed" and suggestion["check"]
        accepted = client.post(f"/projects/{pid}/rules/accept-all").json()["rules"]
        assert all(r["status"] == "active" for r in accepted)

    def test_adding_with_analysis_and_a_failure(self, client, repo):
        client.answers += [RuntimeError("No API key is configured.")]
        project = add(client, repo, analyze=True)
        failed = until(lambda: client.get(f"/projects/{project['id']}").json(),
                       lambda p: p["analysis"]["status"] == "failed")
        assert failed["analysis"]["error"] == "No API key is configured."
        assert client.post(f"/projects/{project['id']}/analysis").status_code == 202       # try again
        assert client.post("/projects/nope/analysis").status_code == 404


class TestDiscussions:
    def test_talk_plan_and_implement(self, client, repo):
        project = add(client, repo)
        pid = project["id"]
        client.answers += [PLAN_REPLY]

        res = client.post(f"/projects/{pid}/discussions", json={"content": "Add discount codes to cart.py"})
        assert res.status_code == 201
        discussion = res.json()
        assert discussion["pending"] and discussion["project_id"] == pid

        discussion = until(lambda: client.get(f"/discussions/{discussion['id']}").json(),
                           lambda d: not d["pending"])
        assert [m["role"] for m in discussion["messages"]] == ["user", "assistant"]
        assert discussion["messages"][1]["agent"] == "Atlas" and discussion["messages"][1]["read"] == ["cart.py"]
        assert discussion["plan"]["title"] == "Add discounts" and discussion["error"] is None
        assert discussion["conventions"] == ["Money is always integer cents"]
        assert [d["id"] for d in client.get("/discussions").json()["discussions"]] == [discussion["id"]]

        # The whole team, on request.
        res = client.post(f"/discussions/{discussion['id']}/messages", json={"team": True})
        assert res.status_code == 202
        discussion = until(lambda: client.get(f"/discussions/{discussion['id']}").json(),
                           lambda d: not d["pending"])
        assert discussion["messages"][-1]["kind"] == "team"

        saved = client.post(f"/discussions/{discussion['id']}/save-plan")
        assert saved.status_code == 200 and saved.json()["kind"] == "plan"

        res = client.post(f"/discussions/{discussion['id']}/implement")
        assert res.status_code == 200, res.text
        task, discussion = res.json()["task"], res.json()["discussion"]
        assert task["mode"] == "coding" and task["project_id"] == pid
        assert task["discussion_id"] == discussion["id"] == discussion["id"]
        assert discussion["task_id"] == task["id"]
        assert task["title"] == "Add discounts"

        artifacts = client.get(f"/projects/{pid}/artifacts").json()["artifacts"]
        assert {a["kind"] for a in artifacts} == {"plan"} and "content" not in artifacts[0]
        full = client.get(f"/projects/{pid}/artifacts/{artifacts[0]['id']}").json()
        assert full["content"].startswith("# Add discounts")
        assert client.get(f"/projects/{pid}/artifacts/nope").status_code == 404

        agreed = [r for r in client.get(f"/projects/{pid}/rules").json()["rules"] if r["origin"] == "discussion"]
        assert [(r["text"], r["status"]) for r in agreed] == [("Money is always integer cents", "proposed")]
        res = client.post(f"/projects/{pid}/rules/accept-all", json={"discussion_id": discussion["id"]})
        assert [r["status"] for r in res.json()["rules"] if r["origin"] == "discussion"] == ["active"]

        assert client.delete(f"/discussions/{discussion['id']}").status_code == 204
        assert client.get(f"/discussions/{discussion['id']}").status_code == 404

    def test_a_chat_with_no_project(self, client, repo):
        project = add(client, repo)
        client.answers += ["Yes, when the history matters.", PLAN_REPLY]

        res = client.post("/discussions", json={"content": "Is event sourcing worth it?"})
        assert res.status_code == 201
        chat = res.json()
        assert chat["project_id"] is None and chat["pending"]
        chat = until(lambda: client.get(f"/discussions/{chat['id']}").json(), lambda d: not d["pending"])
        assert chat["messages"][-1]["read"] == [] and chat["plan"] is None
        assert client.get("/discussions").json()["discussions"][0]["project_id"] is None
        assert client.get(f"/projects/{project['id']}").json()["counts"]["discussions"] == 0
        assert client.post("/discussions", json={"content": ""}).status_code == 422

        client.post(f"/discussions/{chat['id']}/messages", json={"content": "Then let us add discounts"})
        chat = until(lambda: client.get(f"/discussions/{chat['id']}").json(), lambda d: not d["pending"])
        assert chat["plan"]["title"] == "Add discounts"
        # A plan from a chat is built in a project the user names.
        assert client.post(f"/discussions/{chat['id']}/implement").status_code == 422
        assert client.post(f"/discussions/{chat['id']}/implement", json={"project_id": "nope"}).status_code == 404
        assert client.post(f"/discussions/{chat['id']}/save-plan").status_code == 409
        res = client.post(f"/discussions/{chat['id']}/implement", json={"project_id": project["id"]})
        assert res.status_code == 200, res.text
        task, chat = res.json()["task"], res.json()["discussion"]
        assert task["project_id"] == project["id"] and task["discussion_id"] == chat["id"]
        assert chat["project_id"] is None and chat["task_id"] == task["id"]
        assert [a["kind"] for a in client.get(f"/projects/{project['id']}/artifacts").json()["artifacts"]] == ["plan"]

        assert client.delete(f"/discussions/{chat['id']}").status_code == 204
        assert client.get("/discussions").json() == {"discussions": []}

    def test_what_regression_testing_found(self, client, repo, monkeypatch):
        from agent_team.projects import service
        monkeypatch.setattr(service, "REFRESH_EVERY_S", 0)
        project = add(client, repo)
        rules = f"/projects/{project['id']}/rules"
        zh = {"Accept-Language": "zh"}

        # Errors are worded in the language of the interface.
        missing = client.post("/projects", json={"path": str(repo / "nope")}, headers=zh)
        assert missing.status_code == 422 and missing.json()["detail"].startswith("找不到文件夹：")
        assert client.post("/projects", json={"path": str(repo / "nope")}).json()["detail"].startswith("Folder not found: ")
        assert client.get("/projects/nope", headers=zh).json()["detail"] == "找不到"
        assert client.post(f"/projects/{project['id']}/discussions", json={"content": " "}, headers=zh
                           ).json()["detail"] == "请先说说想讨论什么。"
        long = client.post("/discussions", json={"content": "x" * 60_000})
        assert long.status_code == 422 and "too long" in long.json()["detail"]
        # A rule goes to the agents whole, so it has a size too: on the way in, and when it is changed.
        long_rule = client.post(f"/projects/{project['id']}/rules", json={"text": "x" * 12_001}, headers=zh)
        assert long_rule.status_code == 422 and long_rule.json()["detail"] == "这条规则太长了（最多 12000 个字符）。"
        assert client.post(f"/projects/{project['id']}/rules", json={"text": "ok", "detail": "y" * 12_001}).status_code == 422
        kept = client.post(f"/projects/{project['id']}/rules", json={"text": "r " + "x" * 11_990})
        assert kept.status_code == 201
        grown = client.patch(f"/projects/{project['id']}/rules/{kept.json()['id']}", json={"text": "x" * 12_001})
        assert grown.status_code == 422 and "too long" in grown.json()["detail"]
        assert client.delete(f"/projects/{project['id']}/rules/{kept.json()['id']}").status_code == 204

        # Text that cannot be stored is refused, not a crash.
        for body in ({"text": "bad \ud800 rule"}, {"text": "bad \x00 rule"}):
            assert client.post(rules, json=body).status_code == 422
        assert client.post("/discussions", json={"content": "half \udfff"}).status_code == 422
        assert client.post("/tasks", json={"prompt": "half \udfff"}).status_code == 422
        assert client.post("/tasks", json={"prompt": "ok", "execution_path": "/tmp/a\x00b"}).status_code == 422
        assert client.post("/projects", json={"source": "git", "url": "https://e.com/a.git", "dest": "/tmp/a\x00b"}
                           ).status_code == 422

        # The rules shown are the rules the files give now.
        (repo / "Makefile").write_text("test:\n\tpytest\n")
        listed = client.get(rules).json()["rules"]
        assert any("make test" in r["text"] for r in listed) and all(r["exported"] is False for r in listed)
        assert client.get(f"/projects/{project['id']}").json()["counts"]["rules_extracted"] == 2

        # A rule twice is refused; only a suggestion can wait.
        own = client.post(rules, json={"text": "Keep handlers thin"}).json()
        assert client.post(rules, json={"text": "Keep handlers thin"}).status_code == 409
        assert client.patch(f"{rules}/{own['id']}", json={"status": "proposed"}).status_code == 422

        # The exported copy is marked, and is not counted.
        before = client.get(f"/projects/{project['id']}").json()["counts"]["rules_active"]
        assert client.post(f"{rules}/export").status_code == 200
        (copy,) = [r for r in client.get(rules).json()["rules"] if r["exported"]]
        assert copy["origin"] == "repo" and not copy["editable"]
        assert client.get(f"/projects/{project['id']}").json()["counts"]["rules_active"] == before

    def test_what_is_refused(self, client, repo):
        project = add(client, repo)
        pid = project["id"]
        assert client.post(f"/projects/{pid}/discussions", json={"content": ""}).status_code == 422
        assert client.post("/projects/nope/discussions", json={"content": "hi"}).status_code == 404
        assert client.get("/discussions/nope").status_code == 404
        assert client.post("/discussions/nope/implement").status_code == 404

        client.answers += ["What do you mean?"]
        discussion = client.post(f"/projects/{pid}/discussions", json={"content": "Hmm"}).json()
        until(lambda: client.get(f"/discussions/{discussion['id']}").json(), lambda d: not d["pending"])
        assert client.post(f"/discussions/{discussion['id']}/implement").status_code == 409     # no plan
        assert client.post(f"/discussions/{discussion['id']}/save-plan").status_code == 409
        assert client.post(f"/discussions/{discussion['id']}/messages", json={"content": " "}).status_code == 422


def test_the_real_pipeline_builds_a_discussions_plan_under_the_projects_rules(tmp_path):
    """The app as it ships, with only the model replaced; in its own process and data folder."""
    repo = make_repo(tmp_path / "shop")
    (repo / "CLAUDE.md").write_text("House rule: never print to stdout.\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "rules")
    script = textwrap.dedent("""
        import json, sys, time
        import agent_team.agents.runner as runner_module
        import agent_team.llm as llm
        import agent_team.learning.extractor as extractor
        from fastapi.testclient import TestClient

        calls = []

        async def stream(system_prompt, messages, **kwargs):
            agent = kwargs.get("agent_name") or ""
            calls.append({"agent": agent, "system": system_prompt,
                          "messages": "\\n".join(m["content"] for m in messages)})
            if agent.startswith("EXEC"):
                return ("--- FILE: discounts.py ---\\ndef apply(amount, code):\\n    return amount\\n"
                        "--- END FILE ---\\n\\nNext: all files complete")
            if agent.startswith("REV"):
                return "Looks right.\\n\\nSummary: Added discounts.py.\\nVerdict: APPROVED"
            return "A plan in one line."

        async def discuss(system_prompt="", messages=None, **kwargs):
            return PLAN_REPLY

        async def nothing(*args, **kwargs):
            return ""

        runner_module.stream_llm = stream
        runner_module.call_llm = nothing
        llm.call_llm = discuss
        extractor.extract_session_knowledge = nothing
        PLAN_REPLY = sys.argv[2]

        from agent_team.server.app import app

        def until(read, done, timeout=60):
            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                value = read()
                if done(value):
                    return value
                time.sleep(0.05)
            raise AssertionError(f"never happened: {value}")

        with TestClient(app) as client:
            project = client.post("/projects", json={"path": sys.argv[1]}).json()
            pid = project["id"]
            rule = client.post(f"/projects/{pid}/rules", json={"text": "Money is integer cents"}).json()
            off = client.post(f"/projects/{pid}/rules", json={"text": "This one is switched off"}).json()
            client.patch(f"/projects/{pid}/rules/{off['id']}", json={"status": "off"})
            d = client.post(f"/projects/{pid}/discussions", json={"content": "Add discount codes"}).json()
            d = until(lambda: client.get(f"/discussions/{d['id']}").json(), lambda v: not v["pending"])
            # A round by the whole team: the real brainstorming pipeline, which plans and writes nothing.
            client.post(f"/discussions/{d['id']}/messages", json={"content": "What does the team think?", "team": True})
            d = until(lambda: client.get(f"/discussions/{d['id']}").json(), lambda v: not v["pending"])
            team_agents, calls[:] = [c["agent"] for c in calls], []
            task = client.post(f"/discussions/{d['id']}/implement").json()["task"]
            task = until(lambda: client.get(f"/tasks/{task['id']}").json(),
                         lambda t: t["status"] in ("completed", "failed", "stopped", "interrupted"))
            events = client.get(f"/tasks/{task['id']}/events").json()["events"]
            print(json.dumps({
                "task": task, "discussion": d, "team_agents": team_agents,
                "agents": [c["agent"] for c in calls],
                "executor": next((c for c in calls if c["agent"].startswith("EXEC")), None),
                "reviewer": next((c for c in calls if c["agent"].startswith("REV")), None),
                "context": [e["data"] for e in events if e["type"] == "project_context"],
                "types": [e["type"] for e in events],
                "errors": [e["data"] for e in events if e["type"] == "error"],
                "rules": client.get(f"/projects/{pid}/rules").json()["rules"],
                "artifacts": client.get(f"/projects/{pid}/artifacts").json()["artifacts"],
                "rule_id": rule["id"],
            }))
    """)
    result = subprocess.run(
        [sys.executable, "-c", script, str(repo), PLAN_REPLY], capture_output=True, text=True, timeout=180,
        env={"AGENT_TEAM_DATA_HOME": str(tmp_path / "state"), "AGENT_TEAM_LOCAL_PROVIDERS": "off",
             "PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": str(tmp_path)},
    )
    assert result.returncode == 0, result.stderr[-1500:]
    out = json.loads(result.stdout.strip().splitlines()[-1])

    # The team round ran the team (not one agent), none of them an executor, and its answer is in the talk.
    last = out["discussion"]["messages"][-1]
    assert (last["kind"], last["agent"], last["content"]) == ("team", "Team", "A plan in one line."), out["discussion"]
    assert len(out["team_agents"]) >= 2 and not any(a.startswith("EXEC") for a in out["team_agents"])
    assert out["discussion"]["plan"]["title"] == "Add discounts"            # the plan still stands

    task = out["task"]
    assert task["status"] == "completed", out["errors"]
    assert task["discussion_id"] == out["discussion"]["id"] and task["project_id"]
    # The plan was the discussion's: nobody planned again, and the executor built from it.
    assert out["agents"] and all(a.startswith(("EXEC", "REV")) for a in out["agents"]), out["agents"]
    executor, reviewer = out["executor"], out["reviewer"]
    assert "Add apply() to cart.py" in executor["messages"]
    # Both were told the project's rules; a rule that is off was not passed on.
    for call in (executor, reviewer):
        assert "Money is integer cents" in call["system"]
        assert "never print to stdout" in call["system"]
        assert "Money is always integer cents" in call["system"]        # agreed in the discussion
        assert "This one is switched off" not in call["system"]
    # The task says which rules it carried, before it reports complete.
    (context,) = out["context"]
    assert out["types"].index("project_context") < out["types"].index("complete")
    carried = {r["text"]: r for r in context["rules"]}
    assert {"Money is integer cents", "CLAUDE.md", "Money is always integer cents"} <= set(carried)
    assert carried["Money is integer cents"]["stages"] == ["executor", "reviewer"]
    assert context["available"] == len(carried) and context["brief"] is False
    # The work is in the task's worktree for review, not in the user's folder.
    assert task["review"] == "pending" and task["review_files"] == 1
    assert not (repo / "discounts.py").exists()
    # The rule's use was counted, and the plan was kept once.
    assert next(r for r in out["rules"] if r["id"] == out["rule_id"])["used_by"] == 1
    assert [a["kind"] for a in out["artifacts"]] == ["plan"]


class TestBuildingAKeptPlan:
    """A task that stopped at its plan leaves it among the project's artifacts, to be built later."""

    ASKED = "只出计划，先不要写任何文件：给待办加上标签，一条可以有多个。"
    PLAN = "1. `cart.py`: tags\n2. Tests"

    def kept(self, client, repo, stages=("planner",), **task_fields):
        """A finished task and the plan it left; returns (project id, task id, artifact id)."""
        task = client.post("/tasks", json={"prompt": self.ASKED, "execution_path": str(repo)}).json()
        until(lambda: client.get(f"/tasks/{task['id']}").json(), lambda t: t["status"] == "completed")
        state, pid = client.app.state, task["project_id"]
        events = state.task_manager.store
        events.append_event(task["id"], events.max_seq(task["id"]) + 1, "stages", {"stages": list(stages)}, "2026-12-25T00:00:00")
        if task_fields:
            events.update_task(task["id"], **task_fields)
        plan = state.projects.store.add_artifact(ArtifactRecord(
            id="", project_id=pid, task_id=task["id"], kind="plan", title=task["title"], content=self.PLAN,
            created_at="", agent="Atlas"))
        return pid, task["id"], plan.id

    def offered(self, client, pid, plan):
        (listed,) = [a for a in client.get(f"/projects/{pid}/artifacts").json()["artifacts"] if a["id"] == plan]
        assert client.get(f"/projects/{pid}/artifacts/{plan}").json()["buildable"] == listed["buildable"]
        return listed["buildable"]

    def test_it_is_built_as_it_stands_in_a_new_task(self, client, repo):
        pid, source, plan = self.kept(client, repo)
        assert self.offered(client, pid, plan)

        res = client.post(f"/projects/{pid}/artifacts/{plan}/build", headers={"accept-language": "zh-CN"})
        assert res.status_code == 201, res.text
        task = res.json()
        assert (task["mode"], task["project_id"], task["plan_only"]) == ("coding", pid, False)
        assert task["id"] != source and "prior_plan" not in task
        assert client.app.state.task_manager.store.get_task(task["id"]).prior_plan == self.PLAN
        # Named after the work, not after "only a plan"; the old wish is quoted, and said to be over.
        assert task["title"] == "实现计划：给待办加上标签，一条可以有多个。"
        assert "现在按计划实现，把文件写出来" in task["prompt"] and task["prompt"].endswith("> " + self.ASKED)

    def test_the_same_plan_is_not_built_twice_at_once(self, client, repo):
        pid, _, plan = self.kept(client, repo)
        # One that is still at it: this pipeline waits for an answer when the request says "wait".
        client.app.state.projects.store.set_artifact_task(plan, "gone")
        client.app.state.projects.store.conn.execute("UPDATE artifacts SET title = 'wait' WHERE id = ?", (plan,))
        first = client.post(f"/projects/{pid}/artifacts/{plan}/build").json()
        until(lambda: client.get(f"/tasks/{first['id']}").json(), lambda t: t["status"] == "waiting_for_user")
        assert client.post(f"/projects/{pid}/artifacts/{plan}/build").status_code == 409
        assert not self.offered(client, pid, plan)

    @pytest.mark.parametrize("fields, stands", [
        ({"review": Review.PENDING}, True), ({"review": Review.MERGED}, True), ({"review": Review.KEPT}, True),
        ({"review": Review.DISCARDED}, False), ({"status": TaskStatus.FAILED}, False), ({}, False),   # {}: it wrote nothing
    ])
    def test_once_built_it_names_the_task_until_that_work_is_thrown_away(self, client, repo, fields, stands):
        pid, _, plan = self.kept(client, repo)
        built = client.post(f"/projects/{pid}/artifacts/{plan}/build").json()["id"]
        until(lambda: client.get(f"/tasks/{built}").json(), lambda t: t["status"] == "completed")
        if fields:
            client.app.state.task_manager.store.update_task(built, **fields)
        read = client.get(f"/projects/{pid}/artifacts/{plan}").json()
        assert (read["buildable"], read["built_by"]) == (not stands, built if stands else None)

    @pytest.mark.parametrize("stages, fields, offered", [
        (("planner", "executor", "reviewer"), {}, False),                                   # built
        (("planner", "executor", "reviewer"), {"review": Review.MERGED}, False),
        (("planner", "executor", "reviewer"), {"review": Review.DISCARDED}, True),          # thrown away
        (("planner",), {}, True),
    ])
    def test_it_is_offered_only_while_nothing_stands_built_of_it(self, client, repo, stages, fields, offered):
        pid, _, plan = self.kept(client, repo, stages, **fields)
        assert self.offered(client, pid, plan) is offered
        assert client.post(f"/projects/{pid}/artifacts/{plan}/build").status_code == (201 if offered else 409)

    def test_what_cannot_be_built_is_refused(self, client, repo):
        pid, task, plan = self.kept(client, repo)
        store = client.app.state.projects.store
        answer = store.add_artifact(ArtifactRecord(id="", project_id=pid, task_id=task, kind="answer", title="Why",
                                                   content="Because", created_at="", agent="Atlas"))
        assert client.post(f"/projects/{pid}/artifacts/{answer.id}/build").status_code == 422
        assert client.post(f"/projects/{pid}/artifacts/nope/build").status_code == 404
        assert client.post(f"/projects/nope/artifacts/{plan}/build").status_code == 404

    @pytest.mark.parametrize("asked, title", [
        ("只出计划，不要写任何文件：把待办改成存到 SQLite", "把待办改成存到 SQLite"),
        ("只要计划: 拆成两层", "拆成两层"),
        ("Plan only, write no files: add tags", "add tags"),
        ("Give me only a plan: add tags", "add tags"),
        ("给计划页加一个按钮：导出", "给计划页加一个按钮：导出"),
        ("Fix the plan page: the title is cut", "Fix the plan page: the title is cut"),
    ])
    def test_the_wish_for_only_a_plan_is_left_out_of_the_title(self, asked, title):
        from agent_team.projects.service import _PLAN_ONLY_ASK
        assert _PLAN_ONLY_ASK.sub("", asked) == title
