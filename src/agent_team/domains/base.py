"""Base class for domain plugins."""
from __future__ import annotations

import re
from abc import ABC, abstractmethod

from agent_team.artifacts.types import Artifact, ArtifactType

_FILE_BLOCK = re.compile(
    r"---\s*FILE:\s*(.+?)\s*---\s*\n(.*?)---\s*END\s*FILE\s*---",
    re.DOTALL,
)

_LANGUAGES = {
    "py": "python", "js": "javascript", "ts": "typescript",
    "jsx": "javascript", "tsx": "typescript", "rs": "rust",
    "go": "go", "java": "java", "rb": "ruby",
    "html": "html", "css": "css", "sql": "sql",
    "yaml": "yaml", "yml": "yaml", "json": "json",
    "toml": "toml", "md": "markdown", "sh": "bash",
}


def file_artifacts(raw_output: str, *, loose: bool = False) -> list[Artifact]:
    """The files an agent wrote out as --- FILE: path --- … --- END FILE --- blocks.

    `loose` also accepts the looser shapes models fall into when writing
    code (a path in bold above a fenced block, a `# file:` comment). Outside
    coding those shapes are usually an example inside a document, not a file
    to write, so only the explicit blocks count.
    """
    from agent_team.files.writer import _normalize_file_blocks, strip_fences_in_file_blocks

    text = _normalize_file_blocks(raw_output) if loose else strip_fences_in_file_blocks(raw_output)
    artifacts = []
    for match in _FILE_BLOCK.finditer(text):
        path = match.group(1).strip()
        ext = path.rsplit(".", 1)[-1] if "." in path else ""
        artifacts.append(Artifact(
            type=ArtifactType.CODE_FILE,
            content=match.group(2),
            file_path=path,
            language=_LANGUAGES.get(ext, ext),
            title=path,
        ))
    return artifacts


def with_written_files(artifacts: list[Artifact], raw_output: str) -> list[Artifact]:
    """Add the files the output wrote out, when the domain's own parsing found none.

    A plan for a side business or a set of notes is not code, but an executor
    that hands its work over as files means them to be written all the same.
    """
    if any(a.type is ArtifactType.CODE_FILE for a in artifacts):
        return artifacts
    return artifacts + file_artifacts(raw_output)


def latest_of_each_file(artifacts: list[Artifact]) -> list[Artifact]:
    """Keep one artifact per file path: the last one written.

    An executor that revises its work outputs a file a second time; the
    revision is the file, the first version is not written and then
    overwritten.
    """
    last = {a.file_path: i for i, a in enumerate(artifacts)
            if a.type is ArtifactType.CODE_FILE and a.file_path}
    return [a for i, a in enumerate(artifacts)
            if not (a.type is ArtifactType.CODE_FILE and a.file_path) or last[a.file_path] == i]


class DomainPlugin(ABC):
    """Abstract domain plugin — provides domain-specific prompts and output handling.

    Each domain defines:
    - How to detect if a task belongs to this domain (detect)
    - What instructions executors/reviewers get (get_executor_prompt, get_reviewer_prompt)
    - How to parse structured output from raw LLM text (parse_output)
    - How to validate the output (validate)
    """

    name: str = ""
    description: str = ""
    triggers: list[str] = []  # Keywords that boost detection score

    @abstractmethod
    def detect(self, request: str) -> float:
        """Score 0.0-1.0 how relevant this domain is to the request."""
        ...

    @abstractmethod
    def get_executor_prompt(self) -> str:
        """Return domain-specific instructions for the executor agent."""
        ...

    @abstractmethod
    def get_reviewer_prompt(self) -> str:
        """Return domain-specific review criteria."""
        ...

    @abstractmethod
    def parse_output(self, raw_output: str) -> list[Artifact]:
        """Extract structured artifacts from raw LLM output."""
        ...

    def validate(self, artifacts: list[Artifact]) -> list[str]:
        """Validate artifacts. Returns list of issues (empty = valid).

        Default: no validation. Override for domain-specific checks.
        """
        return []
