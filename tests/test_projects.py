"""Projects: what is read from a folder, what is kept about it, and what agents are told."""
from __future__ import annotations

import asyncio
import json
import subprocess

import pytest

from agent_team.agents.roster import Roster
from agent_team.llm.base import TokenStats, note_usage
from agent_team.projects import analysis, discussions
from agent_team.projects.context import ProjectContext, files_in, glob_matches, stage_of
from agent_team.projects.rules import extract_rules, list_files, overview, read_rule_files
from agent_team.projects.service import ProjectService
from agent_team.projects.store import ProjectStore
from agent_team.projects.types import (
    AnalysisStatus, ArtifactRecord, Message, Project, ProjectConflictError, ProjectInputError,
    ProjectNotFoundError, Rule, RuleOrigin, RuleStatus,
)


def git(root, *args):
    subprocess.run(
        ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        check=True, capture_output=True,
    )


@pytest.fixture
def repo(tmp_path):
    """A small Python + TypeScript repository with one commit."""
    root = tmp_path / "shop"
    (root / "src" / "shop").mkdir(parents=True)
    (root / "tests").mkdir()
    (root / "web" / "src").mkdir(parents=True)
    (root / "pyproject.toml").write_text(
        '[project]\nname = "shop"\nrequires-python = ">=3.12"\n\n'
        '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n'
    )
    (root / "uv.lock").write_text("version = 1\n")
    (root / ".env.example").write_text("API_KEY=\n")
    (root / "README.md").write_text("# shop\n\nCart and checkout.\n")
    (root / "src" / "shop" / "__init__.py").write_text("")
    (root / "src" / "shop" / "cart.py").write_text("def subtotal(items):\n    return 0\n")
    (root / "tests" / "test_cart.py").write_text("def test_it():\n    assert True\n")
    (root / "web" / "package.json").write_text(json.dumps(
        {"name": "web", "scripts": {"test": "vitest run", "typecheck": "tsc --noEmit", "dev": "vite"}}
    ))
    (root / "web" / "package-lock.json").write_text("{}\n")
    (root / "web" / "src" / "App.tsx").write_text("export const App = () => null\n")
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "first")
    return root


@pytest.fixture
def store(tmp_path):
    s = ProjectStore(tmp_path / "projects.db")
    yield s
    s.close()


def texts(rules):
    return [r.text for r in rules]


# ── reading a project's own files ───────────────────────────────────────────


class TestExtraction:
    def test_commands_come_from_the_projects_own_configuration(self, repo):
        rules = extract_rules(repo)
        by_key = {r.key: r for r in rules}

        assert "uv run pytest" in by_key["python-tests:"].text
        assert "tests" in by_key["python-tests:"].text
        assert by_key["python-tests:"].evidence == ["pyproject.toml"]
        assert ">=3.12" in by_key["python-version:"].text
        web = by_key["node-scripts:web"]
        assert "npm --prefix web test" in web.text and "npm --prefix web run typecheck" in web.text
        assert web.paths == ["web/**"] and web.evidence == ["web/package.json"]
        assert "uv.lock" in by_key["lock-files"].text and "web/package-lock.json" in by_key["lock-files"].text
        assert ".env.example" in by_key["env-example"].text
        # Read from files, so they hold from the start, and each says where it was read.
        assert all(r.origin is RuleOrigin.EXTRACTED and r.status is RuleStatus.ACTIVE for r in rules)
        assert all(r.evidence for r in rules)

    def test_a_folder_with_no_configuration_gives_no_rules(self, tmp_path):
        (tmp_path / "notes.txt").write_text("hello\n")
        assert extract_rules(tmp_path) == []

    def test_a_broken_manifest_is_skipped_not_fatal(self, tmp_path):
        (tmp_path / "package.json").write_text("{ not json")
        (tmp_path / "pyproject.toml").write_text("[project\n")
        assert extract_rules(tmp_path) == []

    def test_languages_and_size(self, repo):
        count, languages = overview(list_files(repo))
        assert count == 10
        assert languages[:2] == ["Python", "TypeScript"]

    def test_ignored_files_are_not_part_of_the_project(self, repo):
        (repo / ".gitignore").write_text("build/\n")
        (repo / "build").mkdir()
        (repo / "build" / "package.json").write_text('{"scripts": {"test": "jest"}}')
        assert "node-scripts:build" not in {r.key for r in extract_rules(repo)}


class TestRuleFiles:
    def test_the_repositorys_rule_files_are_read_as_they_are(self, repo):
        (repo / "CLAUDE.md").write_text("# Rules\n\nNever edit generated files.\n")
        (repo / ".claude" / "rules").mkdir(parents=True)
        (repo / ".claude" / "rules" / "web.md").write_text(
            "---\npaths:\n  - web/**\n---\nUse the t() helper for every string.\n"
        )
        rules = {r.text: r for r in read_rule_files(repo)}

        assert set(rules) == {"CLAUDE.md", ".claude/rules/web.md"}
        assert rules["CLAUDE.md"].id == "repo:CLAUDE.md"
        assert "Never edit generated files." in rules["CLAUDE.md"].detail
        scoped = rules[".claude/rules/web.md"]
        assert scoped.paths == ["web/**"]
        assert scoped.detail.strip() == "Use the t() helper for every string."
        assert all(r.origin is RuleOrigin.REPO and r.status is RuleStatus.ACTIVE and not r.editable
                   for r in rules.values())

    def test_no_rule_files_is_no_rules(self, repo):
        assert read_rule_files(repo) == []

    def test_a_very_long_rule_file_is_cut(self, repo):
        (repo / "AGENTS.md").write_text("x" * 50_000)
        (rule,) = read_rule_files(repo)
        assert len(rule.detail) <= 12_100


# ── the store ───────────────────────────────────────────────────────────────


class TestStore:
    def test_projects_rules_and_what_goes_with_them(self, store):
        store.add_project(Project(id="p1", name="shop", root="/x/shop", is_repo=True, created_at="t"))
        assert store.project_at("/x/shop").id == "p1"
        assert store.project_at("/x/other") is None

        rule = store.add_rule(Rule(id="", project_id="p1", origin=RuleOrigin.USER,
                                   status=RuleStatus.ACTIVE, text="Keep it small", paths=["src/**"]))
        store.add_rule(Rule(id="", project_id="p1", origin=RuleOrigin.CARMA, status=RuleStatus.PROPOSED,
                            text="Routes live in api/", key="carma:1"))
        assert store.rule_with_key("p1", "carma:1").text == "Routes live in api/"
        store.update_rule(rule.id, status=RuleStatus.OFF, text="Keep it very small")
        got = store.get_rule(rule.id)
        assert (got.status, got.text, got.paths) == (RuleStatus.OFF, "Keep it very small", ["src/**"])
        store.count_rules_used([rule.id, "repo:CLAUDE.md"])
        assert store.get_rule(rule.id).used_by == 1

        store.add_artifact(ArtifactRecord(id="", project_id="p1", task_id="t1", created_at="",
                                          kind="plan", title="A plan", content="# Plan\n"))
        d = store.add_discussion("p1", "Search")
        store.add_message(d.id, "user", "How should search work?")
        assert store.counts("p1") == {
            "rules_active": 0, "rules_proposed": 1, "rules_extracted": 0, "artifacts": 1, "discussions": 1,
            "meetings": 0, "meetings_ready": 0,
        }

        store.delete_project("p1")
        assert store.get_project("p1") is None and store.get_rule(rule.id) is None
        assert store.list_artifacts("p1") == [] and store.get_discussion(d.id) is None

    def test_one_rule_per_key_in_a_project(self, store):
        store.add_project(Project(id="p1", name="a", root="/a", is_repo=False, created_at="t"))
        make = lambda: Rule(id="", project_id="p1", origin=RuleOrigin.EXTRACTED,   # noqa: E731
                            status=RuleStatus.ACTIVE, text="x", key="lock-files")
        store.add_rule(make())
        with pytest.raises(Exception):
            store.add_rule(make())

    def test_it_opens_again_with_what_was_kept(self, tmp_path):
        first = ProjectStore(tmp_path / "p.db")
        first.add_project(Project(id="p1", name="a", root="/a", is_repo=False, created_at="t",
                                  languages=["Go"], files=3))
        first.set_analysis("p1", status=AnalysisStatus.RUNNING, step=2, total=9, message="Writing")
        d = first.add_discussion("p1", "Talk")
        first.update_discussion(d.id, pending=True)
        first.close()

        again = ProjectStore(tmp_path / "p.db")
        project = again.get_project("p1")
        assert (project.languages, project.files, project.analysis.step) == (["Go"], 3, 2)
        # What a stopped process left half done is marked as such.
        assert again.interrupt_analyses() == 1 and again.end_pending_discussions() == 1
        assert again.get_project("p1").analysis.status is AnalysisStatus.INTERRUPTED
        assert again.get_discussion(d.id).pending is False
        assert again.get_discussion(d.id).error
        again.close()


