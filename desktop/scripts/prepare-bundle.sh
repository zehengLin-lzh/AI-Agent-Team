#!/bin/bash
# Gather what the distributable app carries besides the UI:
#   src-tauri/bundle/backend/  the Python backend (tracked files only)
#   src-tauri/bundle/bin/      uv and uvx, which install and run it
# Run by `npm run bundle` for the kind of Mac it runs on, and by
# `npm run bundle:intel`, which names the other kind: prepare-bundle.sh x86_64.
# Both folders are git-ignored.

set -euo pipefail

UV_VERSION="0.10.7"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "The app can only be bundled on a Mac (this is $(uname -s))." >&2
  exit 1
fi

# The checksums are from the release's own uv-<target>.tar.gz.sha256 files.
case "${1:-$(uname -m)}" in
  arm64)
    UV_TARGET="aarch64-apple-darwin"
    UV_SHA256="1eb4dcc5e0fc8669fa0b33cf1151b64ba3b8c26b60dceff4f7a686129e2af22b"
    ;;
  x86_64)
    UV_TARGET="x86_64-apple-darwin"
    UV_SHA256="4fed9d4f4608fb3850db714ee37244436f850a2b6e485bc510795679c2d08866"
    ;;
  *)
    echo "No bundle for '${1:-$(uname -m)}': use arm64 or x86_64." >&2
    exit 1
    ;;
esac

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$HERE/../src-tauri/bundle"

# ── uv ──────────────────────────────────────────────────────────────────────
BIN="$OUT/bin"
# Names the kind of Mac too: a uv for the other kind would not run there.
WANTED="$UV_VERSION $UV_TARGET"
if [[ ! -x "$BIN/uv" || "$(cat "$BIN/.version" 2>/dev/null)" != "$WANTED" ]]; then
  echo "Downloading uv ${UV_VERSION} for ${UV_TARGET}..."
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
  echo "$WANTED" > "$BIN/.version"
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
