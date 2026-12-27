"""The two lines a review ends with: what was done, and whether it passed.

The task page reads them to say how a run ended, so the user does not have
to open the review to find out.
"""

from __future__ import annotations

import re

LANGUAGE_RULE = """\
LANGUAGE
Whatever a person will read, write it in the language the user wrote their
request in. Keep code, file paths, commands, names from the project and the
fixed labels of your output format exactly as they are. This changes only the
language, not what you do or how much you write."""

# For the agents that read the request first. Shorter than the rule above on
# purpose: their prompts decide whether to ask the user anything, and only
# the language of what they write should change.
BRIEF_LANGUAGE_RULE = """\
LANGUAGE
Write your restatement of the request, and anything else the user will read,
in the language the user wrote their request in. This holds after the user
has answered your questions as well: their answers do not change the
language. Keep the fixed labels of your output format in English."""

# What a script says about the language of a request. Kana first: Japanese is
# written with Chinese characters too.
_SCRIPTS = (
    ("Japanese", re.compile(r"[\u3040-\u30ff]")),
    ("Korean", re.compile(r"[\uac00-\ud7af]")),
    ("Chinese", re.compile(r"[\u4e00-\u9fff]")),
)
_LATIN_WORD = re.compile(r"[A-Za-z]{2,}")


def request_language(request: str) -> str | None:
    """The language a request is written in, when its script tells; otherwise None.

    A request in Chinese names files and functions in Latin letters, and one
    in English may quote a few Chinese characters: the larger share decides.
    """
    words = len(_LATIN_WORD.findall(request))
    asian = sum(len(script.findall(request)) for _, script in _SCRIPTS)
    if asian <= words:
        return None
    return next(name for name, script in _SCRIPTS if len(script.findall(request)) * 10 >= asian)


def write_in(request: str) -> str:
    """One line naming the language to write in, or nothing when it is not plain.

    "The language of the request" was not enough: an agent that had just read
    an English project now and then answered a Chinese request in English.
    """
    language = request_language(request)
    if not language:
        return ""
    return (
        f"The request is in {language}, so write in {language}: every finding, explanation, "
        f"heading of your own and summary, from the first line on. The project's files being in "
        f"English does not change that. Code, paths, commands and the fixed labels stay as they are."
    )


CLOSING_FORMAT = """\
CLOSING LINES
End your review with these two lines, each on a line of its own (before the
handoff block, if you write one):

Summary: <one or two plain sentences for the person who asked: what was made or changed. No praise, nothing about the team or the process.>
Verdict: APPROVED

Write "Verdict: NEEDS WORK" instead when something asked for is missing or
wrong. Write the summary in the language the user wrote their request in: a
request in Chinese gets a summary in Chinese, even when the code and the rest
of this conversation are in English. Keep the two labels in English.

The files the executor wrote out are saved into the project by the system once
this review is over. Judge their content; do not report them as missing from
the folder, unsaved or unconfirmed on disk."""

# The person who asked reads this instead of the code. Sizes and line numbers
# are left out on purpose: the program counts those (files/change_report.py).
CHANGE_FORMAT = """\
CHANGE LINES
The person who asked will not read the code. Right before the Summary line,
write for them what the work changed, in this form, each on a line of its own:

Change: <one thing that is different now for someone who uses the result>
Why: <what that is good for, or what would go wrong without it>
Where: <file path: function or class names, comma-separated; another path: names>

Repeat those three lines for each change, one to five in all, the most
important first. Group by what is different for the person, not by file, and do
not list tests as a change. Give the reason itself: not "this meets the
requirement that ...". Then, once:

Affects: <something that worked before and may now behave differently, and for whom>
Try: <one thing the person can do in a minute to see that it works>

Write up to three Affects lines, each about a real consequence you can point to
in the code, or the single line "Affects: none". Write one or two Try lines.
A limit of the new part is not an effect on what was there. For Try, name what
to click or enter where the work has something to open; a command only where it
has not.
Do not say how large the change is and give no line numbers or test counts:
the system counts those. Except in Where, write as you would speak to a friend
who does not program: short sentences, and no names of functions, parameters or
files they did not use themselves. Write the text in the language of the
request and keep the labels in English."""

# A run with no executor (a question, a brainstorm) ends at the planning stage:
# what that stage writes is all the user gets, so it has to be the answer.
ANSWER_INSTRUCTION = """\
YOU WRITE THE ANSWER
Nobody builds anything after you in this run. What you write is the answer
the user reads, so this replaces the plan format above:

- Give them what they asked for itself: the explanation, the ideas, the
  analysis or the design. Not steps for somebody else to produce it.
- Write to the user, in the language of their request.
- Keep to any length or format they asked for. A short question gets a short answer.
- No "[PLANNER]" header, no verification criteria, no routing or handoff lines,
  and nothing addressed to EXECUTOR or the team."""