# ── what agents are told ────────────────────────────────────────────────────


def rule(text, *, origin=RuleOrigin.EXTRACTED, paths=(), stages=(), detail="", rule_id=None):
    return Rule(id=rule_id or f"r-{text[:12]}", project_id="p", origin=origin, status=RuleStatus.ACTIVE,
                text=text, detail=detail, paths=list(paths), stages=list(stages))


class TestContext:
    def test_globs(self):
        assert glob_matches("web/**", "web/src/App.tsx")
        assert glob_matches("**/*.py", "src/shop/cart.py") and glob_matches("**/*.py", "setup.py")
        # No folder in the pattern: such a file anywhere, as in .gitignore.
        assert glob_matches("*.md", "README.md") and glob_matches("*.md", "docs/a.md")
        assert not glob_matches("docs/*.md", "docs/deep/a.md")
        assert glob_matches("src/*/cart.py", "src/shop/cart.py")
        assert not glob_matches("web/**", "website/a.ts")

    def test_files_named_in_text(self):
        assert files_in("Change `src/shop/cart.py` and web/src/App.tsx, then README.md.") == {
            "src/shop/cart.py", "web/src/App.tsx", "README.md",
        }

    def test_stages(self):
        assert [stage_of(a) for a in ("ORCH_LUMUSI", "THINK_SOREN", "PLAN_ATLAS", "EXEC_KAI", "REV_QUINN",
                                      "PLANNER", "EXECUTOR")] == [
            "orchestrator", "thinker", "planner", "executor", "reviewer", "planner", "executor"]

    def test_each_stage_gets_the_rules_and_only_planning_gets_the_brief(self):
        context = ProjectContext("p", "/x", rules=[rule("Run tests with `uv run pytest`")],
                                 brief="A shop API in src/shop.")

        planner = context.block("PLAN_ATLAS")
        assert "ABOUT THIS PROJECT" in planner and "A shop API" in planner
        assert "uv run pytest" in planner
        executor = context.block("EXEC_KAI")
        assert "uv run pytest" in executor and "ABOUT THIS PROJECT" not in executor
        reviewer = context.block("REV_QUINN")
        assert "uv run pytest" in reviewer and "ABOUT THIS PROJECT" not in reviewer
        orchestrator = context.block("ORCH_LUMUSI")
        assert "ABOUT THIS PROJECT" in orchestrator and "uv run pytest" not in orchestrator
        assert context.block("THINK_SOREN") == ""

        assert context.report() == {
            "rules": [{"id": "r-Run tests wi", "text": "Run tests with `uv run pytest`",
                       "origin": "extracted", "stages": ["planner", "executor", "reviewer"]}],
            "available": 1, "brief": True,
        }

    def test_a_rule_for_some_files_is_given_when_the_work_touches_them(self):
        web = rule("Use t() for strings", paths=["web/**"])
        py = rule("Type every function", paths=["src/**"])
        context = ProjectContext("p", "/x", rules=[web, py])

        block = context.block("EXEC_KAI", ["Add a button to web/src/App.tsx"])
        assert "Use t() for strings" in block and "Type every function" not in block
        # Nothing says which files yet: better told than not.
        both = context.block("PLAN_ATLAS", ["Make it faster"])
        assert "Use t() for strings" in both and "Type every function" in both

    def test_a_run_inside_a_subfolder_names_files_from_there(self):
        context = ProjectContext("p", "/x", rules=[rule("Use t()", paths=["web/**"])], subdir="web")
        assert "Use t()" in context.block("EXEC_KAI", ["Change src/App.tsx"])

    def test_a_rule_for_one_stage_stays_there(self):
        context = ProjectContext("p", "/x", rules=[rule("Check the migration", stages=["reviewer"])])
        assert context.block("EXEC_KAI") == ""
        assert "Check the migration" in context.block("REV_LENA")

    def test_rules_stay_inside_their_allowance(self):
        many = [rule(f"Rule number {i} " + "x" * 150, rule_id=f"r{i}") for i in range(200)]
        files = [rule("CLAUDE.md", origin=RuleOrigin.REPO, detail="y" * 30_000, rule_id="repo:CLAUDE.md")]
        for local, limit in ((False, 1200), (True, 400)):
            context = ProjectContext("p", "/x", rules=many + files, brief="b" * 9000, local_model=local)
            block = context.block("EXEC_KAI")
            assert len(block) <= limit * 4 + 200
            assert context.reserved_tokens() <= limit + 600
            if local:
                assert "ABOUT THIS PROJECT" not in context.block("PLAN_ATLAS")
        assert ProjectContext("p", "/x").reserved_tokens() == 0

    def test_one_rule_too_long_to_fit_does_not_silence_the_ones_after_it(self):
        rules = [rule("L" * 6000, origin=RuleOrigin.USER, rule_id="long"),
                 rule("Keep handlers thin", origin=RuleOrigin.USER, rule_id="short")]
        context = ProjectContext("p", "/x", rules=rules)
        block = context.block("EXEC_KAI")
        assert "Keep handlers thin" in block and "LLLL" not in block
        assert context.stored_rule_ids_used() == ["short"]

    def test_a_rule_file_is_quoted_and_short_rules_come_first(self):
        context = ProjectContext("p", "/x", rules=[
            rule("CLAUDE.md", origin=RuleOrigin.REPO, detail="Never edit generated files.",
                 rule_id="repo:CLAUDE.md"),
            rule("Run `make test`"),
        ])
        block = context.block("EXEC_KAI")
        assert block.index("Run `make test`") < block.index("From CLAUDE.md:")
        assert "Never edit generated files." in block
        assert context.stored_rule_ids_used() == ["r-Run `make te"]


# ── documents written by a model ────────────────────────────────────────────


class TestAnalysisChecks:
    def test_only_a_real_flowchart_is_kept(self):
        good = "flowchart LR\n  ui[Desktop UI] --> api[API]\n  api --> db[(Store)]"
        assert analysis.clean_mermaid(f"```mermaid\n{good}\n```") == good
        assert analysis.clean_mermaid("Here is the diagram you asked for.") is None
        assert analysis.clean_mermaid("flowchart LR\n  a[One\n  b --> c") is None      # unbalanced
        assert analysis.clean_mermaid("flowchart LR\n  a[One]\n  b[Two]") is None       # no arrows

    def test_a_diagram_is_made_drawable_or_refused(self):
        start = "flowchart TD\n"
        # A plain label with brackets inside is quoted; shapes are left alone.
        assert analysis.clean_mermaid(start + "a[run (fast)] --> b[B]\nb --> c[(db)]\nc --> d[[sub]]") == (
            start + 'a["run (fast)"] --> b[B]\nb --> c[(db)]\nc --> d[[sub]]')
        # A label that never closes cannot be drawn.
        assert analysis.clean_mermaid(start + 'a["A] --> b[B]\nb --> c') is None
        # A link or a script on a node is left out.
        cleaned = analysis.clean_mermaid(start + 'a --> b\nclick a "javascript:alert(1)"\nb --> c\nc --> d')
        assert "click" not in cleaned and cleaned.count("-->") == 3

    def test_a_document_naming_a_file_that_is_not_there_is_caught(self):
        files = {"src/shop/cart.py", "README.md", "web/src/App.tsx"}
        text = "See `src/shop/cart.py`, `cart.py`, `web/src/` and `src/shop/orders.py`."
        assert analysis.missing_files(text, files) == ["src/shop/orders.py"]

    def test_a_suggested_rule_must_point_at_files_that_exist(self):
        files = ["src/shop/cart.py", "web/src/App.tsx"]
        ok = analysis.check_rule({
            "text": "Keep money in integer cents.", "detail": "Floats drift.",
            "paths": ["src/**", "nowhere/**"], "stages": ["executor", "tester"],
            "evidence": ["src/shop/cart.py", "made/up.py"],
        }, files)
        assert (ok.paths, ok.stages, ok.evidence) == (["src/**"], ["executor"], ["src/shop/cart.py"])
        assert "1 evidence file" in ok.check and "1 file" in ok.check

        assert analysis.check_rule({"text": "Keep money in integer cents.", "evidence": ["made/up.py"]}, files) is None
        assert analysis.check_rule({"text": "Keep money in integer cents.", "paths": ["nowhere/**"],
                                    "evidence": ["src/shop/cart.py"]}, files) is None
        assert analysis.check_rule({"text": "Short", "evidence": ["src/shop/cart.py"]}, files) is None

    def test_rules_are_read_out_of_whatever_surrounds_them(self):
        raw = 'Sure:\n```json\n[{"text": "a"}, "junk", {"text": "b"}]\n```'
        assert analysis.parse_rules(raw) == [{"text": "a"}, {"text": "b"}]
        # No list at all is not the same as an empty one: the caller says so to the user.
        assert analysis.parse_rules("no rules here") is None and analysis.parse_rules("[not json]") is None
        assert analysis.parse_rules("[]") == []


