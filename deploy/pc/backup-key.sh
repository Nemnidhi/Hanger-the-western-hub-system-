#!/usr/bin/env bash
# Once, on the PC (Git Bash): makes the key pair that locks the nightly backups.
#   bash deploy/pc/backup-key.sh [folder]        (default C:/Backups/hanger-key)
#
# backup-public.pem  goes to the server as /etc/hanger/backup-public.pem; it can only lock.
# backup-private.pem stays OFF the server. Without it no encrypted backup can ever be opened, so keep
#                    a second copy somewhere safe (a USB stick in a drawer, a password manager).
set -euo pipefail
DIR="${1:-C:/Backups/hanger-key}"
mkdir -p "$DIR"
if [ -e "$DIR/backup-private.pem" ]; then
  echo "A key is already in $DIR. Not replacing it: older backups need it."
  exit 1
fi
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out "$DIR/backup-private.pem" 2>/dev/null
openssl pkey -in "$DIR/backup-private.pem" -pubout -out "$DIR/backup-public.pem"
echo "Made $DIR/backup-private.pem (keep safe, keep a second copy) and $DIR/backup-public.pem (for the server)."
echo "Fingerprint: $(openssl pkey -pubin -in "$DIR/backup-public.pem" -outform DER | openssl dgst -sha256 | awk '{print $2}' | cut -c1-16)"
