#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/evolvle}"
WEB_ROOT="${WEB_ROOT:-/var/www/evolvle}"
SERVER_NAME="${SERVER_NAME:-evolvle.com}"
SERVICE_USER="${SERVICE_USER:-$USER}"

export DEBIAN_FRONTEND=noninteractive

if [ ! -d "$APP_DIR" ]; then
  echo "APP_DIR does not exist: $APP_DIR" >&2
  exit 1
fi

echo "[bootstrap] app dir: $APP_DIR"
echo "[bootstrap] web root: $WEB_ROOT"
echo "[bootstrap] server name: $SERVER_NAME"
echo "[bootstrap] service user: $SERVICE_USER"

sudo apt-get update
sudo apt-get install -y python3 python3-venv python3-pip nginx nodejs npm rsync curl

# Some distros ship the venv support in a version-specific package (e.g. python3.14-venv)
PY_MM="$(python3 -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
tmp_venv="$(mktemp -d)"
if ! python3 -m venv "$tmp_venv/test" >/dev/null 2>&1; then
  sudo apt-get install -y "python${PY_MM}-venv"
fi
rm -rf "$tmp_venv"

sudo mkdir -p "$WEB_ROOT"
sudo chown -R "$USER":"$USER" "$WEB_ROOT"

SERVICE_OUT="/tmp/evolvle-backend.service"
NGINX_OUT="/tmp/evolvle"

sed \
  -e "s|__APP_DIR__|$APP_DIR|g" \
  -e "s|__SERVICE_USER__|$SERVICE_USER|g" \
  "$APP_DIR/deploy/ec2/evolvle-backend.service" > "$SERVICE_OUT"

sed \
  -e "s|__WEB_ROOT__|$WEB_ROOT|g" \
  -e "s|__SERVER_NAME__|$SERVER_NAME|g" \
  "$APP_DIR/deploy/ec2/evolvle-nginx.conf" > "$NGINX_OUT"

UNIT=/etc/systemd/system/evolvle-backend.service
if [ -f "$UNIT" ]; then
  echo "[bootstrap] systemd unit exists, leaving it untouched"
else
  sudo cp "$SERVICE_OUT" "$UNIT"
fi
NGINX_SITE=/etc/nginx/sites-available/evolvle
if [ -f "$NGINX_SITE" ]; then
  echo "[bootstrap] nginx site exists, leaving it untouched (certbot may have edited it)"
else
  sudo cp "$NGINX_OUT" "$NGINX_SITE"
fi
sudo ln -sf /etc/nginx/sites-available/evolvle /etc/nginx/sites-enabled/evolvle
sudo rm -f /etc/nginx/sites-enabled/default

sudo nginx -t
sudo systemctl daemon-reload
sudo systemctl enable evolvle-backend
sudo systemctl restart evolvle-backend
sudo systemctl enable nginx
sudo systemctl restart nginx

echo "[bootstrap] finished"