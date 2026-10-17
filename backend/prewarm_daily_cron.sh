#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ -d ".venv" ]]; then
  source .venv/bin/activate
fi

# Keep shell timestamps aligned with daily puzzle rollovers.
export TZ="${TZ:-America/New_York}"

# If memory ever runs out, make the generator the kernel's first victim, never
# the web server. Raising your own score needs no privileges, and it is
# inherited by the python process started below.
echo 1000 > /proc/self/oom_score_adj 2>/dev/null || true

# Fewer CP-SAT workers: the box only has 2 vCPUs and each worker costs memory.
export EVOLMINO_SOLVER_WORKERS="${EVOLMINO_SOLVER_WORKERS:-2}"

# One run at a time: skip if the previous run is somehow still going.
exec 9>/tmp/evolvle-prewarm.lock
if ! flock -n 9; then
  echo "[cron] $(date -Is) previous prewarm still running, skipping"
  exit 0
fi

echo "[cron] $(date -Is) starting prewarm"
exec nice -n 10 python3 -u prewarm_daily.py --days "${PREWARM_DAYS:-3}"
