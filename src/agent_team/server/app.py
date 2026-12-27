"""Agent Team Backend -- FastAPI application."""
import asyncio
import json
import os
import signal
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path

from fastapi import Depends, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse

from agent_team.config import REPO_ROOT
from agent_team.agents.questions import for_readers
from agent_team.agents.runner import ASKING_STAGES, AgentTeam
from agent_team.events import WebSocketEmitter, CallbackEmitter
from agent_team.llm import get_active_model
from agent_team.llm.base import TokenStats, note_usage
from agent_team.llm.registry import (
    get_provider, set_provider, get_active_provider_name, list_providers,
)
from agent_team.server.auth import (
    LOCAL_ORIGIN_REGEX, RefuseOtherSites, WS_UNAUTHORIZED, close_quietly, require_token, ws_authorized,
    ws_from_allowed_page,
)
from agent_team.server.models import (
    AskMode, AskRequest, AskResponse,
    ChatRequest, ChatResponse,
)
from agent_team.agents.definitions import AgentMode
from agent_team.plans.storage import save_plan_markdown
from agent_team.security.validator import validate_plan_input, ValidationError
from agent_team.server.auth import required_token
from agent_team.server.settings_api import router as settings_router, team_router
from agent_team.server.tasks_api import repo_router, router as tasks_router
from agent_team.projects import ProjectService, ProjectStore
from agent_team.server.projects_api import discussions_router, router as projects_router
from agent_team.tasks import Task, TaskEmitter, TaskManager, TaskStore


async def build_team(
    emitter,
    *,
    execution_path: str | None = None,
    plan_only: bool = False,
    reuse_plan: bool = False,
    prior_phase_outputs: dict | None = None,
    session_context: str = "",
    announce_mcp: bool = False,
    project=None,
    confirm_plan: bool = False,
    tests=None,
) -> AgentTeam:
    """Create an AgentTeam and attach MCP tools — shared by /ws, /ask and tasks.

    With announce_mcp the outcome of the MCP setup is emitted as a status
    event; without it a failure is silently skipped.
    """
    team = AgentTeam(
        emitter,
        execution_path=execution_path,
        plan_only=plan_only,
        reuse_plan=reuse_plan,
        prior_phase_outputs=prior_phase_outputs,
        project=project,
        confirm_plan=confirm_plan,
        tests=tests,
    )
    if session_context:
        team.session_context = session_context

    try:
        from agent_team.mcp.registry import MCPRegistry
        mcp_reg = MCPRegistry()
        if announce_mcp and mcp_reg.config.servers:
            # Starting MCP servers can take a while; without this line a
            # client sees nothing at all until they are up.
            await emitter.emit("status", {
                "phase": "mcp", "message": "Connecting to MCP tools…",
            })
        await mcp_reg.connect_all()
        tools_prompt = mcp_reg.format_tools_prompt()
        if tools_prompt:
            team.mcp_tools_prompt = tools_prompt
            team.mcp_registry = mcp_reg
            if announce_mcp:
                await emitter.emit("status", {
                    "phase": "mcp",
                    "message": f"MCP: {len(mcp_reg.get_all_tools())} tools loaded",
                })
    except Exception as exc:
        if announce_mcp:
            import traceback
            await emitter.emit("status", {
                "phase": "mcp",
                "message": f"MCP setup skipped: {exc}",
            })
            traceback.print_exc()
    return team


# The app's ProjectService while it runs (set in _lifespan); None in tests
# that drive the pipeline without the app.
_projects: ProjectService | None = None


async def _run_task_pipeline(emitter: TaskEmitter, task: Task) -> None:
    projects = _projects
    if projects and task.project_id:
        try:
            # The project's own files may have changed since its rules were read.
            await projects.refresh(task.project_id)
        except Exception:
            pass          # a task must run even if its project cannot be read again
    team = await build_team(
        emitter,
        execution_path=task.execution_path,
        plan_only=task.plan_only,
        # A plan made in a discussion is built as it stands: no planning stage.
        reuse_plan=bool(task.prior_plan),
        prior_phase_outputs=(
            {"PLANNER": task.prior_plan, "STAGE_PLANNER": task.prior_plan} if task.prior_plan else None
        ),
        announce_mcp=True,
        project=projects.context_for_task(task) if projects else None,
        # A plan that came from a discussion was accepted there.
        confirm_plan=not task.prior_plan,
        tests=projects.test_consent(task) if projects else None,
    )
    try:
        await team.run(task.prompt, mode=task.mode)
    finally:
        if projects:
            try:
                projects.record_run(task, team)
            except Exception:
                pass          # keeping a record must never fail the task


