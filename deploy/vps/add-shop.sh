#!/usr/bin/env bash
# On the server, as root: adds one business with its own database, password, settings file, services,
# web addresses and certificate.
#
#   A sales demo:  bash add-shop.sh --slug aara --shop aara.example.com --staff aara-staff.example.com \
#                    --demo --name "Aara Studio" --city "Pune" --line "Ethnic wear"
#   A real shop:   bash add-shop.sh --slug aara --shop shop.aara.in --staff staff.aara.in \
#                    --owner-name "Owner" --owner-email owner@aara.in
#                  then put the shop's own Meta, Razorpay and courier keys in /etc/hanger/aara.env.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/lib.sh"

SLUG="" SHOP="" STAFF="" CERT_EMAIL="" DEMO=0 NAME="" CITY="" LINE="" OWNER_NAME="" OWNER_EMAIL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --slug) SLUG="$2"; shift 2 ;;
    --shop) SHOP="$2"; shift 2 ;;
    --staff) STAFF="$2"; shift 2 ;;
    --cert-email) CERT_EMAIL="$2"; shift 2 ;;
    --demo) DEMO=1; shift ;;
    --name) NAME="$2"; shift 2 ;;
    --city) CITY="$2"; shift 2 ;;
    --line) LINE="$2"; shift 2 ;;
    --owner-name) OWNER_NAME="$2"; shift 2 ;;
    --owner-email) OWNER_EMAIL="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done
