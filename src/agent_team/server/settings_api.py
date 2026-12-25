"""Settings API — manage provider API keys from a UI.

A key's value goes in but never comes back out: reads return only whether a
key is set and a masked form of it.
"""
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from agent_team.llm import keys
from agent_team.server.auth import require_token

# Keys are written to .env as VAR="value". Anything that could end the
# quoted value or start a new line would let a caller write other variables.
_KEY_PATTERN = re.compile(r"^[A-Za-z0-9._:/+=~@-]{8,512}$")


class SetKeyRequest(BaseModel):
    key: str


router = APIRouter(prefix="/keys", tags=["settings"], dependencies=[Depends(require_token)])


def _status() -> dict:
    return {
        "keys": [
            {
                "provider": provider,
                "env_var": info["env_var"],
                "set": info["set"],
                "masked": info["masked"] if info["set"] else None,
                "url": keys.PROVIDER_KEY_URLS.get(provider, ""),
            }
            for provider, info in keys.get_key_status().items()
        ]
    }


def _check_provider(provider: str) -> None:
    if provider not in keys.PROVIDER_KEY_NAMES:
        raise HTTPException(status_code=404, detail=f"Unknown provider: {provider}")


@router.get("")
async def list_keys():
    return _status()


@router.put("/{provider}")
async def set_key(provider: str, body: SetKeyRequest):
    _check_provider(provider)
    value = body.key.strip()
    if not _KEY_PATTERN.match(value):
        raise HTTPException(
            status_code=422,
            detail="That does not look like an API key (8-512 characters, no spaces or quotes).",
        )
    keys.save_key(provider, value)
    await _use_if_nothing_else_works(provider)
    return _status()


async def _use_if_nothing_else_works(provider: str) -> None:
    """Switch to the provider whose key was just added, when the source in use
    cannot answer. The first key someone adds is the one they mean to use."""
    from agent_team.llm import registry

    if registry.get_active_provider_name() == provider or provider not in registry.list_providers():
        return
    source = registry.get_provider()
    key_provider = getattr(source, "key_provider", None)
    if key_provider:
        works = keys.has_key(key_provider)
    else:
        works = (await source.health_check()).get("status") == "ok"
    if not works:
        registry.set_provider(provider)
        registry.remember_choice()


@router.delete("/{provider}")
async def delete_key(provider: str):
    _check_provider(provider)
    keys.remove_key(provider)
    return _status()
