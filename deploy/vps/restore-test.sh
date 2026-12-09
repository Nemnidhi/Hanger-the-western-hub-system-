#!/usr/bin/env bash
# Proves a shop's backup restores: dumps the shop's database the way backup.sh does, restores it into a
# throwaway MongoDB (its own folder and port, on this machine only), and compares every collection's
# count with the live one. The live database is only read. Everything temporary is removed at the end.
#   bash /opt/hanger/app/deploy/vps/restore-test.sh thehanger
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
SLUG="${1:?shop slug, e.g. thehanger}"
ENV="/etc/hanger/$SLUG.env"
TEST_PORT=27999
work="$(mktemp -d /var/tmp/hanger-restore-test.XXXXXX)"
cleanup() {
  mongosh --quiet --port "$TEST_PORT" --eval 'db.getSiblingDB("admin").shutdownServer()' >/dev/null 2>&1 || true
  sleep 1
  rm -rf "$work"
}
trap cleanup EXIT

set -a; . "$ENV"; set +a
db="$(printf '%s' "$MONGODB_URI" | sed -E 's#^mongodb://[^/]+/([^?]+).*#\1#')"

echo "1. Dump (as the nightly backup does)"
mongodump --uri="$MONGODB_URI" --archive="$work/db.archive.gz" --gzip --quiet
echo "   $(du -h "$work/db.archive.gz" | cut -f1)"

echo "2. Throwaway MongoDB on 127.0.0.1:$TEST_PORT"
mkdir -p "$work/data"
mongod --dbpath "$work/data" --port "$TEST_PORT" --bind_ip 127.0.0.1 --wiredTigerCacheSizeGB 0.25 --fork --logpath "$work/mongod.log" >/dev/null

echo "3. Restore into it"
mongorestore --port "$TEST_PORT" --archive="$work/db.archive.gz" --gzip --quiet

echo "4. Compare every collection"
count_js='const d = db.getSiblingDB(DB); d.getCollectionNames().sort().forEach((c) => print(c + " " + d.getCollection(c).estimatedDocumentCount()))'
live="$(mongosh --quiet "$MONGODB_URI" --eval "const DB='$db'; $count_js")"
copy="$(mongosh --quiet --port "$TEST_PORT" --eval "const DB='$db'; $count_js")"
if [ "$live" = "$copy" ]; then
  echo "   all $(printf '%s\n' "$live" | wc -l) collections match ($(printf '%s\n' "$copy" | awk '{s+=$2} END {print s}') documents)"
  echo "RESTORE TEST PASSED"
else
  diff <(printf '%s\n' "$live") <(printf '%s\n' "$copy") | sed 's/^/   /' || true
  echo "Counts differ. If orders came in during the test, run it again; otherwise look closer."
  exit 1
fi
