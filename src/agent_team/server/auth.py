"""Optional API token shared by the endpoints that change state or run a model.

Set AGENT_TEAM_API_TOKEN to require `Authorization: Bearer <token>`. When it
is unset nothing is checked, which is the default for local development; the
desktop shell always sets a random one for the backend it starts.
"""
import asyncio
import hmac
import json
import os

from fastapi import HTTPException, Request, WebSocket, WebSocketDisconnect

API_TOKEN_ENV = "AGENT_TEAM_API_TOKEN"
WS_AUTH_TIMEOUT_S = 5.0
WS_UNAUTHORIZED = 4401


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
