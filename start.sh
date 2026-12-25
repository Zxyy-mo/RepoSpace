#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  for candidate_dir in /opt/homebrew/bin /usr/local/bin; do
    if [ -x "$candidate_dir/node" ]; then
      PATH="$candidate_dir:$PATH"
      export PATH
      break
    fi
  done
fi

if ! command -v node >/dev/null 2>&1; then
  printf '\n%s\n' "[RepoSpace] Node.js was not found on PATH." >&2
  printf '%s\n' "Required: Node.js 22.18+ (22.x), 24.x, or 26.x" >&2
  printf '%s\n' "  - Download installer : https://nodejs.org/" >&2
  printf '%s\n' "  - macOS (Homebrew)   : brew install node@24" >&2
  exit 1
fi

exec node -- "$SCRIPT_DIR/scripts/start_studio.mjs" "$@"
