#!/usr/bin/env bash
# One-time EC2 setup: Docker Engine + compose plugin, and the host nginx site
# that serves the frontend and proxies /api/ to the API container on :8000.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/evolvle}"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"
SERVER_NAME="${SERVER_NAME:-evolvle.com}"

export DEBIAN_FRONTEND=noninteractive

if [ ! -d "$APP_DIR" ]; then
  echo "APP_DIR does not exist: $APP_DIR" >&2
  exit 1
fi

echo "[bootstrap] app dir: $APP_DIR"
echo "[bootstrap] web root: $WEB_ROOT"
echo "[bootstrap] server name: $SERVER_NAME"

sudo apt-get update
sudo apt-get install -y nginx rsync curl ca-certificates

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "[bootstrap] installing Docker Engine + compose plugin"
  curl -fsSL https://get.docker.com | sudo sh
fi
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"

sudo mkdir -p "$WEB_ROOT"
sudo chown -R "$USER":"$USER" "$WEB_ROOT"

NGINX_SITE=/etc/nginx/sites-available/evolvle
if [ -f "$NGINX_SITE" ]; then
  echo "[bootstrap] nginx site exists, leaving it untouched (certbot may have edited it)"
else
  sed \
    -e "s|__WEB_ROOT__|$WEB_ROOT|g" \
    -e "s|__SERVER_NAME__|$SERVER_NAME|g" \
    "$APP_DIR/deploy/ec2/evolvle-nginx.conf" > /tmp/evolvle
  sudo cp /tmp/evolvle "$NGINX_SITE"
fi
sudo ln -sf /etc/nginx/sites-available/evolvle /etc/nginx/sites-enabled/evolvle
sudo rm -f /etc/nginx/sites-enabled/default

sudo nginx -t
sudo systemctl enable nginx
sudo systemctl restart nginx

echo "[bootstrap] finished"
