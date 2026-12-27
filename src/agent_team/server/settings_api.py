"""Settings API — manage provider API keys, and the team of agents, from a UI.

A key's value goes in but never comes back out: reads return only whether a
key is set and a masked form of it.
"""
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from agent_team.agents import roster
from agent_team.llm import keys
from agent_team.server.auth import require_token

# Keys are written to .env as VAR="value". Anything that could end the
# quoted value or start a new line would let a caller write other variables.
_KEY_PATTERN = re.compile(r"^[A-Za-z0-9._:/+=~@-]{8,512}$")


class SetKeyRequest(BaseModel):
    key: str


class AgentChange(BaseModel):
    """One agent as the user wants it; what is empty follows the default."""
    name: str = ""
    persona: str = ""
    off: bool = False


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


def _valid(key: str) -> str:
    value = key.strip()
    if not _KEY_PATTERN.match(value):
        raise HTTPException(
            status_code=422,
            detail="That does not look like an API key (8-512 characters, no spaces or quotes).",
        )
    return value


@router.get("")
async def list_keys():
    return _status()


@router.put("/{provider}")
async def set_key(provider: str, body: SetKeyRequest):
    _check_provider(provider)
    keys.save_key(provider, _valid(body.key))
    await _use_if_nothing_else_works(provider)
    return _status()


@router.post("/{provider}/check")
async def check_key(provider: str, body: SetKeyRequest):
    """Ask the provider whether it takes this key, without storing it. Costs nothing.

    `status` is "ok", "rejected" (the key is wrong), "blocked" (it said no for
    another reason, such as the region or the key's permissions), "unreachable"
    or "unsure"; `detail` is what the provider said.
    """
    _check_provider(provider)
    key = _valid(body.key)
    from agent_team.llm import registry

    source = registry.get_provider(provider)
    # A source of its own, so the one in use keeps its key and its model list.
    probe = type(source)()
    probe._resolve_key = lambda: key
    probe._has_key = lambda: True
    health = await probe.health_check()
    if health.get("status") == "ok":
        return {"status": "ok", "detail": ""}
    # A provider may quote the key it was sent, which never goes back out.
    detail = str(health.get("error") or "").replace(key, "…")
    return {"status": _verdict(detail), "detail": detail}


def _verdict(error: str) -> str:
    """What a failed health check says about the key."""
    found = re.match(r"HTTP (\d{3})", error)
    if not found:
        return "unreachable"
    code = int(found.group(1))
    # Google answers a wrong key with 400.
    if code == 401 or (code == 400 and re.search(r"api.?key", error, re.IGNORECASE)):
        return "rejected"
    return "blocked" if code == 403 else "unsure"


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


team_router = APIRouter(prefix="/team", tags=["settings"], dependencies=[Depends(require_token)])


def _kept(team: roster.Roster) -> dict:
    """What differs from the defaults, by agent id."""
    return {"changes": team.changes}


@team_router.get("")
async def get_team():
    return _kept(roster.load())


@team_router.put("/{agent_id}")
async def change_agent(agent_id: str, body: AgentChange):
    """Set one agent's name, persona and whether it takes part. Holds from the next run on."""
    try:
        team = roster.load().changed(agent_id, name=body.name, persona=body.persona, off=body.off)
    except KeyError:
        raise HTTPException(status_code=404, detail=f"Unknown agent: {agent_id}")
    except roster.RosterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    roster.save(team)
    return _kept(team)


@team_router.delete("")
async def reset_team():
    team = roster.Roster()
    roster.save(team)
    return _kept(team)
