"""What agents are told about a project's existing files, and where they may write."""
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from agent_team.agents.context import build_context_for_agent
from agent_team.artifacts.renderer import write_code_artifacts
from agent_team.artifacts.types import Artifact, ArtifactType
from agent_team.files import snapshot as snap
from agent_team.files.snapshot import build_project_snapshot
from agent_team.files.writer import extract_and_write_files, resolve_inside

TEXTUTIL = '"""Small text helpers."""\n\n\ndef shout(text):\n    return text.upper() + "!"\n'


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "proj"
    root.mkdir()
    (root / "textutil.py").write_text(TEXTUTIL)
    (root / "README.md").write_text("# Demo\n")
    return root


def _git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)


class TestSnapshot:
    def test_a_file_is_shown_whole_and_exactly(self, project):
        s = build_project_snapshot(project, "Add whisper() to textutil.py")

        assert s.listed == 2 and s.shown == ["README.md", "textutil.py"] and not s.not_shown
        assert "## Directory Structure\nREADME.md\ntextutil.py\n" in s.text
        assert f"=== CURRENT CONTENT OF textutil.py (5 lines) ===\n{TEXTUTIL}=== END OF textutil.py ===\n" in s.text
        assert s.saw_in_full("textutil.py") and not s.saw_in_full("other.py")

    def test_the_markers_cannot_be_taken_for_a_file_the_agent_wrote(self, project, tmp_path):
        """The writer must never treat the snapshot, echoed back, as output."""
        s = build_project_snapshot(project, "anything")
        out = tmp_path / "out"
        out.mkdir()
        assert extract_and_write_files(s.text, execution_path=str(out)) == []
        assert list(out.iterdir()) == []

    def test_a_missing_or_empty_folder_gives_nothing(self, tmp_path):
        assert build_project_snapshot(tmp_path / "nowhere", "x").text == ""
        empty = tmp_path / "empty"
        empty.mkdir()
        s = build_project_snapshot(empty, "x")
        assert s.text == "" and s.listed == 0

    def test_the_file_the_request_names_wins_the_budget(self, project):
        for i in range(30):
            (project / f"module_{i:02d}.py").write_text(f"# module {i}\n" + "x = 1\n" * 200)
        (project / "billing.py").write_text("def total():\n    return 0\n" + "# pad\n" * 300)

        s = build_project_snapshot(project, "Fix the rounding in billing.py", max_tokens=1500)

        assert "billing.py" in s.shown
        assert len(s.shown) < 10                       # most did not fit
        assert s.not_shown["module_29.py"] == "did not fit"
        assert len(s.text) <= 1500 * snap.CHARS_PER_TOKEN
        # Whatever is shown is whole: every opened block is closed.
        for path in s.shown:
            assert f"=== END OF {path} ===" in s.text

    def test_a_file_is_found_by_what_it_is_called_or_contains(self, project):
        (project / "parser.py").write_text("def parse():\n    pass\n" + "# pad\n" * 150)
        (project / "money.py").write_text("def apply_discount():\n    pass\n" + "# pad\n" * 150)
        for i in range(12):
            (project / f"other_{i}.py").write_text("# pad\n" * 150)

        by_name = build_project_snapshot(project, "The parser drops the last row", max_tokens=700)
        by_content = build_project_snapshot(project, "apply_discount gives a negative price", max_tokens=700)

        assert "parser.py" in by_name.shown and "money.py" not in by_name.shown
        assert "money.py" in by_content.shown

    def test_secret_files_are_named_but_their_contents_never_leave(self, project):
        (project / ".env").write_text("OPENAI_API_KEY=sk-thisIsARealLookingKey1234567890\n")
        (project / "server.pem").write_text("-----BEGIN PRIVATE KEY-----\nabc\n")
        (project / "settings.py").write_text('API_KEY = "abcd1234efgh5678ijkl9012"\nDEBUG = True\n')
        (project / "auth.py").write_text("def login(password: str, token=None):\n    return token\n")

        s = build_project_snapshot(project, "change settings.py and auth.py")

        assert s.not_shown[".env"] == "may hold secrets"
        assert s.not_shown["server.pem"] == "may hold secrets"
        assert s.not_shown["settings.py"] == "looks like it holds a secret"
        assert "auth.py" in s.shown                    # ordinary code that mentions passwords
        for secret in ("sk-thisIsARealLookingKey", "abcd1234efgh5678", "BEGIN PRIVATE KEY"):
            assert secret not in s.text
        assert "- settings.py: looks like it holds a secret" in s.text

    def test_binary_large_and_generated_files_are_not_shown(self, project):
        (project / "logo.png").write_bytes(b"\x89PNG\x00\x00binary")
        (project / "latin.txt").write_bytes("caf\xe9".encode("latin-1"))
        (project / "big.py").write_text("x = 1\n" * 20_000)
        (project / "uv.lock").write_text("version = 1\n")

        s = build_project_snapshot(project, "anything")

        assert s.not_shown["logo.png"] == "not a text file"
        assert s.not_shown["latin.txt"] == "not a text file"
        assert s.not_shown["big.py"].startswith("too large")
        assert s.not_shown["uv.lock"] == "generated file"

    def test_ignored_and_dependency_folders_are_left_out(self, project):
        (project / "node_modules" / "lib").mkdir(parents=True)
        (project / "node_modules" / "lib" / "index.js").write_text("x")
        (project / "__pycache__").mkdir()
        (project / "__pycache__" / "a.pyc").write_bytes(b"\0")
        (project / ".hidden").mkdir()
        (project / ".hidden" / "note.txt").write_text("x")

        s = build_project_snapshot(project, "anything")
        assert s.listed == 2

    def test_a_git_repository_is_read_through_its_ignore_rules(self, project):
        _git(project, "init", "-q")
        (project / ".gitignore").write_text("scratch/\n*.log\n")
        (project / "scratch").mkdir()
        (project / "scratch" / "tmp.py").write_text("x = 1\n")
        (project / "run.log").write_text("noise\n")
        (project / "untracked.py").write_text("y = 2\n")        # new, not ignored: part of the project
        _git(project, "add", "README.md", "textutil.py", ".gitignore")

        s = build_project_snapshot(project, "anything")

        assert s.shown == [".gitignore", "README.md", "textutil.py", "untracked.py"]

    def test_a_very_large_project_says_what_it_did_not_read(self, project, monkeypatch):
        monkeypatch.setattr(snap, "MAX_READ", 3)
        monkeypatch.setattr(snap, "MAX_LISTED", 4)
        for i in range(6):
            (project / f"z{i}.py").write_text("x = 1\n")

        s = build_project_snapshot(project, "anything")

        assert s.listed == 8
        assert s.not_shown["z5.py"] == "not read (large project)"
        assert "... and 4 more files" in s.text


