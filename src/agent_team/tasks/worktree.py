"""Git worktrees for tasks — each task edits its own checkout, on its own branch.

A task that targets a git repository never touches the user's working
files. It gets a branch cut from the repository's HEAD and a worktree of
that branch under WORKTREES_DIR. When it finishes, the user reviews the
difference and either merges it back, keeps the branch, or discards it.

Everything here is synchronous and shells out to `git` with an argument
list (never a shell string). Callers on the event loop use a thread.

Merging is deliberately timid: whenever git cannot merge cleanly the
repository is put back exactly as it was and MergeRefused says why.
"""
import os
import re
import shutil
import subprocess
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path

from agent_team.config import WORKTREES_DIR

_TIMEOUT = 120
# Beyond this a diff is not useful to read in a side panel.
MAX_DIFF_BYTES = 200_000
MAX_FILES = 500


class GitError(RuntimeError):
    """A git command failed unexpectedly."""


class MergeRefused(RuntimeError):
    """The merge was not done; the repository is as it was before.

    `code` is stable and meant for clients to translate:
    conflict, dirty, not_fast_forward, no_base_branch, nothing_to_accept.
    """

    def __init__(self, code: str, message: str, files: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.files = files or []


@dataclass
class RepoInfo:
    exists: bool                 # the path is a directory
    is_repo: bool = False        # inside a git work tree
    root: str | None = None      # top of that work tree
    subdir: str = ""             # the path, relative to root ("" = the root)
    branch: str | None = None    # None when HEAD is detached
    head: str | None = None      # None in a repository with no commits yet
    dirty_files: int = 0         # uncommitted changes (a task will not see them)
    # A repository that git cannot open: "missing" (there is no git on this
    # computer) or "refused" (git will not open it; git_detail says why). It
    # is not an ordinary folder, and must not be written into like one.
    git_problem: str | None = None
    git_detail: str = ""

    @property
    def can_isolate(self) -> bool:
        return self.is_repo and self.head is not None

    def to_dict(self) -> dict:
        return {**asdict(self), "can_isolate": self.can_isolate}


@dataclass
class Worktree:
    path: str                    # the worktree's root
    workdir: str                 # where the task works: path / subdir
    branch: str
    base_branch: str | None
    base_commit: str


@dataclass
class FileChange:
    path: str
    status: str                  # added | modified | deleted
    additions: int = 0
    deletions: int = 0
    binary: bool = False
    diff: str = ""
    truncated: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def _git(cwd: str | Path, *args: str, check: bool = True) -> subprocess.CompletedProcess:
    env = {
        **os.environ,
        "GIT_TERMINAL_PROMPT": "0",   # never wait for credentials
        "GIT_OPTIONAL_LOCKS": "0",    # status must not fight the user's own git
        "LC_ALL": "C",                # messages we match on stay in English
    }
    result = subprocess.run(
        ["git", "-c", "core.quotepath=off", *args],
        cwd=str(cwd), env=env, capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=_TIMEOUT,
    )
    if check and result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise GitError(f"git {args[0]} failed: {detail}")
    return result


_GIT_CHECK_S = 15.0
_git_checked: tuple[float, bool] = (float("-inf"), False)


def git_runs() -> bool:
    """Whether there is a git that can run on this computer.

    A Mac without Apple's command line tools does have /usr/bin/git, but it
    only offers to install them, in a window of its own each time it is run.
    So the tools are looked for first, without running it.
    """
    global _git_checked
    if time.monotonic() - _git_checked[0] < _GIT_CHECK_S:
        return _git_checked[1]
    found = shutil.which("git")
    try:
        if found == "/usr/bin/git" and sys.platform == "darwin":
            runs = subprocess.run(["/usr/bin/xcode-select", "-p"], capture_output=True, timeout=10).returncode == 0
        else:
            runs = bool(found)
        runs = runs and subprocess.run([found, "--version"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.SubprocessError):
        runs = False
    _git_checked = (time.monotonic(), runs)
    return runs


def _holds_git(folder: Path) -> Path | None:
    """The nearest folder, from this one up, that has a .git of its own."""
    for place in (folder, *folder.parents):
        if (place / ".git").exists():
            return place
    return None


def inspect(path: str | Path | None) -> RepoInfo:
    """What a task would find at `path`. Never raises for an ordinary folder."""
    if not path:
        return RepoInfo(exists=False)
    folder = Path(path).expanduser()
    if not folder.is_dir():
        return RepoInfo(exists=False)
    folder = folder.resolve()
    holder = _holds_git(folder)
    if holder is None:
        return RepoInfo(exists=True)          # an ordinary folder: git has no say in it
    if not git_runs():
        return RepoInfo(exists=True, root=str(holder), git_problem="missing")
    try:
        top = _git(folder, "rev-parse", "--show-toplevel", check=False)
    except (OSError, subprocess.SubprocessError) as exc:
        return RepoInfo(exists=True, root=str(holder), git_problem="refused", git_detail=type(exc).__name__)
    if top.returncode != 0 or not top.stdout.strip():
        said = (top.stderr or "").strip()
        if "not a git repository" in said:    # a .git that is empty or something else
            return RepoInfo(exists=True)
        return RepoInfo(exists=True, root=str(holder), git_problem="refused",
                        git_detail=next(iter(said.splitlines()), ""))
    root = Path(top.stdout.strip()).resolve()
    try:
        subdir = folder.relative_to(root).as_posix()
    except ValueError:
        return RepoInfo(exists=True)
    head = _git(root, "rev-parse", "--verify", "-q", "HEAD", check=False).stdout.strip() or None
    branch = _git(root, "symbolic-ref", "--short", "-q", "HEAD", check=False).stdout.strip() or None
    status = _git(root, "status", "--porcelain", check=False).stdout
    return RepoInfo(
        exists=True, is_repo=True, root=str(root),
        subdir="" if subdir == "." else subdir,
        branch=branch, head=head,
        dirty_files=sum(1 for line in status.splitlines() if line.strip()),
    )


def branch_name(task_id: str, title: str) -> str:
    """task/<a few words of the title>-<short id>; the id alone if no ASCII words."""
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:32].strip("-")
    short = task_id[:6]
    return f"task/{slug}-{short}" if slug else f"task/{short}"


def create(repo_root: str | Path, task_id: str, title: str, subdir: str = "",
           worktrees_dir: Path | None = None) -> Worktree:
    """Cut a branch from HEAD and check it out in a new worktree."""
    repo_root = Path(repo_root)
    target = (worktrees_dir or WORKTREES_DIR) / task_id
    target.parent.mkdir(parents=True, exist_ok=True)
    base_commit = _git(repo_root, "rev-parse", "--verify", "HEAD").stdout.strip()
    base_branch = _git(repo_root, "symbolic-ref", "--short", "-q", "HEAD", check=False).stdout.strip() or None
    branch = branch_name(task_id, title)
    _git(repo_root, "worktree", "add", "-b", branch, str(target), base_commit)
    workdir = target / subdir if subdir else target
    # A subfolder that exists only as untracked files is absent in a fresh checkout.
    workdir.mkdir(parents=True, exist_ok=True)
    return Worktree(
        path=str(target), workdir=str(workdir), branch=branch,
        base_branch=base_branch, base_commit=base_commit,
    )


def changes(worktree: str | Path, base_commit: str) -> list[FileChange]:
    """Everything the task changed since `base_commit`, new files included.

    Stages the worktree's own index so untracked files show up; that index
    belongs to the task's checkout and is not the user's.
    """
    worktree = Path(worktree)
    if not worktree.is_dir():
        return []
    _git(worktree, "add", "-A")
    names = _git(worktree, "diff", "--cached", "--no-renames", "--name-status", "-z", base_commit).stdout
    parts = [p for p in names.split("\0") if p]
    status_of = {"A": "added", "M": "modified", "D": "deleted", "T": "modified"}
    files: dict[str, FileChange] = {}
    for letter, path in zip(parts[0::2], parts[1::2]):
        files[path] = FileChange(path=path, status=status_of.get(letter[:1], "modified"))
    counts = _git(worktree, "diff", "--cached", "--no-renames", "--numstat", "-z", base_commit).stdout
    for entry in (e for e in counts.split("\0") if e):
        added, deleted, path = entry.split("\t", 2)
        change = files.get(path)
        if change is None:
            continue
        if added == "-":
            change.binary = True
        else:
            change.additions, change.deletions = int(added), int(deleted)
    result = sorted(files.values(), key=lambda c: c.path)[:MAX_FILES]
    for change in result:
        if change.binary:
            continue
        patch = _git(
            worktree, "diff", "--cached", "--no-renames", "--no-color", base_commit, "--", change.path,
        ).stdout
        if len(patch.encode("utf-8", "replace")) > MAX_DIFF_BYTES:
            patch, change.truncated = patch[:MAX_DIFF_BYTES], True
        change.diff = patch
    return result


def change_stats(worktree: str | Path, base_commit: str) -> dict:
    """How much the task changed since `base_commit`, without the diffs.

    Cheap enough to ask for every few seconds while agents are writing.
    """
    stats = {"files": 0, "additions": 0, "deletions": 0}
    worktree = Path(worktree)
    if not worktree.is_dir():
        return stats
    _git(worktree, "add", "-A")
    counts = _git(worktree, "diff", "--cached", "--no-renames", "--numstat", "-z", base_commit).stdout
    for entry in (e for e in counts.split("\0") if e):
        added, deleted, _path = entry.split("\t", 2)
        stats["files"] += 1
        if added != "-":  # "-" marks a binary file, which has no line counts
            stats["additions"] += int(added)
            stats["deletions"] += int(deleted)
    return stats


def _commit(worktree: Path, base_commit: str, message: str) -> None:
    """Commit whatever the task left uncommitted. Raises if there is nothing at all."""
    _git(worktree, "add", "-A")
    staged = _git(worktree, "diff", "--cached", "--quiet", check=False).returncode != 0
    if staged:
        # The user's hooks are for their own commits; a failing hook here
        # would strand the review. They still run on anything they push.
        _git(worktree, "commit", "--no-verify", "-m", message)
    head = _git(worktree, "rev-parse", "HEAD").stdout.strip()
    if head == base_commit:
        raise MergeRefused("nothing_to_accept", "The task made no changes.")


def _owned(worktree: Path, worktrees_dir: Path | None) -> bool:
    """Only ever delete directories this module created."""
    root = (worktrees_dir or WORKTREES_DIR).resolve()
    try:
        worktree.resolve().relative_to(root)
    except ValueError:
        return False
    return worktree.resolve() != root


def _remove_worktree(repo_root: Path, worktree: Path, worktrees_dir: Path | None) -> None:
    if not _owned(worktree, worktrees_dir):
        raise GitError(f"Refusing to remove {worktree}: not a task worktree")
    if worktree.exists():
        _git(repo_root, "worktree", "remove", "--force", str(worktree), check=False)
    _git(repo_root, "worktree", "prune", check=False)


def _merge(repo_root: Path, branch: str, base_branch: str | None) -> None:
    if not base_branch:
        raise MergeRefused(
            "no_base_branch",
            "The task started from a detached HEAD, so there is no branch to merge into.",
        )
    if _git(repo_root, "rev-parse", "--verify", "-q", f"refs/heads/{base_branch}", check=False).returncode != 0:
        raise MergeRefused("no_base_branch", f"Branch {base_branch} no longer exists.")
    current = _git(repo_root, "symbolic-ref", "--short", "-q", "HEAD", check=False).stdout.strip()

    if current != base_branch:
        # Not checked out here, so only a fast-forward is possible without
        # touching the user's files. git refuses if the branch is checked
        # out in another worktree or has moved on.
        moved = _git(
            repo_root, "fetch", ".", f"refs/heads/{branch}:refs/heads/{base_branch}", check=False,
        )
        if moved.returncode != 0:
            raise MergeRefused(
                "not_fast_forward",
                f"{base_branch} has changed since the task started and is not checked out. "
                f"Switch to {base_branch} and accept again.",
            )
        return

    before = _git(repo_root, "rev-parse", "HEAD").stdout.strip()
    merged = _git(repo_root, "merge", "--no-edit", branch, check=False)
    if merged.returncode == 0:
        return
    output = f"{merged.stdout}\n{merged.stderr}"
    in_progress = _git(repo_root, "rev-parse", "--verify", "-q", "MERGE_HEAD", check=False).returncode == 0
    if in_progress:
        conflicted = [
            line for line in _git(repo_root, "diff", "--name-only", "--diff-filter=U", check=False)
            .stdout.splitlines() if line
        ]
        _git(repo_root, "merge", "--abort")
        raise MergeRefused(
            "conflict",
            f"The task's changes conflict with {base_branch}.",
            files=conflicted,
        )
    after = _git(repo_root, "rev-parse", "HEAD").stdout.strip()
    if after != before:
        raise GitError(f"git merge failed and moved HEAD: {output.strip()}")
    if "would be overwritten" in output or "local changes" in output:
        blocked = [
            line.strip() for line in output.splitlines()
            if line.startswith("\t") and line.strip()
        ]
        raise MergeRefused(
            "dirty",
            "You have uncommitted changes to files the task also changed.",
            files=blocked,
        )
    raise GitError(f"git merge failed: {output.strip()}")


def accept(repo_root: str | Path, worktree: str | Path, branch: str,
           base_branch: str | None, base_commit: str, message: str,
           mode: str = "merge", worktrees_dir: Path | None = None) -> str:
    """Commit the task's work and merge it back ("merge") or keep its branch ("keep").

    Returns "merged" or "kept". On MergeRefused nothing in the user's
    repository has changed; the task's work is committed on its branch and
    the worktree is still there, so accepting can be tried again.
    """
    if mode not in ("merge", "keep"):
        raise ValueError(f"Unknown accept mode: {mode}")
    repo_root, worktree = Path(repo_root), Path(worktree)
    if not worktree.is_dir():
        raise GitError("The task's worktree no longer exists.")
    _commit(worktree, base_commit, message)
    if mode == "keep":
        _remove_worktree(repo_root, worktree, worktrees_dir)
        return "kept"
    _merge(repo_root, branch, base_branch)
    _remove_worktree(repo_root, worktree, worktrees_dir)
    _git(repo_root, "branch", "-D", branch, check=False)
    return "merged"


def drop_folder(worktree: str | Path, worktrees_dir: Path | None = None) -> None:
    """Delete a task's worktree whose repository is gone, so git cannot."""
    if not _owned(Path(worktree), worktrees_dir):
        raise GitError(f"Refusing to remove {worktree}: not a task worktree")
    shutil.rmtree(worktree, ignore_errors=True)


def discard(repo_root: str | Path, worktree: str | Path | None, branch: str | None,
            worktrees_dir: Path | None = None) -> None:
    """Throw the task's work away: its worktree and its branch."""
    repo_root = Path(repo_root)
    if worktree:
        _remove_worktree(repo_root, Path(worktree), worktrees_dir)
    if branch and branch.startswith("task/"):
        _git(repo_root, "branch", "-D", branch, check=False)