def scripted_model(answers: dict[str, str], calls: list | None = None):
    """A model that answers by what it was asked to write."""
    async def model(system: str, user: str) -> str:
        if calls is not None:
            calls.append((system, user))
        for marker, answer in answers.items():
            if marker in system or marker in user.rsplit("---", 1)[-1]:
                if isinstance(answer, Exception):
                    raise answer
                return answer
        return "Text about `README.md`."
    return model


DIAGRAM = "flowchart LR\n  ui[UI] --> api[API]\n  api --> store[Store]"
SUGGESTED = json.dumps([
    {"text": "Keep cart maths in src/shop/cart.py.", "detail": "One place.", "paths": ["src/**"],
     "stages": [], "evidence": ["src/shop/cart.py"]},
    {"text": "A rule with nothing behind it at all.", "evidence": ["nope.py"]},
])


class TestAnalysis:
    @pytest.mark.asyncio
    async def test_it_writes_documents_diagrams_and_checked_rules(self, repo):
        steps, calls = [], []
        model = scripted_model({
            "a brief of this project": "A shop: cart maths in `src/shop/cart.py`.",
            "The main modules": "- `src/shop/cart.py`: totals.\n- `src/shop/orders.py`: orders.",
            "Mermaid": DIAGRAM,
            "JSON array": SUGGESTED,
        }, calls)

        result = await analysis.analyse(repo, model, language="zh",
                                        progress=lambda s, t, m: steps.append((s, t, m)))

        assert result.brief.startswith("A shop")
        assert [s["key"] for s in result.sections] == [
            "brief", "overview", "setup", "development", "modules", "dataflow"]
        assert {s["group"] for s in result.sections} == {"onboarding", "architecture", "context"}
        assert [d["key"] for d in result.diagrams] == ["architecture", "components"]
        assert result.diagrams[0]["mermaid"] == DIAGRAM
        assert texts(result.rules) == ["Keep cart maths in src/shop/cart.py."]
        assert result.warnings == ["「模块」提到了 src/shop/orders.py，但仓库里没有这个文件。"]
        assert [s["title"] for s in result.sections][:2] == ["项目简介", "概览"]
        assert steps[1][2] == "正在写：项目简介" and steps[-1][2] == "正在整理建议规则"
        assert "src/shop/cart.py" in result.sources
        # Progress runs to the end, one step at a time.
        assert [s for s, _, _ in steps] == list(range(1, analysis.TOTAL_STEPS + 1))
        assert all(total == analysis.TOTAL_STEPS for _, total, _ in steps)
        # The model saw the real files, and was asked for the user's language.
        assert "def subtotal" in calls[0][1] and "Simplified Chinese" in calls[0][0]

    @pytest.mark.asyncio
    async def test_one_piece_failing_keeps_the_rest(self, repo):
        model = scripted_model({
            "Data flow": RuntimeError("rate limited"),
            "numbered steps": RuntimeError("rate limited"),
            "Mermaid": "I cannot draw.",
            "JSON array": "nothing clear",
        })
        result = await analysis.analyse(repo, model)

        assert "dataflow" not in [s["key"] for s in result.sections] and len(result.sections) == 5
        assert result.diagrams == [] and result.rules == []
        assert "Data flow could not be written: rate limited" in result.warnings
        assert sum("could not be drawn" in w for w in result.warnings) == 2

    @pytest.mark.asyncio
    async def test_no_brief_is_a_failure(self, repo):
        with pytest.raises(analysis.AnalysisError):
            await analysis.analyse(repo, scripted_model({"a brief of this project": ""}))

    @pytest.mark.asyncio
    async def test_it_reads_the_commit_not_what_is_being_edited(self, repo):
        (repo / "src" / "shop" / "cart.py").write_text("UNCOMMITTED = True\n")
        (repo / "scratch.py").write_text("x = 1\n")
        head = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"],
                              capture_output=True, text=True).stdout.strip()
        calls = []
        result = await analysis.analyse_commit(
            repo, head, scripted_model({"Mermaid": DIAGRAM, "JSON array": "[]"}, calls))

        seen = "\n".join(user for _, user in calls)
        assert "def subtotal" in seen and "UNCOMMITTED" not in seen and "scratch.py" not in seen
        assert result.sections
        # The user's folder is as they left it.
        assert (repo / "scratch.py").exists()
        assert (repo / "src" / "shop" / "cart.py").read_text() == "UNCOMMITTED = True\n"

    @pytest.mark.asyncio
    async def test_a_clean_folder_is_read_where_it_is(self, repo, monkeypatch):
        head = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"],
                              capture_output=True, text=True).stdout.strip()
        monkeypatch.setattr(analysis, "export_commit", lambda *a: pytest.fail("copied a clean folder"))
        result = await analysis.analyse_commit(repo, head, scripted_model({"Mermaid": DIAGRAM, "JSON array": "[]"}))
        assert result.sections

    def test_a_link_out_of_the_repository_is_not_followed(self, repo, tmp_path):
        (tmp_path / "secret.txt").write_text("outside\n")
        (repo / "escape").symlink_to("../secret.txt")
        (repo / "inside").symlink_to("README.md")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "links")
        head = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"],
                              capture_output=True, text=True).stdout.strip()

        analysis.export_commit(repo, head, tmp_path / "out")

        assert (tmp_path / "out" / "README.md").read_text() == "# shop\n\nCart and checkout.\n"
        assert not (tmp_path / "out" / "escape").exists()
        assert not (tmp_path / "out.tar").exists()

    @pytest.mark.asyncio
    async def test_a_rule_the_project_already_has_is_not_suggested_again(self, repo):
        model = scripted_model({"Mermaid": DIAGRAM, "JSON array": SUGGESTED})
        result = await analysis.analyse(repo, model, known_rules=["keep cart maths in src/shop/cart.py."])
        assert result.rules == []

    @pytest.mark.asyncio
    async def test_the_repositorys_rule_files_are_shown_when_rules_are_asked_for(self, repo):
        asked = []
        answer = scripted_model({"Mermaid": DIAGRAM, "JSON array": SUGGESTED})

        async def model(system, user):
            asked.append(system + user)
            return await answer(system, user)

        await analysis.analyse(repo, model, rule_files=[("CLAUDE.md", "Dates are ISO. " + "x" * 20_000)])
        [prompt] = [text for text in asked if "Rules the project already has" in text]
        assert "### CLAUDE.md\nDates are ISO." in prompt
        assert "x" * analysis.MAX_RULE_FILES_CHARS not in prompt        # long files are cut


# ── discussions: what a reply carries ───────────────────────────────────────


REPLY = """Search over titles is enough to start.

<plan>
title: Search the task list
steps:
- Add a search box to `Sidebar.tsx`
- Filter tasks by title as the user types
files:
- desktop/src/components/Sidebar.tsx
- desktop/src/i18n.ts
conventions:
- Every new string goes through t()
</plan>"""


