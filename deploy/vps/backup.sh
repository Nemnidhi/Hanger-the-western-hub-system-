#!/usr/bin/env bash
# Nightly, as root (cron, set up by install-backups.sh): one archive per shop with its database, its
# uploaded photos and its settings file (which holds DATA_ENCRYPTION_KEY: without it the staff two-step
# secrets in the database cannot be read back). Kept here for KEEP_DAYS days; a PC pulls copies off the
# server with pull-backups.ps1.   bash backup.sh
#
# Encrypted when /etc/hanger/backup-public.pem exists (made on the PC by deploy/pc/backup-key.sh): the
# contents are locked with a fresh random key, and that key is locked with the public key. Only the
# private key, which never comes to this server, opens them: a copied backup is useless on its own.
# The archive is still a .tar, holding key.bin + data.tar.enc + ABOUT; deploy/pc/check-backup.sh opens it.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
DEST=/var/backups/hanger
KEEP_DAYS="${KEEP_DAYS:-14}"
PUBLIC_KEY=/etc/hanger/backup-public.pem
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
    if [ -f "$PUBLIC_KEY" ]; then
      umask 077
      openssl rand -hex 32 > "$work/key.txt"
      tar -C "$work" -cf - db.archive.gz uploads.tar.gz settings.env ABOUT \
        | openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -pass "file:$work/key.txt" -out "$work/data.tar.enc"
      openssl pkeyutl -encrypt -pubin -inkey "$PUBLIC_KEY" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in "$work/key.txt" -out "$work/key.bin"
      shred -u "$work/key.txt" "$work/settings.env"
      rm -f "$work/db.archive.gz" "$work/uploads.tar.gz"
      printf 'encrypted=yes (open with deploy/pc/check-backup.sh)\n' >> "$work/ABOUT"
    fi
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
