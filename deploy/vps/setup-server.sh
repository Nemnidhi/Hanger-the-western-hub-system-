#!/usr/bin/env bash
# Prepares a NEW Ubuntu 24.04 server to run shops: Node 22, MongoDB 8.0 (one replica set, password
# protected, local only), nginx, certbot and a firewall. Run once, as root, on a server used for
# nothing else.   bash setup-server.sh
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
. /etc/os-release
[ "${VERSION_CODENAME:-}" = "noble" ] || { echo "This script is written for Ubuntu 24.04 (noble); this is ${PRETTY_NAME:-unknown}."; exit 1; }
[ ! -e /etc/hanger/mongo-admin ] || { echo "This server is already set up (/etc/hanger/mongo-admin exists)."; exit 1; }
# This script writes its own database settings and firewall rules. On a server already in use that
# would break what runs there, so it stops before changing anything.
if command -v mongod >/dev/null 2>&1 || [ -e /etc/mongod.conf ] || ls /etc/nginx/sites-enabled 2>/dev/null | grep -qv '^default$'; then
  echo "This server already has a database or websites on it. This script is only for a new, empty server."
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y curl ca-certificates gnupg openssl nginx certbot python3-certbot-nginx ufw unattended-upgrades

install -d -m 755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
curl -fsSL https://pgp.mongodb.com/server-8.0.asc | gpg --dearmor --yes -o /etc/apt/keyrings/mongodb-8.gpg
echo "deb [signed-by=/etc/apt/keyrings/mongodb-8.gpg] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/8.0 multiverse" > /etc/apt/sources.list.d/mongodb-8.list
apt-get update
apt-get install -y nodejs mongodb-org

# The apps run as their own user with no login: a break into an app does not give the server.
id hanger >/dev/null 2>&1 || useradd --system --home /var/lib/hanger --shell /usr/sbin/nologin hanger
install -d -m 755 /opt/hanger
install -d -m 750 -o root -g hanger /etc/hanger
install -d -m 750 -o hanger -g hanger /var/lib/hanger

# MongoDB: start open on 127.0.0.1 only long enough to create the administrator, then lock it.
cat > /etc/mongod.conf <<'EOF'
storage:
  dbPath: /var/lib/mongodb
systemLog:
  destination: file
  logAppend: true
  path: /var/log/mongodb/mongod.log
net:
  port: 27017
  bindIp: 127.0.0.1
replication:
  replSetName: rs0
EOF
systemctl enable mongod
systemctl restart mongod
for _ in $(seq 1 30); do mongosh --quiet --eval 'db.adminCommand({ping:1})' >/dev/null 2>&1 && break; sleep 1; done
mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'
for _ in $(seq 1 30); do [ "$(mongosh --quiet --eval 'db.hello().isWritablePrimary')" = "true" ] && break; sleep 1; done

ADMIN_PASSWORD="$(openssl rand -hex 24)"
ADMIN_PASSWORD="$ADMIN_PASSWORD" mongosh --quiet --eval 'db.getSiblingDB("admin").createUser({user:"admin",pwd:process.env.ADMIN_PASSWORD,roles:["root"]})'
umask 077
printf '%s\n' "$ADMIN_PASSWORD" > /etc/hanger/mongo-admin

openssl rand -base64 756 > /etc/mongod.key
chown mongodb:mongodb /etc/mongod.key
chmod 400 /etc/mongod.key
cat >> /etc/mongod.conf <<'EOF'
security:
  authorization: enabled
  keyFile: /etc/mongod.key
EOF
umask 022
systemctl restart mongod

rm -f /etc/nginx/sites-enabled/default
systemctl enable --now nginx

ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
systemctl enable --now unattended-upgrades

cat <<'EOF'

Server ready. Do these two yourself before putting anything on it:
  1. Sign in with an SSH key, then turn password sign-in off (PasswordAuthentication no).
  2. Point the shop and staff domain names at this server's IP address.
Next: bash update.sh hanger.tar.gz   then   bash add-shop.sh ...
EOF
