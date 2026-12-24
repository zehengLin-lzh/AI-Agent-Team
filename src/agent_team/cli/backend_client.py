"""HTTP client for backend /chat.

The CLI must not call LLM providers in-process: provider state lives in the
backend subprocess, and an in-CLI ``call_llm`` would hit a stale provider
whenever the user runs ``/llm <provider>``. All CLI-side LLM calls go through
this helper instead.
"""
from __future__ import annotations

import os

import httpx

from agent_team.server.auth import client_headers

BACKEND_URL = os.getenv("AGENT_TEAM_BACKEND_URL", "http://localhost:8000")


class BackendUnavailable(RuntimeError):
    """Raised when the backend /chat endpoint is unreachable or errors out."""


async def remote_call_llm(
    system_prompt: str,
    messages: list[dict],
    *,
    temperature: float = 0.3,
    model_override: str | None = None,
    needs_web: bool = False,
) -> str:
    payload: dict = {
        "system_prompt": system_prompt,
        "messages": messages,
        "temperature": temperature,
        "needs_web": needs_web,
    }
    if model_override:
        payload["model_override"] = model_override
    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            r = await client.post(f"{BACKEND_URL}/chat", json=payload, headers=client_headers())
            r.raise_for_status()
            return r.json()["response"]
    except (httpx.ConnectError, httpx.TimeoutException, httpx.HTTPStatusError) as e:
        raise BackendUnavailable(str(e)) from e
