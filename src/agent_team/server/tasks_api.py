"""Tasks API — create pipeline runs, follow them, answer them, cancel them.

Unlike /ws, a task keeps running when the client disconnects; a client can
reconnect to /tasks/{id}/stream?after=<last seq> and pick up where it left off.

The router expects `app.state.task_manager` to hold a TaskManager.
"""
import asyncio
import json
from typing import Literal

from fastapi import (
    APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect,
)
from pydantic import BaseModel, ConfigDict

from agent_team.security.validator import ValidationError, validate_plan_input
from agent_team.server.auth import (  # noqa: F401 — API_TOKEN_ENV re-exported
    API_TOKEN_ENV, WS_UNAUTHORIZED, close_quietly, require_token, ws_authorized,
    ws_from_allowed_page,
)
from agent_team.tasks import (
    ReviewRefused, TaskConflictError, TaskInputError, TaskManager, TaskNotFoundError,
)
from agent_team.tasks import worktree

_WS_NOT_FOUND = 4404


def get_manager(request: Request) -> TaskManager:
    return request.app.state.task_manager


class CreateTaskRequest(BaseModel):
    prompt: str
    mode: Literal["thinking", "coding", "brainstorming", "architecture", "execution"] = "coding"
    execution_path: str | None = None
    plan_only: bool = False


class ReplyAnswer(BaseModel):
    question: str
    answer: str


class ReplyRequest(BaseModel):
    content: str
    # The same reply question by question, for clients that show it that way.
    answers: list[ReplyAnswer] | None = None


def _clean_answers(raw: list) -> list[dict]:
    """Answers sent over the stream, kept only where they have the expected shape."""
    return [
        {"question": str(a.get("question", "")), "answer": str(a.get("answer", ""))}
        for a in raw if isinstance(a, dict)
    ]


class AcceptRequest(BaseModel):
    # A misspelt field must not fall back to a merge into the user's branch.
    model_config = ConfigDict(extra="forbid")

    mode: Literal["merge", "keep"] = "merge"


router = APIRouter(prefix="/tasks", tags=["tasks"])
_http = [Depends(require_token)]


@router.post("", status_code=201, dependencies=_http)
async def create_task(body: CreateTaskRequest,
                      manager: TaskManager = Depends(get_manager)):
    # A NUL in a path, or half of a surrogate pair, cannot be stored or handed to git.
    if any("\x00" in text or any(0xD800 <= ord(c) <= 0xDFFF for c in text)
           for text in (body.prompt or "", body.execution_path or "")):
        raise HTTPException(status_code=422, detail="That text has characters that cannot be stored.")
    try:
        prompt = validate_plan_input(body.prompt)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    folder = (body.execution_path or "").strip() or None
    if not folder and not body.plan_only:
        # The page asks for one of the two; a caller that skips the page got a
        # run that writes files with nowhere chosen to put them.
        raise HTTPException(
            status_code=422,
            detail="Choose a project folder (execution_path), or ask for a plan only (plan_only).",
        )
    try:
        task = manager.create(
            prompt, mode=body.mode,
            execution_path=folder,
            plan_only=body.plan_only,
        )
    except TaskInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except TaskConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    return task.to_dict()


@router.get("", dependencies=_http)
async def list_tasks(manager: TaskManager = Depends(get_manager)):
    return {"tasks": [t.to_dict() for t in manager.list_tasks()]}


@router.get("/{task_id}", dependencies=_http)
async def get_task(task_id: str, manager: TaskManager = Depends(get_manager)):
    try:
        return manager.get(task_id).to_dict()
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")


@router.get("/{task_id}/events", dependencies=_http)
async def get_events(task_id: str, after: int = 0,
                     manager: TaskManager = Depends(get_manager)):
    try:
        return {"events": manager.events(task_id, after)}
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")


@router.post("/{task_id}/reply", dependencies=_http)
async def reply_to_task(task_id: str, body: ReplyRequest,
                        manager: TaskManager = Depends(get_manager)):
    try:
        answers = [a.model_dump() for a in body.answers] if body.answers else None
        return manager.reply(task_id, body.content, answers).to_dict()
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except TaskConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/{task_id}/cancel", dependencies=_http)
async def cancel_task(task_id: str, manager: TaskManager = Depends(get_manager)):
    try:
        return (await manager.cancel(task_id)).to_dict()
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except TaskConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