class TestAgentContext:
    def test_every_agent_gets_the_project_whole_with_the_editing_rules(self, project):
        s = build_project_snapshot(project, "Add whisper() to textutil.py")
        messages = build_context_for_agent(
            "THINK_SOREN", {}, "Add whisper() to textutil.py",
            memory_context="m" * 200_000,            # other context is cut to its share
            project_context=s.text,
        )

        assert messages[0] == {"role": "user", "content": "Add whisper() to textutil.py"}
        files = messages[1]
        assert files["role"] == "system" and files["content"].startswith("PROJECT FILES")
        assert "output that WHOLE file" in files["content"]
        assert files["content"].endswith(s.text)      # not truncated
        assert "[truncated]" in messages[2]["content"]

    def test_without_a_project_nothing_is_added(self):
        messages = build_context_for_agent("THINK_SOREN", {}, "hello")
        assert [m["role"] for m in messages] == ["user"]


class _Team:
    """Just enough of AgentTeam to run its project-reading steps."""

    def __init__(self, execution_path):
        from agent_team.agents.runner import AgentTeam

        self.execution_path = execution_path
        self.project_snapshot = None
        self.statuses: list[tuple[str, str]] = []
        self._read_project = AgentTeam._read_project.__get__(self)
        self._warn_about_unseen_rewrites = AgentTeam._warn_about_unseen_rewrites.__get__(self)

    async def send_status(self, message, phase=""):
        self.statuses.append((phase, message))