async def _team_round(request: str, folder: str | None, on_status) -> str:
    """One round by the whole team for a discussion: it plans, and writes nothing.

    `folder` is the discussion's project, or None for a chat that has none.
    """
    answer: dict[str, str] = {}

    def follow(event_type: str, data: dict) -> None:
        if event_type == "agent_start" and data.get("agent"):
            on_status(data.get("display_name") or data["agent"])   # who is working; the client words it
        elif event_type == "error":
            answer["error"] = str(data.get("content") or data.get("message") or "error")

    # Plan-only: the team reads the project and writes nothing into it.
    team = await build_team(CallbackEmitter(on_event=follow), execution_path=folder, plan_only=True)
    # Nobody is there to answer a question from inside a team round; the
    # user answers in the discussion itself.
    team._asked_stages.update(ASKING_STAGES)
    try:
        await team.run(request, mode="brainstorming")
    finally:
        # The agents' streamed answers are counted by the team; the discussion keeps the sum.
        spent = team.token_tracker
        note_usage(TokenStats(spent.total_prompt, spent.total_completion, spent.total))
    text = team.phase_outputs.get("PLANNER") or team.phase_outputs.get("STAGE_PLANNER") or ""
    if not text.strip() and answer.get("error"):
        raise RuntimeError(answer["error"])
    # The discussion keeps and shows what the team said, not what it wrote for its own next stage.
    return for_readers(text)


PARENT_PID_ENV = "AGENT_TEAM_PARENT_PID"


def _process_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


async def _exit_when_parent_dies(pid: int, interval: float = 2.0) -> None:
    """Shut down once the process that started us is gone.

    The desktop shell stops the backend when it quits, but it cannot do so
    if it crashes or is force-quit. Without this the backend, and the MCP
    servers under it, would be left running with nothing able to reach them.
    """
    while _process_alive(pid):
        await asyncio.sleep(interval)
    os.kill(os.getpid(), signal.SIGTERM)


@asynccontextmanager
async def _lifespan(app: FastAPI):
    global _projects
    store = TaskStore()
    manager = TaskManager(store, _run_task_pipeline)
    manager.recover()
    app.state.task_manager = manager
    project_store = ProjectStore()
    projects = ProjectService(project_store, manager, team_round=_team_round)
    manager.projects = projects
    projects.recover()
    app.state.projects = _projects = projects
    watchdog = None
    parent = os.environ.get(PARENT_PID_ENV, "")
    if parent.isdigit() and int(parent) > 1:
        watchdog = asyncio.create_task(_exit_when_parent_dies(int(parent)))
    try:
        yield
    finally:
        if watchdog:
            watchdog.cancel()
        await manager.shutdown()
        await projects.shutdown()
        _projects = None
        from agent_team.agents.runner import stop_learning
        await stop_learning()
        store.close()
        project_store.close()


app = FastAPI(title="Carma", lifespan=_lifespan)
app.include_router(tasks_router)
app.include_router(repo_router)
app.include_router(projects_router)
app.include_router(discussions_router)
app.include_router(settings_router)
app.include_router(team_router)

# Browsers may call this API only from a page served by this machine or
# from the desktop shell (see LOCAL_ORIGIN_REGEX). Non-browser clients (the
# CLI, curl) send no Origin and are unaffected. WebSockets are outside CORS,
# so those routes check the same rule themselves.
app.add_middleware(RefuseOtherSites)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=LOCAL_ORIGIN_REGEX,
    allow_methods=["*"],
    allow_headers=["*"],
)


# Routes that run a model or change which one runs. Reading state stays open:
# the page asks /health, /setup-status and /providers before it has a token.
_token = [Depends(require_token)]


def _app_version() -> str:
    try:
        from importlib.metadata import version
        return version("ai-agent-team")
    except Exception:
        return "unknown"


@app.get("/meta")
async def meta():
    """What a UI needs to know before it can do anything else."""
    return {
        "name": "Carma",
        "version": _app_version(),
        "modes": [m.value for m in AgentMode],
        "token_required": required_token() is not None,
    }


