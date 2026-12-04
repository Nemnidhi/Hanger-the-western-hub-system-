#!/usr/bin/env bash
# Once, as root, after setup-server.sh: nightly backups at 02:30 India time, and a download-only user
# for the PC that keeps copies off the server.
#   bash install-backups.sh "ssh-ed25519 AAAA... hanger-backup"     (the PC's backup key, public half)
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
KEY="${1:?Give the public half of the backup key made on the PC}"
case "$KEY" in
  *'"'*|*$'\n'*) echo "That is not a public key."; exit 1 ;;
  "ssh-ed25519 "*) ;;
  *) echo "That is not an ssh-ed25519 public key."; exit 1 ;;
esac
HERE="$(cd "$(dirname "$0")" && pwd)"

install -m 755 "$HERE/backup.sh" /usr/local/sbin/hanger-backup
install -m 755 "$HERE/backup-send.sh" /usr/local/bin/hanger-backup-send

# A user that can only run hanger-backup-send: no terminal, no forwarding, no other command.
id hangerbak >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/hangerbak --shell /bin/sh hangerbak
install -d -m 700 -o hangerbak -g hangerbak /var/lib/hangerbak/.ssh
printf 'restrict,command="/usr/local/bin/hanger-backup-send" %s\n' "$KEY" > /var/lib/hangerbak/.ssh/authorized_keys
chown hangerbak:hangerbak /var/lib/hangerbak/.ssh/authorized_keys
chmod 600 /var/lib/hangerbak/.ssh/authorized_keys
install -d -m 750 -o root -g hangerbak /var/backups/hanger

# 21:00 UTC is 02:30 in India.
cat > /etc/cron.d/hanger-backup <<'EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 21 * * * root /usr/local/sbin/hanger-backup >> /var/log/hanger-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/hanger-backup
echo "Backups installed: nightly at 02:30 IST into /var/backups/hanger. Run one now: hanger-backup"
