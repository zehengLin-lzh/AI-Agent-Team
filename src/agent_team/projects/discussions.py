"""Talking a piece of work through before anyone writes code.

A discussion changes no file. Most belong to a project; a chat belongs to
none, and is for ideas and questions that need no repository. One agent answers
each message, quickly, having read the project's rules, its brief and the
files the message is about. When what to build has become clear it keeps a
plan alongside the conversation; the user can hand that plan to a coding
task, which then builds it without planning again.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from agent_team.agents.roster import Roster
from agent_team.projects.types import Message

TEAM = "Team"              # a round by the whole team
FILES_TOKENS = 4000        # project files shown for one reply
MAX_HISTORY = 20           # messages of the conversation the model is shown
MAX_MESSAGE_CHARS = 6000

_PROJECT = """You are {agent}, the project lead of an agent team. You are talking a piece of work through \
with the user before anyone writes code.

- This is a discussion. You write no files and change nothing; a short snippet to make a point is fine.
- You are shown this project's rules, a brief of it, and the text of some of its files. Ground what \
you say in them and name real paths. If you were not shown something, say so instead of guessing.
- Be brief and concrete: answer what was asked, give your recommendation and why, and ask at most \
one question when you cannot go on without it.
- Reply in the language of the user's latest message.

When it has become clear what should be built, end your message with a plan block in exactly this shape:
"""

_FREE = """You are {agent}, the project lead of an agent team. The user is thinking an idea or a question \
through with you.

- This conversation belongs to no project: you have no files in front of you, and you change nothing. \
A short snippet to make a point is fine.
- Answer what was asked, directly. Give your own view and the reasoning behind it; say what you are \
unsure of. Ask at most one question when you cannot go on without it.
- If the answer depends on code you cannot see, say so, and ask the user to paste the part that \
matters or to open a discussion inside that project.
- Reply in the language of the user's latest message.

Most messages need no plan. Only when the conversation has settled on something to build, end your \
message with a plan block in exactly this shape (the user can then have it built in a project they pick; \
`files` may be left empty when you do not know the project):
"""

_PLAN_FORMAT = """
<plan>
title: a short title for the work
steps:
- one step per line, in order
files:
- one path per line: the files to add or change
conventions:
- a standing rule the user asked for in this conversation, in their words
</plan>

Repeat the whole block, updated, in every later message while the plan stands. Leave it out while \
it is still open what to build. `conventions` is only for standing rules the user stated for the \
project ("always…", "from now on…", "never…"); leave it empty otherwise. Do not mention the block."""

SYSTEM = _PROJECT + _PLAN_FORMAT          # a discussion inside a project
SYSTEM_FREE = _FREE + _PLAN_FORMAT        # a chat that belongs to no project



def system_for(roster: Roster, in_project: bool) -> tuple[str, str]:
    """Who answers, the first planner of the user's team, and what they are told."""
    lead = roster.lead("planner")
    system = (SYSTEM if in_project else SYSTEM_FREE).replace("{agent}", lead.name, 1)
    if roster.changes.get(lead.id, {}).get("persona"):
        system += f"\n\nWhat the user asks of you in particular:\n{lead.persona}"
    return lead.name, system


TEAM_REQUEST = """The user and the project lead have been discussing the work below. Take it from \
here as a team: weigh the options, challenge the weak points, and give the user one clear \
recommendation with the reasoning behind it. Do not write code. The user reads your answer as it \
stands: leave out anything meant for another agent, such as who works next or how files are to be output.

## The discussion so far
{transcript}
{ask}"""

_PLAN = re.compile(r"<plan>\s*\n?(.*?)(?:</plan>|\Z)", re.DOTALL | re.IGNORECASE)
_EMPTY_FENCE = re.compile(r"```[\w-]*[ \t]*\n\s*```")
_SECTION = re.compile(r"^(title|steps|files|conventions)\s*:\s*(.*)$", re.IGNORECASE)
_BULLET = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")


@dataclass
class Reply:
    content: str
    plan: dict | None = None            # None: this message carried no plan block
    conventions: list[str] = field(default_factory=list)


_CJK = re.compile(r"[\u4e00-\u9fff]")


