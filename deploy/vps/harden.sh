#!/usr/bin/env bash
# Tightens a shop server after setup. Safe to run again: every step checks before it changes anything,
# and nginx is tested before it reloads (a failed test puts the old files back).
#   bash /opt/hanger/app/deploy/vps/harden.sh [--keep-env-backups 2]
#
# 1. nginx: hides its version; old TLS 1.0/1.1 off; per-address limits on sign-in and the API, so
#    guessing and floods stop at the door (the app keeps its own, finer limits behind this).
# 2. HSTS on every shop site (the staff site already sends it from the app).
# 3. fail2ban: bans an address for an hour after repeated SSH failures or sign-in floods.
# 4. Old copies of each shop's settings file: keeps the newest few, deletes the rest.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }
KEEP_ENV_BACKUPS=2
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-env-backups) KEEP_ENV_BACKUPS="$2"; shift 2 ;;
    *) echo "Unknown option: $1"; exit 1 ;;
  esac
done

stamp="$(date -u +%Y%m%d-%H%M%S)"
saved="/root/hanger-backups/nginx-$stamp"
mkdir -p "$saved"
cp -a /etc/nginx/nginx.conf "$saved/"
mkdir -p "$saved/sites-available"
cp -a /etc/nginx/sites-available/. "$saved/sites-available/"
echo "nginx files saved in $saved"

restore_nginx() {
  echo "nginx test failed: putting the saved files back." >&2
  cp -a "$saved/nginx.conf" /etc/nginx/nginx.conf
  cp -a "$saved/sites-available/." /etc/nginx/sites-available/
  rm -f /etc/nginx/conf.d/hanger-limits.conf /etc/nginx/snippets/hanger-*.conf
  nginx -t && systemctl reload nginx
  exit 1
}

echo "--- nginx ---"
sed -i -E 's/^\s*#\s*server_tokens off;/\tserver_tokens off;/' /etc/nginx/nginx.conf
grep -qE '^\s*server_tokens off;' /etc/nginx/nginx.conf || sed -i -E 's/^(\s*)sendfile on;/\1sendfile on;\n\1server_tokens off;/' /etc/nginx/nginx.conf
sed -i -E 's/^(\s*)ssl_protocols [^;]*;/\1ssl_protocols TLSv1.2 TLSv1.3;/' /etc/nginx/nginx.conf

cat > /etc/nginx/conf.d/hanger-limits.conf <<'EOF'
# Per-address limits (harden.sh). Sign-in: 10 a minute with a short burst. API: generous, so a shop
# counter with several staff behind one connection never notices; a flood does.
limit_req_zone $binary_remote_addr zone=hanger_login:10m rate=10r/m;
limit_req_zone $binary_remote_addr zone=hanger_api:20m rate=20r/s;
limit_req_status 429;
limit_req_log_level error;
EOF

mkdir -p /etc/nginx/snippets
cat > /etc/nginx/snippets/hanger-proxy.conf <<'EOF'
proxy_http_version 1.1;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header Connection "";
proxy_read_timeout 1h;
EOF

# Every shop's nginx file: the staff site and the shop site of each, found by the port they forward to.
for conf in /etc/nginx/sites-available/hanger-*; do
  [ -f "$conf" ] || continue
  slug="${conf##*/hanger-}"
  env="/etc/hanger/$slug.env"
  [ -f "$env" ] || { echo "skip $conf: no $env"; continue; }
  api_port="$(grep -E '^PORT=' "$env" | cut -d= -f2)"
  store_port="$(grep -E '^STORE_PORT=' "$env" | cut -d= -f2 || true)"
  [ -n "$store_port" ] || store_port="$(grep -oE 'proxy_pass http://127.0.0.1:[0-9]+' "$conf" | grep -v ":$api_port" | head -1 | grep -oE '[0-9]+$')"

  cat > "/etc/nginx/snippets/hanger-$slug-staff.conf" <<EOF
