"""What the result page says about a change: the reviewer's words and the program's own counts."""
import pytest

from agent_team.agents.closing import parse_changes, parse_closing
from agent_team.files.change_report import _imports, is_test_file, locate, measure

REVIEW = """\
Checked both files.
Change: this remark of the review says neither why nor where

Change: 添加待办时可以填日期
Why: 你要求能看到哪天到期
Where: todo.py: add
- **Change:** 列表里标出过期的待办
**Why:** 不用自己对日期
Where: todo.py: show; missing.py: x
Affects: 列表多了一列
Try: 加一条昨天到期的待办

Summary: 待办可以加截止日期。
Verdict: APPROVED
"""

OLD = "import json\n\n\ndef add(title):\n    return {'title': title}\n\n\ndef keep():\n    return 1\n\n\ndef show(items):\n    return items\n"
NEW = OLD.replace("def add(title):\n    return {'title': title}", "def add(title, due=None):\n    return {'title': title, 'due': due}") \
    .replace("    return items", "    late = [i for i in items if i]\n    return late")


class TestTheReviewersWords:
    def test_reads_each_change_with_its_reason_and_place(self):
        said = parse_changes(REVIEW)
        assert [c["what"] for c in said["changes"]] == ["添加待办时可以填日期", "列表里标出过期的待办"]
        assert said["changes"][1] == {"what": "列表里标出过期的待办", "why": "不用自己对日期", "where": "todo.py: show; missing.py: x"}
        assert said["affects"] == ["列表多了一列"] and said["try"] == ["加一条昨天到期的待办"]
        assert parse_closing(REVIEW) == {"summary": "待办可以加截止日期。", "verdict": "approved"}

    @pytest.mark.parametrize("nothing", ["none", "None.", "无", "没有。", "n/a"])
    def test_no_effect_is_no_line(self, nothing):
        assert parse_changes(f"Affects: {nothing}")["affects"] == []

    def test_a_review_without_them_and_labels_in_code(self):
        empty = {"changes": [], "affects": [], "try": []}
        assert parse_changes("Fine.\nVerdict: APPROVED") == empty
        assert parse_changes("```yaml\nChange: x\nWhy: y\n```") == empty