def _refused(exc: ReviewRefused) -> HTTPException:
    return HTTPException(status_code=409, detail={
        "code": exc.code, "message": str(exc), "files": exc.files,
    })


@router.get("/{task_id}/changes", dependencies=_http)
async def get_changes(task_id: str, manager: TaskManager = Depends(get_manager)):
    """Files an isolated task has changed, each with its diff."""
    try:
        return {"files": await manager.changes(task_id)}
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except worktree.GitError as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/{task_id}/change-stats", dependencies=_http)
async def get_change_stats(task_id: str, manager: TaskManager = Depends(get_manager)):
    """How many files and lines an isolated task has changed: `{files,
    additions, deletions}`. The same numbers as `/changes`, without the diffs."""
    try:
        return await manager.change_stats(task_id)
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except worktree.GitError as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/{task_id}/accept", dependencies=_http)
async def accept_task(task_id: str, body: AcceptRequest | None = None,
                      manager: TaskManager = Depends(get_manager)):
    """Merge the task's changes into the branch it started from, or keep its branch.

    409 with {"code", "message", "files"} when the merge is refused; the
    repository is then unchanged and the task still awaits review.
    """
    try:
        return (await manager.accept(task_id, (body or AcceptRequest()).mode)).to_dict()
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except ReviewRefused as exc:
        raise _refused(exc)
    except TaskConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.post("/{task_id}/discard", dependencies=_http)
async def discard_task(task_id: str, manager: TaskManager = Depends(get_manager)):
    try:
        return (await manager.discard(task_id)).to_dict()
    except TaskNotFoundError:
        raise HTTPException(status_code=404, detail="Task not found")
    except ReviewRefused as exc:
        raise _refused(exc)
    except TaskConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@router.websocket("/{task_id}/stream")
async def stream_task(websocket: WebSocket, task_id: str, after: int = 0):
    """Replay stored events after `after`, then stream live until the task ends.

    The client may send {"type": "reply", "content": "..."} to answer a
    waiting_for_user event. Disconnecting does not affect the task.
    """
    if not await ws_from_allowed_page(websocket):
        return
    await websocket.accept()
    if not await ws_authorized(websocket):
        await close_quietly(websocket, WS_UNAUTHORIZED)
        return
    manager: TaskManager = websocket.app.state.task_manager
    try:
        manager.get(task_id)
    except TaskNotFoundError:
        await websocket.close(code=_WS_NOT_FOUND)
        return

    async def send_events() -> None:
        async for event in manager.subscribe(task_id, after):
            await websocket.send_json(event)

    async def read_replies() -> None:
        while True:
            raw = await websocket.receive_text()
            try:
                message = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(message, dict) or message.get("type") != "reply":
                continue
            answers = message.get("answers")
            try:
                manager.reply(
                    task_id, str(message.get("content", "")),
                    _clean_answers(answers) if isinstance(answers, list) else None,
                )
            except (TaskConflictError, TaskNotFoundError) as exc:
                await websocket.send_json({
                    "seq": None, "type": "reply_rejected", "data": {"detail": str(exc)},
                })

    sender = asyncio.create_task(send_events())
    reader = asyncio.create_task(read_replies())
    try:
        await asyncio.wait({sender, reader}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for job in (sender, reader):
            job.cancel()
        results = await asyncio.gather(sender, reader, return_exceptions=True)
    # The stream ended on its own (task finished) rather than by disconnect.
    if not any(isinstance(r, WebSocketDisconnect) for r in results):
        await close_quietly(websocket)


repo_router = APIRouter(tags=["tasks"])


@repo_router.get("/repo-status", dependencies=_http)
async def repo_status(path: str = ""):
    """What a task would find in a folder: is it a git repository a task can
    be isolated in, which branch, and how many uncommitted files (which a
    task will not see)."""
    if not path.strip():
        raise HTTPException(status_code=422, detail="path is required")
    return (await asyncio.to_thread(worktree.inspect, path.strip())).to_dict()
