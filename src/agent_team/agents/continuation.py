"""Noticing that an executor stopped before its files were all written.

An executor hands files over as ``--- FILE: path --- … --- END FILE ---``
blocks and names the next one on a ``Next:`` line. Three things leave the
job half done while the answer still looks finished:

* the model ends its turn after ``Next: some/file`` instead of writing it;
* the answer runs into the model's output limit in the middle of a file;
* the model says it has created a file the request names, and never
  outputs it.

This module tells those apart from a finished answer and joins what the
executor writes when it is asked to carry on. It runs no model itself.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_CONTINUATIONS = 6   # times one executor is asked to carry on

_OPEN = re.compile(r"^-{3}\s*FILE:\s*(.+?)\s*-{3}[ \t]*$", re.MULTILINE)
_CLOSE = re.compile(r"^-{3}\s*END\s*FILE\s*-{3}[ \t]*$", re.MULTILINE)
_NEXT = re.compile(r"^\s*Next:\s*(.+?)\s*$", re.MULTILINE)
_FENCE = re.compile(r"^```[\w+-]*[ \t]*\n")
# What an executor writes after "Next:" when nothing is left.
_NOTHING_LEFT = re.compile(
    r"all\s+(?:files\s+)?(?:are\s+)?(?:complete|done|written)|^(?:none|nothing|done|complete|n/?a|-|—)\W*$"
    r"|全部(?:文件)?(?:已)?完成|^(?:无|没有|完成)\W*$",
    re.IGNORECASE,
)


# A file named in plain text: a path ending in an extension files have.
# ASCII only, so that it is found inside a sentence written without spaces,
# and never part of a web address.
_NAMED = re.compile(
    r"(?<![A-Za-z0-9_./@-])((?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*"
    r"\.(?:md|txt|csv|tsv|json|ya?ml|toml|ini|cfg|xml|html?|css|py|ipynb|js|jsx|ts|tsx|sh|sql"
    r"|rs|go|java|kt|swift|c|h|cpp|rb|php))(?![A-Za-z0-9_/-])",
    re.IGNORECASE,
)


# "Node.js", "Vue.js": a product's name, not a file.
_PRODUCT = re.compile(r"^[A-Z][A-Za-z0-9]*\.js$")


def _same_file(one: str, other: str) -> bool:
    one, other = one.removeprefix("./"), other.removeprefix("./")
    return one == other or one.endswith(f"/{other}") or other.endswith(f"/{one}")


def files_named_in(request: str) -> list[str]:
    """The files a request mentions by name, each once, in the order it mentions them."""
    named: list[str] = []
    for found in _NAMED.findall(request):
        path = found.removeprefix("./")
        if _PRODUCT.match(path):
            continue
        same = next((i for i, kept in enumerate(named) if _same_file(kept, path)), None)
        if same is None:
            named.append(path)
        elif len(path) > len(named[same]):
            named[same] = path   # the fuller path of a file first named in short
    return named


@dataclass(frozen=True)
class Unfinished:
    """What an executor's answer still owes."""

    written: tuple[str, ...]      # files handed over whole, in order
    cut_off: str = ""             # the file the answer stopped inside
    announced: str = ""           # what it said came next, and did not write
    unwritten: tuple[str, ...] = ()   # files the request names that are not in the answer

    @property
    def missing(self) -> str:
        return self.cut_off or self.announced or ", ".join(self.unwritten)


def _blocks(text: str) -> tuple[list[str], re.Match | None]:
    """The files closed properly, and the opening line of one left open."""
    written: list[str] = []
    still_open: re.Match | None = None
    position = 0
    while True:
        opening = _OPEN.search(text, position)
        if opening is None:
            break
        closing = _CLOSE.search(text, opening.end())
        following = _OPEN.search(text, opening.end())
        if closing is None or (following is not None and following.start() < closing.start()):
            if following is None:
                still_open = opening
                break
            # A block that never closed before the next one began: the writer
            # takes it as ending there, so it counts as written.
            written.append(opening.group(1))
            position = following.start()
            continue
        written.append(opening.group(1))
        position = closing.end()
    return written, still_open