ANSWER_REVIEW_NOTE = """\
There was no executor in this run. The planning stage wrote the answer the
user will read: judge whether it answers their request, correctly and in
their language. In the Summary line say what the answer covers, as you would
tell the user; do not name stages or agents there."""

# One more pass by the answer's writer when the review asks for changes.
ANSWER_FIX_INSTRUCTION = """\
The review of your answer asked for changes. It is below.

Write the answer again, complete, with every problem the review names fixed.
The user will read only this new version, so it has to stand on its own: do
not mention the review or the earlier version, and add nothing the review did
not ask for. Keep to every limit the request set (length, number of sentences
or items, language): anything you add around the answer, such as an
assumption or a closing note, counts toward those limits. Write it in the
language of their request, which may not be the language of this note.

The review:
{review}"""

ANSWER_RECHECK_INSTRUCTION = """\
The answer was written again after the review below. The new answer follows
the review and replaces the first one in full: the user reads only the new one.

Check only whether the problems the review named are fixed in the new answer.
Say briefly which are and which are not, then end with the closing lines. The
Summary line says what the new answer gives the user, in the language of
their request.

The review:
{review}

The new answer:
{revision}"""

# One more pass by the executor when the review asks for changes.
REVIEW_FIX_ROUNDS = 1

FIX_INSTRUCTION = """\
The review of your work asked for changes. It is below.

Fix every problem it names. Output again, in full and in the same file format
as before, each file that has to change. Leave out files that need no change:
they are kept as you wrote them. Add nothing the review did not ask for.
Start with the first file: the system saves what you output, so there is
nothing to explain about saving. Anything you write around the files is for
the person who made the request: write it in the language of their request,
which may not be the language of this note.

The review:
{review}"""

RECHECK_INSTRUCTION = """\
The executor revised its work after the review below. What it changed follows
the review; the files it did not output again are unchanged.

Check only whether the problems the review named are now fixed. Say briefly
which are and which are not, then end with the closing lines. The person who
asked has not read the first review: the Summary line says what the whole
run produced for them, not only what was revised. The same goes for the Change,
Why, Where, Affects and Try lines: write them again for the whole run. Write
the whole check, those lines and the Summary line included, in the language of their request, which may not be the
language of this note.

The review:
{review}

The revision:
{revision}"""

_SUMMARY = re.compile(r"^\s*\**\s*Summary\s*\**\s*[:：]\s*\**\s*(.+?)\s*$", re.IGNORECASE | re.MULTILINE)
_VERDICT = re.compile(
    r"^\s*\**\s*(?:Verdict|Overall)\s*\**\s*[:：]\s*\**\s*(APPROVED|NEEDS[ _]WORK)",
    re.IGNORECASE | re.MULTILINE,
)
_NEEDS_WORK = re.compile(r"\b(FIX_REQUIRED|REVISION_REQUIRED)\b")
_APPROVED = re.compile(r"\bAPPROVED\b")


def parse_closing(output: str) -> dict[str, str]:
    """The summary and verdict a review ended with; "" for whichever is absent."""
    summaries = _SUMMARY.findall(output)
    verdicts = _VERDICT.findall(output)
    if verdicts:
        verdict = "approved" if verdicts[-1].upper() == "APPROVED" else "needs_work"
    elif _NEEDS_WORK.search(output):
        verdict = "needs_work"
    elif _APPROVED.search(output):
        verdict = "approved"
    else:
        verdict = ""
    return {"summary": summaries[-1].strip("* ") if summaries else "", "verdict": verdict}


_CHANGE_LINE = re.compile(
    r"^\s*(?:[-*]\s+)?\**\s*(Change|Why|Where|Affects|Try)\s*\**\s*[:：]\s*\**\s*(.+?)\s*$", re.IGNORECASE,
)
_NOTHING = re.compile(r"^(?:none|nothing|n/?a|无|没有|暂无)[\s.。]*$", re.IGNORECASE)


def parse_changes(output: str) -> dict[str, list]:
    """The change lines a review ended with: {"changes": [{what, why, where}], "affects", "try"}."""
    report: dict[str, list] = {"changes": [], "affects": [], "try": []}
    fenced = False
    for line in output.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        found = None if fenced else _CHANGE_LINE.match(line)
        if not found:
            continue
        label, text = found[1].lower(), found[2].strip("* ")
        if label == "change":
            report["changes"].append({"what": text, "why": "", "where": ""})
        elif label in ("affects", "try"):
            if not _NOTHING.match(text):
                report[label].append(text)
        elif report["changes"]:
            report["changes"][-1][label] = text
    # "Change:" may also open a remark of the review's own; only one that says where is part of the report.
    report["changes"] = [c for c in report["changes"] if c["why"] or c["where"]][:5]
    report["affects"], report["try"] = report["affects"][:3], report["try"][:2]
    return report
