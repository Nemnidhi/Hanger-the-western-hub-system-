#!/usr/bin/env bash
# On the server, as root: installs (or updates) the code for every shop on it, rebuilds and restarts.
#   bash update.sh hanger.tar.gz
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
ARCHIVE="$(realpath "${1:?Usage: bash update.sh hanger.tar.gz}")"
APP=/opt/hanger/app

NEW="$(mktemp -d /opt/hanger/new.XXXXXX)"
tar -xzf "$ARCHIVE" -C "$NEW" --no-same-owner
[ -f "$NEW/server/src/index.js" ] || { echo "That archive is not the shop code."; rm -rf "$NEW"; exit 1; }
(cd "$NEW" && npm ci --no-audit --no-fund && npm run build)
chmod -R a+rX "$NEW"

rm -rf /opt/hanger/previous
[ ! -d "$APP" ] || mv "$APP" /opt/hanger/previous
mv "$NEW" "$APP"
# shellcheck source=lib.sh
. "$APP/deploy/vps/lib.sh"

for env in /etc/hanger/*.env; do
  [ -e "$env" ] || continue
  slug="$(basename "$env" .env)"
  systemctl restart "hanger-$slug-api" "hanger-$slug-worker"
  build_store "$slug"
  systemctl restart "hanger-$slug-store"
  echo "Updated $slug"
done
echo "Done. The code before this update is kept in /opt/hanger/previous."
