"""Meetings: from pasted notes to approved decisions the agents are given."""
from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from agent_team.projects import ProjectService, ProjectStore
from agent_team.projects.meetings import in_notes, parse_reading
from agent_team.projects.types import RuleOrigin, RuleStatus
from tests.test_projects_api import add, client, repo, until  # noqa: F401  (fixtures)

NOTES = """Ana: refunds over 500 must be checked by a person.
Ben: agreed, let's do that from now on.
Ana: Ben, write the refund page by Friday?
Ben: yes. Do we refund shipping too? Let's see next week."""

READING = {
    "title": "Refunds",
    "summary": "The team settled who checks large refunds.",
    "decisions": [
        {"text": "A refund over 500 needs a person's approval", "quote": "refunds over 500 must be checked by a person",
         "who": "Ana", "standing": True},
        {"text": "Use the blue logo", "quote": "we all love blue", "standing": False},
    ],
    "actions": [{"text": "Write the refund page", "quote": "write the refund page by Friday", "who": "Ben", "due": "Friday"}],
    "questions": [{"text": "Is shipping refunded too?", "quote": "Do we refund shipping too?"}],
}


def read(client, repo, answer=READING):  # noqa: F811
    client.answers.append(answer if isinstance(answer, (str, Exception)) else json.dumps(answer))
    base = f"/projects/{add(client, repo)['id']}"
    res = client.post(f"{base}/meetings", json={"notes": NOTES})
    assert res.status_code == 201, res.text
    url = f"{base}/meetings/{res.json()['id']}"
    return base, url, until(lambda: client.get(url).json(), lambda m: m["status"] != "reading")


class TestReading:
    def test_a_quote_is_looked_for_whatever_its_marks(self):
        assert in_notes("Refunds over 500, must be “checked”", NOTES.replace("must", "\nmust"))
        assert not in_notes("超过800元要审核", "小李：退款超过 500 元，要审核。")
        assert in_notes("退款超过500元，要审核", "小李：退款超过 500 元，要审核。")
        assert not in_notes("we all love blue", NOTES) and not in_notes("…", NOTES)

    def test_an_answer_is_read_through_a_fence_and_odd_entries(self):
        found = parse_reading("Here:\n```json\n" + json.dumps({
            "decisions": ["Ship it", {"text": ""}, None, {"text": "ship it"}, {"text": "B", "standing": "yes"}],
            "actions": None}) + "\n```", NOTES)
        assert [(i.id, i.text, i.standing, i.status.value) for i in found[2]] == [
            ("1", "Ship it", False, "proposed"), ("2", "B", False, "proposed")]

    @pytest.mark.parametrize("answer", ["", "no json", "{broken}", "[1]", '{"title": "x"}'])
    def test_what_is_no_answer_is_not_taken_for_an_empty_one(self, answer):
        assert parse_reading(answer, NOTES) is None


class TestMeetings:
    def test_from_notes_to_a_rule_and_an_artifact(self, client, repo):  # noqa: F811
        base, url, meeting = read(client, repo)
        assert meeting["status"] == "ready" and meeting["title"] == "Refunds"
        large, logo, page, shipping = meeting["items"]
        assert (large["quoted"], logo["quoted"]) == (True, False)
        assert (page["who"], page["due"], page["status"], large["status"]) == ("Ben", "Friday", "accepted", "proposed")
        before = client.get(base).json()["counts"]
        assert (before["meetings"], before["meetings_ready"], before["artifacts"]) == (1, 1, 0)

        # Nothing is kept until every decision has its answer.
        assert client.post(f"{url}/approve").status_code == 409
        client.patch(f"{url}/items/{large['id']}", json={"status": "accepted", "text": "Refunds over 500 need approval"})
        client.patch(f"{url}/items/{logo['id']}", json={"status": "rejected"})
        assert [r for r in client.get(f"{base}/rules").json()["rules"] if r["origin"] == "meeting"] == []

        done = client.post(f"{url}/approve").json()
        assert done["status"] == "approved"
        [rule] = [r for r in client.get(f"{base}/rules").json()["rules"] if r["origin"] == "meeting"]
        assert (rule["text"], rule["status"], rule["id"]) == (
            "Refunds over 500 need approval", "active", done["items"][0]["rule_id"])
        assert "Refunds" in rule["check"]
        artifact = client.get(f"{base}/artifacts/{done['artifact_id']}").json()
        assert artifact["kind"] == "meeting" and "logo" not in artifact["content"]
        assert "- Refunds over 500 need approval (Ana, now a project rule)" in artifact["content"]
        assert "- Write the refund page (Ben, Friday)" in artifact["content"]

        # Approved is settled; forgetting the notes leaves what came of them.
        assert client.post(f"{url}/approve").status_code == 409
        assert client.patch(f"{url}/items/1", json={"status": "rejected"}).status_code == 409
        assert client.delete(url).status_code == 204 and client.get(url).status_code == 404
        after = client.get(base).json()["counts"]
        assert (after["meetings"], after["artifacts"]) == (0, 1)
        assert any(r["origin"] == "meeting" for r in client.get(f"{base}/rules").json()["rules"])

    def test_an_answer_that_is_not_json_is_asked_for_once_more(self, client, repo):  # noqa: F811
        client.answers.append("Sure, here is what I found.")
        assert read(client, repo)[2]["status"] == "ready"

    def test_a_failure_is_said_and_can_be_tried_again(self, client, repo):  # noqa: F811
        base, url, meeting = read(client, repo, RuntimeError("401 bad key"))
        assert (meeting["status"], meeting["error"]) == ("failed", "401 bad key")
        assert client.post(f"{url}/approve").status_code == 409
        client.answers.append(json.dumps(READING))
        assert client.post(f"{url}/retry").status_code == 202
        until(lambda: client.get(url).json(), lambda m: m["status"] == "ready")
        assert client.post(f"{url}/retry").status_code == 409        # a review is never thrown away

    def test_what_is_refused(self, client, repo):  # noqa: F811
        base, url, meeting = read(client, repo)
        assert client.post(f"{base}/meetings", json={"notes": "  "}).status_code == 422
        assert client.post(f"{base}/meetings", json={"notes": "x" * 50_001}).status_code == 422
        assert client.patch(f"{url}/items/99", json={"status": "accepted"}).status_code == 404
        assert client.patch(f"{url}/items/1", json={"text": " "}).status_code == 422
        assert client.patch(f"{url}/items/1", json={"text": "x" * 501}).status_code == 422
        assert client.patch(f"{url}/items/3", json={"standing": True}).status_code == 422
        for item in meeting["items"]:
            client.patch(f"{url}/items/{item['id']}", json={"status": "rejected"})
        assert client.post(f"{url}/approve").status_code == 409     # nothing left to keep
        other = add(client, repo.parent)["id"]
        assert client.get(url.replace(base, f"/projects/{other}")).status_code == 404

    def test_removing_the_project_removes_its_meetings(self, client, repo):  # noqa: F811
        base, url, _ = read(client, repo)
        assert client.delete(base).status_code == 204
        assert client.app.state.projects.store.list_meetings(base.rsplit("/", 1)[-1]) == []


