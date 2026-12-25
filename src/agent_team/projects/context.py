"""What a run is told about its project: the rules that apply, and a brief.

One object per run. Each agent call asks it for the text to add to that
agent's instructions; it answers by stage and by the files the work is
about, within a fixed allowance, and remembers which rules it handed out
so the task can say so afterwards.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache

from agent_team.projects.types import RULE_STAGES, Rule, RuleOrigin

# Rough tokens, the same measure as agents/context.py (4 characters each).
CHARS_PER_TOKEN = 4
# The allowance comes out of what the run would otherwise spend on showing
# project files (config.PROJECT_CONTEXT_MAX_TOKENS), never on top of it: a
# local model's context is sized from the whole prompt, and a larger one
# times out.
RULES_TOKENS = 1200
RULES_TOKENS_LOCAL = 400          # a small local model: a few lines, no brief
BRIEF_TOKENS = 600
LOCAL_PROVIDERS = frozenset({"ollama", "huggingface"})
# A rule file gets at least this much room, or is only named.
MIN_FILE_TOKENS = 60

_LEGACY_STAGES = {"ORCHESTRATOR": "orchestrator", "THINKER": "thinker", "PLANNER": "planner",
                  "EXECUTOR": "executor", "REVIEWER": "reviewer"}
_FILE_BLOCK = re.compile(r"^-{3}\s*FILE:\s*(.+?)\s*-{3}[ \t]*$", re.MULTILINE)
_HEADERS = {
    "planner": "PROJECT RULES — this project's own rules. Plan within them.",
    "executor": "PROJECT RULES — this project's own rules. Keep to every one of them in what you write.",
    "reviewer": (
        "PROJECT RULES — this project's own rules. Check the work against each of them, "
        "and name any rule it breaks."
    ),
}


def stage_of(agent_name: str) -> str:
    """The stage an agent works in: planner, executor, reviewer, or something else."""
    from agent_team.agents.definitions import AGENT_REGISTRY_MAP
    spec = AGENT_REGISTRY_MAP.get(agent_name)
    return spec.stage if spec else _LEGACY_STAGES.get(agent_name, "")


@lru_cache(maxsize=512)
def _pattern(glob: str) -> re.Pattern:
    """A path glob as git and Claude Code read it: `**` crosses folders, `*` does not."""
    out, i = [], 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif glob.startswith("**", i):
            out.append(".*")
            i += 2
        elif glob[i] == "*":
            out.append("[^/]*")
            i += 1
        elif glob[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(glob[i]))
            i += 1
    return re.compile("".join(out) + r"\Z")


def glob_matches(glob: str, path: str) -> bool:
    glob = glob.strip().removeprefix("./")
    if not glob:
        return False
    if "/" not in glob:
        # "*.md" means such a file anywhere, as in .gitignore.
        return bool(_pattern(glob).match(path.rsplit("/", 1)[-1]))
    return bool(_pattern(glob).match(path))


def files_in(text: str) -> set[str]:
    """Files a piece of text is about: FILE blocks it wrote, and files it names."""
    from agent_team.agents.continuation import files_named_in
    found = {path.strip().removeprefix("./") for path in _FILE_BLOCK.findall(text or "")}
    found.update(files_named_in(text or ""))
    return found


@dataclass
class ProjectContext:
    project_id: str
    root: str
    rules: list[Rule] = field(default_factory=list)   # the active ones, rule files included
    brief: str = ""
    subdir: str = ""                                  # where the run works, relative to root
    local_model: bool = False
    # rule id -> stages that were given it
    used: dict[str, set[str]] = field(default_factory=dict)
    brief_given: bool = False

    @property
    def available(self) -> int:
        return len(self.rules)

    @property
    def rules_tokens(self) -> int:
        return RULES_TOKENS_LOCAL if self.local_model else RULES_TOKENS

    def reserved_tokens(self) -> int:
        """How much of the project-files allowance this context will use at most."""
        if not self.rules and not self.brief:
            return 0
        need = sum(len(r.text) + len(r.detail) + 8 for r in self.rules) // CHARS_PER_TOKEN + 30
        reserved = min(self.rules_tokens, need)
        if self.brief and not self.local_model:
            reserved += min(BRIEF_TOKENS, len(self.brief) // CHARS_PER_TOKEN + 10)
        return reserved

    def _in_project(self, path: str) -> str:
        """A path as the run names it, relative to the project root."""
        path = path.strip().removeprefix("./")
        return f"{self.subdir}/{path}" if self.subdir else path

    def _applies(self, rule: Rule, stage: str, paths: set[str]) -> bool:
        if rule.stages and stage not in rule.stages:
            return False
        if not rule.paths or not paths:
            # No scope, or nothing known yet about which files the work
            # touches: better told than not.
            return True
        return any(glob_matches(glob, path) for glob in rule.paths for path in paths)

    def block(self, agent_name: str, about: list[str] | tuple[str, ...] = ()) -> str:
        """The text to add to this agent's instructions; "" when it gets none.

        `about` is the text that says which files the work touches: the
        request, the plan, what the executor wrote.
        """
        stage = stage_of(agent_name)
        parts = []
        if stage in ("orchestrator", "planner") and self.brief and not self.local_model:
            brief = self.brief
            if len(brief) > BRIEF_TOKENS * CHARS_PER_TOKEN:
                brief = brief[:BRIEF_TOKENS * CHARS_PER_TOKEN].rsplit("\n", 1)[0] + "\n…"
            parts.append(f"ABOUT THIS PROJECT (written from its files):\n{brief}")
            self.brief_given = True
        if stage in RULE_STAGES:
            rules = self._rules_text(stage, about)
            if rules:
                parts.append(rules)
        return "\n\n".join(parts)

    def _rules_text(self, stage: str, about) -> str:
        paths = {self._in_project(p) for text in about for p in files_in(text)}
        chosen = [r for r in self.rules if self._applies(r, stage, paths)]
        if not chosen:
            return ""
        budget = self.rules_tokens * CHARS_PER_TOKEN
        lines = [_HEADERS[stage]]
        spent = len(lines[0])
        given: list[Rule] = []
        # One-line rules first: they are cheap, and a long rule file must not crowd them out.
        for rule in (r for r in chosen if r.origin is not RuleOrigin.REPO):
            scope = f" (for {', '.join(rule.paths)})" if rule.paths else ""
            line = f"- {rule.text}{scope}"
            if spent + len(line) > budget:
                continue                 # too long to fit; the shorter ones after it still may
            lines.append(line)
            spent += len(line) + 1
            given.append(rule)
        files = [r for r in chosen if r.origin is RuleOrigin.REPO]
        only_named = []
        for index, rule in enumerate(files):
            room = (budget - spent) // max(1, len(files) - index)
            if room < MIN_FILE_TOKENS * CHARS_PER_TOKEN:
                only_named.append(rule.text)
                continue
            body = rule.detail
            if len(body) > room:
                body = body[:room].rsplit("\n", 1)[0] + "\n… [cut: read the file for the rest]"
            section = f"\nFrom {rule.text}:\n{body}"
            lines.append(section)
            spent += len(section) + 1
            given.append(rule)
        if only_named:
            lines.append(f"\nThe project also keeps rules in {', '.join(only_named)} (not shown here).")
        if not given:
            return ""
        for rule in given:
            self.used.setdefault(rule.id, set()).add(stage)
        return "\n".join(lines)

    def report(self) -> dict:
        """For the task's `project_context` event."""
        by_id = {rule.id: rule for rule in self.rules}
        return {
            "rules": [
                {"id": rule_id, "text": by_id[rule_id].text, "origin": by_id[rule_id].origin.value,
                 "stages": [s for s in RULE_STAGES if s in stages]}
                for rule_id, stages in self.used.items() if rule_id in by_id
            ],
            "available": self.available,
            "brief": self.brief_given,
        }

    def stored_rule_ids_used(self) -> list[str]:
        """Ids of the used rules that are rows in the store (rule files are not)."""
        return [rule_id for rule_id in self.used if not rule_id.startswith("repo:")]