class TestReplies:
    def test_the_plan_is_taken_out_of_what_the_user_reads(self):
        reply = discussions.parse_reply(REPLY)
        assert reply.content == "Search over titles is enough to start."
        assert reply.plan["title"] == "Search the task list"
        assert reply.plan["steps"] == ["Add a search box to `Sidebar.tsx`", "Filter tasks by title as the user types"]
        assert reply.plan["files"] == ["desktop/src/components/Sidebar.tsx", "desktop/src/i18n.ts"]
        assert reply.conventions == ["Every new string goes through t()"]
        assert reply.plan["markdown"].startswith("# Search the task list\n\n## Steps\n1. Add a search box")
        assert "## Files\n- `desktop/src/components/Sidebar.tsx`\n- `desktop/src/i18n.ts`" in reply.plan["markdown"]
        assert discussions.plan_markdown("给任务列表加搜索", ["加搜索框"], ["a.ts"]) == (
            "# 给任务列表加搜索\n\n## 步骤\n1. 加搜索框\n\n## 要改的文件\n- `a.ts`\n")

    def test_a_message_without_a_plan(self):
        reply = discussions.parse_reply("Which list do you mean?")
        assert (reply.content, reply.plan, reply.conventions) == ("Which list do you mean?", None, [])

    def test_a_block_with_no_steps_is_not_a_plan(self):
        reply = discussions.parse_reply("Thinking.\n<plan>\ntitle: Something\nsteps:\n</plan>")
        assert reply.plan is None and reply.content == "Thinking."
        # Nothing but such a block: its title is said, never the markup.
        alone = discussions.parse_reply("<plan>\ntitle: Something\nsteps:\n</plan>")
        assert alone.plan is None and alone.content == "Something"

    def test_the_last_of_two_blocks_is_the_plan_and_neither_is_shown(self):
        reply = discussions.parse_reply(
            "First.\n<plan>\ntitle: Old\nsteps:\n- a\n</plan>\nThen.\n<plan>\ntitle: New\nsteps:\n- b\n</plan>")
        assert reply.plan["title"] == "New" and reply.plan["steps"] == ["b"]
        assert "<plan>" not in reply.content and "Old" not in reply.content
        assert reply.content.split() == ["First.", "Then."]

    def test_a_plan_inside_a_code_fence_leaves_no_empty_fence(self):
        reply = discussions.parse_reply("Here it is.\n```xml\n<plan>\ntitle: T\nsteps:\n- a\n</plan>\n```")
        assert reply.plan["title"] == "T" and reply.content == "Here it is."

    def test_a_convention_said_twice_is_kept_once(self):
        reply = discussions.parse_reply(
            "<plan>\ntitle: T\nsteps:\n- a\nconventions:\n- Always X\n- Always  X\n- always x\n- Never Y\n</plan>")
        assert reply.conventions == ["Always X", "Never Y"]

    def test_two_turns_by_the_user_in_a_row_are_sent_as_one(self):
        messages = [
            Message(id="1", role="user", content="First", created_at="t"),
            Message(id="2", role="user", content="Second", created_at="t"),
            Message(id="3", role="assistant", content="Reply", created_at="t", agent="Atlas"),
            Message(id="4", role="user", content="Third", created_at="t"),
        ]
        assert discussions.history(messages) == [
            {"role": "user", "content": "First\n\nSecond"},
            {"role": "assistant", "content": "Reply"},
            {"role": "user", "content": "Third"},
        ]

    def test_a_block_cut_off_mid_way_still_counts(self):
        reply = discussions.parse_reply("OK.\n<plan>\ntitle: T\nsteps:\n1. First\n2) Second\nconventions:\n- none")
        assert reply.plan["steps"] == ["First", "Second"] and reply.conventions == []

    def test_the_conversation_given_to_the_model_opens_with_the_user(self):
        messages = [
            Message("1", "assistant", "stray", "t"),
            Message("2", "user", "hello", "t"),
            Message("3", "assistant", "the team says", "t", agent="Team", kind="team"),
            Message("4", "user", "x" * 9000, "t"),
        ]
        history = discussions.history(messages)
        assert [m["role"] for m in history] == ["user", "assistant", "user"]
        assert history[1]["content"].startswith("[Team]\n")
        assert len(history[2]["content"]) < 6100
        assert discussions.title_from("\n  Search for tasks  \nmore") == "Search for tasks"


# ── the service ─────────────────────────────────────────────────────────────


class Tasks:
    """As much of the task manager as the service uses."""

    class _Store:
        def __init__(self):
            self.active, self.orphans, self.updated = [], [], {}

        def list_active_tasks(self):
            return self.active

        def list_tasks(self):
            return []

        def tasks_without_project(self):
            return self.orphans

        def get_task(self, task_id):
            return None

        def update_task(self, task_id, **fields):
            self.updated[task_id] = fields

    async def settle_project(self, project_id, discard=False):
        return []

    def forget_project(self, project_id):
        return []

    def __init__(self):
        self.store = self._Store()
        self.created = []

    def create(self, prompt, **options):
        from types import SimpleNamespace
        task = SimpleNamespace(id=f"task{len(self.created) + 1}", prompt=prompt, **options)
        self.created.append(task)
        return task


@pytest.fixture
def service(store):
    answers: list[str] = []
    calls: list[dict] = []

    async def llm(system, messages, temperature):
        calls.append({"system": system, "messages": messages})
        answer = answers.pop(0) if answers else "A brief about `README.md`."
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def team_round(request, folder, on_status):
        on_status("Soren")
        calls.append({"team": request, "folder": folder})
        return "The team recommends the simple search."

    svc = ProjectService(store, Tasks(), llm=llm, team_round=team_round)
    svc.answers, svc.calls = answers, calls
    return svc


async def settle(service):
    """Wait for whatever the service started in the background."""
    for _ in range(200):
        running = [*service._jobs.values(), *service._replies.values()]
        if not running:
            return
        await asyncio.wait(running)


class TestProjects:
    def test_a_folder_anywhere_in_a_repository_is_one_project(self, service, repo):
        a = service.ensure(str(repo / "web"))
        b = service.ensure(str(repo))
        assert a.id == b.id and a.root == str(repo.resolve()) and a.name == "shop" and a.is_repo
        assert service.ensure(None) is None
        # Its basic rules were read on the way in.
        keys = {r.key for r in service.rules(a.id)}
        assert {"python-tests:", "node-scripts:web", "lock-files"} <= keys
        described = service.describe(service.get(a.id))
        assert described["files"] == 10 and described["languages"][0] == "Python"
        assert described["counts"]["rules_active"] == len(keys) and described["stale"] is False
        assert len(described["head"]) == 8

    def test_a_plain_folder_is_a_project_too(self, service, tmp_path):
        (tmp_path / "notes").mkdir()
        project = service.ensure(str(tmp_path / "notes"))
        assert not project.is_repo and service.describe(project)["head"] is None

    def test_reading_again_keeps_what_the_user_switched_off(self, service, repo):
        project = service.ensure(str(repo))
        lock = next(r for r in service.rules(project.id) if r.key == "lock-files")
        service.update_rule(project.id, lock.id, status="off")
        (repo / "web" / "package.json").unlink()

        service.read_configuration(project)

        rules = {r.key: r for r in service.rules(project.id)}
        assert rules["lock-files"].status is RuleStatus.OFF and rules["lock-files"].id == lock.id
        assert "node-scripts:web" not in rules          # its source is gone

    @pytest.mark.asyncio
    async def test_adding_a_folder_twice_is_the_same_project(self, service, repo):
        first, created = await service.add_local(str(repo))
        again, created_again = await service.add_local(str(repo / "web"))
        assert created and not created_again and first.id == again.id

        for bad in ("", "   ", str(repo / "missing"), str(repo / "README.md")):
            with pytest.raises(ProjectInputError):
                await service.add_local(bad)

    @pytest.mark.asyncio
    async def test_cloning_a_repository(self, service, repo, tmp_path):
        project, created = await service.add_git(str(repo), str(tmp_path / "clone"))
        assert created and project.source == "git" and project.git_url == str(repo)
        assert (tmp_path / "clone" / "pyproject.toml").exists()
        assert {r.key for r in service.rules(project.id)} >= {"python-tests:"}

    @pytest.mark.asyncio
    async def test_a_new_project_is_an_empty_folder_made_for_it(self, service, repo, tmp_path):
        project, created = await service.add_new(str(tmp_path / "fridge"))
        assert created and project.name == "fridge" and not project.is_repo
        assert list((tmp_path / "fridge").iterdir()) == []
        # An empty folder that is already there will do.
        (tmp_path / "empty").mkdir()
        assert (await service.add_new(str(tmp_path / "empty")))[1]

        (tmp_path / "full").mkdir()
        (tmp_path / "full" / "a.txt").write_text("x")
        refused = {
            "": "full path", "fridge2": "full path",
            str(tmp_path / "full"): "not empty",
            str(tmp_path / "no" / "such"): "Folder not found",
            str(repo / "inside"): "inside the Git repository",      # it would be that project, not a new one
        }
        for path, reason in refused.items():
            with pytest.raises(ProjectInputError, match=reason):
                await service.add_new(path)
        assert not (repo / "inside").exists() and not (tmp_path / "no").exists()
        assert len(service.list()) == 2

    @pytest.mark.asyncio
    async def test_a_clone_that_cannot_work_leaves_nothing_behind(self, service, repo, tmp_path):
        (tmp_path / "full").mkdir()
        (tmp_path / "full" / "a.txt").write_text("x")
        cases = [
            ("--upload-pack=touch /tmp/x", str(tmp_path / "a")),      # an option, not an address
            ("not an address", str(tmp_path / "b")),
            (str(repo), ""),
            (str(repo), str(tmp_path / "full")),
            (str(repo), str(tmp_path / "no" / "such" / "parent")),
        ]
        for url, dest in cases:
            with pytest.raises(ProjectInputError):
                await service.add_git(url, dest)
        with pytest.raises(ProjectInputError, match="git clone failed"):
            await service.add_git("file:///nowhere/at/all.git", str(tmp_path / "c"))
        assert not (tmp_path / "c").exists() and (tmp_path / "full" / "a.txt").exists()
        assert service.list() == []

    @pytest.mark.asyncio
    async def test_deleting_a_project_with_a_running_task_is_refused(self, service, repo):
        from types import SimpleNamespace
        project = service.ensure(str(repo))
        service.tasks.store.active = [SimpleNamespace(project_id=project.id)]
        with pytest.raises(ProjectConflictError):
            await service.delete(project.id)
        service.tasks.store.active = []
        await service.delete(project.id)
        with pytest.raises(ProjectNotFoundError):
            service.get(project.id)
        assert repo.exists()                        # the files are the user's

    def test_tasks_from_before_projects_are_given_one(self, service, repo, tmp_path):
        from types import SimpleNamespace
        service.tasks.store.orphans = [
            SimpleNamespace(id="old1", repo_path=str(repo), execution_path=str(tmp_path / "wt")),
            SimpleNamespace(id="old2", repo_path=None, execution_path=str(repo / "web")),
        ]
        service.recover()
        project = service.store.project_at(str(repo.resolve()))
        assert service.tasks.store.updated == {
            "old1": {"project_id": project.id}, "old2": {"project_id": project.id},
        }


