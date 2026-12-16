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
# Never rely on `sudo -E`: sudo-rs (newer Ubuntu) ignores it and drops the whole
# environment. Variables compose needs are passed explicitly in dc() below.
if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
else
  DOCKER=(sudo docker)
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

# docker compose with the interpolation variables passed explicitly, so they
# survive the sudo fallback. Without them compose silently falls back to the
# local-dev image names in docker-compose.yml (evolvle-api:local).
dc() {
  "${DOCKER[@]:0:${#DOCKER[@]}-1}" env \
    API_IMAGE="$API_IMAGE" \
    WEB_IMAGE="$WEB_IMAGE" \
    DAILY_CACHE_DIR="$DAILY_CACHE_DIR" \
    docker compose "$@"
}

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

# --- Rollback safety net -----------------------------------------------------
# If anything below fails, put back whatever was serving the API before this
# deploy: the previous API container image, or the legacy systemd service.
# The site should never be left with nothing on :8000.

DEPLOY_OK=0
LEGACY_ACTIVE=0
if systemctl is-active --quiet evolvle-backend 2>/dev/null; then
  LEGACY_ACTIVE=1
fi
PREV_API_IMAGE=""
PREV_CID="$(dc ps -q api 2>/dev/null || true)"
if [ -n "$PREV_CID" ]; then
  PREV_API_IMAGE="$("${DOCKER[@]}" inspect -f '{{.Config.Image}}' "$PREV_CID" 2>/dev/null || true)"
fi

rollback() {
  local code=$?
  [ "$DEPLOY_OK" -eq 1 ] && return
  echo "[deploy] FAILED (exit $code), rolling back the API" >&2
  dc ps -a >&2 || true
  dc logs --tail 80 api >&2 || true
  if [ -n "$PREV_API_IMAGE" ] && [ "$PREV_API_IMAGE" != "$API_IMAGE" ]; then
    echo "[deploy] restoring previous API image $PREV_API_IMAGE" >&2
    API_IMAGE="$PREV_API_IMAGE"
    dc up -d --no-build api >&2 || true
  elif [ "$LEGACY_ACTIVE" -eq 1 ]; then
    echo "[deploy] restarting legacy systemd service evolvle-backend" >&2
    dc rm -sf api >&2 || true
    sudo systemctl start evolvle-backend >&2 || true
  fi
  if wait_for http://127.0.0.1:8000/api/health; then
    echo "[deploy] rollback OK: the previous API is serving again" >&2
  else
    echo "[deploy] rollback FAILED: nothing is answering on :8000" >&2
  fi
}
trap rollback EXIT
# A cancelled job or dropped SSH session sends HUP/TERM. Turn those into a
# normal exit so the EXIT trap (rollback) runs instead of dying silently.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Preflight, before touching the running API: compose must resolve to exactly
# the image this deploy pulled. This is the check that would have caught the
# sudo -E problem without taking the site down.
RESOLVED_API_IMAGE="$(dc config --images 2>/dev/null | grep -F 'evolvle-api' | head -n 1 || true)"
if [ "$RESOLVED_API_IMAGE" != "$API_IMAGE" ]; then
  echo "[deploy] compose resolves the API image to '$RESOLVED_API_IMAGE', expected '$API_IMAGE'; aborting before any change" >&2
  exit 1
fi

# Free port 8000 for the container. The legacy service is only stopped here;
# it is disabled further down, once the container has passed its health checks.
if [ "$LEGACY_ACTIVE" -eq 1 ]; then
  echo "[deploy] stopping legacy systemd service evolvle-backend"
  sudo systemctl stop evolvle-backend
fi

# --- Backend -----------------------------------------------------------------

echo "[deploy] starting API container"
dc up -d --no-build --remove-orphans api

if ! wait_for http://127.0.0.1:8000/api/health; then
  echo "[deploy] backend health check failed" >&2
  exit 1
fi

# --- Frontend: copy the built files out of the web image ---------------------

TMP_DIST="$(mktemp -d)"
CID="$("${DOCKER[@]}" create "$WEB_IMAGE")"
"${DOCKER[@]}" cp "$CID:/usr/share/nginx/html/." "$TMP_DIST/"
"${DOCKER[@]}" rm "$CID" >/dev/null
# mktemp -d creates the folder as 0700, and `rsync -a src/ dest/` copies the
# source folder's mode onto dest -- which made the web root unreadable to nginx
# (www-data) and turned every static request into a 500. Make it world-readable
# before syncing, and normalize the whole tree afterwards to be sure.
chmod 755 "$TMP_DIST"
sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$TMP_DIST/" "$WEB_ROOT/"
sudo chmod -R u=rwX,go=rX "$WEB_ROOT"
rm -rf "$TMP_DIST"

# --- nginx + end-to-end health check -----------------------------------------

sudo nginx -t
sudo systemctl reload nginx

if ! wait_for https://evolvle.com/api/health --resolve evolvle.com:443:127.0.0.1; then
  echo "[deploy] nginx proxy health check failed" >&2
  sudo tail -n 20 /var/log/nginx/error.log >&2 || true
  exit 1
fi

# The frontend too: the home page and a client-side route (served via the
# try_files fallback) must both come back as 200 HTML.
for path in / /daily; do
  if ! curl -fs --max-time 5 --resolve evolvle.com:443:127.0.0.1 "https://evolvle.com$path" | grep -qi '<div id="root"'; then
    echo "[deploy] frontend check failed for $path" >&2
    ls -ld "$WEB_ROOT" >&2 || true
    sudo tail -n 20 /var/log/nginx/error.log >&2 || true
    exit 1
  fi
done

DEPLOY_OK=1

# The container is healthy end to end, so retire the legacy service for good.
if systemctl is-enabled --quiet evolvle-backend 2>/dev/null; then
  echo "[deploy] disabling legacy systemd service evolvle-backend"
  sudo systemctl disable evolvle-backend || true
fi

# Keep the disk from filling with old image layers.
"${DOCKER[@]}" image prune -af --filter "until=168h" >/dev/null || true

echo "[deploy] complete"
