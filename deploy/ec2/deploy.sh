#!/usr/bin/env bash
# Runs on EC2 (called by the GitHub Actions deploy job). Pulls the prebuilt
# images, restarts the API container, and publishes the frontend files to the
# host nginx, which keeps handling TLS (certbot) exactly as before.
#
# Expects API_IMAGE and WEB_IMAGE (e.g. ghcr.io/<owner>/evolvle-api:<sha>);
# GHCR_USER/GHCR_TOKEN are used to log in if the packages are private.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"
: "${API_IMAGE:?API_IMAGE is required}"
: "${WEB_IMAGE:?WEB_IMAGE is required}"
export API_IMAGE WEB_IMAGE

echo "[deploy] root: $ROOT_DIR"
echo "[deploy] api image: $API_IMAGE"
echo "[deploy] web image: $WEB_IMAGE"

if ! sudo -n true 2>/dev/null; then
  echo "[deploy] passwordless sudo is required for this user" >&2
  exit 1
fi

# --- First-time setup / prerequisites ----------------------------------------

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1 \
   || [ ! -f /etc/nginx/sites-available/evolvle ]; then
  echo "[deploy] docker or nginx site missing, running bootstrap"
  APP_DIR="$ROOT_DIR" WEB_ROOT="$WEB_ROOT" bash "$ROOT_DIR/deploy/ec2/bootstrap-ec2.sh"
fi

# Group membership from bootstrap only applies to new logins; fall back to sudo.
if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
else
  DOCKER=(sudo -E docker)
fi

if [ ! -f "$ROOT_DIR/backend/.env" ]; then
  echo "[deploy] backend/.env is missing. Create backend/.env before deploying." >&2
  exit 1
fi

# The daily cache lives on the host and is bind-mounted into the container.
# Honor a custom DAILY_CACHE_PATH from backend/.env (pre-Docker setups) by
# mounting its directory; inside the container the path is always fixed.
ENV_CACHE_PATH="$(sed -n 's/^DAILY_CACHE_PATH=//p' "$ROOT_DIR/backend/.env" | tail -n 1 | tr -d '"'"'"'\r' | xargs || true)"
if [ -n "$ENV_CACHE_PATH" ]; then
  if [ "$(basename "$ENV_CACHE_PATH")" != "daily_cache.json" ]; then
    echo "[deploy] DAILY_CACHE_PATH must end in daily_cache.json for the container mount: $ENV_CACHE_PATH" >&2
    exit 1
  fi
  export DAILY_CACHE_DIR="$(dirname "$ENV_CACHE_PATH")"
else
  export DAILY_CACHE_DIR="$ROOT_DIR/backend/instance/daily_cache"
fi
mkdir -p "$DAILY_CACHE_DIR"
echo "[deploy] daily cache dir: $DAILY_CACHE_DIR"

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

# --- Pull images -------------------------------------------------------------

cd "$ROOT_DIR"
if [ -n "${GHCR_TOKEN:-}" ]; then
  echo "$GHCR_TOKEN" | "${DOCKER[@]}" login ghcr.io -u "${GHCR_USER:-github}" --password-stdin
fi
"${DOCKER[@]}" pull "$API_IMAGE"
"${DOCKER[@]}" pull "$WEB_IMAGE"
if [ -n "${GHCR_TOKEN:-}" ]; then
  "${DOCKER[@]}" logout ghcr.io >/dev/null || true
fi

# --- Migrate off the old systemd service (one-time) --------------------------

if systemctl list-unit-files evolvle-backend.service >/dev/null 2>&1 \
   && systemctl is-enabled --quiet evolvle-backend 2>/dev/null; then
  echo "[deploy] stopping and disabling legacy systemd service evolvle-backend"
  sudo systemctl disable --now evolvle-backend
fi

# --- Backend -----------------------------------------------------------------

"${DOCKER[@]}" compose up -d --no-build --remove-orphans api

if ! wait_for http://127.0.0.1:8000/api/health; then
  echo "[deploy] backend health check failed" >&2
  "${DOCKER[@]}" compose logs --tail 50 api >&2 || true
  exit 1
fi

# --- Frontend: copy the built files out of the web image ---------------------

TMP_DIST="$(mktemp -d)"
CID="$("${DOCKER[@]}" create "$WEB_IMAGE")"
"${DOCKER[@]}" cp "$CID:/usr/share/nginx/html/." "$TMP_DIST/"
"${DOCKER[@]}" rm "$CID" >/dev/null
sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$TMP_DIST/" "$WEB_ROOT/"
rm -rf "$TMP_DIST"

# --- nginx + end-to-end health check -----------------------------------------

sudo nginx -t
sudo systemctl reload nginx

if ! wait_for https://evolvle.com/api/health --resolve evolvle.com:443:127.0.0.1; then
  echo "[deploy] nginx proxy health check failed" >&2
  sudo tail -n 20 /var/log/nginx/error.log >&2 || true
  exit 1
fi

# Keep the disk from filling with old image layers.
"${DOCKER[@]}" image prune -af --filter "until=168h" >/dev/null || true

echo "[deploy] complete"