class TestRules:
    def test_the_users_own_rules(self, service, repo):
        project = service.ensure(str(repo))
        mine = service.add_rule(project.id, "  Keep   handlers thin ", ["src/**", " "])
        assert (mine.text, mine.paths, mine.origin, mine.status) == (
            "Keep handlers thin", ["src/**"], RuleOrigin.USER, RuleStatus.ACTIVE)
        changed = service.update_rule(project.id, mine.id, text="Keep handlers very thin", status="off")
        assert (changed.text, changed.status) == ("Keep handlers very thin", RuleStatus.OFF)
        service.delete_rule(project.id, mine.id)
        assert mine.id not in {r.id for r in service.rules(project.id)}

        with pytest.raises(ProjectInputError):
            service.add_rule(project.id, "   ")
        with pytest.raises(ProjectInputError):
            service.update_rule(project.id, service.rules(project.id)[0].id, status="sideways")

    def test_what_cannot_be_changed_here(self, service, repo):
        (repo / "CLAUDE.md").write_text("Be careful.\n")
        project = service.ensure(str(repo))
        rules = service.rules(project.id)
        assert rules[0].id == "repo:CLAUDE.md"                    # rule files come first
        with pytest.raises(ProjectInputError):
            service.update_rule(project.id, "repo:CLAUDE.md", status="off")
        extracted = next(r for r in rules if r.origin is RuleOrigin.EXTRACTED)
        with pytest.raises(ProjectInputError):
            service.delete_rule(project.id, extracted.id)
        other = service.ensure(str(repo.parent))
        with pytest.raises(ProjectNotFoundError):
            service.update_rule(other.id, extracted.id, status="off")   # another project's rule

    def test_exporting_writes_one_rule_file_into_the_project(self, service, repo):
        project = service.ensure(str(repo))
        service.add_rule(project.id, "Keep handlers thin", ["src/**"], "They are hard to test.")
        off = service.add_rule(project.id, "Not this one")
        service.update_rule(project.id, off.id, status="off")

        path, count = service.export_rules(project.id)

        written = (repo / ".claude" / "rules" / "agent-team.md").read_text()
        assert path == str(repo.resolve() / ".claude" / "rules" / "agent-team.md")
        assert "- Keep handlers thin _(applies to `src/**`)_\n  They are hard to test." in written
        assert "Not this one" not in written and count == written.count("\n- ") + 0
        # It is listed as one of the project's rule files, but it is a copy:
        # it is not counted again, and a task is given each rule once.
        exported = service.rules(project.id)[0]
        assert exported.id == "repo:.claude/rules/agent-team.md" and "Exported" in exported.check
        assert service.describe(service.get(project.id))["counts"]["rules_active"] == count
        from types import SimpleNamespace
        context = service.context_for_task(SimpleNamespace(
            project_id=project.id, repo_path=str(repo), repo_subdir="", execution_path="/tmp/wt", discussion_id=None))
        assert "repo:.claude/rules/agent-team.md" not in [r.id for r in context.rules]
        assert context.block("EXEC_KAI").count("Keep handlers thin") == 1

    def test_nothing_to_export(self, service, tmp_path):
        project = service.ensure(str(tmp_path))
        with pytest.raises(ProjectConflictError):
            service.export_rules(project.id)


