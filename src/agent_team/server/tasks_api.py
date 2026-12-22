"""Tasks API — create pipeline runs, follow them, answer them, cancel them.

Unlike /ws, a task keeps running when the client disconnects; a client can
reconnect to /tasks/{id}/stream?after=<last seq> and pick up where it left off.

The router expects `app.state.task_manager` to hold a TaskManager.
"""
import asyncio
import hmac
import json
import os

from fastapi import (
    APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect,
)
from pydantic import BaseModel

from agent_team.security.validator import ValidationError, validate_plan_input
from agent_team.tasks import TaskConflictError, TaskManager, TaskNotFoundError

API_TOKEN_ENV = "AGENT_TEAM_API_TOKEN"
_WS_AUTH_TIMEOUT_S = 5.0
_WS_UNAUTHORIZED = 4401
_WS_NOT_FOUND = 4404


def _required_token() -> str | None:
    return os.getenv(API_TOKEN_ENV) or None


def _token_matches(candidate: str | None) -> bool:
    expected = _required_token()
    if expected is None:
        return True
    return bool(candidate) and hmac.compare_digest(candidate.encode(), expected.encode())


def _bearer(header: str | None) -> str | None:
    if header and header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


async def require_token(request: Request) -> None:
    if not _token_matches(_bearer(request.headers.get("authorization"))):
        raise HTTPException(status_code=401, detail="Missing or invalid API token")


def get_manager(request: Request) -> TaskManager:
    return request.app.state.task_manager


class CreateTaskRequest(BaseModel):
    prompt: str
    mode: str = "coding"
    execution_path: str | None = None
    plan_only: bool = False


class ReplyRequest(BaseModel):
    content: str


router = APIRouter(prefix="/tasks", tags=["tasks"])
_http = [Depends(require_token)]


@router.post("", status_code=201, dependencies=_http)
async def create_task(body: CreateTaskRequest,
                      manager: TaskManager = Depends(get_manager)):
    try:
        prompt = validate_plan_input(body.prompt)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    try:
        task = manager.create(
            prompt, mode=body.mode,
            execution_path=(body.execution_path or "").strip() or None,
            plan_only=body.plan_only,
        )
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
        return manager.reply(task_id, body.content).to_dict()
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


async def _ws_authorized(websocket: WebSocket) -> bool:
    """Check the token from the Authorization header, or — because browsers
    cannot set headers on a WebSocket — from a first {"type":"auth"} message."""
    if _required_token() is None:
        return True
    header_token = _bearer(websocket.headers.get("authorization"))
    if header_token is not None:
        return _token_matches(header_token)
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), _WS_AUTH_TIMEOUT_S)
        message = json.loads(raw)
    except (asyncio.TimeoutError, ValueError, WebSocketDisconnect):
        return False
    return (
        isinstance(message, dict)
        and message.get("type") == "auth"
        and _token_matches(message.get("token"))
    )


@router.websocket("/{task_id}/stream")
async def stream_task(websocket: WebSocket, task_id: str, after: int = 0):
    """Replay stored events after `after`, then stream live until the task ends.

    The client may send {"type": "reply", "content": "..."} to answer a
    waiting_for_user event. Disconnecting does not affect the task.
    """
    await websocket.accept()
    if not await _ws_authorized(websocket):
        await websocket.close(code=_WS_UNAUTHORIZED)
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
            try:
                manager.reply(task_id, str(message.get("content", "")))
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
        try:
            await websocket.close()
        except RuntimeError:
            pass