def unfinished(output: str, expected: tuple[str, ...] | list[str] = ()) -> Unfinished | None:
    """What is still owed in an executor's answer, or None when it is whole.

    ``expected`` are files the answer has to hold whatever it says of itself:
    the ones the request names and the project does not have yet.
    """
    written, still_open = _blocks(output)
    if still_open is not None:
        return Unfinished(tuple(written), cut_off=still_open.group(1))
    if written:
        # Only after a file: prose that holds a "Next:" line is not a file left unwritten.
        tail = output[list(_CLOSE.finditer(output))[-1].end():]
        announced = _NEXT.findall(tail)
        upcoming = announced[-1].strip("`*\"' ") if announced else ""
        if upcoming and not _NOTHING_LEFT.search(upcoming) and upcoming not in written:
            return Unfinished(tuple(written), announced=upcoming)
    unwritten = tuple(
        path for path in expected if not any(_same_file(path, done) for done in written)
    )
    if unwritten:
        return Unfinished(tuple(written), unwritten=unwritten)
    return None


def carry_on_instruction(state: Unfinished) -> str:
    """What to tell the executor so that it picks up where it stopped."""
    done = ", ".join(state.written) or "none yet"
    if state.cut_off:
        return (
            f"Your answer was cut off in the middle of `{state.cut_off}`.\n"
            f"Files already written in full: {done}.\n"
            "Continue from exactly where it stopped: output the rest of that file, starting "
            "with the very next character. Do not repeat anything already written, do not "
            "add a new FILE line for it, and do not wrap it in a code fence. Close it with "
            "--- END FILE ---, then write every file that is still left, each in its own "
            "--- FILE: path --- … --- END FILE --- block. When nothing is left, end with "
            "`Next: all files complete`."
        )
    if not state.announced:
        return (
            "The request asks for these files, and your answer does not contain them: "
            f"{', '.join(state.unwritten)}.\n"
            f"Files already written in full: {done}.\n"
            "Saying that a file was created does not create it: a file exists only when you "
            "output it as a --- FILE: path --- … --- END FILE --- block. Write each missing "
            "file now, in full, each in its own block, then end with `Next: all files "
            "complete`. If the request does not in fact ask you to create one of them, "
            "leave that one out."
        )
    return (
        f"You stopped after announcing `Next: {state.announced}` without writing it.\n"
        f"Files already written in full: {done}.\n"
        "Write it now, and after it every file that is still left, each in its own "
        "--- FILE: path --- … --- END FILE --- block. Do not repeat a file already written. "
        "Do not stop until all of them are written, then end with `Next: all files complete`."
    )


def _without_repeat(so_far: str, more: str) -> str:
    """``more`` without what it repeats from the end of ``so_far``.

    Asked to resume at the very next character, a model usually starts the
    line it was cut off in again, and sometimes a few lines before it.
    Only a repeat that starts at the beginning of a line is taken for one:
    the unfinished last line, alone or with whole lines before it. After a
    finished line a repeat has to be long to count, since two lines of a
    file may well be the same.
    """
    more = more.lstrip("\n") if not so_far.endswith("\n") else more
    line_starts = [0] + [m.end() for m in re.finditer(r"\n", so_far)]
    mid_line = not so_far.endswith("\n")
    for start in line_starts[-40:]:          # earliest first: the longest repeat wins
        repeated = so_far[start:]
        if mid_line:
            enough = len(repeated.strip()) >= 2
        else:
            enough = repeated.count("\n") >= 2 and len(repeated.strip()) >= 60
        if enough and more.startswith(repeated):
            return more[len(repeated):]
    return more


def join(so_far: str, more: str, state: Unfinished) -> str:
    """The executor's answer with what it wrote on being asked to carry on."""
    if not state.cut_off:
        return f"{so_far.rstrip()}\n\n{more.lstrip()}"
    opening = _OPEN.match(more.lstrip())
    if opening is not None and opening.group(1) == state.cut_off:
        # It began the file again instead of resuming: the half-written copy goes.
        _, still_open = _blocks(so_far)
        kept = so_far[:still_open.start()] if still_open is not None else so_far
        return kept + more.lstrip()
    fence = _FENCE.match(more)
    if fence is not None:
        # A fence put around the rest of the file is not part of the file.
        more = more[fence.end():]
        closing = _CLOSE.search(more)
        if closing is not None:
            more = re.sub(r"\n```[ \t]*\n?$", "\n", more[:closing.start()]) + more[closing.start():]
    return so_far + _without_repeat(so_far, more)


def made_progress(before: Unfinished, after_text: str) -> bool:
    """Whether carrying on produced anything: a file closed, or a new one begun."""
    written, still_open = _blocks(after_text)
    if len(written) > len(before.written):
        return True
    return still_open is not None and still_open.group(1) != before.cut_off