class TestAnalysisJob:
    @pytest.mark.asyncio
    async def test_documents_are_written_and_rules_arrive_as_suggestions(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["A shop API.", "Overview", "Setup", "Dev", "Modules", "Flow",
                            DIAGRAM, DIAGRAM, SUGGESTED]

        started = service.start_analysis(project.id, "en")
        assert started.analysis.status is AnalysisStatus.QUEUED
        with pytest.raises(ProjectConflictError):
            service.start_analysis(project.id)
        await settle(service)

        project = service.get(project.id)
        assert project.analysis.status is AnalysisStatus.DONE and project.docs_version == 1
        assert project.analysis.step == project.analysis.total == analysis.TOTAL_STEPS
        docs = service.docs(project.id)
        assert docs["version"] == 1 and len(docs["sections"]) == 6 and len(docs["diagrams"]) == 2
        assert docs["analysis"]["status"] == "done" and len(docs["analysis"]["commit"]) == 8
        suggested = [r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA]
        assert texts(suggested) == ["Keep cart maths in src/shop/cart.py."]
        assert suggested[0].status is RuleStatus.PROPOSED and suggested[0].evidence == ["src/shop/cart.py"]
        assert service.describe(project)["counts"]["rules_proposed"] == 1

        # A suggestion does nothing until it is accepted.
        service.accept_all(project.id)
        assert next(r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA).status is RuleStatus.ACTIVE

    @pytest.mark.asyncio
    async def test_analysing_again_keeps_decisions_and_drops_stale_suggestions(self, service, repo):
        project = service.ensure(str(repo))
        two = json.dumps([
            {"text": "Keep cart maths in src/shop/cart.py.", "evidence": ["src/shop/cart.py"]},
            {"text": "Tests mirror the package layout.", "evidence": ["tests/test_cart.py"]},
        ])
        service.answers += ["Brief", "a", "b", "c", "d", "e", DIAGRAM, DIAGRAM, two]
        service.start_analysis(project.id)
        await settle(service)
        kept, dropped = [r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA]
        service.update_rule(project.id, kept.id, status="ignored")

        only_first = json.dumps([{"text": "Keep cart maths in src/shop/cart.py.", "evidence": ["src/shop/cart.py"]}])
        service.answers += ["Brief", "a", "b", "c", "d", "e", DIAGRAM, DIAGRAM, only_first]
        service.start_analysis(project.id)
        await settle(service)

        suggested = [r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA]
        assert [(r.id, r.status) for r in suggested] == [(kept.id, RuleStatus.IGNORED)]
        assert service.get(project.id).docs_version == 2

    @pytest.mark.asyncio
    async def test_a_failure_is_reported_and_can_be_retried(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += [RuntimeError("no API key configured")]
        service.start_analysis(project.id)
        await settle(service)

        failed = service.get(project.id).analysis
        assert failed.status is AnalysisStatus.FAILED and failed.error == "no API key configured"
        assert service.docs(project.id)["sections"] == []

        service.answers += ["Brief", "a", "b", "c", "d", "e", DIAGRAM, DIAGRAM, "[]"]
        service.start_analysis(project.id)
        await settle(service)
        assert service.get(project.id).analysis.status is AnalysisStatus.DONE
        assert service.get(project.id).analysis.error is None

    @pytest.mark.asyncio
    async def test_documents_go_stale_when_the_repository_moves_on(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["Brief", "a", "b", "c", "d", "e", DIAGRAM, DIAGRAM, "[]"]
        service.start_analysis(project.id)
        await settle(service)
        assert service.describe(service.get(project.id))["stale"] is False

        (repo / "new.py").write_text("x = 1\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-q", "-m", "second")
        assert service.describe(service.get(project.id))["stale"] is True

    @pytest.mark.asyncio
    async def test_adding_with_analysis_starts_it(self, service, repo):
        service.answers += ["Brief", "a", "b", "c", "d", "e", DIAGRAM, DIAGRAM, "[]"]
        project, _ = await service.add_local(str(repo), analyze=True)
        assert project.analysis.status in (AnalysisStatus.QUEUED, AnalysisStatus.RUNNING)
        await settle(service)
        assert service.get(project.id).analysis.status is AnalysisStatus.DONE


class TestDiscussions:
    @pytest.mark.asyncio
    async def test_a_reply_is_grounded_in_the_project_and_carries_the_plan(self, service, repo):
        project = service.ensure(str(repo))
        service.add_rule(project.id, "Keep handlers thin")
        service.answers += ["Totals live in cart.py; start there.\n\n<plan>\ntitle: Add discounts\n"
                            "steps:\n- Add apply() to cart.py\nfiles:\n- src/shop/cart.py\n"
                            "conventions:\n- Money is always integer cents\n</plan>"]

        discussion = service.start_discussion(project.id, "How should discounts work in cart.py?")
        assert discussion.pending and discussion.title == "How should discounts work in cart.py?"
        with pytest.raises(ProjectConflictError):
            service.say(discussion.id, "and another thing")
        await settle(service)

        discussion = service.discussion(discussion.id)
        assert not discussion.pending and discussion.error is None
        user, reply = discussion.messages
        assert (user.role, reply.role, reply.agent) == ("user", "assistant", "Atlas")
        assert reply.content == "Totals live in cart.py; start there."
        assert reply.read == ["src/shop/cart.py"]
        assert discussion.plan["title"] == "Add discounts"
        assert discussion.conventions == ["Money is always integer cents"]
        # The agent was shown the project's rules and files, and the conversation.
        call = service.calls[0]
        assert "Keep handlers thin" in call["system"] and "def subtotal" in call["system"]
        assert call["messages"] == [{"role": "user", "content": "How should discounts work in cart.py?"}]

    @pytest.mark.asyncio
    async def test_the_plan_stands_until_a_reply_replaces_it(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["OK.\n<plan>\ntitle: First\nsteps:\n- One\n</plan>", "Good question."]
        discussion = service.start_discussion(project.id, "Plan it")
        await settle(service)
        service.say(discussion.id, "Why?")
        await settle(service)

        discussion = service.discussion(discussion.id)
        assert discussion.plan["title"] == "First" and len(discussion.messages) == 4
        assert "THE PLAN SO FAR" in service.calls[1]["system"]

    @pytest.mark.asyncio
    async def test_a_failed_reply_says_so_and_the_user_can_go_on(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += [RuntimeError("model is down"), "Back."]
        discussion = service.start_discussion(project.id, "Hello")
        await settle(service)
        failed = service.discussion(discussion.id)
        assert (failed.pending, failed.error, len(failed.messages)) == (False, "model is down", 1)

        # Asking again does not say the message twice.
        service.say(discussion.id, "")
        await settle(service)
        again = service.discussion(discussion.id)
        assert again.error is None and [m.content for m in again.messages] == ["Hello", "Back."]
        with pytest.raises(ProjectInputError):
            service.say(discussion.id, "")              # answered now: nothing to ask again

    @pytest.mark.asyncio
    async def test_asking_the_whole_team(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["One agent's view."]
        discussion = service.start_discussion(project.id, "Search or filters?")
        await settle(service)

        service.say(discussion.id, "", team=True)
        await settle(service)

        last = service.discussion(discussion.id).messages[-1]
        assert (last.agent, last.kind, last.content) == ("Team", "team", "The team recommends the simple search.")
        asked = service.calls[-1]
        assert asked["folder"] == str(repo.resolve())
        assert "Search or filters?" in asked["team"] and "One agent's view." in asked["team"]

    @pytest.mark.asyncio
    async def test_implementing_starts_a_task_that_builds_the_plan(self, service, repo):
        project = service.ensure(str(repo))
        with pytest.raises(ProjectInputError):
            service.start_discussion(project.id, "  ")
        service.answers += ["Fine.\n<plan>\ntitle: Add discounts\nsteps:\n- Add apply()\nfiles:\n- src/shop/cart.py\n"
                            "conventions:\n- Money is always integer cents\n</plan>"]
        discussion = service.start_discussion(project.id, "Add discount codes")
        with pytest.raises(ProjectConflictError):
            service.implement(discussion.id)                 # still being answered
        await settle(service)

        task, discussion = service.implement(discussion.id)

        (created,) = service.tasks.created
        assert created.mode == "coding" and created.execution_path == str(repo.resolve())
        assert created.prior_plan.startswith("# Add discounts") and created.discussion_id == discussion.id
        assert created.prompt == "Add discounts\n\n> Add discount codes"
        assert discussion.task_id == task.id
        # The plan is kept, and what was agreed becomes a suggested rule.
        (artifact,) = service.artifacts(project.id)
        assert (artifact.kind, artifact.title, artifact.task_id) == ("plan", "Add discounts", task.id)
        agreed = [r for r in service.rules(project.id) if r.origin is RuleOrigin.DISCUSSION]
        assert texts(agreed) == ["Money is always integer cents"]
        assert agreed[0].status is RuleStatus.PROPOSED and agreed[0].discussion_id == discussion.id
        # Accepting just this discussion's rules leaves other suggestions alone.
        service.store.add_rule(Rule(id="", project_id=project.id, origin=RuleOrigin.CARMA,
                                    status=RuleStatus.PROPOSED, text="Something else entirely"))
        service.accept_all(project.id, discussion_id=discussion.id)
        states = {r.text: r.status for r in service.rules(project.id)}
        assert states["Money is always integer cents"] is RuleStatus.ACTIVE
        assert states["Something else entirely"] is RuleStatus.PROPOSED

    @pytest.mark.asyncio
    async def test_no_plan_nothing_to_implement(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["What do you mean?"]
        discussion = service.start_discussion(project.id, "Hmm")
        await settle(service)
        with pytest.raises(ProjectConflictError):
            service.implement(discussion.id)
        with pytest.raises(ProjectConflictError):
            service.save_plan(discussion.id)
        service.delete_discussion(discussion.id)
        with pytest.raises(ProjectNotFoundError):
            service.discussion(discussion.id)


class TestChatsWithoutAProject:
    @pytest.mark.asyncio
    async def test_a_chat_reads_nothing_and_says_so_to_the_agent(self, service, repo):
        project = service.ensure(str(repo))
        service.add_rule(project.id, "Keep handlers thin")
        service.answers += ["Event sourcing fits when you need the history."]

        chat = service.start_chat("When is event sourcing worth it?")
        assert chat.project_id is None and chat.pending
        await settle(service)

        chat = service.discussion(chat.id)
        reply = chat.messages[-1]
        assert (reply.content, reply.read, chat.error) == ("Event sourcing fits when you need the history.", [], None)
        system = service.calls[0]["system"]
        assert "belongs to no project" in system
        # Nothing of any project reaches it: no files, no rules.
        assert "def subtotal" not in system and "Keep handlers thin" not in system
        assert "Repository Context" not in system
        # It is listed with the rest, but is no project's discussion.
        assert [d.id for d in service.discussions()] == [chat.id]
        assert service.describe(service.get(project.id))["counts"]["discussions"] == 0
        with pytest.raises(ProjectInputError):
            service.start_chat("   ")

    @pytest.mark.asyncio
    async def test_the_team_can_be_asked_without_a_folder(self, service):
        service.answers += ["One view."]
        chat = service.start_chat("Monolith or services?")
        await settle(service)
        service.say(chat.id, "", team=True)
        await settle(service)
        assert service.discussion(chat.id).messages[-1].kind == "team"
        assert service.calls[-1]["folder"] is None

    @pytest.mark.asyncio
    async def test_a_reply_keeps_what_it_took(self, service, store):
        async def llm(system, messages, temperature):
            note_usage(TokenStats(900, 100, 1000))
            return "One view."

        async def team_round(request, folder, on_status):
            note_usage(TokenStats(5000, 700, 5700))
            note_usage(TokenStats(30, 4, 34))                       # a small call beside the agents' own
            return "The team agrees."

        service.answers += ["Said by a source that reports nothing."]
        chat = service.start_chat("Monolith or services?")
        await settle(service)
        service._llm, service._team_round = llm, team_round
        service.say(chat.id, "And the database?")
        await settle(service)
        service.say(chat.id, "", team=True)
        await settle(service)
        usage = [m.usage for m in service.discussion(chat.id).messages if m.role == "assistant"]
        assert usage == [None, {"prompt": 900, "completion": 100}, {"prompt": 5030, "completion": 704}]
        assert service.discussion(chat.id).to_dict()["messages"][-1]["usage"]["prompt"] == 5030

    @pytest.mark.asyncio
    async def test_its_plan_is_built_in_the_project_the_user_picks(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["Right.\n<plan>\ntitle: Add discounts\nsteps:\n- Add apply()\n"
                            "conventions:\n- Money is always integer cents\n</plan>"]
        chat = service.start_chat("I want discount codes")
        await settle(service)
        assert service.discussion(chat.id).plan["files"] == []

        with pytest.raises(ProjectInputError):
            service.implement(chat.id)                       # where?
        with pytest.raises(ProjectNotFoundError):
            service.implement(chat.id, "no-such-project")
        with pytest.raises(ProjectConflictError):
            service.save_plan(chat.id)                       # nowhere to keep it
        assert service.tasks.created == []

        task, chat = service.implement(chat.id, project.id)

        (created,) = service.tasks.created
        assert created.execution_path == str(repo.resolve()) and created.discussion_id == chat.id
        assert chat.project_id is None and chat.task_id == task.id        # still a chat
        assert [(a.kind, a.task_id) for a in service.artifacts(project.id)] == [("plan", task.id)]
        agreed = [r for r in service.rules(project.id) if r.origin is RuleOrigin.DISCUSSION]
        assert texts(agreed) == ["Money is always integer cents"] and agreed[0].discussion_id == chat.id

    @pytest.mark.asyncio
    async def test_deleting_a_project_leaves_chats_alone(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["a", "b"]
        chat = service.start_chat("An idea")
        inside = service.start_discussion(project.id, "About this project")
        await settle(service)

        await service.delete(project.id)

        assert [d.id for d in service.discussions()] == [chat.id]
        with pytest.raises(ProjectNotFoundError):
            service.discussion(inside.id)

    def test_a_store_made_before_chats_keeps_them_apart(self, store):
        store.add_project(Project(id="p1", name="a", root="/a", is_repo=False, created_at="t"))
        chat, inside = store.add_discussion(None, "Idea"), store.add_discussion("p1", "Work")
        assert store.get_discussion(chat.id).project_id is None
        assert [d.id for d in store.list_discussions("p1")] == [inside.id]
        assert {d.id for d in store.list_discussions()} == {chat.id, inside.id}
        assert store.counts("p1")["discussions"] == 1


class TestStayingTrueToTheProject:
    """What regression testing found: the project moves on, and what is kept has to follow."""

    @pytest.mark.asyncio
    async def test_rules_read_from_files_follow_the_files(self, service, repo):
        project = service.ensure(str(repo))
        keys = {r.key for r in service.rules(project.id)}
        assert "lock-files" in keys and "make:" not in keys

        (repo / "Makefile").write_text("test:\n\tpytest\n")
        (repo / "uv.lock").unlink()
        (repo / "web" / "package-lock.json").unlink()
        await service.refresh(project.id, wait_s=0)

        by_key = {r.key: r for r in service.rules(project.id)}
        assert "make test" in by_key["make:"].text and "lock-files" not in by_key
        assert service.describe(project)["counts"]["rules_extracted"] == len(by_key)
        # Asked again at once, the files are not read again.
        (repo / "Makefile").unlink()
        await service.refresh(project.id)
        assert "make:" in {r.key for r in service.rules(project.id)}

    @pytest.mark.asyncio
    async def test_adding_the_folder_again_reads_it_again(self, service, repo):
        project, _ = await service.add_local(str(repo))
        (repo / "Makefile").write_text("lint:\n\truff check\n")
        again, created = await service.add_local(str(repo))
        assert not created and again.id == project.id
        assert "make lint" in " ".join(texts(service.rules(project.id)))

    @pytest.mark.asyncio
    async def test_the_users_wording_of_a_rule_survives_reading_the_files_again(self, service, repo):
        project = service.ensure(str(repo))
        tests = next(r for r in service.rules(project.id) if r.key == "python-tests:")
        service.update_rule(project.id, tests.id, text="Run the tests with `uv run pytest -q`")
        service.update_rule(project.id, tests.id, status="off")

        await service.refresh(project.id, wait_s=0)

        kept = next(r for r in service.rules(project.id) if r.key == "python-tests:")
        assert kept.text == "Run the tests with `uv run pytest -q`" and kept.status is RuleStatus.OFF
        # Switching a rule off or on is not rewording it.
        version = next(r for r in service.rules(project.id) if r.key == "python-version:")
        service.update_rule(project.id, version.id, status="off")
        (repo / "pyproject.toml").write_text('[project]\nname = "shop"\nrequires-python = ">=3.13"\n')
        await service.refresh(project.id, wait_s=0)
        assert ">=3.13" in next(r for r in service.rules(project.id) if r.key == "python-version:").text

    @pytest.mark.asyncio
    async def test_a_folder_that_becomes_a_repository_is_noticed(self, service, tmp_path):
        (tmp_path / "plain").mkdir()
        (tmp_path / "plain" / "a.py").write_text("x = 1\n")
        project = service.ensure(str(tmp_path / "plain"))
        assert not project.is_repo and service.describe(project)["head"] is None

        git(tmp_path / "plain", "init", "-q", "-b", "main")
        git(tmp_path / "plain", "add", "-A")
        git(tmp_path / "plain", "commit", "-q", "-m", "first")
        project = await service.refresh(project.id, wait_s=0)

        assert project.is_repo and service.describe(project)["head"]

    @pytest.mark.asyncio
    async def test_a_password_in_a_git_address_is_not_kept(self, service, repo, tmp_path, monkeypatch):
        import shutil

        from agent_team.projects.service import _without_secret
        monkeypatch.setattr(ProjectService, "_clone", staticmethod(lambda url, target: shutil.copytree(repo, target)))
        project, _ = await service.add_git("https://bob:TOPSECRET@example.com/shop.git", str(tmp_path / "copy"))
        assert project.git_url == "https://example.com/shop.git"
        assert _without_secret("fatal: unable to access 'https://tok3n@example.com/x.git/'") == (
            "fatal: unable to access 'https://example.com/x.git/'")
        assert _without_secret("git@github.com:me/repo.git") == "git@github.com:me/repo.git"

    def test_a_workspace_package_uses_the_workspaces_package_manager(self, tmp_path):
        (tmp_path / "packages" / "a").mkdir(parents=True)
        (tmp_path / "pnpm-lock.yaml").write_text("lockfileVersion: 9\n")
        (tmp_path / "package.json").write_text('{"scripts": {"build": "turbo build"}}')
        (tmp_path / "packages" / "a" / "package.json").write_text('{"scripts": {"test": "vitest run"}}')
        by_key = {r.key: r for r in extract_rules(tmp_path)}
        assert "pnpm --dir packages/a test" in by_key["node-scripts:packages/a"].text
        assert "pnpm run build" in by_key["node-scripts:"].text

    def test_rules_that_would_only_repeat_or_mislead_are_refused(self, service, repo):
        project = service.ensure(str(repo))
        own = service.add_rule(project.id, "Keep handlers thin")
        with pytest.raises(ProjectConflictError):
            service.add_rule(project.id, "keep  handlers thin")
        service.add_rule(project.id, "Keep handlers thin", paths=["web/**"])      # another scope: another rule
        with pytest.raises(ProjectInputError):
            service.update_rule(project.id, own.id, status="proposed")           # only a suggestion waits

    def test_exporting_does_not_bring_back_a_folder_that_is_gone(self, service, tmp_path):
        import shutil
        (tmp_path / "gone").mkdir()
        project = service.ensure(str(tmp_path / "gone"))
        service.add_rule(project.id, "Keep handlers thin")
        shutil.rmtree(tmp_path / "gone")
        with pytest.raises(ProjectInputError) as refused:
            service.export_rules(project.id)
        assert not (tmp_path / "gone").exists()
        assert refused.value.worded("zh").startswith("找不到文件夹")

    @pytest.mark.asyncio
    async def test_a_suggestion_the_user_removed_stays_away(self, service, repo):
        project = service.ensure(str(repo))
        suggestion = json.dumps([{"text": "Keep cart maths in src/shop/cart.py",
                                  "evidence": ["src/shop/cart.py"]}])
        for _ in range(2):
            service.answers[:] = ["brief"] + ["doc"] * 5 + ["flowchart TD\n a-->b\n b-->c"] * 2 + [suggestion]
            service.start_analysis(project.id)
            await settle(service)
            (rule,) = [r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA]
            service.delete_rule(project.id, rule.id)
            (rule,) = [r for r in service.rules(project.id) if r.origin is RuleOrigin.CARMA]
            assert rule.status is RuleStatus.IGNORED
        # It can be brought back.
        assert service.update_rule(project.id, rule.id, status="proposed").status is RuleStatus.PROPOSED

    @pytest.mark.asyncio
    async def test_an_answer_that_is_not_a_list_of_rules_is_reported(self, service, repo):
        project = service.ensure(str(repo))
        service.answers[:] = ["brief"] + ["doc"] * 5 + ["flowchart TD\n a-->b\n b-->c"] * 2 + ["I think… {not json"]
        service.start_analysis(project.id, "zh")
        await settle(service)
        docs = service.docs(project.id)
        assert docs["analysis"]["status"] == "done"
        assert any("模型返回的不是规则列表" in warning for warning in docs["warnings"])

    @pytest.mark.asyncio
    async def test_a_plan_is_built_once_and_kept_once(self, service, repo):
        project = service.ensure(str(repo))
        service.answers += ["OK.\n<plan>\ntitle: Add search\nsteps:\n- one\n</plan>"]
        discussion = service.start_discussion(project.id, "Search?")
        await settle(service)

        first = service.save_plan(discussion.id)
        assert service.save_plan(discussion.id).id == first.id
        task, _ = service.implement(discussion.id)
        service.tasks.store.active.append(task)                  # it is running
        with pytest.raises(ProjectConflictError):
            service.implement(discussion.id)
        assert len(service.tasks.created) == 1
        (plan,) = service.artifacts(project.id)
        assert (plan.id, plan.task_id) == (first.id, task.id)

        service.tasks.store.active.clear()                       # finished: building again is the user's call
        service.implement(discussion.id)
        assert len(service.tasks.created) == 2 and len(service.artifacts(project.id)) == 1

    @pytest.mark.asyncio
    async def test_what_was_agreed_is_suggested_unless_the_user_already_dismissed_it(self, service, repo):
        project = service.ensure(str(repo))
        off = service.add_rule(project.id, "Money is always integer cents")
        service.update_rule(project.id, off.id, status="off")
        service.answers += ["OK.\n<plan>\ntitle: Discounts\nsteps:\n- one\nconventions:\n"
                            "- Money is always integer cents\n</plan>"]
        discussion = service.start_discussion(project.id, "Discounts?")
        await settle(service)

        service.implement(discussion.id)
        (agreed,) = [r for r in service.rules(project.id) if r.origin is RuleOrigin.DISCUSSION]
        assert agreed.status is RuleStatus.PROPOSED and "Discounts?" in agreed.check

        # Dismissed, it is not suggested again by the same discussion.
        service.delete_rule(project.id, agreed.id)
        service.implement(discussion.id)
        assert [r.status for r in service.rules(project.id) if r.origin is RuleOrigin.DISCUSSION] == [RuleStatus.IGNORED]

    def test_every_error_the_user_can_meet_is_worded_in_chinese_too(self):
        import re
        from pathlib import Path

        from agent_team.projects import messages, service as source
        raised = re.findall(r'Project(?:Input|Conflict)Error\(\s*"([^"]+)"', Path(source.__file__).read_text())
        assert len(raised) > 25
        assert [sentence for sentence in raised if sentence not in messages.ZH] == []
        error = ProjectInputError("Folder not found: {path}", path="/x")
        assert (str(error), error.worded("en"), error.worded("zh")) == (
            "Folder not found: /x", "Folder not found: /x", "找不到文件夹：/x")


class TestWhatARunIsToldAndLeaves:
    def task(self, project, **fields):
        from types import SimpleNamespace
        base = dict(id="t1", title="Add discounts", project_id=project.id, repo_path=str(project.root),
                    repo_subdir="", execution_path="/tmp/wt", discussion_id=None)
        return SimpleNamespace(**{**base, **fields})

    def test_a_task_carries_active_rules_only(self, service, repo):
        (repo / "CLAUDE.md").write_text("Be careful.\n")
        project = service.ensure(str(repo))
        off = service.add_rule(project.id, "Switched off")
        service.update_rule(project.id, off.id, status="off")
        service.store.add_rule(Rule(id="", project_id=project.id, origin=RuleOrigin.CARMA,
                                    status=RuleStatus.PROPOSED, text="Only suggested"))
        service.store.add_rule(Rule(id="", project_id=project.id, origin=RuleOrigin.DISCUSSION,
                                    status=RuleStatus.PROPOSED, text="Agreed in talk", discussion_id="d1"))

        context = service.context_for_task(self.task(project, repo_subdir="web"))
        given = texts(context.rules)
        assert "CLAUDE.md" in given and "Switched off" not in given and "Only suggested" not in given
        assert "Agreed in talk" not in given and context.subdir == "web"
        # ...but what its own discussion agreed holds for the task that builds it.
        assert "Agreed in talk" in texts(service.context_for_task(self.task(project, discussion_id="d1")).rules)
        assert service.context_for_task(self.task(project, project_id=None)) is None

    def test_what_a_run_produced_is_kept(self, service, repo):
        from types import SimpleNamespace

        from agent_team.artifacts.store import ArtifactStore
        from agent_team.artifacts.types import Artifact, ArtifactType

        project = service.ensure(str(repo))
        used = service.add_rule(project.id, "Keep handlers thin")
        context = service.context_for_task(self.task(project))
        context.block("EXEC_KAI")
        produced = ArtifactStore()
        produced.add(Artifact(type=ArtifactType.DOCUMENT, title="Design notes", content="# Notes\n"))
        produced.add(Artifact(type=ArtifactType.QUERY, title="Top customers", content="SELECT 1;"))
        produced.add(Artifact(type=ArtifactType.CODE_FILE, title="cart.py", content="x = 1\n", file_path="cart.py"))
        team = SimpleNamespace(roster=Roster(), project=context, phase_outputs={"PLANNER": "## Plan\n1. Do it"},
                               reuse_plan=False, answers_in_words=False, artifact_store=produced,
                               complexity=SimpleNamespace(value="medium"))

        service.record_run(self.task(project), team)

        kept = {(a.kind, a.title, a.agent) for a in service.artifacts(project.id)}
        assert kept == {("plan", "Add discounts", "Atlas"), ("document", "Design notes", "Kai"),
                        ("query", "Top customers", "Kai")}          # code lives in the repository
        assert service.store.get_rule(used.id).used_by == 1

        # A task that only answered leaves its answer; one that built a given plan leaves no second plan.
        team.answers_in_words, team.artifact_store = True, None
        service.record_run(self.task(project, id="t2", title="Explain the cart"), team)
        team.reuse_plan = True
        service.record_run(self.task(project, id="t3"), team)
        kinds = [(a.kind, a.task_id) for a in service.artifacts(project.id)]
        assert ("answer", "t2") in kinds and not any(task_id == "t3" for _, task_id in kinds)

    def test_a_kept_plan_is_the_plan_not_the_planners_notes_to_the_executor(self, service, repo):
        from types import SimpleNamespace

        project = service.ensure(str(repo))
        written = ("[Atlas]\n\n**Execution plan:**\n\nStep 1: Add `due` -> todo.py (MODIFY)\n\n"
                   "---HANDOFF---\n{\"risks\": [\"none\"]}\n---END_HANDOFF---")
        team = SimpleNamespace(roster=Roster(), project=None, phase_outputs={"PLANNER": written}, reuse_plan=False,
                               answers_in_words=False, artifact_store=None, complexity=SimpleNamespace(value="medium"))

        service.record_run(self.task(project), team)

        (kept,) = service.artifacts(project.id)
        content = service.artifact(project.id, kept.id).content
        assert content == "**Execution plan:**\n\nStep 1: Add `due` -> todo.py (MODIFY)"

        # A plan that was nothing but a handoff leaves no empty artifact behind.
        team.phase_outputs = {"PLANNER": "---HANDOFF---\n{}\n---END_HANDOFF---"}
        service.record_run(self.task(project, id="t2"), team)
        assert len(service.artifacts(project.id)) == 1


class TestTasksAndTheRun:
    def test_a_task_store_from_before_projects_still_opens(self, tmp_path):
        import sqlite3

        from agent_team.tasks import TaskStore
        from agent_team.tasks.types import Task, TaskStatus

        def task(task_id, **fields):
            return Task(id=task_id, title=task_id, prompt=task_id, mode="coding", status=TaskStatus.COMPLETED,
                        created_at="2026-01-01T00:00:00", updated_at="2026-01-01T00:00:00", **fields)

        current = TaskStore(tmp_path / "tasks.db")
        current.create_task(task("t1", execution_path="/x"))
        current.close()
        # As an older version left it: without the three columns.
        db = sqlite3.connect(tmp_path / "tasks.db")
        for column in ("project_id", "discussion_id", "prior_plan"):
            db.execute(f"ALTER TABLE tasks DROP COLUMN {column}")
        db.commit()
        db.close()

        store = TaskStore(tmp_path / "tasks.db")
        old = store.get_task("t1")
        assert (old.project_id, old.discussion_id, old.prior_plan) == (None, None, None)
        assert [t.id for t in store.tasks_without_project()] == ["t1"]
        store.update_task("t1", project_id="p1")
        store.create_task(task("t2", project_id="p1", discussion_id="d1", prior_plan="# Plan"))
        new = store.get_task("t2")
        assert (new.project_id, new.discussion_id, new.prior_plan) == ("p1", "d1", "# Plan")
        assert store.tasks_without_project() == []
        assert "prior_plan" not in new.to_dict() and new.to_dict()["discussion_id"] == "d1"
        store.close()

    @pytest.mark.asyncio
    async def test_rules_come_out_of_the_allowance_for_project_files(self, repo, monkeypatch):
        import agent_team.files.snapshot as snap
        from agent_team.agents.runner import AgentTeam
        from agent_team.config import PROJECT_CONTEXT_MAX_TOKENS

        asked = []
        real = snap.build_project_snapshot

        def recording(base, request, max_tokens=8000):
            asked.append(max_tokens)
            return real(base, request, max_tokens)

        monkeypatch.setattr(snap, "build_project_snapshot", recording)

        class Team:
            def __init__(self, project):
                self.execution_path, self.project, self.project_snapshot = str(repo), project, None
                self._read_project = AgentTeam._read_project.__get__(self)

            async def send_status(self, message, phase=""):
                pass

        context = ProjectContext("p", str(repo), rules=[rule("x" * 400, rule_id=f"r{i}") for i in range(40)],
                                 brief="b" * 4000)
        await Team(None)._read_project("anything")
        await Team(context)._read_project("anything")

        assert asked[0] == PROJECT_CONTEXT_MAX_TOKENS
        assert asked[1] == PROJECT_CONTEXT_MAX_TOKENS - context.reserved_tokens() < asked[0]
        assert asked[1] >= PROJECT_CONTEXT_MAX_TOKENS // 2