[[ "$SLUG" =~ ^[a-z0-9-]{2,30}$ ]] || { echo "--slug: lowercase letters, digits and dashes"; exit 1; }
for domain in "$SHOP" "$STAFF"; do
  [[ "$domain" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "--shop and --staff: two domain names pointing at this server"; exit 1; }
done
[ "$SHOP" != "$STAFF" ] || { echo "The shop and staff addresses must be different."; exit 1; }
# Running this accepts Let's Encrypt's terms. --cert-email is optional: Let's Encrypt no longer sends
# expiry emails and certbot renews on its own, so without it no address leaves the server.
[ "$DEMO" = 1 ] || { [ -n "$OWNER_NAME" ] && [ -n "$OWNER_EMAIL" ]; } || { echo "A real shop needs --owner-name and --owner-email"; exit 1; }
[ -d "$APP/server" ] || { echo "Install the code first: bash update.sh hanger.tar.gz"; exit 1; }
ENV_FILE="/etc/hanger/$SLUG.env"
[ ! -e "$ENV_FILE" ] || { echo "A shop called $SLUG is already here."; exit 1; }

# The next free pair of ports: API from 4200, website from 4300.
API_PORT=4200
while grep -qs "^PORT=$API_PORT$" /etc/hanger/*.env || ss -ltn | grep -q ":$API_PORT "; do API_PORT=$((API_PORT + 1)); done
STORE_PORT=$((API_PORT + 100))

if [ "$DEMO" = 1 ]; then DB="${SLUG//-/_}_demo"; else DB="${SLUG//-/_}_live"; fi
DB_PASSWORD="$(openssl rand -hex 24)"
# The shop's database user can touch only this shop's database.
DB_USER="$DB" DB_NAME="$DB" DB_PASSWORD="$DB_PASSWORD" ADMIN_PASSWORD="$(cat /etc/hanger/mongo-admin)" mongosh --quiet --norc --eval '
  const admin = db.getSiblingDB("admin");
  admin.auth("admin", process.env.ADMIN_PASSWORD);
  admin.createUser({ user: process.env.DB_USER, pwd: process.env.DB_PASSWORD, roles: [{ role: "readWrite", db: process.env.DB_NAME }, { role: "dbAdmin", db: process.env.DB_NAME }] });
' >/dev/null

UPLOADS="/var/lib/hanger/$SLUG/uploads"
install -d -m 750 -o hanger -g hanger "/var/lib/hanger/$SLUG" "$UPLOADS"

umask 027
cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=$API_PORT
STORE_PORT=$STORE_PORT
MONGODB_URI=mongodb://$DB:$DB_PASSWORD@127.0.0.1:27017/$DB?authSource=admin&replicaSet=rs0
TENANT_ID=$SLUG
DATA_ENCRYPTION_KEY=$(openssl rand -hex 32)
WEB_DIST_DIR=$APP/web/dist
UPLOAD_DIR=$UPLOADS
PUBLIC_BASE_URL=https://$STAFF
PUBLIC_STORE_URL=https://$SHOP
# The business's own WhatsApp Business account. These placeholders send nothing.
WHATSAPP_APP_SECRET=$(openssl rand -hex 16)
WHATSAPP_VERIFY_TOKEN=$(openssl rand -hex 16)
WHATSAPP_ACCESS_TOKEN=not-connected
WHATSAPP_PHONE_NUMBER_ID=0
EOF
if [ "$DEMO" = 1 ]; then
  cat >> "$ENV_FILE" <<'EOF'
DEMO_MODE=true
SHOP_CODE_STAND_IN=true
STUDIO_STAND_IN=true
STYLIST_STAND_IN=true
EOF
fi
# The services and scripts read this as a shell file too: keep the address with & in quotes.
sed -i 's|^MONGODB_URI=\(.*\)$|MONGODB_URI="\1"|' "$ENV_FILE"
chown root:hanger "$ENV_FILE"
chmod 640 "$ENV_FILE"
umask 022

unit() {
  local part="$1" dir="$2" command="$3" extra="${4:-}"
  cat > "/etc/systemd/system/hanger-$SLUG-$part.service" <<EOF
[Unit]
Description=Hanger $SLUG $part
After=network-online.target mongod.service
Wants=network-online.target

[Service]
User=hanger
Group=hanger
WorkingDirectory=$dir
EnvironmentFile=$ENV_FILE
$extra
ExecStart=$command
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/hanger $APP/store

[Install]
WantedBy=multi-user.target
EOF
}
unit api "$APP/server" "/usr/bin/node src/index.js"
unit worker "$APP/server" "/usr/bin/node src/worker.js"
unit store "$APP/store" "$APP/node_modules/.bin/next start -p $STORE_PORT -H 127.0.0.1" "Environment=NEXT_DIST_DIR=.next-$SLUG HANGER_API_URL=http://127.0.0.1:$API_PORT SITE_URL=https://$SHOP"
systemctl daemon-reload
systemctl enable --now "hanger-$SLUG-api" "hanger-$SLUG-worker"

if [ "$DEMO" = 1 ]; then
  echo "--- Demo data and logins (the password is shown only now; write it down) ---"
  SEED=(node src/scripts/seedDemo.js)
  [ -z "$NAME" ] || SEED+=(--name "$NAME")
  [ -z "$CITY" ] || SEED+=(--city "$CITY")
  [ -z "$LINE" ] || SEED+=(--line "$LINE")
  as_shop "$SLUG" "${SEED[@]}"
else
  as_shop "$SLUG" node src/scripts/createOwner.js --name "$OWNER_NAME" --email "$OWNER_EMAIL"
fi

build_store "$SLUG"
systemctl enable --now "hanger-$SLUG-store"

ROBOTS=""
[ "$DEMO" = 0 ] || ROBOTS='add_header X-Robots-Tag "noindex, nofollow" always;'
site() {
  local domain="$1" port="$2"
  cat <<EOF
server {
  listen 80;
  listen [::]:80;
  server_name $domain;
  client_max_body_size 15m;
  $ROBOTS
  location / {
    proxy_pass http://127.0.0.1:$port;
    proxy_http_version 1.1;
    proxy_set_header Host \$host;
    proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header Connection "";
    proxy_read_timeout 1h;
  }
}
EOF
}
{ site "$STAFF" "$API_PORT"; site "$SHOP" "$STORE_PORT"; } > "/etc/nginx/sites-available/hanger-$SLUG"
ln -sf "/etc/nginx/sites-available/hanger-$SLUG" "/etc/nginx/sites-enabled/hanger-$SLUG"
nginx -t
systemctl reload nginx
if [ -n "$CERT_EMAIL" ]; then CERT_CONTACT=(-m "$CERT_EMAIL"); else CERT_CONTACT=(--register-unsafely-without-email); fi
certbot --nginx --non-interactive --agree-tos --redirect "${CERT_CONTACT[@]}" -d "$STAFF" -d "$SHOP"

echo
echo "Ready.  Shop: https://$SHOP   Staff: https://$STAFF"
[ "$DEMO" = 1 ] || echo "Now add the shop's own keys to $ENV_FILE and run: systemctl restart hanger-$SLUG-api hanger-$SLUG-worker"
