#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"
PREWARM_DAYS="${PREWARM_DAYS:-3}"

echo "[deploy] root: $ROOT_DIR"

if [ ! -d "$BACKEND_DIR" ] || [ ! -d "$FRONTEND_DIR" ]; then
  echo "[deploy] backend/frontend directories not found" >&2
  exit 1
fi

cd "$BACKEND_DIR"
if [ ! -d ".venv" ]; then
  python3 -m venv .venv
fi

source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  echo "[deploy] backend/.env is missing. Create backend/.env before deploying." >&2
  exit 1
fi

python3 prewarm_daily.py --days "$PREWARM_DAYS"

cd "$FRONTEND_DIR"
npm ci
npm run build

sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$FRONTEND_DIR/dist/" "$WEB_ROOT/"

sudo systemctl daemon-reload
sudo systemctl enable evolvle-backend
sudo systemctl restart evolvle-backend

for _ in {1..20}; do
  if curl -fsS http://127.0.0.1:8000/api/health >/dev/null; then
    break
  fi
  sleep 1
done
curl -fsS http://127.0.0.1:8000/api/health >/dev/null

sudo systemctl reload nginx

for _ in {1..20}; do
  if curl -fsS http://127.0.0.1/api/health >/dev/null; then
    break
  fi
  sleep 1
done
curl -fsS http://127.0.0.1/api/health >/dev/null

echo "[deploy] complete"
