# Shared by add-shop.sh and update.sh (sourced, not run).
APP=/opt/hanger/app

env_value() { sed -n "s/^$2=//p" "/etc/hanger/$1.env" | head -1; }

# Runs a command as the app user with one shop's settings.
as_shop() {
  local slug="$1"
  shift
  (
    set -a
    # shellcheck disable=SC1090
    . "/etc/hanger/$slug.env"
    set +a
    cd "$APP/server"
    runuser -u hanger -- "$@"
  )
}

# Each shop's website is built into its own folder: it carries that shop's API port and address.
build_store() {
  local slug="$1" dist=".next-$1" api_port site
  api_port="$(env_value "$slug" PORT)"
  site="$(env_value "$slug" PUBLIC_STORE_URL)"
  for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$api_port/health" >/dev/null 2>&1 && break; sleep 1; done
  install -d -o hanger -g hanger "$APP/store/$dist"
  # Next writes its type file and tsconfig entry next to the code while building.
  chown hanger:hanger "$APP/store" "$APP/store/tsconfig.json"
  [ ! -e "$APP/store/next-env.d.ts" ] || chown hanger:hanger "$APP/store/next-env.d.ts"
  (cd "$APP/store" && runuser -u hanger -- env HOME=/var/lib/hanger NEXT_DIST_DIR="$dist" HANGER_API_URL="http://127.0.0.1:$api_port" SITE_URL="$site" NODE_ENV=production "$APP/node_modules/.bin/next" build)
}