class TestTheCounts:
    def project(self, tmp_path, files):
        for name, text in files.items():
            (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
            (tmp_path / name).write_text(text)
        return tmp_path

    def test_a_small_change_in_a_project(self, tmp_path):
        base = self.project(tmp_path, {
            "todo.py": NEW, "cli.py": "import json\nfrom todo import add\n", "web/app.py": "import todo as t\n",
            "other.py": "todo = 'not an import'\n" * 95, "tests/test_todo.py": "from todo import add\n",
            "tests/test_new.py": "def test_x():\n    pass\n",
        })
        facts = measure(base, {base / "todo.py": OLD, base / "tests/test_new.py": None})
        todo = facts["files"][0]
        assert (todo["added"], todo["removed"], todo["is_new"]) == (4, 3, False)
        assert [(p["start"], p["end"], p["names"]) for p in todo["places"]] == [(4, 5, ["add"]), (13, 14, ["show"])]
        assert facts["used_by"] == ["cli.py", "web/app.py"]
        assert facts["tests_added"] == ["tests/test_new.py"] and facts["tests_changed"] == []
        assert facts["size"]["level"] == "small" and 0 < facts["size"]["percent"] < 10

        places = locate("`todo.py`: show(); missing.py: x", facts["files"])
        assert [(p["path"], [q["start"] for q in p["places"]]) for p in places] == [("todo.py", [13])]
        # A name the change does not hold still leads to the file.
        assert len(locate("todo.py: nowhere", facts["files"])[0]["places"]) == 2
        assert locate("../../etc/passwd: root", facts["files"]) == []

    def test_an_edited_test_is_named(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n", "tests/test_a.py": "assert True\n", "tests/test_b.py": "one\ntwo\n"})
        facts = measure(base, {base / "tests/test_a.py": "assert False\n", base / "tests/test_b.py": "one\n"})
        # The second only gained a line: what it tested before, it still tests.
        assert facts["tests_changed"] == ["tests/test_a.py"] and facts["tests_added"] == ["tests/test_b.py"]
        assert facts["size"]["percent"] is None

    def test_tests_do_not_make_a_change_larger(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n" * 99 + "y = 2\n", "tests/test_a.py": "assert True\n" * 900})
        size = measure(base, {base / "a.py": "x = 1\n" * 99, base / "tests/test_a.py": None})["size"]
        assert (size["level"], size["percent"], size["added"]) == ("small", 1.0, 901)

    def test_a_new_project_has_no_share(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n"})
        size = measure(base, {base / "a.py": None})["size"]
        assert size["new_project"] and size["percent"] is None

    def test_a_large_change_is_large_whatever_is_said(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n" * 500, "b.py": "y = 1\n"})
        assert measure(base, {base / "a.py": "x = 2\n"})["size"]["level"] == "large"

    def test_much_of_a_little_project_is_not_small(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n" * 40, "b.py": "y = 1\n" * 40})
        assert measure(base, {base / "a.py": "x = 1\n" * 10})["size"]["level"] == "medium"

    def test_nothing_changed_is_no_report(self, tmp_path):
        base = self.project(tmp_path, {"a.py": "x = 1\n"})
        assert measure(base, {base / "a.py": "x = 1\n"}) == {}

    def test_emptied_and_removed_files_do_not_break_it(self, tmp_path):
        base = self.project(tmp_path, {"a.py": ""})
        assert measure(base, {base / "a.py": "x = 1\n", base / "gone.py": "y"})["files"][0]["removed"] == 1

    @pytest.mark.parametrize("path, line, used", [
        ("src/pkg/todo.py", "from pkg.todo import add", True), ("src/pkg/todo.py", "from . import todo", True),
        ("src/pkg/todo.py", "from .todo import add", True), ("todo.py", "import os, todo", True),
        ("todo.py", "import todo_list", False), ("todo.py", "from my_todo import x", False),
        ("src/pkg/__init__.py", "from pkg import x", True),
        ("src/api.ts", 'import { get } from "../api";', True), ("src/api.ts", "const x = require('./api.js')", True),
        ("src/api.ts", 'import x from "./apiClient";', False), ("src/ui/index.tsx", 'import { B } from "./ui";', True),
        ("static/style.css", '<link rel="stylesheet" href="/static/style.css">', True),
    ])
    def test_who_uses_a_file(self, path, line, used):
        assert bool(_imports(path).search(line)) is used

    def test_test_files(self):
        assert all(map(is_test_file, ("tests/x.py", "test_a.py", "src/a.test.ts", "pkg/a_test.go", "spec/a.rb")))
        assert not any(map(is_test_file, ("latest.py", "src/contest/a.py", "testing.md")))


class TestInARun:
    def team(self, tmp_path):
        sent = []

        class Client:
            async def emit(self, event_type, data):
                sent.append((event_type, data))

        from agent_team.agents.runner import AgentTeam
        team = AgentTeam(Client())
        team.execution_path = str(tmp_path)
        return team, sent

    @pytest.mark.asyncio
    async def test_words_and_counts_are_sent_together(self, tmp_path):
        team, sent = self.team(tmp_path)
        (tmp_path / "todo.py").write_text(NEW)
        team.held_before = {tmp_path / "todo.py": OLD}
        team.phase_outputs["STAGE_REVIEWER"] = REVIEW
        await team._report_changes()
        (kind, report), = sent
        assert kind == "change_report" and report["size"]["files"] == 1
        assert [c["places"][0]["places"][0]["names"] for c in report["changes"]] == [["add"], ["show"]]

    @pytest.mark.asyncio
    async def test_a_second_look_without_the_lines_keeps_the_first(self, tmp_path):
        team, sent = self.team(tmp_path)
        (tmp_path / "todo.py").write_text(NEW)
        team.held_before = {tmp_path / "todo.py": OLD}
        team.first_changes = parse_changes(REVIEW)
        team.phase_outputs["STAGE_REVIEWER"] = "Fixed.\nSummary: ok\nVerdict: APPROVED"
        await team._report_changes()
        assert len(sent[0][1]["changes"]) == 2

    @pytest.mark.asyncio
    async def test_nothing_written_and_a_broken_count_do_not_fail_the_run(self, tmp_path, monkeypatch):
        team, sent = self.team(tmp_path)
        await team._report_changes()
        assert sent == []
        monkeypatch.setattr("agent_team.agents.runner.measure", lambda *_: 1 / 0)
        team.held_before = {tmp_path / "x.py": None}
        await team._report_changes()
        assert [kind for kind, _ in sent] == ["status"]