class TestPipeline:
    @pytest.mark.asyncio
    async def test_a_task_with_a_folder_reads_it_and_says_so(self, project):
        (project / ".env").write_text("X=1\n")
        team = _Team(str(project))
        await team._read_project("Add whisper() to textutil.py")

        assert team.project_snapshot.shown == ["README.md", "textutil.py"]
        assert team.statuses == [("project", "Read the project: 3 files, 2 shown to the agents in full, 1 not shown.")]

    @pytest.mark.asyncio
    async def test_a_task_without_a_folder_reads_nothing(self):
        team = _Team(None)
        await team._read_project("anything")
        assert team.project_snapshot is None and team.statuses == []

    @pytest.mark.asyncio
    async def test_an_empty_folder_is_reported(self, tmp_path):
        team = _Team(str(tmp_path))
        await team._read_project("anything")
        assert team.statuses == [("project", "The project folder is empty.")]

    @pytest.mark.asyncio
    async def test_a_failure_to_read_does_not_stop_the_task(self, project, monkeypatch):
        def broken(*_a, **_k):
            raise OSError("disk went away")

        monkeypatch.setattr(snap, "build_project_snapshot", broken)
        team = _Team(str(project))
        await team._read_project("anything")
        assert team.project_snapshot is None
        assert "disk went away" in team.statuses[0][1]

    @pytest.mark.asyncio
    async def test_replacing_a_file_the_agents_never_saw_is_flagged(self, project):
        (project / "big.py").write_text("x = 1\n" * 20_000)
        team = _Team(str(project))
        await team._read_project("anything")
        team.statuses.clear()

        await team._warn_about_unseen_rewrites([project / "textutil.py"])
        assert team.statuses == []
        await team._warn_about_unseen_rewrites([str(project / "big.py"), project / "textutil.py"])
        assert len(team.statuses) == 1
        phase, message = team.statuses[0]
        assert phase == "execute" and "big.py" in message and "textutil.py" not in message


class TestWritesStayInTheFolder:
    def test_resolve_inside(self, tmp_path):
        base = tmp_path / "proj"
        base.mkdir()
        assert resolve_inside(base, "src/app.py") == base.resolve() / "src" / "app.py"
        assert resolve_inside(base, str(base / "a.py")) == base.resolve() / "a.py"
        assert resolve_inside(base, "/etc/passwd") == base.resolve() / "etc" / "passwd"   # re-rooted, as before
        assert resolve_inside(base, "../outside.py") is None
        assert resolve_inside(base, "src/../../outside.py") is None
        assert resolve_inside(base, ".") is None

    def test_a_symlink_out_of_the_folder_is_refused(self, tmp_path):
        base = tmp_path / "proj"
        base.mkdir()
        (tmp_path / "elsewhere").mkdir()
        (base / "link").symlink_to(tmp_path / "elsewhere")
        assert resolve_inside(base, "link/file.py") is None

    def test_file_blocks_that_climb_out_are_not_written(self, tmp_path):
        base = tmp_path / "proj"
        base.mkdir()
        output = (
            "--- FILE: ../escaped.py ---\nx = 1\n--- END FILE ---\n"
            "--- FILE: ok.py ---\ny = 2\n--- END FILE ---\n"
        )
        changes = extract_and_write_files(output, execution_path=str(base))

        assert [c.path.name for c in changes] == ["ok.py"]
        assert not (tmp_path / "escaped.py").exists()

    def test_artifacts_that_climb_out_are_not_written(self, tmp_path):
        base = tmp_path / "proj"
        base.mkdir()
        artifacts = [
            Artifact(type=ArtifactType.CODE_FILE, content="x = 1\n", file_path="../escaped.py"),
            Artifact(type=ArtifactType.CODE_FILE, content="y = 2\n", file_path="ok.py"),
        ]
        changes = write_code_artifacts(artifacts, execution_path=str(base))

        assert [Path(c["path"]).name for c in changes] == ["ok.py"]
        assert not (tmp_path / "escaped.py").exists()
