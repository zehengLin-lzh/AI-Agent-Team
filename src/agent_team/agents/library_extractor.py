"""Extract external-library references from task/thinker text for pre-PLANNER discovery.

Why this exists: PLANNER is a one-shot generator. Without structural forcing, it
emits specific external-library identifiers (import paths, decorators, connection
types) from stale training data and ships hallucinations to EXECUTOR. The runner
uses this module to pull likely external identifiers out of the task text and
THINKER output before PLANNER runs, feed them to ``tavily_search``, and inject
the real docs as ``VERIFIED_REFERENCES`` in PLANNER's context.

Heuristics only — no parser. Goal is recall on common framework/SDK names, not
a complete analysis. False positives are cheap (one extra tavily call); false
negatives are the hallucination we're trying to prevent.
"""
from __future__ import annotations

import re

# Frameworks / SDKs known to drift across versions or have non-obvious import
# paths. Substring match, case-insensitive. Keep tight — every entry costs a
# tavily call when it hits.
_FRAMEWORK_ALLOWLIST: tuple[str, ...] = (
    "airflow", "apache-airflow", "apache airflow",
    "django", "flask", "fastapi",
    "pandas", "numpy", "scipy",
    "pytorch", "tensorflow",
    "react", "next.js", "nextjs",
    "google cloud", "google-cloud",
    "boto3",
    "azure sdk",
    "langchain", "llamaindex",
    "anthropic", "openai",
    "stripe",
    "contentful",
    "graphql",
    "kubernetes", "helm",
    "terraform",
    "prisma", "sqlalchemy",
)

# Dotted import path: at least 3 lowercase segments. Catches
# `airflow.providers.google.cloud.hooks.secret_manager`.
_DOTTED_IMPORT = re.compile(r"\b([a-z][a-z0-9_]+(?:\.[a-z0-9_]+){2,})\b")

# `from X import Y[, Z]`
_FROM_IMPORT = re.compile(
    r"from\s+([a-zA-Z0-9_.]+)\s+import\s+([A-Za-z0-9_,\s]+)"
)

# Bare `import X` / `import X.Y`
_IMPORT = re.compile(r"^\s*import\s+([a-zA-Z0-9_.]+)", re.MULTILINE)

# Prefixes we don't want to chase with tavily (project-internal, test dirs).
_IGNORE_PREFIXES: tuple[str, ...] = (
    "src.", "tests.", "test.", "app.", "lib.",
    "os.", "sys.", "json.", "re.", "typing.",
    "datetime.", "pathlib.",
)


def _normalize(token: str) -> str:
    return token.strip().rstrip(".,;:)\"'")


def _is_external(token: str) -> bool:
    lower = token.lower()
    if any(lower.startswith(p) for p in _IGNORE_PREFIXES):
        return False
    return True


def extract_library_refs(*texts: str, max_refs: int = 5) -> list[str]:
    """Extract candidate external-library references from one or more texts.

    Returns a deduplicated list ordered by specificity (explicit imports first,
    then dotted paths, then allowlist keywords). Capped at ``max_refs`` to keep
    the discovery token budget bounded.
    """
    combined = "\n".join(t for t in texts if t)
    if not combined:
        return []

    refs: list[str] = []
    seen: set[str] = set()

    def _add(candidate: str) -> None:
        candidate = _normalize(candidate)
        if not candidate or not _is_external(candidate):
            return
        key = candidate.lower()
        if key in seen:
            return
        seen.add(key)
        refs.append(candidate)

    # 1. from X import Y — highest specificity.
    for match in _FROM_IMPORT.finditer(combined):
        module = match.group(1)
        names = [n.strip() for n in match.group(2).split(",") if n.strip()]
        for name in names:
            _add(f"{module}.{name}")

    # 2. bare `import X.Y`.
    for match in _IMPORT.finditer(combined):
        _add(match.group(1))

    # 3. dotted paths mentioned anywhere.
    for match in _DOTTED_IMPORT.finditer(combined):
        _add(match.group(1))

    # 4. framework allowlist hits — used when the task is described in English
    #    without any explicit import (e.g. "write an Airflow DAG...").
    lower = combined.lower()
    for fw in _FRAMEWORK_ALLOWLIST:
        if fw in lower:
            _add(fw)

    return refs[:max_refs]
