"""Files an executor hands over are written whatever the kind of task,
and a plan's prose is not mistaken for paths to create."""
from agent_team.artifacts.renderer import write_code_artifacts
from agent_team.artifacts.types import ArtifactType
from agent_team.domains.base import file_artifacts, with_written_files
from agent_team.domains.coding import CodingPlugin
from agent_team.domains.general import GeneralPlugin
from agent_team.domains.research import ResearchPlugin
from agent_team.domains.writing import WritingPlugin
from agent_team.files.scaffolder import extract_plan_file_paths, scaffold_plan_paths

# What an executor wrote for "help me plan a side business": not code, but files.
BUSINESS_OUTPUT = """IMPORT MAP (documents, no code): 01 refers to 00.

Note: I cannot record the video for you, so this is a script.

--- FILE: sidehustle/00_合规检查.md ---
# 00 合规检查

状态：做完这份文件之前，不发任何对外消息。
--- END FILE ---

--- FILE: sidehustle/02_客户名单.csv ---
```csv
date,channel,stage
```
--- END FILE ---
"""


class TestFilesOutsideCoding:
    def test_a_general_task_writes_the_files_its_executor_handed_over(self, tmp_path):
        plugin = GeneralPlugin()
        artifacts = with_written_files(plugin.parse_output(BUSINESS_OUTPUT), BUSINESS_OUTPUT)

        # The whole answer is still kept as the response…
        assert artifacts[0].type is ArtifactType.GENERIC
        # …and each file is a file.
        assert [a.file_path for a in artifacts[1:]] == [
            "sidehustle/00_合规检查.md", "sidehustle/02_客户名单.csv",
        ]

        changes = write_code_artifacts(artifacts, execution_path=str(tmp_path))
        assert [c["is_new"] for c in changes] == [True, True]
        assert (tmp_path / "sidehustle/00_合规检查.md").read_text().startswith("# 00 合规检查\n")
        # The code fence the agent wrapped the content in is not part of the file.
        assert (tmp_path / "sidehustle/02_客户名单.csv").read_text() == "date,channel,stage\n"

    def test_the_same_for_writing_and_research(self, tmp_path):
        for plugin in (WritingPlugin(), ResearchPlugin()):
            artifacts = with_written_files(plugin.parse_output(BUSINESS_OUTPUT), BUSINESS_OUTPUT)
            assert sum(a.type is ArtifactType.CODE_FILE for a in artifacts) == 2

    def test_an_answer_in_prose_writes_nothing(self, tmp_path):
        prose = "# A plan\n\nStart with `notes.md`:\n\n```md\n# Notes\n```\n\nThen talk to five people."
        artifacts = with_written_files(GeneralPlugin().parse_output(prose), prose)
        assert [a.type for a in artifacts] == [ArtifactType.GENERIC]
        assert write_code_artifacts(artifacts, execution_path=str(tmp_path)) == []
        assert list(tmp_path.iterdir()) == []

    def test_an_example_in_a_document_is_not_a_file_but_is_in_code(self):
        # A path in bold above a fenced block: how models write code files
        # when they drift from the format, and how documents show examples.
        text = "**src/app.py**\n```python\nprint('hi')\n```\n"
        assert file_artifacts(text) == []
        assert [a.file_path for a in file_artifacts(text, loose=True)] == ["src/app.py"]
        assert [a.file_path for a in CodingPlugin().parse_output(text)] == ["src/app.py"]

    def test_coding_files_are_not_added_twice(self):
        text = "--- FILE: a.py ---\nx = 1\n--- END FILE ---\n"
        artifacts = with_written_files(CodingPlugin().parse_output(text), text)
        assert [a.file_path for a in artifacts] == ["a.py"]
        assert artifacts[0].language == "python"

    def test_a_file_that_climbs_out_of_the_folder_is_not_written(self, tmp_path):
        folder = tmp_path / "project"
        folder.mkdir()
        text = "--- FILE: ../outside.md ---\nno\n--- END FILE ---\n--- FILE: in.md ---\nyes\n--- END FILE ---\n"
        changes = write_code_artifacts(
            with_written_files(GeneralPlugin().parse_output(text), text), execution_path=str(folder),
        )
        assert [c["path"] for c in changes] == [str((folder / "in.md").resolve())]
        assert not (tmp_path / "outside.md").exists()


# The plan of that same task: slashes everywhere, no paths.
BUSINESS_PLAN = """Execution plan（第一周为主）

Step 0（前置闸门）：合同与合规检查 → 00_合规检查.md → Executor: EXECUTOR → 复杂度 S
Step 1: 定位与价格 → 按 200 元/课时 估算，约 4.4 课时/周 → 复杂度 M

说明：按 80/20 原则安排时间；第 8 周末收入低于 1000 元则 转向编程小工具/自动化服务。
每周复盘 课时/周一致 性，and/or 调整渠道。
"""

CODE_PLAN = """Step 1: Create the parser → src/app/parser.py → EXECUTOR
Step 2: Wire it up → src/app → EXECUTOR

project/
├── src/app/main.py
│   └── src/app/utils/
├── tests/test_parser.py
└── ../escape/evil.py
"""


class TestPlanPaths:
    def test_prose_with_slashes_is_not_a_path(self, tmp_path):
        assert extract_plan_file_paths(BUSINESS_PLAN) == []
        created, existing = scaffold_plan_paths(BUSINESS_PLAN, execution_path=str(tmp_path))
        assert created == [] and existing == []
        assert list(tmp_path.iterdir()) == []      # it used to leave 80/20/, 课时/周一致/ …

    def test_a_code_plan_still_gets_its_paths(self, tmp_path):
        assert extract_plan_file_paths(CODE_PLAN) == [
            "src/app/parser.py", "src/app/main.py", "src/app/utils/", "tests/test_parser.py",
        ]
        folder = tmp_path / "project"
        folder.mkdir()
        created, existing = scaffold_plan_paths(CODE_PLAN, execution_path=str(folder))
        assert existing == []
        assert (folder / "src/app/parser.py").is_file()
        assert (folder / "src/app/utils").is_dir()
        assert (folder / "tests/test_parser.py").is_file()
        # Nothing outside the task's folder.
        assert [p.name for p in tmp_path.iterdir()] == ["project"]

        again_created, again_existing = scaffold_plan_paths(CODE_PLAN, execution_path=str(folder))
        assert again_created == [] and len(again_existing) == 4
