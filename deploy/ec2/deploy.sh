#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"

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
  cp .env.example .env
  echo "[deploy] created backend/.env from example (update with real values)."
fi

cd "$FRONTEND_DIR"
npm ci
npm run build

sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$FRONTEND_DIR/dist/" "$WEB_ROOT/"

sudo systemctl daemon-reload
sudo systemctl enable evolvle-backend
sudo systemctl restart evolvle-backend
sudo systemctl reload nginx

echo "[deploy] complete"
