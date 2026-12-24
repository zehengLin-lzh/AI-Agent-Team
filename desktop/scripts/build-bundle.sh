#!/usr/bin/env bash
# Builds the app bundle without the build machine's paths in the program.
#
# Rust writes the full path of every source file it compiles into the binary
# (for panic messages). On a developer's machine that is the home folder,
# user name included, a few hundred times over, shipped to everyone who gets
# the app. The prefixes are rewritten here: the home folder to "~", this
# repository to ".".
set -euo pipefail

cd "$(dirname "$0")/.."
REPO="$(cd .. && pwd)"

# Cargo splits RUSTFLAGS on spaces, and this repository's path may have
# some. CARGO_ENCODED_RUSTFLAGS separates flags with the 0x1f character
# instead. Of two matching prefixes rustc uses the one given last.
SEP=$'\x1f'
FLAGS="--remap-path-prefix=${HOME}=~${SEP}--remap-path-prefix=${REPO}=."
if [ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
  FLAGS="${CARGO_ENCODED_RUSTFLAGS}${SEP}${FLAGS}"
fi
export CARGO_ENCODED_RUSTFLAGS="$FLAGS"

# "shipped" leaves out the one path the code itself compiles in: where this
# checkout is, which a build for this machine uses to find its backend.
exec npx tauri build --features shipped --config src-tauri/tauri.bundle.conf.json "$@"
