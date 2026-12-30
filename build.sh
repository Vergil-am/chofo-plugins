#!/usr/bin/env bash
# Bundles src/ into dist/, a plugin repository the app can add.
#
#   ./build.sh            # writes dist/
#   ./build.sh serve      # writes dist/ and serves it on http://localhost:$PORT
#
# In the app: Settings → Plugins → add http://localhost:8787/manifest.json
# (Android device: run `adb reverse tcp:8787 tcp:8787` first, same URL).
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8787}"
OUT=dist
VERSION="0.1.$(date +%s)"   # changes every build so a repository refresh picks it up

rm -rf "$OUT"; mkdir -p "$OUT"
# Each plugin becomes one file: the shared helpers, the library it uses, then the plugin itself.
for plugin in src/plugins/*.js; do
  name="$(basename "$plugin" .js)"
  case "$name" in
    anime4up) lib=src/lib/anime4up-scraper.js ;;
    ahwak|filmcity|kirmalk|laroza|mycima) lib="src/lib/hosts.js src/lib/arabic.js" ;;
    *) lib=src/lib/hosts.js ;;
  esac
  { echo "// Built by build.sh: edit src/, not this file."
    cat src/lib/common.js; echo; for l in $lib; do cat "$l"; echo; done; cat "$plugin"; } > "$OUT/$name.js"
  grep -q "\"filename\": \"$name.js\"" src/manifest.json || { echo "$name isn't listed in src/manifest.json" >&2; exit 1; }
done
sed "s/__VERSION__/$VERSION/g" src/manifest.json > "$OUT/manifest.json"
echo "Built $OUT/ (version $VERSION)"

if [[ "${1:-}" == "serve" ]]; then
  echo "Serving on http://localhost:$PORT/manifest.json  (Ctrl-C to stop)"
  exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$OUT"
fi