# Staff site limits (harden.sh).
location ~ ^/api/auth/(login|2fa/) {
  limit_req zone=hanger_login burst=5 nodelay;
  proxy_pass http://127.0.0.1:$api_port;
  include snippets/hanger-proxy.conf;
}
location /api/ {
  limit_req zone=hanger_api burst=200 nodelay;
  proxy_pass http://127.0.0.1:$api_port;
  include snippets/hanger-proxy.conf;
}
EOF
  cat > "/etc/nginx/snippets/hanger-$slug-shop.conf" <<EOF
# Shop site: HSTS and limits (harden.sh).
add_header Strict-Transport-Security "max-age=31536000" always;
location /api/shop/login/ {
  limit_req zone=hanger_login burst=5 nodelay;
  proxy_pass http://127.0.0.1:$store_port;
  include snippets/hanger-proxy.conf;
}
location /api/shop/ {
  limit_req zone=hanger_api burst=100 nodelay;
  proxy_pass http://127.0.0.1:$store_port;
  include snippets/hanger-proxy.conf;
}
EOF

  # Into each HTTPS server block (the ones with a proxy_pass), right after its client_max_body_size line.
  python3 - "$conf" "$slug" "$api_port" "$store_port" <<'PY'
import re, sys
path, slug, api_port, store_port = sys.argv[1:]
text = open(path).read()
blocks = re.split(r"(?m)^(?=server \{)", text)
out = []
for block in blocks:
    port = re.search(r"proxy_pass http://127\.0\.0\.1:(\d+);", block)
    if port and "include snippets/hanger-" not in block:
        kind = "staff" if port.group(1) == api_port else "shop" if port.group(1) == store_port else None
        if kind:
            block = re.sub(r"(client_max_body_size [^;]+;)", r"\1\n  include snippets/hanger-%s-%s.conf;" % (slug, kind), block, count=1)
    out.append(block)
open(path, "w").write("".join(out))
PY
  echo "limits added to $conf (staff -> $api_port, shop -> $store_port)"
done
nginx -t || restore_nginx
systemctl reload nginx
echo "nginx reloaded"

echo "--- fail2ban ---"
if ! command -v fail2ban-client >/dev/null; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fail2ban >/dev/null
fi
cat > /etc/fail2ban/jail.d/hanger.local <<'EOF'
# harden.sh. SSH takes keys only, so this mostly quiets the logs; the sign-in jail bans an address
# that keeps hitting the sign-in limit (only the sign-in zone, never the general API one).
[DEFAULT]
bantime = 1h
findtime = 10m
ignoreip = 127.0.0.1/8 ::1

[sshd]
enabled = true
backend = systemd
maxretry = 6

[nginx-limit-req]
enabled = true
port = http,https
# Ubuntu's default backend reads the journal; nginx writes a file.
backend = polling
logpath = /var/log/nginx/error.log
ngx_limit_req_zones = hanger_login
maxretry = 20
EOF
systemctl enable --now fail2ban >/dev/null 2>&1
systemctl restart fail2ban
sleep 2
fail2ban-client status | sed 's/^/  /'

echo "--- old settings-file copies (keeping the newest $KEEP_ENV_BACKUPS of each) ---"
for env in /etc/hanger/*.env; do
  [ -e "$env" ] || continue
  # Newest first; everything after the first KEEP_ENV_BACKUPS goes.
  ls -1t "$env".bak* 2>/dev/null | tail -n +"$((KEEP_ENV_BACKUPS + 1))" | while read -r old; do
    rm -f -- "$old"
    echo "  removed $(basename "$old")"
  done
done

echo
echo "Done. To undo nginx: cp -a $saved/nginx.conf /etc/nginx/ && cp -a $saved/sites-available/. /etc/nginx/sites-available/ && rm /etc/nginx/conf.d/hanger-limits.conf && nginx -t && systemctl reload nginx"
