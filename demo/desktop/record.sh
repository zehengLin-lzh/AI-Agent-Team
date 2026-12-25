#!/bin/bash
# Record demo/desktop-demo.gif: the desktop UI running one task from start
# to merge, against the scripted demo backend (see serve.py).
#
#   bash demo/desktop/record.sh
#
# Needs: uv, Node 22+, Google Chrome, ffmpeg, and a built UI (it builds one
# if desktop/dist is missing). Everything it writes besides the GIF goes to a
# temporary folder that is removed at the end.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$HERE/../.." && pwd)"
GIF="$REPO_ROOT/demo/desktop-demo.gif"
PORT="${DEMO_PORT:-8765}"
# The project's folder is in the picture, so the path to it is a short one.
WORK="$(mktemp -d /tmp/demo.XXXXXX)"
SERVER_PID=""

cleanup() {
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$WORK"
}
trap cleanup EXIT

cd "$REPO_ROOT"
[[ -f desktop/dist/index.html ]] || npm --prefix desktop run build

uv run python demo/desktop/serve.py --port "$PORT" --home "$WORK/home" >"$WORK/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  curl -fs "http://127.0.0.1:$PORT/tasks" >/dev/null 2>&1 && break
  kill -0 "$SERVER_PID" 2>/dev/null || { cat "$WORK/server.log" >&2; exit 1; }
  sleep 0.5
done
# The seeded task that is waiting for review takes a moment to finish.
sleep 2

node "$HERE/record.mjs" "http://127.0.0.1:$PORT/app/" "$WORK/frames"

# Two passes: a palette made from the whole recording, then the GIF itself.
FILTER="fps=9,scale=1000:-1:flags=lanczos"
ffmpeg -v error -y -f concat -safe 0 -i "$WORK/frames/frames.txt" \
  -vf "$FILTER,palettegen=max_colors=128:stats_mode=diff" "$WORK/palette.png"
ffmpeg -v error -y -f concat -safe 0 -i "$WORK/frames/frames.txt" -i "$WORK/palette.png" \
  -lavfi "$FILTER [x]; [x][1:v] paletteuse=dither=none:diff_mode=rectangle" "$GIF"

echo "Wrote $GIF ($(du -h "$GIF" | cut -f1))"
