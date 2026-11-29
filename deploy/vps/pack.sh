#!/usr/bin/env bash
# On the development PC (Git Bash), from anywhere: puts the code as it is now into hanger.tar.gz in
# the current folder. Files git ignores (.env, node_modules, data, builds) are left out.
set -euo pipefail
OUT="$(pwd)/hanger.tar.gz"
cd "$(dirname "$0")/../.."
git ls-files -z --cached --others --exclude-standard -- . ':!design' | while IFS= read -r -d '' file; do
  [ -f "$file" ] && printf '%s\n' "$file"
done | tar -czf "$OUT" -T -
echo "Packed $(tar -tzf "$OUT" | wc -l) files into $OUT"
