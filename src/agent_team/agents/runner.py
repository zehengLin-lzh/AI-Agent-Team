"""Agent team runner -- orchestrates agents through mode-specific pipelines."""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import TYPE_CHECKING

from fastapi import WebSocketDisconnect

if TYPE_CHECKING:
    from agent_team.events import EventEmitter

from agent_team.config import (
    MAX_FIX_LOOPS, MAX_TOOL_ROUNDS, MAX_CONTEXT_TOKENS, REPO_ROOT,
    DISCUSSION_MAX_OUTPUT_TOKENS, MAX_SUBAGENTS_PER_AGENT,
    SUBAGENT_MAX_INPUT_TOKENS, SUBAGENT_MAX_OUTPUT_TOKENS,
    USE_TASK_GRAPH,
)
from agent_team.agents import roster
from agent_team.agents.definitions import (
    AgentMode, AGENT_COLORS, MODE_PHASE_ORDER, SIMPLE_PHASE_ORDER, MODE_TEMPERATURES,
    MEDIUM_PHASE_ORDER, COMPLEX_PHASE_ORDER,
    AGENT_REGISTRY_MAP, SYNTHESIS_PROMPT, HANDOFF_FORMAT, RELOOP_TARGETS,
    SUBAGENT_INSTRUCTION,
    get_agent_prompt, CONTEXT_AGENTS,
    DEBATE_CHALLENGER_PROMPT, DEBATE_RESPONSE_PROMPT,
)
from agent_team.agents.context import build_context_for_agent, build_pattern_context
from agent_team.agents.complexity import TaskComplexity, classify_complexity
from agent_team.llm import stream_llm, call_llm, SessionTokenTracker, get_active_model
from agent_team.agents.closing import (
    ANSWER_FIX_INSTRUCTION, ANSWER_INSTRUCTION, ANSWER_RECHECK_INSTRUCTION, ANSWER_REVIEW_NOTE,
    BRIEF_LANGUAGE_RULE, CHANGE_FORMAT, CLOSING_FORMAT, FIX_INSTRUCTION, LANGUAGE_RULE, RECHECK_INSTRUCTION, REVIEW_FIX_ROUNDS,
    parse_changes, parse_closing, write_in,
)
from agent_team.agents.questions import (
    MAX_QUESTION_ROUNDS, MAX_QUESTIONS, QUESTIONS_FORMAT, clarifications_text, parse_questions,
    questions_as_text,
)
from agent_team.files.change_report import is_test_file, locate, measure
from agent_team.files.testrun import TestReport, TestRun, for_reviewer, may_have_tests, sandbox_works
from agent_team.files.writer import (
    extract_and_write_files, extract_run_commands, resolve_inside, _resolve_base_dir,
)
from agent_team.files.scaffolder import scaffold_plan_paths
from agent_team.plans.storage import save_plan_markdown


def _fast_model() -> str | None:
    """The active source's model for light work (None: its own active model)."""
    from agent_team.llm.registry import resolve_tier_model
    return resolve_tier_model("fast")


# Learning from a finished run goes on after the run has been reported.
LEARNING_TIMEOUT_S = 180
_learning: set[asyncio.Task] = set()


def learn_in_background(user_plan: str, mode: str, phase_outputs: dict[str, str]) -> asyncio.Task:
    """Store what a finished run can teach, without holding the run open.

    The step asks a model to summarise the run. Done inside the run, the
    task stayed "running" with nothing on screen for as long as that
    call took: seconds with a fast model, minutes with a rate-limited one.
    It is best-effort: a failure or a timeout loses only the lesson.
    """
    async def learn() -> None:
        try:
            from agent_team.learning.extractor import extract_session_knowledge
            await asyncio.wait_for(
                extract_session_knowledge(user_plan=user_plan, mode=mode, phase_outputs=phase_outputs),
                LEARNING_TIMEOUT_S,
            )
        except Exception:
            pass

    task = asyncio.get_running_loop().create_task(learn())
    _learning.add(task)
    task.add_done_callback(_learning.discard)
    return task


async def stop_learning() -> None:
    """Cancel learning still under way (the server is shutting down)."""
    pending = list(_learning)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


def _parse_column_names_from_description(description: str) -> list[str]:
    """Extract column names from a db_describe_table markdown table output.

    Expected format:
    | Column | Type | Nullable | Key | Default |
    |--------|------|----------|-----|---------|
    | user_id | INTEGER | NOT NULL | PK | |
    """
    columns: list[str] = []
    for line in description.splitlines():
        line = line.strip()
        if not line.startswith("|") or "---" in line:
            continue
        cells = [c.strip() for c in line.split("|") if c.strip()]
        if cells and cells[0].lower() not in (
            "column", "name", "field", "col",
        ):
            columns.append(cells[0])
    return columns


class _EmitterCompat:
    """Thin shim: translates self.ws.send_json({"type": X, ...}) → emitter.emit(X, rest).

    Allows the 20+ send_json call sites in AgentTeam to remain unchanged
    while all I/O actually flows through the EventEmitter protocol.
    Also bridges receive_text() → emitter.receive().
    """

    def __init__(self, emitter: EventEmitter):
        self._emitter = emitter

    async def send_json(self, data: dict) -> None:
        event_type = data.get("type", "unknown")
        rest = {k: v for k, v in data.items() if k != "type"}
        await self._emitter.emit(event_type, rest)

    async def receive_text(self) -> str:
        data = await self._emitter.receive()
        return json.dumps(data) if isinstance(data, dict) else str(data)


# Stages that may stop to ask the user: the ones that settle what to build.
ASKING_STAGES = ("orchestrator", "planner")

# What the user answers to have a plan built as it stands.
PLAN_ACCEPTED = "Build it"
# ... and to stop there: the plan is what they wanted, and nothing is built.
PLAN_KEPT = "Keep the plan only"

_SPEAKS_OF_TESTS = re.compile(r"\btests?\b|测试", re.IGNORECASE)

# What the user answers to have the project's tests run, now and in later tasks.
TESTS_ALLOWED = "Run them"
TESTS_REFUSED = "Don't run them"

PLAN_CHANGE_INSTRUCTION = """The user read your plan and wants it changed before anything is built.

YOUR PLAN SO FAR:
{plan}

WHAT THE USER WANTS CHANGED:
{wish}

Write the whole plan again with that change made. Leave the rest as it was. Do not ask questions."""


class _Watched:
    """An emitter that remembers whether an error passed through it."""

    def __init__(self, emitter: EventEmitter):
        self._emitter = emitter
        self.failed = False

    async def emit(self, event_type: str, data: dict) -> None:
        self.failed = self.failed or event_type == "error"
        await self._emitter.emit(event_type, data)

    def __getattr__(self, name):
        return getattr(self._emitter, name)


