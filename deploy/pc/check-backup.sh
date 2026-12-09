#!/usr/bin/env bash
# Opens a backup on the PC (Git Bash) and checks every part of it can be read: the database dump
# unzips whole, the photos archive lists, the settings file is there. Encrypted or not.
#   bash deploy/pc/check-backup.sh                         the newest in C:/Backups/hanger
#   bash deploy/pc/check-backup.sh FILE.tar                that one
#   bash deploy/pc/check-backup.sh FILE.tar --extract DIR  and leave the opened files in DIR (to restore)
#
# Restoring a shop from DIR on a server: mongorestore --uri="$MONGODB_URI" --archive=DIR/db.archive.gz
# --gzip --drop, untar uploads.tar.gz into UPLOAD_DIR, and settings.env is the shop's /etc/hanger file.
set -euo pipefail
KEY="${BACKUP_PRIVATE_KEY:-C:/Backups/hanger-key/backup-private.pem}"
FILE="${1:-}"
EXTRACT=""
[ "${2:-}" = "--extract" ] && EXTRACT="${3:?folder}"
if [ -z "$FILE" ]; then
  FILE="$(ls -1t C:/Backups/hanger/*.tar 2>/dev/null | head -1)"
  [ -n "$FILE" ] || { echo "No backups in C:/Backups/hanger."; exit 1; }
fi

work="$(mktemp -d)"
# Windows openssl reads "file:" paths as Windows paths.
command -v cygpath >/dev/null && work="$(cygpath -m "$work")"
trap 'rm -rf "$work"' EXIT
tar --force-local -C "$work" -xf "$FILE"
echo "== $(basename "$FILE") ($(du -h "$FILE" | cut -f1))"
sed 's/^/   /' "$work/ABOUT"

if [ -f "$work/key.bin" ]; then
  [ -f "$KEY" ] || { echo "Encrypted, and no private key at $KEY (set BACKUP_PRIVATE_KEY)."; exit 1; }
  openssl pkeyutl -decrypt -inkey "$KEY" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$work/key.bin" -out "$work/key.txt"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass "file:$work/key.txt" -in "$work/data.tar.enc" | tar -C "$work" -xf -
  rm -f "$work/key.txt" "$work/data.tar.enc"
  echo "   opened with the private key"
fi

ok=1
check() { if "$@" >/dev/null 2>&1; then echo "   ok  $label"; else echo "   BAD $label"; ok=0; fi; }
label="database dump unzips whole ($(du -h "$work/db.archive.gz" | cut -f1))"; check gzip -t "$work/db.archive.gz"
label="photos archive lists ($(tar --force-local -tzf "$work/uploads.tar.gz" 2>/dev/null | grep -vc '/$') files)"; check tar --force-local -tzf "$work/uploads.tar.gz"
label="settings file present ($(grep -c '=' "$work/settings.env" 2>/dev/null || echo 0) settings)"; check test -s "$work/settings.env"

if [ -n "$EXTRACT" ]; then
  mkdir -p "$EXTRACT"
  mv "$work/db.archive.gz" "$work/uploads.tar.gz" "$work/settings.env" "$work/ABOUT" "$EXTRACT/"
  echo "   opened files in $EXTRACT (settings.env holds the shop's keys: delete the folder when done)"
fi
[ "$ok" = 1 ] && echo "All parts readable." || { echo "Something is wrong with this backup."; exit 1; }