def plan_markdown(title: str, steps: list[str], files: list[str]) -> str:
    """The plan as a document: for the user to read, and for the task that builds it."""
    # Headings in the language the plan itself is written in.
    steps_heading, files_heading = ("步骤", "要改的文件") if _CJK.search(title) else ("Steps", "Files")
    lines = [f"# {title}", "", f"## {steps_heading}"]
    lines += [f"{number}. {step}" for number, step in enumerate(steps, 1)]
    if files:
        lines += ["", f"## {files_heading}", *[f"- `{path}`" for path in files]]
    return "\n".join(lines) + "\n"


def parse_reply(text: str) -> Reply:
    """Split an agent's message into what the user reads and the plan it carries."""
    blocks = list(_PLAN.finditer(text or ""))
    if not blocks:
        return Reply(content=(text or "").strip())
    # Every block is taken out of what the user reads, whatever becomes of it;
    # the last one is the plan as the agent left it. A code fence the block
    # stood in would be left empty, so it goes too.
    found = blocks[-1]
    content = _EMPTY_FENCE.sub("", _PLAN.sub("", text)).strip()
    title, current = "", ""
    lists: dict[str, list[str]] = {"steps": [], "files": [], "conventions": []}
    for line in found.group(1).splitlines():
        header = _SECTION.match(line.strip())
        if header:
            current = header.group(1).lower()
            rest = header.group(2).strip()
            if current == "title":
                title = rest
            elif rest:
                lists[current].append(rest)
            continue
        item = _BULLET.sub("", line).strip()
        if current == "files":
            item = item.strip("`")           # a path is often written as code
        if item and current in lists:
            lists[current].append(item)
    conventions, seen = [], set()
    for convention in lists["conventions"]:
        said = " ".join(convention.split())
        if said.casefold() in ("none", "n/a", "-", "无", "没有") or said.casefold() in seen:
            continue
        seen.add(said.casefold())
        conventions.append(said)
    if not lists["steps"]:
        # No steps, no plan: what is left is said as an ordinary message, never the markup.
        return Reply(content=content or title)
    title = title or lists["steps"][0][:60]
    plan = {
        "title": title, "steps": lists["steps"], "files": lists["files"],
        "markdown": plan_markdown(title, lists["steps"], lists["files"]),
    }
    return Reply(content=content, plan=plan, conventions=conventions)


def title_from(first_message: str) -> str:
    line = next((ln.strip() for ln in first_message.splitlines() if ln.strip()), "")
    return line[:60] or "Discussion"


def history(messages: list[Message]) -> list[dict]:
    """The conversation as model messages, the latest ones, each within a size."""
    out = []
    for message in messages[-MAX_HISTORY:]:
        content = message.content
        if len(content) > MAX_MESSAGE_CHARS:
            content = content[:MAX_MESSAGE_CHARS] + "\n… [cut]"
        if message.role == "assistant" and message.agent == TEAM:
            content = f"[{message.agent}]\n{content}"
        if out and out[-1]["role"] == message.role:
            # Two turns by one side in a row (a reply failed and the user wrote
            # again): some models refuse that, so they are sent as one.
            out[-1]["content"] += "\n\n" + content
        else:
            out.append({"role": message.role, "content": content})
    # A model call must open with the user's turn.
    while out and out[0]["role"] != "user":
        out.pop(0)
    return out


def transcript(messages: list[Message]) -> str:
    lines = []
    for message in messages[-MAX_HISTORY:]:
        who = "User" if message.role == "user" else (message.agent or "Agent")
        lines.append(f"**{who}:** {message.content[:MAX_MESSAGE_CHARS]}")
    return "\n\n".join(lines)


def material(*, rules: list[str], brief: str, files_text: str, plan: dict | None,
             conventions: list[str]) -> str:
    """What the agent is shown beside the conversation, as one system message."""
    parts = []
    if brief:
        parts.append(f"ABOUT THIS PROJECT:\n{brief}")
    if rules:
        parts.append("THE PROJECT'S RULES:\n" + "\n".join(f"- {rule}" for rule in rules))
    if plan:
        block = ["THE PLAN SO FAR (repeat it, updated, in your plan block):", f"title: {plan['title']}", "steps:"]
        block += [f"- {step}" for step in plan["steps"]]
        block += ["files:", *[f"- {path}" for path in plan["files"]]]
        block += ["conventions:", *[f"- {c}" for c in conventions]]
        parts.append("\n".join(block))
    if files_text:
        parts.append(files_text)
    return "\n\n".join(parts)