# NOTE: Launch uvicorn with generous WebSocket keepalive to support user-input waits:
#   uvicorn ... --ws-ping-interval 30 --ws-ping-timeout 300
@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    if not await ws_from_allowed_page(websocket):
        return
    await websocket.accept()
    # A run here spends the model's quota like a task does, so it takes the
    # same token. Without one set, nothing is checked.
    if not await ws_authorized(websocket):
        await close_quietly(websocket, WS_UNAUTHORIZED)
        return
    try:
        raw = await websocket.receive_text()
        data = json.loads(raw)
        if data.get("type") == "start":
            # Validate plan input
            try:
                plan_content = validate_plan_input(data.get("content", ""))
                data["content"] = plan_content
            except ValidationError as ve:
                await websocket.send_json({"type": "error", "content": str(ve)})  # pre-emitter
                await websocket.close()
                return

            emitter = WebSocketEmitter(websocket)
            team = await build_team(
                emitter,
                execution_path=data.get("execution_path"),
                plan_only=data.get("plan_only", False),
                reuse_plan=data.get("reuse_plan", False),
                prior_phase_outputs=data.get("phase_outputs"),
                session_context=data.get("session_context", ""),
                announce_mcp=True,
            )

            mode = data.get("mode", "coding")
            await team.run(data["content"], mode=mode)
    except WebSocketDisconnect:
        pass


@app.post("/ask", response_model=AskResponse, dependencies=_token)
async def ask(request: AskRequest):
    import traceback as _tb
    user_plan = request.plan.strip()
    if not user_plan:
        raise ValueError("plan must not be empty")

    mode = request.mode or AskMode.PLAN_ONLY
    agent_mode_str = request.agent_mode or "coding"
    try:
        agent_mode = AgentMode(agent_mode_str)
    except ValueError:
        agent_mode = AgentMode.CODING

    execution_path = (request.execution_path or "").strip() or None
    if not execution_path and mode == AskMode.PLAN_AND_EXECUTE:
        mode = AskMode.PLAN_ONLY

    if execution_path:
        user_plan_with_context = (
            f"{user_plan}\n\nExecution context:\n- Path: {execution_path}\n- Mode: {mode.value}"
        )
    else:
        user_plan_with_context = f"{user_plan}\n\nExecution context:\n- Mode: {mode.value}"

    try:
        # Use AgentTeam with CallbackEmitter — no WebSocket needed
        emitter = CallbackEmitter()
        team = await build_team(
            emitter,
            execution_path=execution_path,
            plan_only=(mode == AskMode.PLAN_ONLY),
        )

        await team.run(user_plan_with_context, mode=agent_mode.value)
        phase_outputs = dict(team.phase_outputs)
    except Exception as e:
        print(f"[/ask] Pipeline error: {e}")
        _tb.print_exc()
        phase_outputs = {"ERROR": str(e)}

    planner_output = phase_outputs.get("PLANNER", "") or user_plan
    first_line = next((ln.strip() for ln in planner_output.splitlines() if ln.strip()), "")
    title = first_line[:100] if first_line else "Agent Team Plan"

    plan_path = save_plan_markdown(
        title=title, plan_text=planner_output,
        execution_path=execution_path, mode=agent_mode.value,
    )

    # Extract file_changes from emitter events
    file_changes = None
    for evt_type, evt_data in emitter.events:
        if evt_type == "file_changes":
            file_changes = evt_data.get("changes")

    return AskResponse(
        title=title,
        timestamp=datetime.now().isoformat(timespec="seconds"),
        mode=mode,
        agent_mode=agent_mode.value,
        execution_path=execution_path,
        plan_file_path=str(plan_path),
        phase_outputs=phase_outputs,
        file_changes=file_changes,
    )


_MCP_REGISTRY = None
_MCP_READY = False


async def _get_mcp_registry():
    """Lazy singleton MCPRegistry used by /chat. Avoids reconnecting per request.

    Covers every enabled MCP server (tavily, local-db, …), not just web
    search — connect_all() has always been broad; only the previous name
    was narrow.
    """
    global _MCP_REGISTRY, _MCP_READY
    if _MCP_READY:
        return _MCP_REGISTRY
    try:
        from agent_team.mcp.registry import MCPRegistry
        reg = MCPRegistry()
        await reg.connect_all()
        _MCP_REGISTRY = reg
    except Exception:
        _MCP_REGISTRY = None
    _MCP_READY = True
    return _MCP_REGISTRY


def _last_user_message(messages: list[dict]) -> str:
    for msg in reversed(messages):
        if msg.get("role") == "user":
            return (msg.get("content") or "").strip()
    return ""


async def _fetch_web_context(query: str) -> str | None:
    """Run a Tavily search and return formatted context, or None on failure."""
    if not query:
        return None
    registry = await _get_mcp_registry()
    if registry is None:
        return None
    try:
        result = await registry.call_tool_by_name("tavily_search", {"query": query})
    except Exception:
        return None
    if result.is_error or not result.content:
        return None
    return result.content.strip()


