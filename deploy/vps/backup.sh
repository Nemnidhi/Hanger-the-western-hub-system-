#!/usr/bin/env bash
# Nightly, as root (cron, set up by install-backups.sh): one archive per shop with its database, its
# uploaded photos and its settings file (which holds DATA_ENCRYPTION_KEY: without it the staff two-step
# secrets in the database cannot be read back). Kept here for KEEP_DAYS days; a PC pulls copies off the
# server with pull-backups.ps1.   bash backup.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
DEST=/var/backups/hanger
KEEP_DAYS="${KEEP_DAYS:-14}"
install -d -m 750 -o root -g hangerbak "$DEST"
stamp="$(date -u +%Y%m%d-%H%M%S)"
failed=0

for env in /etc/hanger/*.env; do
  [ -e "$env" ] || continue
  slug="$(basename "$env" .env)"
  work="$(mktemp -d)"
  if (
    set -e
    # The same settings the shop's services run with.
    set -a; . "$env"; set +a
    mongodump --uri="$MONGODB_URI" --archive="$work/db.archive.gz" --gzip --quiet
    tar -C "$UPLOAD_DIR" -czf "$work/uploads.tar.gz" .
    cp "$env" "$work/settings.env"
    printf 'shop=%s\nmade=%s\n' "$slug" "$(date -u +%FT%TZ)" > "$work/ABOUT"
    name="$slug-$stamp.tar"
    tar -C "$work" -cf "$DEST/.$name.part" .
    mv "$DEST/.$name.part" "$DEST/$name"
    (cd "$DEST" && sha256sum "$name" > "$name.sha256")
    chgrp hangerbak "$DEST/$name" "$DEST/$name.sha256"
    chmod 640 "$DEST/$name" "$DEST/$name.sha256"
    echo "$name $(du -h "$DEST/$name" | cut -f1)"
  ); then
    date -u +%FT%TZ > "$DEST/.last-ok-$slug"
  else
    echo "BACKUP FAILED: $slug" >&2
    failed=1
  fi
  rm -rf "$work"
done

find "$DEST" -maxdepth 1 -name '*.tar*' -mtime +"$KEEP_DAYS" -delete
exit "$failed"
