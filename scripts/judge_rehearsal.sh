#!/usr/bin/env bash
# Judge rehearsal on a CLEAN stack: docker compose down -v && up --build, then scripts/judge_rehearsal.py.
# Usage: scripts/judge_rehearsal.sh [--reuse]   (--reuse: skip the reset and use the running stack)
# Exit code is non-zero if any step fails.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${1:-}" != "--reuse" ]; then
  docker compose down -v
  docker compose up --build -d --wait
fi
# The first Python that really runs: on Windows "python3" may be a Microsoft Store placeholder that only prints a hint.
PY=""
for c in python3 python .venv/Scripts/python.exe .venv/bin/python; do
  if "$c" -c "" >/dev/null 2>&1; then PY=$c; break; fi
done
[ -n "$PY" ] || { echo "No working Python found" >&2; exit 1; }
exec "$PY" scripts/judge_rehearsal.py --api "${API_URL:-http://localhost:8000}"
