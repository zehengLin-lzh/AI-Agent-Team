"""Questions an agent puts to the user, as choices rather than prose.

An agent that cannot go on without the user ends its output with a block:

    ---QUESTIONS---
    Q: How much time can you put in?
    TYPE: single
    - Full time
    - Part time
    Q: Which markets?
    TYPE: multi
    - China
    - Overseas
    ---END_QUESTIONS---

Each client then shows one question at a time with its options (and always a
way to type something else). The older `WAITING_FOR_USER: <text>` line is
still read, as one question with no options.
"""
from __future__ import annotations

import re

MAX_QUESTIONS = 4
MAX_OPTIONS = 5
MAX_QUESTION_ROUNDS = 2   # times one task may stop to ask the user

QUESTIONS_FORMAT = """\
ASKING THE USER
Ask only what you cannot find out or sensibly assume, and only what changes
what the team will do. Never ask for something the user already said, and
never ask the user about your colleagues or their work.
To ask, end your output with this block and nothing after it:

---QUESTIONS---
Q: <one short question>
TYPE: single
- <a likely answer, a few words>
- <another likely answer>
Q: <next question>
TYPE: multi
- <option>
- <option>
---END_QUESTIONS---

Rules: at most 4 questions, each about one thing. Give 2 to 4 options per
question, the most likely first. TYPE is "single" (pick one), "multi" (pick
any) or "text" (no options: the user types). Do not add an "Other" option:
the user can always type their own answer. Write the questions and options
in the user's language."""

NO_MORE_QUESTIONS = (
    "You may not ask the user anything more in this task. Where something is "
    "still unknown, choose a sensible assumption, state it in one line, and continue."
)

_BLOCK = re.compile(r"-{3}\s*QUESTIONS\s*-{3}(.*?)(?:-{3}\s*END_QUESTIONS\s*-{3}|\Z)", re.DOTALL | re.IGNORECASE)
_LEGACY = re.compile(r"WAITING_FOR_USER:\s*(.+?)(?:\n\n|\Z)", re.DOTALL)
_QUESTION = re.compile(r"^(?:\*\*)?Q\s*\d*\s*[:：.)]\s*(.+?)(?:\*\*)?$", re.IGNORECASE)
_TYPE = re.compile(r"^TYPE\s*[:：]\s*(\w+)", re.IGNORECASE)
_OPTION = re.compile(r"^(?:[-*•]|\(?[a-zA-Z0-9]{1,2}[.)])\s+(.+)$")
# An "other" choice the agent added although it was told not to: every client
# already offers a way to type an answer. Only the bare placeholder is one:
# "Other", "Other (please specify)", "其他", "其他方式（请直接输入）". An
# option that merely starts that way ("Other files too", "其他文件也一起改")
# is a real answer. (No \b here: it never matches between two Chinese
# characters, which is how "其他方式（…）" used to get through.)
_OTHER = re.compile(
    r"^(?:others?(?:\s+option)?|something\s+else|其[他它](?:方式|方案|选项|做法|想法|情况)?)"
    r"\s*(?:[（(][^（()）]*[)）]|[:：,，\-—–]\s*.*)?[\s。.]*$",
    re.IGNORECASE,
)


def parse_questions(output: str) -> list[dict]:
    """The questions an agent's output asks: [{id, text, multi, options}]."""
    block = _BLOCK.search(output or "")
    if block:
        questions = _parse_block(block.group(1))
        if questions:
            return questions
    legacy = _LEGACY.search(output or "")
    if legacy:
        return [{"id": "q1", "text": legacy.group(1).strip(), "multi": False, "options": []}]
    return []


def _parse_block(body: str) -> list[dict]:
    questions: list[dict] = []
    current: dict | None = None
    kind = ""

    def close() -> None:
        nonlocal current, kind
        if current is not None and current["text"]:
            if kind == "text":
                current["options"] = []
            current["multi"] = kind == "multi" and bool(current["options"])
            questions.append(current)
        current, kind = None, ""

    for raw in body.splitlines():
        line = raw.strip()
        if not line:
            continue
        asked = _QUESTION.match(line)
        if asked:
            close()
            current = {"id": f"q{len(questions) + 1}", "text": asked.group(1).strip(), "multi": False, "options": []}
            continue
        if current is None:
            continue
        typed = _TYPE.match(line)
        if typed:
            kind = typed.group(1).lower()
            continue
        option = _OPTION.match(line)
        if option:
            text = option.group(1).strip().strip("*").strip()
            if text and not _OTHER.match(text) and len(current["options"]) < MAX_OPTIONS:
                current["options"].append(text)
    close()
    return questions[:MAX_QUESTIONS]


def questions_as_text(questions: list[dict]) -> str:
    """The same questions for a client that can only show text."""
    if len(questions) == 1 and not questions[0]["options"]:
        return questions[0]["text"]
    lines: list[str] = []
    for number, question in enumerate(questions, 1):
        lines.append(f"{number}. {question['text']}")
        lines += [f"   - {option}" for option in question["options"]]
    return "\n".join(lines)


def strip_questions(output: str) -> str:
    """An agent's output without its question block or waiting line."""
    text = _BLOCK.sub("", output or "")
    return re.sub(r"WAITING_FOR_USER:.*?(?:\n\n|\Z)", "", text, flags=re.DOTALL).rstrip()


_HANDOFF = re.compile(r"-{3}\s*HANDOFF\s*-{3}.*?(?:-{3}\s*END_HANDOFF\s*-{3}|\Z)", re.DOTALL)
# "-> Routing to: EXECUTOR", with or without the arrow: who works next, for the pipeline.
_ROUTING = re.compile(r"^[ \t]*(?:(?:->|→)[ \t]*)?Routing to[ \t]*[:：].*$\n?", re.MULTILINE)
_OWN_NAME = re.compile(r"\A\s*\[[^\]\n]{1,40}\][ \t]*(?:\n|\Z)")


def for_readers(output: str) -> str:
    """An agent's output as a person reads it, wherever it is kept or shown.

    Without what it wrote for the pipeline (the handoff to the next stage, the
    line saying who works next, its questions block) and without its own name on a line of its own on top.
    What is kept outside a task's own page (a project's artifacts, a team's
    reply in a discussion) is kept like this: nobody reads the handoff there,
    and a later round that is shown the text should not take it for its own.
    """
    text = strip_questions(_ROUTING.sub("", _HANDOFF.sub("", output or "")))
    return _OWN_NAME.sub("", text).strip()


def clarifications_text(rounds: list[dict], may_ask: bool) -> str:
    """What the user has already answered, for every later agent call."""
    parts: list[str] = []
    if rounds:
        parts.append(
            "THE USER'S ANSWERS (given during this task). Treat them as settled: "
            "build on them, and do not ask about them again."
        )
        for entry in rounds:
            parts.append(f"Asked:\n{questions_as_text(entry['questions'])}\nThe user answered:\n{entry['answer']}")
    if not may_ask:
        parts.append(NO_MORE_QUESTIONS)
    return "\n\n".join(parts)
