#!/usr/bin/env bash
# Nightly puzzle prewarm, run inside the already-running API container so it
# writes to the same bind-mounted cache. Crontab entry on EC2:
#   3 0 * * * /home/ubuntu/evolvle/deploy/ec2/prewarm-docker.sh >> /home/ubuntu/prewarm.log 2>&1
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"
if docker info >/dev/null 2>&1; then DOCKER=(docker); else DOCKER=(sudo docker); fi
exec "${DOCKER[@]}" compose exec -T api bash prewarm_daily_cron.sh
