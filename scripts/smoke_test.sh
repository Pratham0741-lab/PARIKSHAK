#!/usr/bin/env bash
# Smoke test against the running docker compose stack (see scripts/smoke_test.py for the checks).
# Usage: scripts/smoke_test.sh [API_URL]    (default http://localhost:8000; includes the restart check)
set -euo pipefail
cd "$(dirname "$0")/.."
# The first Python that really runs: on Windows "python3" may be a Microsoft Store placeholder that only prints a hint.
PY=""
for c in python3 python .venv/Scripts/python.exe .venv/bin/python; do
  if "$c" -c "" >/dev/null 2>&1; then PY=$c; break; fi
done
[ -n "$PY" ] || { echo "No working Python found" >&2; exit 1; }
exec "$PY" scripts/smoke_test.py --api "${1:-http://localhost:8000}" --restart
