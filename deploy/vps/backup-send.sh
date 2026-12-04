#!/bin/sh
# The only thing the backup user's SSH key can run (install-backups.sh pins it in authorized_keys):
#   list        one line per archive: "<sha256>  <name>"
#   get NAME    the archive itself on standard output
set -eu
DEST=/var/backups/hanger
case "${SSH_ORIGINAL_COMMAND:-}" in
  list)
    cd "$DEST"
    for sum in *.tar.sha256; do [ -e "$sum" ] && cat "$sum"; done
    ;;
  "get "*)
    name="${SSH_ORIGINAL_COMMAND#get }"
    case "$name" in
      ""|.*|*[!A-Za-z0-9._-]*) echo "Not an archive name." >&2; exit 1 ;;
      *.tar) ;;
      *) echo "Not an archive name." >&2; exit 1 ;;
    esac
    [ -f "$DEST/$name" ] || { echo "No such archive." >&2; exit 1; }
    cat "$DEST/$name"
    ;;
  *) echo "Usage: list | get NAME" >&2; exit 1 ;;
esac
