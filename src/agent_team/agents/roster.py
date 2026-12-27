"""The team as the user set it up: who works, under what name, with what persona.

Kept as what differs from the agents in definitions.py, so an agent nobody
touched follows the defaults. What an agent has to output is not part of it:
the pipeline reads files, questions and verdicts out of that, so the stage
prompts stay as they are.
"""
from __future__ import annotations

import json
import logging
import os
import re
from dataclasses import dataclass, field, replace
from pathlib import Path

from agent_team import config
from agent_team.agents.definitions import AGENT_REGISTRY, AGENT_REGISTRY_MAP, AgentSpec

logger = logging.getLogger(__name__)

MAX_NAME = 24
MAX_PERSONA = 1200
STAGES = ("orchestrator", "thinker", "planner", "executor", "reviewer")
# Lena is only known for the runs she once took part in; see definitions.py.
TEAM = [spec for spec in AGENT_REGISTRY if spec.id != "REV_LENA"]
_IDS = {spec.id for spec in TEAM}
# A name is set in "[Name]" labels and read by the app; "Team" signs a round of everybody.
_BAD_IN_NAME = re.compile(r"[\[\]\x00-\x1f\x7f]")
_RESERVED = {"team", "user", "you"}


class RosterError(ValueError):
    """A change the team cannot take, in words for the user."""


@dataclass(frozen=True)
class Roster:
    """One reading of the user's team. A run keeps the one it started with."""

    changes: dict[str, dict] = field(default_factory=dict)

    def spec(self, agent_id: str) -> AgentSpec | None:
        """A named agent as the user has it; None for a role of the short route."""
        spec = AGENT_REGISTRY_MAP.get(agent_id)
        change = self.changes.get(agent_id)
        if spec is None or not change:
            return spec
        return replace(spec, name=change.get("name") or spec.name, persona=change.get("persona") or spec.persona)

    def is_on(self, agent_id: str) -> bool:
        return not self.changes.get(agent_id, {}).get("off")

    def lead(self, stage: str) -> AgentSpec:
        """Who does a stage alone: the first of its agents that is on."""
        agents = [spec.id for spec in TEAM if spec.stage == stage]
        return self.spec(next((a for a in agents if self.is_on(a)), agents[0]))

    def stand_in(self, role: str) -> AgentSpec | None:
        """Who does a role of the short route (PLANNER, EXECUTOR…), when that
        is anyone but the default agent as it comes."""
        stage = role.lower()
        if stage not in STAGES:
            return None
        lead = self.lead(stage)
        default = next(spec for spec in TEAM if spec.stage == stage)
        return None if lead == default else lead

    def acting(self, agent: str) -> AgentSpec | None:
        """Who is behind an agent id of a run, named or a role; None for a role nobody changed."""
        return self.spec(agent) or self.stand_in(agent)

    def staff(self, phase_order: list[list[str]]) -> list[list[str]]:
        """A phase order without the agents that are off. No stage goes missing:
        one whose agents are all off is done by its lead."""
        staffed: list[list[str]] = []
        for group in phase_order:
            on = [agent for agent in group if self.is_on(agent)]
            if on:
                staffed.append(on)
                continue
            stage = AGENT_REGISTRY_MAP[group[0]].stage
            lead = [self.lead(stage).id]
            done_elsewhere = any(
                self.is_on(agent) and getattr(AGENT_REGISTRY_MAP.get(agent), "stage", "") == stage
                for other in phase_order for agent in other
            )
            if not done_elsewhere and lead not in staffed:
                staffed.append(lead)
        return staffed

    def changed(self, agent_id: str, *, name: str = "", persona: str = "", off: bool = False) -> Roster:
        """This team with one agent set as given; what is empty is the default."""
        change = _checked(agent_id, name, persona, off)
        changes = {key: value for key, value in self.changes.items() if key != agent_id}
        team = Roster({**changes, agent_id: change} if change else changes)
        now = team.spec(agent_id)
        if now.name.casefold() in {team.spec(spec.id).name.casefold() for spec in TEAM if spec.id != agent_id}:
            raise RosterError("Another agent already has this name.")
        if not team.has_everyone_needed(now.stage):
            raise RosterError("Each step needs at least one agent.")
        return team

    def has_everyone_needed(self, stage: str) -> bool:
        return any(self.is_on(spec.id) for spec in TEAM if spec.stage == stage)


def _checked(agent_id: str, name: str, persona: str, off: bool) -> dict:
    """What of this differs from the agent's defaults. Refuses what no agent can be."""
    if agent_id not in _IDS:
        raise KeyError(agent_id)
    default = AGENT_REGISTRY_MAP[agent_id]
    name, persona = " ".join(name.split()), persona.strip()
    if len(name) > MAX_NAME or _BAD_IN_NAME.search(name) or name.casefold() in _RESERVED:
        raise RosterError("This name cannot be used.")
    if len(persona) > MAX_PERSONA:
        raise RosterError(f"A persona can have up to {MAX_PERSONA} characters.")
    change = {
        "name": "" if name == default.name else name,
        "persona": "" if persona == default.persona else persona,
        "off": off,
    }
    return {key: value for key, value in change.items() if value}


def _file() -> Path:
    return config.DATA_DIR / "team.json"


def load() -> Roster:
    """The team as it is kept. A file that cannot be read, or an entry that
    makes no sense, counts as not changed: a task has to run either way."""
    try:
        saved = json.loads(_file().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return Roster()
    except (OSError, ValueError) as exc:
        logger.warning("could not read the team's settings: %s", exc)
        return Roster()
    changes = {}
    for agent_id, change in saved.items() if isinstance(saved, dict) else ():
        try:
            kept = _checked(agent_id, change.get("name") or "", change.get("persona") or "", change.get("off") is True)
        except (AttributeError, KeyError, TypeError, RosterError) as exc:
            logger.warning("left out a setting of agent %s: %s", agent_id, exc)
            continue
        if kept:
            changes[agent_id] = kept
    # Never a step with nobody in it, whatever the file says.
    team = Roster(changes)
    for spec in TEAM:
        if not team.has_everyone_needed(spec.stage):
            changes[spec.id].pop("off")
    return Roster({agent_id: change for agent_id, change in changes.items() if change})


def save(team: Roster) -> None:
    path = _file()
    path.parent.mkdir(parents=True, exist_ok=True)
    # In one step, so a crash halfway never leaves half a file.
    partial = path.with_suffix(".tmp")
    partial.write_text(json.dumps(team.changes, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(partial, path)