_WEB_HINT_FALLBACK = (
    "\n\nThis is a factual question. If the answer depends on "
    "current/latest information (versions, releases, news, prices), "
    "say 'As of my training data …' and recommend the user verify "
    "with the official source."
)


@app.post("/chat", response_model=ChatResponse, dependencies=_token)
async def chat(req: ChatRequest):
    """Non-streaming LLM call routed through the backend's active provider.

    Used by the CLI so provider state lives in exactly one place. When
    ``needs_web`` is set and Tavily is configured, a web search runs first
    and the results are injected into the system prompt; otherwise we fall
    back to a "As of my training data…" prompt hint so the model stops
    inventing current facts.

    Connected MCP tools (tavily, local-db, …) are advertised to the model
    so it can emit TOOL_CALL blocks. Those blocks are executed in a
    bounded loop (MAX_TOOL_ROUNDS) and the results are fed back for a
    follow-up turn before the final answer is returned.
    """
    from agent_team.llm import call_llm
    from agent_team.mcp.tool_executor import execute_tool_calls
    from agent_team.config import MAX_TOOL_ROUNDS, MAX_CONTEXT_TOKENS

    system_prompt = req.system_prompt
    if req.needs_web:
        query = _last_user_message(req.messages)
        web_context = await _fetch_web_context(query)
        if web_context:
            system_prompt = (
                f"{system_prompt}\n\n"
                f"Web search results for: {query!r}\n"
                f"---\n{web_context}\n---\n"
                "Ground your answer in these results. Cite sources inline "
                "(e.g., [source: <url>])."
            )
        else:
            system_prompt = f"{system_prompt}{_WEB_HINT_FALLBACK}"

    registry = await _get_mcp_registry()
    tools_prompt = registry.format_tools_prompt() if registry else ""
    if tools_prompt:
        system_prompt = f"{system_prompt}\n\n{tools_prompt}"

    messages = list(req.messages)  # we'll append across rounds
    tool_round = 0
    while True:
        text = await call_llm(
            system_prompt=system_prompt,
            messages=messages,
            temperature=req.temperature,
            model_override=req.model_override,
        )
        if not registry or "TOOL_CALL:" not in text:
            break
        tool_round += 1
        if tool_round > MAX_TOOL_ROUNDS:
            break
        try:
            updated_text, exec_log = await execute_tool_calls(text, registry)
        except Exception:
            break
        if not exec_log:
            break
        text = updated_text
        messages.append({"role": "assistant", "content": text})
        messages.append({"role": "user", "content": (
            "Tool results are embedded above as TOOL_RESULT blocks. "
            "Review the results and continue. "
            "Make additional tool calls if needed, or provide your final answer."
        )})
        total_tokens = sum(len(m.get("content", "")) // 4 for m in messages)
        if total_tokens > MAX_CONTEXT_TOKENS:
            break

    return ChatResponse(
        response=text,
        provider=get_active_provider_name(),
        model=get_active_model(),
    )


@app.get("/setup-status")
async def setup_status():
    """Whether a task could run right now, without spending anything to find out.

    A new install has neither a running Ollama nor an API key; the UI uses this
    to say so before the first task fails.
    """
    from agent_team.llm.keys import PROVIDER_KEY_NAMES, has_key

    active = get_active_provider_name()
    key_provider = getattr(get_provider(), "key_provider", None)
    ollama = (await get_provider("ollama").health_check())["status"] if "ollama" in list_providers() else ""
    from agent_team.llm.registry import list_local_providers

    if active == "ollama":
        ready = ollama == "ok"
    elif key_provider:
        ready = has_key(key_provider)
    elif active == "auto" or active in list_local_providers():
        # Their own check is cheap and spends nothing: "auto" asks whether
        # any of its sources is usable, a local source whether it is set up.
        ready = (await get_provider().health_check()).get("status") == "ok"
    else:
        ready = True
    return {
        "ready": ready,
        "active_provider": active,
        # Lets the UI say "add a key" only for a source that takes one.
        "needs_key": bool(key_provider),
        "ollama_running": ollama in ("ok", "no_model"),
        # Running, but nothing has been downloaded into it yet.
        "ollama_empty": ollama == "no_model",
        "has_any_key": any(has_key(p) for p in PROVIDER_KEY_NAMES),
    }


@app.get("/health")
async def health():
    provider = get_provider()
    result = await provider.health_check()
    result["active_provider"] = get_active_provider_name()
    return result


@app.get("/models")
async def list_models():
    from agent_team.llm.registry import picked_model, tier_models_for

    provider = get_provider()
    models = await provider.list_models()
    name = get_active_provider_name()
    tiers = tier_models_for(name) if name != "auto" else None
    if tiers and hasattr(provider, "tiers_in_use"):
        tiers = provider.tiers_in_use(tiers, models)
    return {
        "provider": name,
        "provider_label": getattr(provider, "label", "") or name,
        "active_model": get_active_model(),
        # What each kind of agent uses unless a model is picked for all of them.
        "tiers": tiers,
        "picked": picked_model(name) is not None,
        "models": [{"name": m} for m in models],
    }


def _refused(status: int, message: str, **extra) -> JSONResponse:
    """A refusal both clients can read: the CLI looks for "error", the app for "detail"."""
    return JSONResponse(status_code=status, content={"error": message, "detail": message, **extra})


@app.post("/models/switch", dependencies=_token)
async def switch_model(body: dict):
    """Use one model for every agent, or go back to each agent's own ({"default": true})."""
    from agent_team.llm.registry import pick_model, remember_choice

    model_name = str(body.get("model") or "").strip()
    default = body.get("default") is True and not model_name
    if not model_name and not default:
        return _refused(422, "model name required")
    if get_active_provider_name() == "auto":
        # It hands each call to a source, and that source uses its own model:
        # a name set here would be used by nothing and shown as the model.
        return _refused(409, "The automatic source uses each source's own model. Switch to a source to choose its model.")
    if default:
        pick_model(None)
    else:
        available = await get_provider().list_models()
        if available and not any(model_name in m for m in available):
            return _refused(404, f"Model '{model_name}' not found", available=available)
        pick_model(model_name)
    remember_choice()
    return {
        "status": "ok",
        "provider": get_active_provider_name(),
        "active_model": get_active_model(),
    }


@app.get("/providers")
async def get_providers():
    """List available LLM providers and their status."""
    from agent_team.llm.registry import list_local_providers

    local = set(list_local_providers())
    results = []
    names = list_providers()
    # Side by side: one that is slow to answer must not hold up the rest.
    states = await asyncio.gather(*(get_provider(name).health_check() for name in names))
    for name, health in zip(names, states):
        p = get_provider(name)
        results.append({
            "name": name,
            # What to show instead of the name, when the source has one.
            "label": getattr(p, "label", "") or name,
            "active": name == get_active_provider_name(),
            "model": p.get_active_model(),
            "status": health.get("status", "unknown"),
            # A line about its state, e.g. which sources "auto" will try.
            "note": health.get("note") or health.get("error") or "",
            "local": name in local,
        })
    return {"providers": results, "active": get_active_provider_name()}


@app.post("/providers/switch", dependencies=_token)
async def switch_provider(body: dict):
    """Switch the active LLM provider. A model picked for it before still counts."""
    from agent_team.llm.registry import remember_choice

    provider_name = str(body.get("provider") or "").strip()
    if not provider_name:
        return _refused(422, "provider name required")
    try:
        set_provider(provider_name)
        remember_choice()
        return {
            "status": "ok",
            "provider": provider_name,
            "model": get_provider().get_active_model(),
        }
    except ValueError as e:
        return _refused(404, str(e))


@app.get("/mcp/status")
async def mcp_status():
    """Get MCP server status and available tools."""
    try:
        from agent_team.mcp.registry import MCPRegistry
        registry = MCPRegistry()
        statuses = registry.get_statuses()
        tools = registry.get_all_tools()
        return {
            "servers": [
                {
                    "name": s.name, "type": s.type,
                    "connected": s.connected, "enabled": s.enabled,
                    "tools": len(s.tools), "description": s.description,
                }
                for s in statuses
            ],
            "total_tools": len(tools),
        }
    except Exception:
        return {"servers": [], "total_tools": 0}


# Serve the built desktop UI (desktop/dist, from `npm run build`) so it can
# also be opened in a browser at /app — same origin, so no CORS involved.
desktop_dist = REPO_ROOT / "desktop" / "dist"
if (desktop_dist / "index.html").exists():
    app.mount("/app", StaticFiles(directory=str(desktop_dist), html=True), name="desktop")

# Serve frontend static files
_pkg_dir = Path(__file__).resolve().parent.parent
frontend_dir = _pkg_dir / "ui" / "static"
if frontend_dir.exists():
    app.mount("/frontend", StaticFiles(directory=str(frontend_dir)), name="frontend")

    @app.get("/")
    async def serve_frontend():
        return FileResponse(str(frontend_dir / "index.html"))
