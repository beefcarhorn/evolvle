#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"

export DEBIAN_FRONTEND=noninteractive

echo "[deploy] root: $ROOT_DIR"

if [ ! -d "$BACKEND_DIR" ] || [ ! -d "$FRONTEND_DIR" ]; then
  echo "[deploy] backend/frontend directories not found" >&2
  exit 1
fi

# --- Prerequisites -----------------------------------------------------------

if ! sudo -n true 2>/dev/null; then
  echo "[deploy] passwordless sudo is required for this user" >&2
  exit 1
fi

APT_UPDATED=0
apt_install() {
  if [ "$APT_UPDATED" -eq 0 ]; then
    sudo apt-get update
    APT_UPDATED=1
  fi
  sudo apt-get install -y "$@"
}

venv_works() {
  local tmp
  tmp="$(mktemp -d)"
  if python3 -m venv "$tmp/test" >/dev/null 2>&1; then
    rm -rf "$tmp"
    return 0
  fi
  rm -rf "$tmp"
  return 1
}

if ! venv_works; then
  PY_MM="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  echo "[deploy] python venv support missing, installing"
  apt_install python3-venv python3-pip || true
  if ! venv_works; then
    apt_install "python${PY_MM}-venv"
  fi
  venv_works || { echo "[deploy] could not get python venv working" >&2; exit 1; }
fi

MISSING_PKGS=()
command -v nginx >/dev/null 2>&1 || MISSING_PKGS+=(nginx)
command -v node  >/dev/null 2>&1 || MISSING_PKGS+=(nodejs)
command -v npm   >/dev/null 2>&1 || MISSING_PKGS+=(npm)
command -v rsync >/dev/null 2>&1 || MISSING_PKGS+=(rsync)
command -v curl  >/dev/null 2>&1 || MISSING_PKGS+=(curl)
if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
  echo "[deploy] installing missing packages: ${MISSING_PKGS[*]}"
  apt_install "${MISSING_PKGS[@]}"
fi

# Poll a URL for up to ~3 minutes. --max-time matters: without it, a server that
# accepts the connection but never answers would hang the whole deploy.
wait_for() {
  local url="$1"; shift
  for _ in {1..30}; do
    if curl -fs --connect-timeout 2 --max-time 5 "$@" "$url" >/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

# --- Backend -----------------------------------------------------------------

cd "$BACKEND_DIR"

# Rebuild the venv if it is missing or was left half-built by a failed run
if [ ! -x ".venv/bin/pip" ]; then
  rm -rf .venv
  python3 -m venv .venv
fi

source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  echo "[deploy] backend/.env is missing. Create backend/.env before deploying." >&2
  exit 1
fi

# Puzzle generation is NOT part of the deploy: three days from scratch takes ~9
# minutes here, and the deploy has a hard time limit. The nightly cron job
# (backend/prewarm_daily_cron.sh) keeps the cache filled. To fill it by hand:
#   bash ~/evolvle/backend/prewarm_daily_cron.sh
deactivate

# --- First-time server setup (systemd unit + nginx site) ---------------------

if [ ! -f /etc/systemd/system/evolvle-backend.service ] || [ ! -f /etc/nginx/sites-available/evolvle ]; then
  echo "[deploy] systemd unit or nginx site missing, running bootstrap"
  APP_DIR="$ROOT_DIR" WEB_ROOT="$WEB_ROOT" bash "$ROOT_DIR/deploy/ec2/bootstrap-ec2.sh"
fi

# --- Frontend ----------------------------------------------------------------

cd "$FRONTEND_DIR"
npm ci
npm run build

sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$FRONTEND_DIR/dist/" "$WEB_ROOT/"

# --- Restart and health checks -----------------------------------------------

sudo systemctl daemon-reload
sudo systemctl enable evolvle-backend
sudo systemctl restart evolvle-backend

if ! wait_for https://evolvle.com/api/health --resolve evolvle.com:443:127.0.0.1; then
  echo "[deploy] backend health check failed" >&2
  sudo journalctl -u evolvle-backend -n 50 --no-pager >&2 || true
  exit 1
fi

sudo nginx -t
sudo systemctl reload nginx

if ! wait_for https://evolvle.com/api/health --resolve evolvle.com:443:127.0.0.1; then
  echo "[deploy] nginx proxy health check failed" >&2
  sudo tail -n 20 /var/log/nginx/error.log >&2 || true
  exit 1
fi

echo "[deploy] complete"