class AgentTeam:
    def __init__(
        self,
        emitter: EventEmitter,
        execution_path: str | None = None,
        plan_only: bool = False,
        reuse_plan: bool = False,
        prior_phase_outputs: dict[str, str] | None = None,
        project=None,
        confirm_plan: bool = False,
        tests=None,
    ):
        self.emitter = emitter
        # The user's team as it is now; a change made meanwhile waits for the next run.
        self.roster = roster.load()
        # projects/service.TestConsent: whether the user lets this project's tests
        # be run. None for a run with nobody to ask, which never runs them.
        self.tests = tests
        self._domain = None
        # Wait for the user to accept the plan before anything is built.
        self.confirm_plan = confirm_plan
        # projects/context.ProjectContext: the project's rules and brief, or
        # None for a run that belongs to no project.
        self.project = project
        # What the executor produced, parsed (artifacts.ArtifactStore), once a run has it.
        self.artifact_store = None
        # Compatibility shim: self.ws.send_json({"type": X, ...}) still works
        # by extracting "type" and delegating to emitter.emit(type, rest).
        self.ws = _EmitterCompat(emitter)
        self.execution_path = execution_path
        self.plan_only = plan_only
        # Set once the stages are known: no executor and not plan-only means
        # the planning stage writes the answer itself (see ANSWER_INSTRUCTION).
        self.answers_in_words = False
        # The stages of this run, in order, and its graph when it has one.
        self._stage_names: list[str] = []
        self._graph = None
        self.reuse_plan = reuse_plan
        self.prior_phase_outputs = prior_phase_outputs or {}
        self.phase_outputs: dict[str, str] = {}
        self.fix_loop_count = 0
        # What each file this run wrote held before the run; None for a new one.
        self.held_before: dict[Path, str | None] = {}
        # The change lines of the first review, in case the second look leaves them out.
        self.first_changes: dict[str, list] | None = None
        self.reloop_count = 0
        self.original_plan = ""
        self.mode = AgentMode.CODING
        self.complexity = TaskComplexity.MEDIUM
        self.memory_context = ""
        self.project_snapshot = None   # files/snapshot.ProjectSnapshot once the folder was read
        # What the user was asked and answered during this run: [{agent, questions, answer}]
        self.clarifications: list[dict] = []
        self._asked_stages: set[str] = set()
        self._question_lock = asyncio.Lock()
        # Agents whose last turn ended in an error of the model source.
        self._failed_agents: set[str] = set()
        self.patterns_context = ""
        self.injected_pattern_ids: list[str] = []
        self.injected_feedback_ids: list[str] = []
        self.session_context = ""
        self.mcp_tools_prompt = ""
        self.mcp_registry = None
        self.token_tracker = SessionTokenTracker()

    def _name_of(self, agent: str) -> str:
        """What an agent goes by in this run; a role nobody changed keeps its id."""
        spec = self.roster.acting(agent)
        return spec.name if spec else agent

    async def send_status(self, message: str, phase: str = ""):
        await self.ws.send_json({
            "type": "status",
            "message": message,
            "phase": phase,
        })

    # ── Generic MCP auto-discovery & auto-execution ──────────────────────────
    #
    # These replace the old database-specific functions with a capability-based
    # system that works for ANY MCP server (database, filesystem, API, etc.).

    def _get_server_connection_args(self, server_name: str) -> dict:
        """Read connection config for a specific MCP server from its env.

        Checks the server's env for a config path (e.g. DB_CONFIG_PATH),
        loads it, and returns the default connection profile.  Returns
        empty dict if no config is found — the server will use its default.
        """
        from pathlib import Path as _Path
        import json as _json

        if not self.mcp_registry:
            return {}

        server_def = self.mcp_registry.config.servers.get(server_name)
        if not server_def:
            return {}

        # Look for *_CONFIG_PATH or *_CONNECTION env vars
        cfg_path = None
        for key, val in server_def.env.items():
            if "CONFIG" in key.upper() or "CONNECTION" in key.upper():
                cfg_path = _Path(val).expanduser()
                break

        if not cfg_path:
            return {}

        try:
            if cfg_path.exists():
                cfg = _json.loads(cfg_path.read_text())
                conn = cfg.get("default_connection", "")
                if not conn and cfg.get("profiles"):
                    conn = next(iter(cfg["profiles"]))
                if conn:
                    return {"connection": conn}
        except Exception:
            pass
        return {}

    async def _auto_discover_context(self):
        """Auto-discover resources from ALL connected MCP servers.

        For each server with discovery tools, calls them to enumerate
        resources.  For each server with inspection tools, inspects the
        most relevant resources.  Results are injected into memory_context
        so agents have concrete data about the environment.

        Generic replacement for _auto_discover_schema() — works for any
        MCP server, not just databases.
        """
        if not self.mcp_registry:
            return

        caps_map = self.mcp_registry.get_capabilities()
        if not caps_map:
            return

        for server_name, caps in caps_map.items():
            if not caps.discovery_tools:
                continue

            # Check if user query matches this server's triggers
            server_def = self.mcp_registry.config.servers.get(server_name)
            triggers = server_def.triggers if server_def else []
            if triggers and not any(t in self.original_plan.lower() for t in triggers):
                continue

            await self.send_status(
                f"Discovering {server_name} resources...", "setup",
            )
            conn_args = self._get_server_connection_args(server_name)

            # Phase 1: Call discovery tools to enumerate resources
            context_parts: list[str] = []
            resource_names: list[str] = []
            for tool in caps.discovery_tools:
                result = await self.mcp_registry.call_tool(
                    server_name, tool.name, conn_args,
                )
                if not result or result.is_error:
                    continue
                context_parts.append(
                    f"## {tool.name}\n{result.content}"
                )
                # Extract resource names from output (markdown tables, lists)
                resource_names.extend(
                    self._extract_resource_names(result.content)
                )

            # Phase 2: Rank resources by relevance and inspect top-N
            described_resources: dict[str, str] = {}
            if caps.inspection_tools and resource_names:
                query_lower = (self.original_plan or "").lower()
                query_words = set(query_lower.split())

                def _relevance(name: str) -> int:
                    score = 0
                    nl = name.lower()
                    if nl in query_lower:
                        score += 100
                    if nl.rstrip("s") in query_lower or (nl + "s") in query_lower:
                        score += 50
                    nw = set(nl.replace("_", " ").split())
                    overlap = nw & query_words
                    if overlap:
                        score += len(overlap) * 10
                    return score

                scored = sorted(resource_names,
                                key=lambda r: (-_relevance(r), r))
                max_inspect = min(10, max(5, 20 - len(resource_names) // 5))

                for rname in scored[:max_inspect]:
                    for insp_tool in caps.inspection_tools:
                        args = self._build_inspection_args(
                            insp_tool, rname, conn_args,
                        )
                        result = await self.mcp_registry.call_tool(
                            server_name, insp_tool.name, args,
                        )
                        if result and not result.is_error:
                            context_parts.append(
                                f"## {rname}\n{result.content}"
                            )
                            described_resources[rname] = result.content

            # Phase 3: Discover relationships (FK / references)
            if resource_names:
                rel_ctx = await self._discover_relationships(
                    server_name, caps, resource_names, described_resources,
                    conn_args,
                )
                if rel_ctx:
                    context_parts.append(rel_ctx)

            # Inject discovered context into memory
            if context_parts:
                ctx = (
                    f"{server_name} resources (auto-discovered via MCP):\n\n"
                    + "\n\n".join(context_parts)
                )
                if self.memory_context:
                    self.memory_context = f"{ctx}\n\n{self.memory_context}"
                else:
                    self.memory_context = ctx
                await self.ws.send_json({
                    "type": "status",
                    "phase": "setup",
                    "message": (
                        f"Discovered: {len(resource_names)} resources from "
                        f"{server_name} ({', '.join(resource_names[:15])})"
                    ),
                })

    @staticmethod
    def _extract_resource_names(content: str) -> list[str]:
        """Extract resource names from MCP tool output.

        Handles common output formats:
        - Markdown tables: | name | ... |
        - Bullet lists: - name
        - Numbered lists: 1. name
        - Plain lines
        """
        names: list[str] = []
        for line in content.splitlines():
            line = line.strip()
            if not line or "---" in line:
                continue
            # Markdown table row
            if line.startswith("|"):
                cells = [c.strip() for c in line.split("|") if c.strip()]
                if cells and cells[0].replace("_", "").isalnum():
                    name = cells[0]
                    # Skip header rows
                    if name.lower() not in (
                        "table", "name", "table_name", "file", "resource",
                        "directory", "endpoint", "repo", "repository",
                    ):
                        names.append(name)
            # Bullet or numbered list
            elif line.startswith(("- ", "* ")) or (
                len(line) > 2 and line[0].isdigit() and line[1] in ".)"
            ):
                import re as _re
                m = _re.match(r'^(?:[-*]|\d+[.)]\s)\s*(.+)', line)
                if m:
                    name = m.group(1).strip().split()[0]  # First word
                    clean = name.replace("_", "").replace(".", "").replace(
                        "/", "").replace("-", "")
                    if clean and clean.isalnum():
                        names.append(name)
        # Remove duplicates, preserve order
        seen: set[str] = set()
        unique: list[str] = []
        for n in names:
            if n not in seen:
                seen.add(n)
                unique.append(n)
        return unique

    @staticmethod
    def _build_inspection_args(
        tool: object, resource_name: str, conn_args: dict,
    ) -> dict:
        """Build arguments for an inspection tool call.

        Uses the tool's input_schema to find the right parameter name
        for the resource identifier (e.g., 'table', 'path', 'repo').
        """
        args = dict(conn_args)
        schema = getattr(tool, "input_schema", {})
        props = schema.get("properties", {})
        required = schema.get("required", [])

        # Find the parameter that should receive the resource name
        # Prefer required params, then any non-connection param
        target_param = None
        for param_name in required:
            if param_name not in ("connection", "profile", "config"):
                target_param = param_name
                break
        if not target_param:
            for param_name in props:
                if param_name not in ("connection", "profile", "config"):
                    target_param = param_name
                    break
        if target_param:
            args[target_param] = resource_name
        return args

    # ── Relationship discovery ─────────────────────────────────────────────

    async def _discover_relationships(
        self,
        server_name: str,
        caps: object,
        resource_names: list[str],
        described_resources: dict[str, str],
        conn_args: dict,
    ) -> str:
        """Discover resource relationships generically.

        Uses the capabilities system — ZERO hardcoded DB logic:
        1. Try relationship_queries from capabilities (auto-detected or config)
        2. Fall back to column-name heuristic (works for any resource type)
        Returns formatted relationship context or empty string.
        """
        relationships: list[tuple[str, str, str, str]] = []

        # Try relationship queries from capabilities (provider-supplied)
        if caps.relationship_queries and caps.action_tools and caps.provider:
            action_tool = caps.action_tools[0]
            query_param = caps.provider.find_query_param(action_tool)
            if query_param:
                for query in caps.relationship_queries:
                    try:
                        result = await self.mcp_registry.call_tool(
                            server_name, action_tool.name,
                            {query_param: query, **conn_args},
                        )
                        if result and not result.is_error and result.content.strip():
                            relationships = self._parse_fk_result(result.content)
                            if relationships:
                                break
                    except Exception:
                        continue

        # Fallback: generic column-name heuristic
        if not relationships:
            relationships = self._infer_relationships_from_columns(
                resource_names, described_resources,
            )

        if not relationships:
            return ""

        lines = ["## Relationships (auto-discovered)"]
        for tbl, col, ref_tbl, ref_col in relationships:
            lines.append(f"- {tbl}.{col} → {ref_tbl}.{ref_col}")

        await self.send_status(
            f"Discovered {len(relationships)} relationships", "setup",
        )
        return "\n".join(lines)

    @staticmethod
    def _parse_fk_result(content: str) -> list[tuple[str, str, str, str]]:
        """Parse FK query results from markdown table or pipe-separated output.

        Expects 4 columns: table, column, ref_table, ref_column.
        Handles both markdown table format and plain pipe-separated.
        """
        results: list[tuple[str, str, str, str]] = []
        for line in content.splitlines():
            line = line.strip()
            if not line or "---" in line:
                continue
            cells = [c.strip() for c in line.split("|") if c.strip()]
            if len(cells) >= 4:
                # Skip header rows
                if cells[0].lower() in ("tbl", "table", "table_name"):
                    continue
                results.append((cells[0], cells[1], cells[2], cells[3]))
        return results

    @staticmethod
    def _infer_relationships_from_columns(
        resource_names: list[str],
        described_resources: dict[str, str],
    ) -> list[tuple[str, str, str, str]]:
        """Infer FK relationships from column naming patterns.

        For each column ending in '_id', checks if a matching table exists
        (singular or plural form).  Works even when FKs aren't declared.
        """
        table_set = {t.lower() for t in resource_names}
        relationships: list[tuple[str, str, str, str]] = []
        seen: set[tuple[str, str]] = set()

        for table_name, description in described_resources.items():
            columns = _parse_column_names_from_description(description)
            for col in columns:
                col_lower = col.lower()
                if not col_lower.endswith("_id"):
                    continue
                base = col_lower[:-3]  # "user_id" → "user"
                # Try singular, plural-s, plural-es forms
                for candidate in [base, base + "s", base + "es"]:
                    if candidate in table_set and candidate != table_name.lower():
                        key = (table_name.lower(), col_lower)
                        if key not in seen:
                            seen.add(key)
                            relationships.append(
                                (table_name, col, candidate, col_lower)
                            )
                        break
        return relationships

    async def _auto_execute_from_output(self, agent_output: str):
        """Extract actionable content from agent output and auto-execute.

        Uses the capabilities system to determine what patterns to look for
        (SQL, file paths, URLs, etc.) and which tool to execute them with.
        Generic replacement for _auto_execute_db_queries().
        """
        if not self.mcp_registry:
            return

        from agent_team.mcp.capabilities import extract_content

        caps_map = self.mcp_registry.get_capabilities()
        exec_log: list[dict] = []

        for server_name, caps in caps_map.items():
            if not caps.action_tools or not caps.extract_patterns:
                continue

            conn_args = self._get_server_connection_args(server_name)

            for pattern_key in caps.extract_patterns:
                extracted = extract_content(agent_output, pattern_key, caps.provider)
                if not extracted:
                    continue

                # Find the action tool whose schema matches this pattern
                target_tool = None
                for tool in caps.action_tools:
                    props = tool.input_schema.get("properties", {})
                    for pname in props:
                        if pname.lower() in (pattern_key, "query", "sql",
                                             "path", "file", "url", "command"):
                            target_tool = (tool, pname)
                            break
                    if target_tool:
                        break

                if not target_tool:
                    continue

                tool, param_name = target_tool
                await self.send_status(
                    f"Executing {pattern_key} via {tool.name}...", "query",
                )

                for content in extracted[:5]:  # Max 5 per pattern
                    content = content.strip()
                    if not content:
                        continue
                    try:
                        args = {param_name: content, **conn_args}
                        result = await self.mcp_registry.call_tool(
                            server_name, tool.name, args,
                        )
                        exec_log.append({
                            "tool": tool.name,
                            "arguments": {param_name: content[:100],
                                          **conn_args},
                            "result": result.content[:3000] if result else "",
                            "is_error": result.is_error if result else True,
                        })
                    except Exception as exc:
                        exec_log.append({
                            "tool": tool.name,
                            "arguments": {param_name: content[:100]},
                            "result": str(exc)[:500],
                            "is_error": True,
                        })

        if exec_log:
            await self.ws.send_json({
                "type": "tool_results",
                "agent": "PLANNER",
                "tools_executed": exec_log,
            })

    async def _discover_library_references(self) -> None:
        """Pre-verify external library refs before PLANNER generates.

        PLANNER is a one-shot generator; without this, it emits stale import
        paths, decorators, and connection types from training data and ships
        the hallucination to EXECUTOR. This pre-stage pulls candidate refs from
        the task + THINKER output via the library extractor, runs
        ``tavily_search`` for each, and stashes sanitized snippets as
        ``VERIFIED_REFERENCES`` so PLANNER sees authoritative material in
        prompt context.

        No-ops silently when Tavily isn't connected or no refs are found.
        """
        if not self.mcp_registry:
            return
        if "VERIFIED_REFERENCES" in self.phase_outputs:
            return

        from agent_team.agents.library_extractor import extract_library_refs
        from agent_team.mcp.sanitizer import sanitize_web_result

        thinker_out = (
            self.phase_outputs.get("STAGE_THINKER", "")
            or self.phase_outputs.get("THINKER", "")
        )
        refs = extract_library_refs(self.original_plan, thinker_out)
        if not refs:
            return

        await self.send_status(
            f"Pre-verifying {len(refs)} external reference(s)...", "plan",
        )

        # Build a short context hint from the task itself so Tavily can
        # match on what the user is actually trying to do, not on generic
        # "official docs" searches that land on tutorials/upgrade guides.
        task_hint = " ".join((self.original_plan or "").split())[:200]

        snippets: list[str] = []
        for ref in refs:
            # Dotted import paths already encode the answer — search for
            # "<path> import" to hit the API reference page directly.
            if "." in ref and not ref.startswith("google "):
                query = f"{ref} import api reference"
            else:
                query = f"{ref} python {task_hint}"
            try:
                result = await self.mcp_registry.call_tool_by_name(
                    "tavily_search",
                    {"query": query, "max_results": 5},
                )
            except Exception:
                continue
            if not result or result.is_error:
                continue
            body = sanitize_web_result(str(result.content))[:1500]
            snippets.append(f"## {ref}\n_query: `{query}`_\n{body}")

        if not snippets:
            return

        header = (
            "# VERIFIED REFERENCE MATERIAL\n"
            "Authoritative snippets from tavily_search. When your plan "
            "mentions any library covered below, cite inline with "
            "`[source: tavily_search]` and use ONLY the identifiers shown "
            "here. Anything external NOT covered must be tagged `[UNVERIFIED]`.\n"
        )
        self.phase_outputs["VERIFIED_REFERENCES"] = header + "\n\n".join(snippets)

    def _get_model_for_agent(self, agent_name: str) -> str | None:
        """The model for an agent with the source in use, or None for that
        source's own active model.

        Only ever a name the source itself knows: a name from another source
        is refused by it, whatever the key.
        """
        from agent_team.llm.registry import resolve_tier_model

        spec = AGENT_REGISTRY_MAP.get(agent_name)
        return resolve_tier_model("fast" if not spec or spec.model_tier == "fast" else "reasoning")

    async def run_agent(
        self, agent_name: str,
        intra_stage_outputs: dict[str, str] | None = None,
        extra_instruction: str = "",
        carry_on: tuple[str, str] | None = None,
    ) -> str:
        """Run a single agent and store its output.

        ``carry_on`` is (what the agent already wrote, what to tell it now):
        the agent sees its own unfinished answer and is asked to go on from it.
        """
        system_prompt = get_agent_prompt(agent_name, self.mode, complexity=self.complexity.value,
                                         spec=self.roster.acting(agent_name))
        # The agents that read the request first get a shorter rule: their
        # prompts decide whether to ask the user anything, so only the
        # language is named. Without it the request came back restated in
        # English, for a request in Chinese, once the user had answered.
        if not agent_name.startswith("ORCH"):
            system_prompt = f"{system_prompt}\n\n{LANGUAGE_RULE}"
        else:
            system_prompt = f"{system_prompt}\n\n{BRIEF_LANGUAGE_RULE}"

        # For MEDIUM/COMPLEX, append handoff format instructions
        if self.complexity != TaskComplexity.SIMPLE and agent_name in AGENT_REGISTRY_MAP:
            system_prompt += "\n\n" + HANDOFF_FORMAT

        # For COMPLEX tasks, inject subagent capability
        if self.complexity == TaskComplexity.COMPLEX and agent_name in AGENT_REGISTRY_MAP:
            system_prompt += "\n\n" + SUBAGENT_INSTRUCTION

        # Inject MCP tool descriptions into system prompt for agents that can use them
        spec = self.roster.spec(agent_name)
        mcp_stages = ("orchestrator", "thinker", "planner", "executor")
        mcp_legacy = ("ORCHESTRATOR", "THINKER", "PLANNER", "EXECUTOR")
        if self.mcp_tools_prompt:
            if (spec and spec.stage in mcp_stages) or agent_name in mcp_legacy:
                system_prompt += "\n\n" + self.mcp_tools_prompt

        # What this project asks of whoever works in it. In the instructions
        # rather than as a message, and inside the allowance the project's
        # files would otherwise use (see _read_project).
        if self.project is not None:
            project_block = self.project.block(agent_name, (
                self.original_plan,
                self.phase_outputs.get("STAGE_PLANNER") or self.phase_outputs.get("PLANNER") or "",
                self.phase_outputs.get("STAGE_EXECUTOR") or self.phase_outputs.get("EXECUTOR") or "",
            ))
            if project_block:
                system_prompt += "\n\n" + project_block

        temperature = MODE_TEMPERATURES.get(self.mode, 0.3)
        messages = build_context_for_agent(
            agent_name, self.phase_outputs, self.original_plan,
            memory_context=self.memory_context,
            patterns_context=self.patterns_context,
            intra_stage_outputs=intra_stage_outputs,
            project_context=self.project_snapshot.text if self.project_snapshot else "",
            max_work_tokens=self._work_allowance(),
        )

        # A review closes with what was done and whether it passed.
        if (spec and spec.stage == "reviewer") or agent_name == "REVIEWER":
            if not self.answers_in_words and not self.plan_only:
                system_prompt += "\n\n" + CHANGE_FORMAT
            system_prompt += "\n\n" + CLOSING_FORMAT
            if self.answers_in_words:
                system_prompt += "\n\n" + ANSWER_REVIEW_NOTE
        elif self.answers_in_words and (
            (spec and spec.stage == "planner") or agent_name == "PLANNER"
        ):
            system_prompt += "\n\n" + ANSWER_INSTRUCTION

        # What the user already answered, and whether this agent may still ask.
        may_ask = self._may_ask(agent_name)
        if may_ask:
            system_prompt += "\n\n" + QUESTIONS_FORMAT
        answered = clarifications_text(self.clarifications, may_ask)
        if answered:
            messages.insert(1, {"role": "system", "content": answered})

        display_name = self._name_of(agent_name)
        proceed_msg = f"Please proceed as {display_name}."
        if extra_instruction:
            proceed_msg += f"\n\n{extra_instruction}"
        # The agents that read the request first keep to its language already,
        # and what they are told decides whether they ask (see above).
        named_language = "" if agent_name.startswith("ORCH") else write_in(self.original_plan)
        if named_language:
            proceed_msg += f"\n\n{named_language}"
        messages.append({"role": "user", "content": proceed_msg})
        if carry_on:
            written_so_far, what_now = carry_on
            messages.append({"role": "assistant", "content": written_so_far})
            messages.append({"role": "user", "content": what_now})

        # Model routing: resolve model for this agent (parallel-safe, no global mutation)
        routed_model = self._get_model_for_agent(agent_name)

        # --- Tool feedback loop: stream → tool calls → see results → reason → repeat ---
        from agent_team.mcp.tool_executor import execute_tool_calls

        tool_round = 0
        while True:
            if tool_round == 0:
                # Round 0: stream to UI as usual
                watched = _Watched(self.emitter)
                output = await stream_llm(
                    system_prompt=system_prompt,
                    messages=messages,
                    emitter=watched,
                    agent_name=agent_name,
                    agent_color=AGENT_COLORS.get(agent_name, "#ffffff"),
                    temperature=temperature,
                    token_tracker=self.token_tracker,
                    display_name=display_name,
                    model_override=routed_model,
                )
                (self._failed_agents.add if watched.failed else self._failed_agents.discard)(agent_name)
            else:
                # Follow-up rounds: non-streaming for speed
                await self.send_status(
                    f"{display_name} processing tool results (round {tool_round})...",
                    "tool_feedback",
                )
                output = await call_llm(
                    system_prompt=system_prompt,
                    messages=messages,
                    temperature=temperature,
                    model_override=routed_model,
                )

            # Check for tool calls — exit loop if none
            if not (self.mcp_registry and "TOOL_CALL:" in output):
                break

            tool_round += 1
            if tool_round > MAX_TOOL_ROUNDS:
                break  # Safety cap

            try:
                updated_output, exec_log = await execute_tool_calls(
                    output, self.mcp_registry,
                )
                if not exec_log:
                    break
                output = updated_output
                await self.ws.send_json({
                    "type": "tool_results",
                    "agent": agent_name,
                    "tools_executed": exec_log,
                })
                # Feed tool results back to LLM as conversation continuation
                messages.append({"role": "assistant", "content": output})
                messages.append({"role": "user", "content": (
                    "Tool results are embedded above as TOOL_RESULT blocks. "
                    "Review the results and continue your analysis. "
                    "Make additional tool calls if needed, or provide your final output."
                )})
                # Token budget guard
                total_tokens = sum(
                    len(m.get("content", "")) // 4 for m in messages
                )
                if total_tokens > MAX_CONTEXT_TOKENS:
                    break
            except Exception:
                break
        # --- End tool feedback loop ---

        # Execute subagent requests (COMPLEX tasks only, max 1 per agent)
        if self.complexity == TaskComplexity.COMPLEX:
            subagent_tasks = self._parse_subagent_requests(output)
            if subagent_tasks:
                task = subagent_tasks[0]  # Limit to 1
                await self.send_status(
                    f"Subagent researching for {display_name}: {task['task'][:60]}...",
                    "subagent",
                )
                sub_result = await self._run_subagent(agent_name, task)
                # Let the agent integrate subagent results
                output = await stream_llm(
                    system_prompt=system_prompt,
                    messages=messages + [
                        {"role": "assistant", "content": output},
                        {"role": "user", "content": (
                            f"Your subagent research is complete:\n\n"
                            f"**Task:** {task['task']}\n"
                            f"**Results:**\n{sub_result}\n\n"
                            f"Integrate these findings into your final analysis."
                        )},
                    ],
                    emitter=self.emitter,
                    agent_name=f"{agent_name}_INTEGRATE",
                    agent_color=AGENT_COLORS.get(agent_name, "#ffffff"),
                    temperature=temperature,
                    token_tracker=self.token_tracker,
                    display_name=f"{display_name} (integrating)",
                    model_override=routed_model,
                )

        self.phase_outputs[agent_name] = output

        # Send agent output for session tracking
        await self.ws.send_json({
            "type": "agent_output",
            "agent": agent_name,
            "content": output[:2000],  # Cap to avoid huge payloads
        })

        return output

    async def finish_writing(self, agent_name: str, output: str, extra_instruction: str = "") -> str:
        """Have an executor carry on until the files it set out to write are written.

        A model often ends its turn after "Next: some/file", runs into its
        output limit in the middle of a file, or says it has created a file
        it never output. Each time the answer looks finished and the task
        would be handed over with files missing.
        Returns the whole answer, and stores it as the agent's output.
        """
        from agent_team.agents.continuation import (
            MAX_CONTINUATIONS, carry_on_instruction, files_named_in, join, made_progress,
            unfinished as owed,
        )

        # Files the request names and the project does not have are to be written.
        # One that exists already may be there only to be read.
        base = _resolve_base_dir(self.execution_path)
        expected = tuple(
            path for path in files_named_in(self.original_plan or "")
            if resolve_inside(base, path) is not None and not (base / path).exists()
        )

        def unfinished(text: str):
            return owed(text, expected)

        state = unfinished(output)
        for _ in range(MAX_CONTINUATIONS):
            if state is None:
                break
            # The page keeps writing in the agent's block instead of opening a new one.
            await self.ws.send_json({
                "type": "agent_continues", "agent": agent_name,
                "resumes": bool(state.cut_off), "next": state.missing,
            })
            more = await self.run_agent(
                agent_name, extra_instruction=extra_instruction,
                carry_on=(output, carry_on_instruction(state)),
            )
            if not more.strip():
                break
            output = join(output, more, state)
            await self.ws.send_json({"type": "agent_whole", "agent": agent_name, "content": output})
            if not made_progress(state, output):
                break   # asked, and nothing new came: asking again will not help
            state = unfinished(output)

        self.phase_outputs[agent_name] = output
        state = unfinished(output)
        if state is not None and (state.cut_off or state.announced):
            await self.send_status(
                f"Stopped before every file was written. Still missing: {state.missing}.",
                "execute",
            )
        elif state is not None:
            # It may have had a reason: say what happened, not that something broke.
            await self.send_status(
                f"The request names {state.missing}, and the answer does not write "
                f"{'it' if len(state.unwritten) == 1 else 'them'}.",
                "execute",
            )
        return output

    async def fix_after_review(self, graph, exec_out: str) -> str:
        """Have the executor fix what the review asked for, then have it checked.

        Without this a run whose review ends in NEEDS WORK is handed over
        as it is, with nobody acting on the review. One round only: a
        second review that still objects is reported, not argued with.
        Returns the executor's output to write files from.
        """
        review = self.phase_outputs.get("STAGE_REVIEWER") or ""
        if (
            self.plan_only or not exec_out or not review
            or self.fix_loop_count >= REVIEW_FIX_ROUNDS
            or parse_closing(review)["verdict"] != "needs_work"
        ):
            return exec_out
        nodes = list(graph.nodes.values())
        executor = next((n.config.agent_id for n in reversed(nodes)
                         if n.config.stage == "executor" and not n.config.is_synthesis), None)
        reviewer = next((n.config.agent_id for n in reversed(nodes)
                         if n.config.stage == "reviewer"), None)
        if not executor or not reviewer:
            return exec_out

        self.fix_loop_count += 1
        await self.send_status("The review asked for changes: one more round to fix them.", "fix")
        revision = await self.run_agent(
            executor, carry_on=(exec_out, FIX_INSTRUCTION.format(review=review)),
        )
        if not revision.strip():
            self.phase_outputs[executor] = exec_out
            return exec_out
        # The first answer and the revision together are what gets written;
        # a file output twice is written as revised.
        fixed = await self.finish_writing(executor, f"{exec_out}\n\n{revision}")
        self.phase_outputs["STAGE_EXECUTOR"] = self.phase_outputs["EXECUTOR"] = fixed

        results = await self.check_the_work(fixed)
        recheck = await self.run_agent(
            reviewer,
            extra_instruction=f"{RECHECK_INSTRUCTION.format(review=review, revision=revision)}\n\n{results}".strip(),
        )
        if recheck.strip():
            self.first_changes = parse_changes(review)
            self.phase_outputs["STAGE_REVIEWER"] = recheck
        return fixed

    async def revise_answer_after_review(self, graph, answer: str) -> str:
        """Have the answer written again when its review asked for changes.

        For a run with no executor (a question, a brainstorm): the planning
        stage wrote what the user reads. Without this the run ends on
        "needs work" with nobody acting on it. One round only; the new answer
        replaces the first. Returns the answer the run ends with.
        """
        review = self.phase_outputs.get("STAGE_REVIEWER") or ""
        if (
            not answer or not review
            or self.fix_loop_count >= REVIEW_FIX_ROUNDS
            or parse_closing(review)["verdict"] != "needs_work"
        ):
            return answer
        nodes = list(graph.nodes.values())
        planners = [n for n in nodes if n.config.stage == "planner"]
        writer = next((n.config.agent_id for n in planners if n.config.is_synthesis), None) \
            or next((n.config.agent_id for n in reversed(planners)), None)
        reviewer = next((n.config.agent_id for n in reversed(nodes)
                         if n.config.stage == "reviewer"), None)
        if not writer or not reviewer:
            return answer

        self.fix_loop_count += 1
        await self.send_status("The review asked for changes: the answer is written once more.", "fix")
        revision = (await self.run_agent(
            writer, carry_on=(answer, ANSWER_FIX_INSTRUCTION.format(review=review)),
        )).strip()
        if not revision:
            self.phase_outputs[writer] = answer
            return answer
        self.phase_outputs["STAGE_PLANNER"] = self.phase_outputs["PLANNER"] = revision

        recheck = await self.run_agent(
            reviewer,
            extra_instruction=ANSWER_RECHECK_INSTRUCTION.format(review=review, revision=revision),
        )
        if recheck.strip():
            self.phase_outputs["STAGE_REVIEWER"] = recheck
        return revision

    def _parse_subagent_requests(self, output: str) -> list[dict]:
        """Parse ---SUBAGENT_REQUEST--- blocks from agent output."""
        requests = []
        for m in re.finditer(
            r"---SUBAGENT_REQUEST---\s*\n(.*?)---END_SUBAGENT_REQUEST---",
            output, re.DOTALL,
        ):
            block = m.group(1).strip()
            task = {}
            for line in block.splitlines():
                line = line.strip()
                if line.startswith("task:"):
                    task["task"] = line.split(":", 1)[1].strip()
                elif line.startswith("focus:"):
                    task["focus"] = line.split(":", 1)[1].strip()
            if task.get("task"):
                requests.append(task)
                if len(requests) >= MAX_SUBAGENTS_PER_AGENT:
                    break
        return requests

    async def _run_subagent(self, parent_agent: str, task: dict) -> str:
        """Run a lightweight subagent — uses fast model, no streaming, no tools."""
        parent_name = self._name_of(parent_agent)
        focus = task.get("focus", task["task"])

        result = await call_llm(
            system_prompt=(
                f"You are a focused research assistant working for {parent_name}. "
                f"Your job: {focus}\n\n"
                f"Be concise and factual. Return only the relevant findings."
            ),
            messages=[{"role": "user", "content": task["task"]}],
            temperature=0.2,
            model_override=_fast_model(),
        )
        return result

    def needs_user_input(self, output: str) -> str | None:
        questions = parse_questions(output)
        return questions_as_text(questions) if questions else None

    def _may_ask(self, agent_name: str) -> bool:
        """Whether this agent may still stop the task to ask the user.

        Only the stages that settle what to build may ask, each at most
        once, within the task's overall limit.
        """
        stage = self._get_stage_name([agent_name])
        return (
            stage in ASKING_STAGES
            and stage not in self._asked_stages
            and len(self.clarifications) < MAX_QUESTION_ROUNDS
        )

    def needs_fix(self, output: str) -> list[str]:
        fixes = []
        for marker in ("FIX_REQUIRED:", "REVISION_REQUIRED:"):
            match = re.search(rf"{marker}\n(.*?)(?:\n\u2192|\Z)", output, re.DOTALL)
            if match:
                for line in match.group(1).strip().split("\n"):
                    line = line.strip().lstrip("- ")
                    if line:
                        fixes.append(line)
        return fixes

    async def handle_user_question(
        self, output: str, agent_name: str, extra_instruction: str = "",
    ) -> bool:
        """Put an agent's questions to the user, then let the agent redo its work.

        Returns True if the agent ran again with the answers. Agents of one
        stage run side by side and may all ask: the first one to get here
        asks, and the others are only re-run with what the user answered.
        """
        questions = parse_questions(output)
        if not questions:
            return False
        stage = self._get_stage_name([agent_name])
        async with self._question_lock:
            if stage in self._asked_stages:
                pass  # a colleague asked while this agent was working
            elif not self._may_ask(agent_name):
                return False  # nothing more may be asked: go on with what it assumed
            else:
                self._asked_stages.add(stage)
                await self.ws.send_json({
                    "type": "waiting_for_user",
                    "question": questions_as_text(questions),
                    "questions": questions,
                    "agent": agent_name,
                    "display_name": self._name_of(agent_name),
                })
                data = json.loads(await self.ws.receive_text())
                self.clarifications.append({
                    "agent": agent_name,
                    "questions": questions,
                    "answer": str(data.get("content", "")),
                })
                await self.send_status("Got your answers. Continuing with them.", "intake")
        await self.run_agent(agent_name, extra_instruction=extra_instruction)
        return True

    @staticmethod
    def _work_allowance() -> int:
        """How much of what was built a reviewer is shown, in (rough) tokens.

        All of it, in practice. A model on this computer has a small window
        and is kept to what fits.
        """
        from agent_team.llm.registry import get_active_provider_name
        return 24_000 if get_active_provider_name() in ("ollama", "huggingface") else 120_000

    async def announce_stage(self, stage: str) -> None:
        """Say which stage is at work. A model can think for minutes before its first word."""
        await self.ws.send_json({"type": "stage", "stage": stage})

    async def settle_plan(self, graph) -> bool:
        """Show the user the plan and wait for what they decide. True: go on and build.

        False ends the run at the plan: the user wants no more than that, or
        the planner's model could not be used, and the stages that follow
        would only fail in the same way. Anything but PLAN_ACCEPTED and
        PLAN_KEPT is what they want changed: the planner writes the plan
        again with it, and the new plan is shown in turn.
        """
        node = graph.stage_node("planner")
        if not self.confirm_plan or node is None:
            return True
        while True:
            plan = (node.output or "").strip()
            if not plan and node.config.agent_id in self._failed_agents:
                await self._end_at("planner")
                return False
            question = "The plan is ready. Build it?" if plan else "No plan was written. Build without one?"
            choices = [PLAN_ACCEPTED, PLAN_KEPT] if plan else [PLAN_ACCEPTED]
            asked = [{"id": "q1", "text": question, "multi": False, "options": choices}]
            await self.ws.send_json({
                "type": "waiting_for_user",
                "about": "plan",
                "question": question,
                "questions": asked,
                "agent": node.config.agent_id,
            })
            wish = str(json.loads(await self.ws.receive_text()).get("content", "")).strip()
            if not wish or wish.lower() == PLAN_ACCEPTED.lower():
                return True
            if plan and wish.lower() == PLAN_KEPT.lower():
                self.plan_only = True       # from here on, a run that was asked for a plan
                await self._end_at("planner")
                return False
            # Kept with the other answers, so the builder and the reviewer know of it too.
            self.clarifications.append({
                "agent": node.config.agent_id,
                "questions": [{"id": "q1", "text": "What should change in the plan?", "multi": False, "options": []}],
                "answer": wish,
            })
            await self.announce_stage("planner")
            again = await self.run_agent(
                node.config.agent_id,
                extra_instruction=PLAN_CHANGE_INSTRUCTION.format(plan=plan or "(none)", wish=wish),
            )
            if again.strip():       # a planner that failed leaves the plan as it was
                node.output = again
                for key in ("PLANNER", "STAGE_PLANNER"):
                    self.phase_outputs[key] = again

    async def _end_at(self, stage: str) -> None:
        """This stage is the run's last: its words are the result, and the page drops the rest."""
        if stage in self._stage_names:
            self._stage_names = self._stage_names[: self._stage_names.index(stage) + 1]
            await self.ws.send_json({"type": "stages", "stages": self._stage_names})

    # -- The project's tests, run before the review -----------------------------

    async def settle_tests(self) -> None:
        """Ask about running the tests while the user is still here to answer.

        Only when there will probably be some; otherwise check_the_work asks
        if the executor turns out to have written any.
        """
        if self.tests is None or self.tests.get() or not sandbox_works():
            return
        plan = self.phase_outputs.get("STAGE_PLANNER") or self.phase_outputs.get("PLANNER") or ""
        likely = bool(_SPEAKS_OF_TESTS.search(f"{self.original_plan}\n{plan}"))
        if likely or await asyncio.to_thread(may_have_tests, _resolve_base_dir(self.execution_path)):
            await self._ask_about_tests()

    async def _ask_about_tests(self) -> bool:
        question = "May this project's tests be run before each review?"
        await self.ws.send_json({
            "type": "waiting_for_user",
            "about": "tests",
            "question": question,
            "questions": [{"id": "q1", "text": question, "multi": False,
                           "options": [TESTS_ALLOWED, TESTS_REFUSED]}],
            "agent": "REV_QUINN",
            "display_name": self.roster.lead("reviewer").name,
        })
        answer = str(json.loads(await self.ws.receive_text()).get("content", "")).strip()
        allowed = answer.lower() == TESTS_ALLOWED.lower()
        self.tests.set("yes" if allowed else "no")
        return allowed

    def _artifacts_in(self, output: str) -> list:
        """What an executor's answer holds: each file once, as last written."""
        from agent_team.domains.base import latest_of_each_file, with_written_files
        return latest_of_each_file(with_written_files(self._domain.parse_output(output), output))

    async def check_the_work(self, output: str) -> str:
        """Run the project's tests on what the executor wrote.

        Returns what the reviewer is told about it: nothing for a run that
        wrote no files, or that has nobody to ask.
        """
        if self.tests is None or self._domain is None or not output:
            return ""
        files = {a.file_path: a.content for a in self._artifacts_in(output)
                 if a.file_path and a.content.strip()}
        if not files:
            return ""
        if not sandbox_works():
            report = TestReport("not_run", reason="no_sandbox")
        else:
            async with TestRun(_resolve_base_dir(self.execution_path), files,
                               original=self.tests.original) as run:
                if run.problem is not None:
                    report = run.problem
                elif (self.tests.get() or ("yes" if await self._ask_about_tests() else "no")) != "yes":
                    report = TestReport("not_run", reason="refused")
                else:
                    await self.ws.send_json({"type": "tests", "status": "running"})
                    report = await run.run()
        await self.ws.send_json({"type": "tests", **report.to_dict()})
        return for_reviewer(report)

    # -- Multi-agent stage methods (MEDIUM/COMPLEX) ----------------------------

    def _stage_without_result(self) -> str | None:
        """The stage whose words are the run's result, when it said nothing.

        An agent that fails along the way is shown where it failed, and the
        stages after it carry on. The run only has nothing to show when the
        stage that produces the result came out empty: the executor, or the
        last stage before the review when nothing is built.
        """
        stages = [s for s in self._stage_names if s != "reviewer"]
        if not stages:
            return None
        stage = "executor" if "executor" in stages else stages[-1]
        if self._graph is not None:
            spoke = any(
                (node.output or "").strip()
                for node in self._graph.nodes.values() if node.config.stage == stage
            )
        else:
            spoke = bool((
                self.phase_outputs.get(f"STAGE_{stage.upper()}")
                or self.phase_outputs.get(stage.upper()) or ""
            ).strip())
        return None if spoke else stage

    def _get_stage_name(self, agent_ids: list[str]) -> str:
        """Determine the stage name from agent IDs."""
        for aid in agent_ids:
            spec = AGENT_REGISTRY_MAP.get(aid)
            if spec:
                return spec.stage
        # Legacy agent — infer stage from name
        first = agent_ids[0]
        for stage in ("orchestrator", "thinker", "planner", "executor", "reviewer"):
            if stage.upper() in first.upper():
                return stage
        return "unknown"

    async def run_stage(self, agent_ids: list[str], stage_name: str) -> dict[str, str]:
        """Run a pipeline stage with 1+ agents.

        Parallel think → discuss → synthesis model:
        - Phase 1: All agents run in parallel, independently
        - Phase 2: All agents see everyone's Phase 1 output, discuss in parallel
        - Phase 3: Lead agent synthesizes all discussion outputs
        For single-agent stages, runs directly without discussion.
        """
        phase_label = {
            "orchestrator": "Understanding your request",
            "thinker": "Deep analysis",
            "planner": "Planning",
            "executor": "Producing output",
            "reviewer": "Quality review",
        }.get(stage_name, stage_name.title())
        agent_names = ', '.join(
            self.roster.spec(a).name for a in agent_ids if a in AGENT_REGISTRY_MAP
        )
        await self.send_status(f"{phase_label} ({agent_names})...", stage_name)

        if len(agent_ids) == 1:
            output = await self.run_agent(agent_ids[0])
            # Check if agent needs user input before proceeding
            await self.handle_user_question(output, agent_ids[0])
            output = self.phase_outputs.get(agent_ids[0], output)
            self.phase_outputs[f"STAGE_{stage_name.upper()}"] = output
            return {agent_ids[0]: output}

        # === Phase 1: Parallel independent thinking ===
        await self.send_status(
            f"{phase_label} — parallel thinking ({agent_names})...", stage_name,
        )

        async def _run_think(aid: str) -> tuple[str, str]:
            out = await self.run_agent(aid)
            return aid, out

        think_results = await asyncio.gather(*[_run_think(aid) for aid in agent_ids])
        think_outputs: dict[str, str] = {aid: out for aid, out in think_results}

        # Handle user questions sequentially after parallel phase completes
        for aid, out in think_outputs.items():
            await self.handle_user_question(out, aid)
            think_outputs[aid] = self.phase_outputs.get(aid, out)

        # === Phase 2: Parallel discussion — each agent sees all Phase 1 outputs ===
        await self.send_status(
            f"{phase_label} — discussion round ({agent_names})...", stage_name,
        )

        all_perspectives = "\n\n---\n\n".join(
            f"[{self.roster.spec(aid).name}]:\n{out}"
            for aid, out in think_outputs.items()
        )

        async def _run_discuss(aid: str) -> tuple[str, str]:
            out = await self.run_agent(
                aid,
                extra_instruction=(
                    "Your colleagues have completed their independent analysis. "
                    "Review all perspectives below. Be concise — only address "
                    "disagreements, gaps, and strengthen the strongest ideas.\n\n"
                    f"All perspectives:\n{all_perspectives}"
                ),
            )
            return aid, out

        discuss_results = await asyncio.gather(
            *[_run_discuss(aid) for aid in agent_ids],
        )
        discussion_outputs: dict[str, str] = {aid: out for aid, out in discuss_results}

        # === Phase 3: Synthesis ===
        synth = await self._synthesize_stage(agent_ids[0], discussion_outputs, stage_name)
        self.phase_outputs[f"STAGE_{stage_name.upper()}"] = synth
        return discussion_outputs

    async def _synthesize_stage(
        self, lead_agent_id: str, outputs: dict[str, str], stage_name: str,
    ) -> str:
        """Synthesize multiple agent outputs into a single stage output."""
        spec = self.roster.spec(lead_agent_id)
        if not spec:
            # Fallback: just concatenate
            return "\n\n".join(outputs.values())

        await self.send_status(f"Synthesizing {stage_name} perspectives...", stage_name)

        # Build the perspectives text
        perspectives = []
        for aid, out in outputs.items():
            perspectives.append(f"[{self._name_of(aid)}]:\n{out}")
        perspectives_text = "\n\n---\n\n".join(perspectives)

        synth_output = await self.run_agent(
            lead_agent_id,
            extra_instruction=(
                f"{SYNTHESIS_PROMPT}\n\n"
                f"The individual perspectives:\n\n{perspectives_text}"
            ),
        )
        return synth_output

    def _parse_handoff(self, output: str) -> dict | None:
        """Parse structured handoff block from stage output."""
        m = re.search(
            r"---HANDOFF---\s*\n(.*?)---END_HANDOFF---",
            output,
            re.DOTALL,
        )
        if not m:
            return None
        block = m.group(1)
        result: dict = {"status": "pass", "flags": [], "questions_for_user": []}
        for line in block.strip().splitlines():
            line = line.strip()
            if line.startswith("status:"):
                result["status"] = line.split(":", 1)[1].strip()
            elif line.startswith("flags:"):
                val = line.split(":", 1)[1].strip().strip("[]")
                result["flags"] = [f.strip() for f in val.split(",") if f.strip()]
            elif line.startswith("questions_for_user:"):
                val = line.split(":", 1)[1].strip().strip("[]")
                result["questions_for_user"] = [q.strip() for q in val.split(",") if q.strip()]
        return result

    async def _handle_stage_handoff(self, stage_name: str) -> bool:
        """Check handoff status after a stage. Returns True if pipeline should re-loop."""
        stage_key = f"STAGE_{stage_name.upper()}"
        output = self.phase_outputs.get(stage_key, "")
        handoff = self._parse_handoff(output)

        # Always show handoff status in CLI
        status = handoff["status"] if handoff else "pass"
        flags = handoff.get("flags", []) if handoff else []
        flag_text = f" (flags: {', '.join(flags)})" if flags else ""
        await self.ws.send_json({
            "type": "status",
            "phase": "handoff",
            "message": f"✅ {stage_name.title()} → PASS{flag_text}" if status == "pass"
                       else f"🚫 {stage_name.title()} → BLOCKED{flag_text}",
        })

        if not handoff or status == "pass":
            return False

        # Blocked — check for user questions
        questions = handoff.get("questions_for_user", [])
        if questions:
            asked = [
                {"id": f"q{i}", "text": str(q), "multi": False, "options": []}
                for i, q in enumerate(questions[:MAX_QUESTIONS], start=1)
            ]
            await self.ws.send_json({
                "type": "waiting_for_user",
                "question": questions_as_text(asked),
                "questions": asked,
                "agent": stage_name,
            })
            user_reply = await self.ws.receive_text()
            data = json.loads(user_reply)
            # Kept with the other answers, so the re-run stage is shown it.
            self.clarifications.append({
                "agent": stage_name, "questions": asked, "answer": str(data.get("content", "")),
            })
            return True  # Re-run this stage

        # Blocked without questions — re-loop to target stage
        target = RELOOP_TARGETS.get(stage_name)
        if target and self.reloop_count < MAX_FIX_LOOPS:
            self.reloop_count += 1
            flags = ", ".join(handoff.get("flags", ["unspecified"]))
            await self.send_status(
                f"{stage_name.title()} blocked ({flags}) — looping back to {target}...",
                stage_name,
            )
            return True  # Caller handles re-loop
        return False

    # -- Legacy single-agent stage handlers (used by SIMPLE tasks) -------------

    async def run_orchestrator(self):
        await self.send_status(f"Phase 1: Understanding your request ({self.mode.value} mode)...", "intake")
        output = await self.run_agent("ORCHESTRATOR")
        await self.handle_user_question(output, "ORCHESTRATOR")

    async def run_thinker(self):
        await self.send_status("Phase 2: Deep analysis...", "think")
        await self.run_agent("THINKER")

    async def run_debate(self):
        """Run a debate between THINKER and CHALLENGER for higher accuracy."""
        await self.send_status("Phase 2b: Agent debate — challenging analysis...", "debate")

        # CHALLENGER reviews THINKER's output
        thinker_output = self.phase_outputs.get("THINKER", "")
        if not thinker_output:
            return

        # Run challenger with model_override (parallel-safe)
        temperature = MODE_TEMPERATURES.get(self.mode, 0.3)
        challenge_messages = [
            {"role": "user", "content": self.original_plan},
            {"role": "assistant", "content": thinker_output},
            {"role": "user", "content": "Please critically review the above analysis. Find weaknesses, gaps, and suggest improvements."},
        ]

        challenger_output = await stream_llm(
            system_prompt=DEBATE_CHALLENGER_PROMPT,
            messages=challenge_messages,
            emitter=self.emitter,
            agent_name="CHALLENGER",
            agent_color="#ff6b6b",
            temperature=temperature + 0.1,
            token_tracker=self.token_tracker,
            model_override=self._get_model_for_agent("CHALLENGER"),
        )
        self.phase_outputs["CHALLENGER"] = challenger_output

        await self.ws.send_json({
            "type": "agent_output",
            "agent": "CHALLENGER",
            "content": challenger_output[:2000],
        })

        # THINKER responds to challenges
        await self.send_status("Phase 2c: Refining analysis based on debate...", "debate")

        response_messages = [
            {"role": "user", "content": self.original_plan},
            {"role": "assistant", "content": thinker_output},
            {"role": "user", "content": f"A critical reviewer has raised these challenges:\n\n{challenger_output}\n\nPlease respond to each challenge and produce a refined analysis."},
        ]

        refined_output = await stream_llm(
            system_prompt=DEBATE_RESPONSE_PROMPT,
            messages=response_messages,
            emitter=self.emitter,
            agent_name="THINKER_REFINED",
            agent_color="#c084fc",
            temperature=temperature,
            token_tracker=self.token_tracker,
            model_override=self._get_model_for_agent("THINKER_REFINED"),
        )

        # Replace THINKER output with refined version
        self.phase_outputs["THINKER"] = refined_output

        await self.ws.send_json({
            "type": "agent_output",
            "agent": "THINKER_REFINED",
            "content": refined_output[:2000],
        })

    async def run_planner(self):
        await self.send_status("Phase 3: Planning...", "plan")
        await self._discover_library_references()
        output = await self.run_agent("PLANNER")
        await self.handle_user_question(output, "PLANNER")

        # Save plan
        first_line = next((ln.strip() for ln in output.splitlines() if ln.strip()), "")
        title = first_line[:100] if first_line else "Agent Team Plan"
        save_plan_markdown(title=title, plan_text=output,
                          execution_path=self.execution_path, mode=self.mode.value)

        # Scaffold paths (only in coding/execution modes, skip during plan_only)
        if self.mode in (AgentMode.CODING, AgentMode.EXECUTION) and not self.plan_only:
            await self.send_status("Checking plan paths...", "plan")
            created, existing = scaffold_plan_paths(output, execution_path=self.execution_path)
            if existing:
                existing_list = "\n".join(f"  - {p}" for p in existing)
                question = f"These files exist:\n{existing_list}\n\noverwrite / skip / abort?"
                await self.ws.send_json({
                    "type": "waiting_for_user",
                    "question": question,
                    "questions": [{
                        "id": "q1", "text": question, "multi": False,
                        "options": ["Overwrite", "Skip", "Abort"],
                    }],
                    "agent": "PLANNER",
                })
                user_reply = await self.ws.receive_text()
                data = json.loads(user_reply)
                choice = data.get("content", "overwrite").strip().lower()
                if choice.startswith("abort"):
                    await self.ws.send_json({"type": "complete", "message": "Aborted."})
                    raise WebSocketDisconnect()
                self.phase_outputs["_existing_file_choice"] = choice
            if created:
                await self.send_status(f"Scaffolded {len(created)} path(s).", "plan")

        # Auto-execute SQL if MCP db tools are available
        if self.mcp_registry:
            await self._auto_execute_from_output(output)

    async def _read_project(self, request: str) -> None:
        """Show the agents the files already in the task's folder.

        Only for a task that was given a folder: without one, files go to
        the default output folder, which is not a project.
        """
        if not self.execution_path:
            return
        try:
            from agent_team.config import PROJECT_CONTEXT_MAX_TOKENS
            from agent_team.files.snapshot import build_project_snapshot

            # The project's rules and brief come out of the same allowance.
            project = getattr(self, "project", None)
            reserved = project.reserved_tokens() if project is not None else 0
            snapshot = await asyncio.to_thread(
                build_project_snapshot, _resolve_base_dir(self.execution_path), request,
                max(PROJECT_CONTEXT_MAX_TOKENS - reserved, PROJECT_CONTEXT_MAX_TOKENS // 2),
            )
        except Exception as exc:  # reading the folder must never stop a task
            await self.send_status(f"Could not read the project folder: {exc}", "project")
            return
        self.project_snapshot = snapshot
        if not snapshot.listed:
            await self.send_status("The project folder is empty.", "setup")
            return
        message = (
            f"Read the project: {snapshot.listed} file{'s' if snapshot.listed != 1 else ''}, "
            f"{len(snapshot.shown)} shown to the agents in full"
        )
        if snapshot.not_shown:
            message += f", {len(snapshot.not_shown)} not shown"
        await self.send_status(message + ".", "project")

    async def _report_changes(self) -> None:
        """Say what the run changed: the reviewer's words, with what the program counted beside them."""
        if not self.held_before:
            return
        said = parse_changes(self.phase_outputs.get("STAGE_REVIEWER") or self.phase_outputs.get("REVIEWER") or "")
        if not said["changes"] and self.first_changes:
            said = self.first_changes
        try:
            facts = await asyncio.to_thread(measure, _resolve_base_dir(self.execution_path), self.held_before)
        except Exception as exc:    # the work itself is done and written: a missing report must not fail it
            await self.send_status(f"The change report could not be made: {type(exc).__name__}", "report")
            return
        if not facts:
            return
        changes = [{"what": c["what"], "why": c["why"], "places": locate(c["where"], facts["files"])}
                   for c in said["changes"]]
        # That tests were written is said where the tests are, unless tests were all there was to do.
        work = [c for c in changes if not c["places"] or not all(is_test_file(p["path"]) for p in c["places"])]
        await self.ws.send_json({
            "type": "change_report", **facts, "affects": said["affects"], "try": said["try"],
            "changes": work or changes,
        })

    async def _warn_about_unseen_rewrites(self, replaced_paths) -> None:
        """Say so when a file was replaced by agents that never saw all of it."""
        if self.project_snapshot is None:
            return
        base = _resolve_base_dir(self.execution_path)
        unseen = []
        for path in replaced_paths:
            try:
                relative = Path(path).resolve().relative_to(base).as_posix()
            except ValueError:
                continue
            if not self.project_snapshot.saw_in_full(relative):
                unseen.append(relative)
        if unseen:
            await self.send_status(
                "Warning: rewritten without the agents having seen the whole file: "
                + ", ".join(unseen) + ". Check these changes line by line.",
                "execute",
            )

    async def _write_executor_files(self, executor_output: str):
        """Write files from executor output to disk (shared by legacy and named pipeline)."""
        if self.mode not in (AgentMode.CODING, AgentMode.EXECUTION):
            return
        skip_existing = self.phase_outputs.get("_existing_file_choice", "overwrite").startswith("skip")
        changes = extract_and_write_files(
            executor_output, execution_path=self.execution_path,
            skip_existing=skip_existing,
            planner_output=self.phase_outputs.get("PLANNER", "") or self.phase_outputs.get("STAGE_PLANNER", ""),
        )
        if not changes:
            await self.send_status(
                "Warning: EXECUTOR output did not contain recognizable file blocks.",
                "execute",
            )
        for change in changes:
            self.held_before.setdefault(change.path, change.old)
        if changes:
            base = _resolve_base_dir(self.execution_path)
            await self.ws.send_json({
                "type": "file_changes",
                "files": [
                    {"path": str(c.path), "is_new": c.is_new, "diff": c.diff, "preview": c.preview}
                    for c in changes
                ],
                "base_dir": str(base),
            })
            await self.send_status(f"Wrote {len(changes)} file(s).", "execute")
            await self._warn_about_unseen_rewrites(c.path for c in changes if not c.is_new)

        if self.mode == AgentMode.EXECUTION:
            commands = extract_run_commands(executor_output)
            if commands:
                await self.send_status("Running commands...", "execute")
                from agent_team.security.sandbox import SandboxExecutor
                sandbox = SandboxExecutor(workspace=_resolve_base_dir(self.execution_path))
                results = []
                for desc, cmd in commands:
                    await self.send_status(f"Executing: {desc}", "execute")
                    stdout, stderr, code = await sandbox.execute(cmd)
                    results.append(f"## {desc}\nExit code: {code}\nStdout: {stdout}\nStderr: {stderr}")
                self.phase_outputs["EXECUTION_RESULTS"] = "\n\n".join(results)

    async def run_executor(self):
        """Legacy executor handler for SIMPLE pipeline."""
        await self.send_status("Phase 4: Producing output...", "execute")
        executor_output = await self.run_agent("EXECUTOR")
        executor_output = await self.finish_writing("EXECUTOR", executor_output)
        self.phase_outputs["EXECUTOR"] = executor_output
        await self._write_executor_files(executor_output)

    async def run_reviewer(self):
        await self.send_status("Phase 5: Quality review...", "verify")
        reviewer_output = await self.run_agent("REVIEWER")

        # Check for fix requirements (only in coding/execution modes)
        if self.mode in (AgentMode.CODING, AgentMode.EXECUTION):
            fixes = self.needs_fix(reviewer_output)
            if fixes and self.fix_loop_count < MAX_FIX_LOOPS:
                self.fix_loop_count += 1
                await self.send_status(
                    f"Fixes needed -- loop {self.fix_loop_count}/{MAX_FIX_LOOPS}...", "verify"
                )
                # Capture original output for error learning
                original_executor = self.phase_outputs.get("EXECUTOR", "")

                fix_context = "FIXES NEEDED:\n" + "\n".join(f"- {f}" for f in fixes)
                self.phase_outputs["EXECUTOR"] = original_executor + f"\n\n{fix_context}"
                await self.run_executor()

                # Extract error patterns from this fix loop (best-effort)
                try:
                    from agent_team.learning.extractor import extract_error_patterns
                    await extract_error_patterns(
                        reviewer_output=reviewer_output,
                        executor_original=original_executor,
                        executor_fixed=self.phase_outputs.get("EXECUTOR", ""),
                        user_plan=self.original_plan,
                    )
                except Exception:
                    pass

                await self.run_reviewer()  # Re-review

    async def _run_legacy_pipeline(self, user_plan: str):
        """Legacy pipeline loop — iterates static phase orders. Preserved for fallback."""
        if self.complexity == TaskComplexity.SIMPLE:
            full_phase_order = list(SIMPLE_PHASE_ORDER.get(
                self.mode, SIMPLE_PHASE_ORDER[AgentMode.CODING]
            ))
        elif self.complexity == TaskComplexity.MEDIUM:
            full_phase_order = list(MEDIUM_PHASE_ORDER.get(
                self.mode, MEDIUM_PHASE_ORDER[AgentMode.CODING]
            ))
        else:
            full_phase_order = list(COMPLEX_PHASE_ORDER.get(
                self.mode, COMPLEX_PHASE_ORDER[AgentMode.CODING]
            ))

        full_phase_order = self.roster.staff(full_phase_order)

        _exec_rev_ids = {"EXECUTOR", "EXEC_KAI", "EXEC_DEV", "EXEC_SAGE",
                         "REVIEWER", "REV_QUINN", "REV_LENA"}
        if self.reuse_plan and self.prior_phase_outputs:
            self.phase_outputs.update(self.prior_phase_outputs)
            phase_order = [g for g in full_phase_order
                           if _exec_rev_ids.intersection(g)]
            if not phase_order:
                phase_order = [["EXECUTOR"], ["REVIEWER"]]
        elif self.plan_only:
            phase_order = [g for g in full_phase_order
                           if not _exec_rev_ids.intersection(g)]
        else:
            phase_order = full_phase_order
        self.answers_in_words = not self.plan_only and not any(
            agent.startswith("EXEC") for group in phase_order for agent in group
        )
        self._stage_names = [self._get_stage_name(group) for group in phase_order]
        self._graph = None

        await self.ws.send_json({
            "type": "status",
            "phase": "complexity",
            "message": f"Task complexity: {self.complexity.value.upper()} → {len(phase_order)} phases",
        })

        _LEGACY_HANDLERS = {
            "ORCHESTRATOR": self.run_orchestrator,
            "THINKER": self.run_thinker,
            "PLANNER": self.run_planner,
            "EXECUTOR": self.run_executor,
            "REVIEWER": self.run_reviewer,
        }

        for phase_group in phase_order:
            is_named = any(a in AGENT_REGISTRY_MAP for a in phase_group)

            if is_named:
                stage_name = self._get_stage_name(phase_group)
                if stage_name == "planner":
                    await self._discover_library_references()
                await self.run_stage(phase_group, stage_name)
                if stage_name == "planner":
                    plan_out = self.phase_outputs.get("STAGE_PLANNER", "")
                    if plan_out:
                        self.phase_outputs["PLANNER"] = plan_out
                        self.original_plan_output = plan_out
                        if not self.plan_only:
                            scaffold_plan_paths(plan_out, execution_path=self.execution_path)
                        save_plan_markdown(
                            title=next((ln for ln in plan_out.splitlines() if ln.strip()), "Plan"),
                            plan_text=plan_out,
                            execution_path=self.execution_path,
                            mode=self.mode.value,
                        )
                        if self.mcp_registry:
                            await self._auto_execute_from_output(plan_out)
                elif stage_name == "executor":
                    exec_out = self.phase_outputs.get("STAGE_EXECUTOR", "")
                    if exec_out:
                        self.phase_outputs["EXECUTOR"] = exec_out
                        await self._write_executor_files(exec_out)
                await self._handle_stage_handoff(stage_name)

            elif len(phase_group) == 1:
                agent = phase_group[0]
                handler = _LEGACY_HANDLERS.get(agent)
                if handler:
                    await handler()
                if agent == "THINKER" and self.complexity != TaskComplexity.SIMPLE:
                    await self.run_debate()
            else:
                tasks = [_LEGACY_HANDLERS[a]() for a in phase_group if a in _LEGACY_HANDLERS]
                if tasks:
                    await asyncio.gather(*tasks)

    async def run(self, user_plan: str, mode: str = "coding"):
        """Main entry point -- run the full agent pipeline."""
        self.original_plan = user_plan
        try:
            self.mode = AgentMode(mode)
        except ValueError:
            self.mode = AgentMode.CODING

        try:
            # Pre-session: check MCP tools (skip remote tools for local LLMs)
            if self.mcp_registry and self.mcp_tools_prompt:
                try:
                    from agent_team.llm.registry import get_active_provider_name
                    provider = get_active_provider_name()
                    if provider in ("ollama", "huggingface"):
                        from agent_team.mcp.config import MCPConfig
                        config = self.mcp_registry.config
                        remote_servers = [
                            s.name for s in config.list_servers() if s.is_remote
                        ]
                        if remote_servers:
                            await self.ws.send_json({
                                "type": "status",
                                "message": f"Skipping remote MCP servers ({', '.join(remote_servers)}) — "
                                           f"not supported with local LLM ({provider}). "
                                           f"Use a frontier LLM or download the server source code.",
                                "phase": "setup",
                            })
                except Exception:
                    pass

            # Pre-session: auto-discover resources from connected MCP servers.
            # Uses the capabilities system to call discovery/inspection tools
            # and inject results into agent context (works for any MCP server).
            if self.mcp_registry and self.mcp_tools_prompt:
                try:
                    await self._auto_discover_context()
                except Exception:
                    pass

            # Classify task complexity for adaptive routing
            from agent_team.agents.complexity import classify_task
            task_classification = classify_task(user_plan, self.mode.value)
            self.complexity = task_classification.complexity
            await self.send_status(
                f"Task: {self.complexity.value.upper()} / domain: {task_classification.domain}",
                "setup",
            )

            # Pre-session: read the project the task is about
            await self._read_project(user_plan)

            # Pre-session: query memory for relevant context
            try:
                from agent_team.memory.search import HybridSearch
                searcher = HybridSearch()
                results = await searcher.search(user_plan, top_k=5)
                if results:
                    self.memory_context = "\n\n".join(
                        f"[{r.source}] {r.content}" for r in results
                    )
                    await self.ws.send_json({
                        "type": "memory_context",
                        "results": [{"content": r.content, "score": r.score, "source": r.source} for r in results],
                    })
            except Exception:
                pass

            # Pre-session: query user feedback + learned patterns for injection
            try:
                from agent_team.memory.database import MemoryDB
                _db = MemoryDB()
                feedback = _db.get_relevant_feedback(min_confidence=0.6, limit=5)
                patterns = _db.get_relevant_patterns(min_confidence=0.4, limit=10)
                if feedback or patterns:
                    self.patterns_context = build_pattern_context(
                        feedback=feedback, patterns=patterns,
                    )
                    self.injected_pattern_ids = [p["id"] for p in patterns]
                    self.injected_feedback_ids = [f["id"] for f in feedback]
                _db.close()
            except Exception:
                pass

            # Inject session context
            if self.session_context:
                if self.memory_context:
                    self.memory_context = f"{self.session_context}\n\n{self.memory_context}"
                else:
                    self.memory_context = self.session_context

            # ── Task Graph path (Phase 2) ──────────────────────────────────
            if USE_TASK_GRAPH:
                from agent_team.agents.router import TaskRouter
                from agent_team.agents.task_graph import GraphExecutor
                from agent_team.domains import get_domain_for_task
                from agent_team.artifacts import ArtifactStore

                # Detect domain and create artifact store
                domain_plugin = self._domain = get_domain_for_task(user_plan, mode=self.mode)
                artifact_store = self.artifact_store = ArtifactStore()
                if self.reuse_plan and self.prior_phase_outputs:
                    # The plan was made earlier (in a discussion, or a plan-only
                    # run): the stages that follow read it as if made just now.
                    self.phase_outputs.update(self.prior_phase_outputs)
                await self.send_status(
                    f"Domain: {domain_plugin.name}", "setup",
                )

                router = TaskRouter()
                graph = router.route(
                    task_classification, self.mode,
                    plan_only=self.plan_only,
                    reuse_plan=self.reuse_plan,
                    domain_plugin=domain_plugin,
                    roster=self.roster,
                )

                await self.ws.send_json({
                    "type": "status",
                    "phase": "graph",
                    "message": f"Task graph: {len(graph.nodes)} nodes ({domain_plugin.name} domain)",
                })

                stages: list[str] = []
                for node in graph.nodes.values():
                    if node.config.stage not in stages:
                        stages.append(node.config.stage)
                await self.ws.send_json({"type": "stages", "stages": stages})
                self.answers_in_words = not self.plan_only and "executor" not in stages
                self._stage_names, self._graph = stages, graph

                executor = GraphExecutor(self, graph)
                await executor.execute()

                # Post-stage processing: planner output
                plan_out = graph.stage_output("planner")
                if plan_out and not any(n.config.stage == "executor" for n in graph.nodes.values()):
                    # Nobody builds after the plan: it is the answer the user reads.
                    plan_out = await self.revise_answer_after_review(graph, plan_out)
                if plan_out:
                    self.phase_outputs["PLANNER"] = plan_out
                    if not self.plan_only:
                        scaffold_plan_paths(plan_out, execution_path=self.execution_path)
                    save_plan_markdown(
                        title=next((ln for ln in plan_out.splitlines() if ln.strip()), "Plan"),
                        plan_text=plan_out,
                        execution_path=self.execution_path,
                        mode=self.mode.value,
                    )
                    if self.mcp_registry:
                        await self._auto_execute_from_output(plan_out)

                # Post-stage: parse executor output into artifacts via domain plugin
                exec_out = graph.stage_output("executor")
                if exec_out:
                    exec_out = await self.fix_after_review(graph, exec_out)
                    self.phase_outputs["EXECUTOR"] = exec_out
                    artifacts = self._artifacts_in(exec_out)
                    for a in artifacts:
                        a.producer = "executor"
                        artifact_store.add(a)

                    # Validate artifacts
                    issues = domain_plugin.validate(artifacts)
                    if issues:
                        await self.send_status(
                            f"Validation: {len(issues)} issue(s) found", "review",
                        )

                    # Write the files the executor produced, whatever the domain
                    from agent_team.artifacts.renderer import write_code_artifacts
                    file_changes = write_code_artifacts(
                        artifacts, execution_path=self.execution_path,
                    )
                    for change in file_changes:
                        self.held_before.setdefault(Path(change["path"]), change.pop("old"))
                    if file_changes:
                        await self.ws.send_json({
                            "type": "file_changes",
                            "changes": file_changes,
                            "base_dir": str(_resolve_base_dir(self.execution_path).resolve()),
                        })
                        await self._warn_about_unseen_rewrites(
                            c["path"] for c in file_changes if not c["is_new"]
                        )

                    # Emit artifact summary
                    if artifact_store.count > 0:
                        from agent_team.artifacts.renderer import render_artifact_summary
                        summaries = [render_artifact_summary(a) for a in artifact_store.all()]
                        await self.send_status(
                            f"Artifacts: {', '.join(summaries)}", "artifacts",
                        )

                # Post-session: boost/decay patterns, learning, completion
                # (shared with legacy path — falls through below)

            # ── Legacy pipeline path ───────────────────────────────────────
            else:
                await self._run_legacy_pipeline(user_plan)

            # ── Post-session (shared by both paths) ──────────────────────

            # Post-session: boost/decay injected patterns and feedback
            try:
                if self.injected_pattern_ids or self.injected_feedback_ids:
                    from agent_team.memory.database import MemoryDB
                    _db = MemoryDB()
                    had_fixes = self.fix_loop_count > 0
                    delta = 0.05 if not had_fixes else -0.05
                    for pid in self.injected_pattern_ids:
                        _db.boost_pattern_confidence(pid, delta)
                    for fid in self.injected_feedback_ids:
                        _db.boost_feedback_confidence(fid, delta)
                    _db.close()
            except Exception:
                pass

            # How it ended, in the review's own words, for the page's result.
            closing = parse_closing(
                self.phase_outputs.get("STAGE_REVIEWER") or self.phase_outputs.get("REVIEWER") or ""
            )
            if closing["summary"] or closing["verdict"]:
                await self.ws.send_json({"type": "outcome", **closing})
            await self._report_changes()

            # Which of the project's rules the agents carried, for the task to show.
            if self.project is not None and self.project.available:
                await self.ws.send_json({"type": "project_context", **self.project.report()})

            await self.ws.send_json({
                "type": "complete",
                "model": get_active_model(),
                "token_summary": self.token_tracker.summary(),
                "execution_path": self.execution_path,
            })

            empty = self._stage_without_result()
            if empty:
                await self.ws.send_json({
                    "type": "error", "no_result": True,
                    "content": f"The run has no result: the {empty} stage produced nothing.",
                })
                return

            # Post-session learning reads the finished run with one more model
            # call. Nobody waits on it: the run is already reported complete.
            learn_in_background(user_plan, self.mode.value, dict(self.phase_outputs))

        except WebSocketDisconnect:
            pass
        except Exception as e:
            await self.ws.send_json({
                "type": "error",
                "content": f"Team error: {str(e)}",
            })