class TestWhatAgentsAreGiven:
    @pytest.mark.asyncio
    async def test_an_approved_decision_reaches_plan_build_and_review(self, tmp_path):
        async def llm(system, messages, temperature):
            return json.dumps({"title": "退款", "summary": "定了退款规则。", "decisions": [
                {"text": "退款超过 500 元要人工审核", "quote": "退款超过500元要人工审核", "standing": True},
                {"text": "周五发布", "quote": "周五发布", "standing": False}]}, ensure_ascii=False)

        (tmp_path / "shop").mkdir()
        store = ProjectStore(tmp_path / "p.db")
        service = ProjectService(store, llm=llm)
        project = service.ensure(str(tmp_path / "shop"))
        task = SimpleNamespace(project_id=project.id, repo_path=None, repo_subdir="",
                               execution_path=project.root, discussion_id=None)
        # The same rule, switched off before: approving it puts that one in force, not a second.
        old = service.add_rule(project.id, "退款超过 500 元要人工审核")
        service.update_rule(project.id, old.id, status="off")
        meeting = service.meetings.add(project.id, "退款超过 500 元，要人工审核。周五发布。")
        await service.meetings.readings[meeting.id]
        assert "人工审核" not in service.context_for_task(task).block("EXECUTOR")

        for item in ("1", "2"):
            service.meetings.change_item(project.id, meeting.id, item, status="accepted")
        done = service.meetings.approve(project.id, meeting.id)

        assert done.items[0].rule_id == old.id and done.items[1].rule_id is None
        context = service.context_for_task(task)
        for agent in ("PLANNER", "EXECUTOR", "REVIEWER"):
            block = context.block(agent)
            assert "退款超过 500 元要人工审核" in block and "周五发布" not in block
        content = service.artifact(project.id, done.artifact_id).content
        assert "## 决定" in content and "（已成为项目规则）" in content
        store.close()

    @pytest.mark.asyncio
    async def test_a_new_rule_can_be_deleted_for_good(self, tmp_path):
        async def llm(*_):
            return json.dumps({"decisions": [{"text": "Keep it small", "standing": True}]})

        store = ProjectStore(tmp_path / "p.db")
        service = ProjectService(store, llm=llm)
        project = service.ensure(str(tmp_path))
        meeting = service.meetings.add(project.id, "notes")
        await service.meetings.readings[meeting.id]
        service.meetings.change_item(project.id, meeting.id, "1", status="accepted")
        rule = service.meetings.approve(project.id, meeting.id).items[0].rule_id
        assert store.get_rule(rule).origin is RuleOrigin.MEETING and store.get_rule(rule).status is RuleStatus.ACTIVE
        service.delete_rule(project.id, rule)
        assert store.get_rule(rule) is None
        store.close()

    def test_notes_left_unread_by_a_closed_app_are_marked(self, tmp_path):
        store = ProjectStore(tmp_path / "p.db")
        meeting = store.add_meeting("p1", "", "notes")
        ProjectService(store).recover()
        assert store.get_meeting(meeting.id).status.value == "failed" and store.get_meeting(meeting.id).error
        store.close()
