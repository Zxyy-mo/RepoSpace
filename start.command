#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
export REPOSPACE_DOUBLE_CLICK=1

set +e
sh "$SCRIPT_DIR/start.sh" "$@"
STATUS=$?
set -e

if [ "$STATUS" -ne 0 ] && [ "$STATUS" -ne 130 ]; then
  printf '\n[RepoSpace] Exited with code %s.\n' "$STATUS" >&2
  printf 'Press Enter to close this window...' >&2
  read -r _ || true
fi

exit "$STATUS"
