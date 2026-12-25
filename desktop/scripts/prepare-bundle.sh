#!/bin/bash
# Gather what the distributable app carries besides the UI:
#   src-tauri/bundle/backend/  the Python backend (tracked files only)
#   src-tauri/bundle/bin/      uv and uvx, which install and run it
# Run by `npm run bundle`. Both folders are git-ignored.

set -euo pipefail

UV_VERSION="0.10.7"
# From the release's own uv-aarch64-apple-darwin.tar.gz.sha256.
UV_SHA256="1eb4dcc5e0fc8669fa0b33cf1151b64ba3b8c26b60dceff4f7a686129e2af22b"
UV_TARGET="aarch64-apple-darwin"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$HERE/../src-tauri/bundle"

if [[ "$(uname -s)-$(uname -m)" != "Darwin-arm64" ]]; then
  echo "The bundled app is built for Apple-silicon Macs only (this is $(uname -s) $(uname -m))." >&2
  exit 1
fi

# ── uv ──────────────────────────────────────────────────────────────────────
BIN="$OUT/bin"
if [[ ! -x "$BIN/uv" || "$(cat "$BIN/.version" 2>/dev/null)" != "$UV_VERSION" ]]; then
  echo "Downloading uv $UV_VERSION…"
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fsSL --retry 3 -o "$TMP/uv.tar.gz" \
    "https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-$UV_TARGET.tar.gz"
  GOT="$(shasum -a 256 "$TMP/uv.tar.gz" | cut -d' ' -f1)"
  if [[ "$GOT" != "$UV_SHA256" ]]; then
    echo "uv download does not match its expected checksum; not using it." >&2
    echo "  expected $UV_SHA256" >&2
    echo "  got      $GOT" >&2
    exit 1
  fi
  tar -xzf "$TMP/uv.tar.gz" -C "$TMP"
  rm -rf "$BIN"
  mkdir -p "$BIN"
  cp "$TMP/uv-$UV_TARGET/uv" "$TMP/uv-$UV_TARGET/uvx" "$BIN/"
  chmod 755 "$BIN/uv" "$BIN/uvx"
  echo "$UV_VERSION" > "$BIN/.version"
fi

# ── backend ─────────────────────────────────────────────────────────────────
# Only files git knows about (tracked, or new and not ignored): no caches, no
# API keys, no databases, none of the skills still waiting for review.
STAGE="$OUT/backend"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cd "$REPO"
git ls-files -z --cached --others --exclude-standard -- \
    src/agent_team skills pyproject.toml uv.lock mcp.json.example LICENSE \
  | while IFS= read -r -d '' file; do
      [[ -f "$file" ]] || continue   # deleted but not yet committed
      mkdir -p "$STAGE/$(dirname "$file")"
      cp "$file" "$STAGE/$file"
    done

for needed in src/agent_team/server/app.py pyproject.toml uv.lock LICENSE; do
  [[ -f "$STAGE/$needed" ]] || { echo "Missing $needed in the staged backend." >&2; exit 1; }
done
echo "Bundle inputs ready: $(du -sh "$OUT" | cut -f1) in ${OUT#"$REPO"/}"
