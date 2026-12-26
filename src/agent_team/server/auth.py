"""Optional API token shared by the endpoints that change state or run a model.

Set AGENT_TEAM_API_TOKEN to require `Authorization: Bearer <token>`. When it
is unset nothing is checked, which is the default for local development; the
desktop shell always sets a random one for the backend it starts.
"""
import asyncio
import hmac
import json
import os
import re

from fastapi import HTTPException, Request, WebSocket, WebSocketDisconnect
from starlette.datastructures import Headers
from starlette.responses import PlainTextResponse

API_TOKEN_ENV = "AGENT_TEAM_API_TOKEN"
WS_AUTH_TIMEOUT_S = 5.0
WS_UNAUTHORIZED = 4401

# Pages that may call this API from a browser: ones served by this machine,
# and the desktop shell. A wildcard would let any website the user visits
# start tasks and write API keys on their computer.
LOCAL_ORIGIN_REGEX = (
    r"^(https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?"
    r"|tauri://localhost"
    r"|https?://tauri\.localhost)$"
)
_LOCAL_ORIGIN = re.compile(LOCAL_ORIGIN_REGEX)


def origin_allowed(origin: str | None) -> bool:
    """Whether a page of this origin may use this backend.

    The CORS rule does not cover WebSockets: a browser opens one to this
    machine from any website, and sends no preflight first. So each
    WebSocket route asks this before accepting. A client that is not a
    browser (the CLI) sends no Origin and is let through.
    """
    return origin is None or bool(_LOCAL_ORIGIN.match(origin))


class RefuseOtherSites:
    """Answer 403 to a request made by a page of another site.

    CORS alone does not stop one: it keeps the page from reading the answer
    and asks first about a JSON body, but a body sent with no content type is
    not asked about, and is read as JSON here all the same.
    """

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] == "http" and not origin_allowed(Headers(scope=scope).get("origin")):
            await PlainTextResponse("This page may not use this backend.", status_code=403)(scope, receive, send)
            return
        await self.app(scope, receive, send)


async def ws_from_allowed_page(websocket: WebSocket) -> bool:
    """Refuse a WebSocket opened by a page of another site. Call before accept()."""
    if origin_allowed(websocket.headers.get("origin")):
        return True
    # Closing before accept() answers the handshake with HTTP 403.
    await websocket.close(code=1008)
    return False


def required_token() -> str | None:
    return os.getenv(API_TOKEN_ENV) or None


def token_matches(candidate: str | None) -> bool:
    expected = required_token()
    if expected is None:
        return True
    return bool(candidate) and hmac.compare_digest(candidate.encode(), expected.encode())


def client_headers() -> dict[str, str]:
    """The header this process sends to a backend that shares its token.

    The CLI and the Gradio page start (or talk to) a backend in the same
    environment, so the token the backend requires is the one they can read.
    """
    token = required_token()
    return {"Authorization": f"Bearer {token}"} if token else {}


def bearer(header: str | None) -> str | None:
    if header and header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


async def close_quietly(websocket: WebSocket, code: int = 1000) -> None:
    """Close a WebSocket whose client may already have gone.

    A page that was closed, or an app that was quit, leaves without a close
    frame; closing our side then raises, and uvicorn would log it as an
    "Exception in ASGI application". It is the ordinary end of a connection.
    """
    try:
        await websocket.close(code=code)
    except (RuntimeError, WebSocketDisconnect):
        pass


async def require_token(request: Request) -> None:
    """FastAPI dependency for HTTP endpoints."""
    if not token_matches(bearer(request.headers.get("authorization"))):
        raise HTTPException(status_code=401, detail="Missing or invalid API token")


async def ws_authorized(websocket: WebSocket) -> bool:
    """Check the token from the Authorization header, or — because browsers
    cannot set headers on a WebSocket — from a first {"type":"auth"} message.

    Call after accept(). When a token is required and no header was sent,
    this consumes the client's first message.
    """
    if required_token() is None:
        return True
    header_token = bearer(websocket.headers.get("authorization"))
    if header_token is not None:
        return token_matches(header_token)
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), WS_AUTH_TIMEOUT_S)
        message = json.loads(raw)
    except (asyncio.TimeoutError, ValueError, WebSocketDisconnect):
        return False
    return (
        isinstance(message, dict)
        and message.get("type") == "auth"
        and token_matches(message.get("token"))
    )
