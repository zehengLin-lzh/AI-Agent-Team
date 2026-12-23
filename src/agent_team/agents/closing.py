"""The two lines a review ends with: what was done, and whether it passed.

The task page reads them to say how a run ended, so the user does not have
to open the review to find out.
"""

from __future__ import annotations

import re

CLOSING_FORMAT = """\
CLOSING LINES
End your review with these two lines, each on a line of its own (before the
handoff block, if you write one):

Summary: <one or two plain sentences for the person who asked: what was made or changed. No praise, nothing about the team or the process.>
Verdict: APPROVED

Write "Verdict: NEEDS WORK" instead when something asked for is missing or
wrong. Write the summary in the user's language; keep the two labels in English."""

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
