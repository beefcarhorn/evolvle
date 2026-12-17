#!/usr/bin/env bash
# Deploys a build on the EC2 host. Called by the GitHub Actions deploy job with
# API_IMAGE and WEB_IMAGE set to the images for the commit being deployed
# (GHCR_USER/GHCR_TOKEN are used to pull them if the packages are private).
#
# The API runs in a container on 127.0.0.1:8000. The host's nginx serves the
# frontend files and handles TLS.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"
: "${API_IMAGE:?API_IMAGE is required}"
: "${WEB_IMAGE:?WEB_IMAGE is required}"

echo "[deploy] api image: $API_IMAGE"
echo "[deploy] web image: $WEB_IMAGE"

if ! sudo -n true 2>/dev/null; then
  echo "[deploy] passwordless sudo is required for this user" >&2
  exit 1
fi

# --- Setup -------------------------------------------------------------------

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1 \
   || [ ! -f /etc/nginx/sites-available/evolvle ]; then
  echo "[deploy] docker or nginx site missing, running bootstrap"
  APP_DIR="$ROOT_DIR" WEB_ROOT="$WEB_ROOT" bash "$ROOT_DIR/deploy/ec2/bootstrap-ec2.sh"
fi

# Right after bootstrap the docker group isn't active until the next login.
if docker info >/dev/null 2>&1; then
  DOCKER=(docker)
else
  DOCKER=(sudo docker)
fi

if [ ! -f "$ROOT_DIR/backend/.env" ]; then
  echo "[deploy] backend/.env is missing. Create backend/.env before deploying." >&2
  exit 1
fi

# The daily cache directory on the host is mounted into the container. A custom
# DAILY_CACHE_PATH in backend/.env picks which directory that is.
ENV_CACHE_PATH="$(sed -n 's/^DAILY_CACHE_PATH=//p' "$ROOT_DIR/backend/.env" | tail -n 1 | tr -d '"'"'"'\r' | xargs || true)"
if [ -n "$ENV_CACHE_PATH" ]; then
  if [ "$(basename "$ENV_CACHE_PATH")" != "daily_cache.json" ]; then
    echo "[deploy] DAILY_CACHE_PATH must end in daily_cache.json: $ENV_CACHE_PATH" >&2
    exit 1
  fi
  DAILY_CACHE_DIR="$(dirname "$ENV_CACHE_PATH")"
else
  DAILY_CACHE_DIR="$ROOT_DIR/backend/instance/daily_cache"
fi
mkdir -p "$DAILY_CACHE_DIR"

# Pass compose's variables explicitly: sudo drops the environment (and sudo-rs
# ignores -E), and without them compose would fall back to the local image names.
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

# Make sure compose will run the image we just pulled before touching anything.
RESOLVED_API_IMAGE="$(dc config --images 2>/dev/null | grep -F 'evolvle-api' | head -n 1 || true)"
if [ "$RESOLVED_API_IMAGE" != "$API_IMAGE" ]; then
  echo "[deploy] compose resolves the API image to '$RESOLVED_API_IMAGE', expected '$API_IMAGE'" >&2
  exit 1
fi

# --- Rollback ----------------------------------------------------------------
# If anything from here on fails, bring the previous API image back up.

DEPLOY_OK=0
PREV_API_IMAGE=""
PREV_CID="$(dc ps -q api 2>/dev/null || true)"
if [ -n "$PREV_CID" ]; then
  PREV_API_IMAGE="$("${DOCKER[@]}" inspect -f '{{.Config.Image}}' "$PREV_CID" 2>/dev/null || true)"
fi

rollback() {
  local code=$?
  [ "$DEPLOY_OK" -eq 1 ] && return
  echo "[deploy] failed (exit $code)" >&2
  dc ps -a >&2 || true
  dc logs --tail 80 api >&2 || true
  if [ -n "$PREV_API_IMAGE" ] && [ "$PREV_API_IMAGE" != "$API_IMAGE" ]; then
    echo "[deploy] rolling back to $PREV_API_IMAGE" >&2
    API_IMAGE="$PREV_API_IMAGE"
    dc up -d --no-build api >&2 || true
    if wait_for http://127.0.0.1:8000/api/health; then
      echo "[deploy] rollback OK" >&2
    else
      echo "[deploy] rollback failed: nothing is answering on :8000" >&2
    fi
  fi
}
trap rollback EXIT
# A cancelled job or dropped SSH session sends a signal; exit normally so the
# EXIT trap still runs.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# --- Backend -----------------------------------------------------------------

echo "[deploy] starting API container"
dc up -d --no-build --remove-orphans api

if ! wait_for http://127.0.0.1:8000/api/health; then
  echo "[deploy] backend health check failed" >&2
  exit 1
fi

# --- Frontend ----------------------------------------------------------------

TMP_DIST="$(mktemp -d)"
CID="$("${DOCKER[@]}" create "$WEB_IMAGE")"
"${DOCKER[@]}" cp "$CID:/usr/share/nginx/html/." "$TMP_DIST/"
"${DOCKER[@]}" rm "$CID" >/dev/null
# mktemp makes the directory 0700 and rsync -a would copy that mode onto the
# web root, leaving it unreadable to nginx.
chmod 755 "$TMP_DIST"
sudo mkdir -p "$WEB_ROOT"
sudo rsync -a --delete "$TMP_DIST/" "$WEB_ROOT/"
sudo chmod -R u=rwX,go=rX "$WEB_ROOT"
rm -rf "$TMP_DIST"

# --- nginx and end-to-end checks ---------------------------------------------

sudo nginx -t
sudo systemctl reload nginx

if ! wait_for https://evolvle.com/api/health --resolve evolvle.com:443:127.0.0.1; then
  echo "[deploy] API check through nginx failed" >&2
  sudo tail -n 20 /var/log/nginx/error.log >&2 || true
  exit 1
fi

# The home page and a client-side route (served by the try_files fallback).
for path in / /daily; do
  if ! curl -fs --max-time 5 --resolve evolvle.com:443:127.0.0.1 "https://evolvle.com$path" | grep -qi '<div id="root"'; then
    echo "[deploy] frontend check failed for $path" >&2
    ls -ld "$WEB_ROOT" >&2 || true
    sudo tail -n 20 /var/log/nginx/error.log >&2 || true
    exit 1
  fi
done

DEPLOY_OK=1

"${DOCKER[@]}" image prune -af --filter "until=168h" >/dev/null || true

echo "[deploy] complete"
