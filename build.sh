#!/bin/sh
# Packs menu.js, throw.js and the vendored three.js into one classic script,
# so index.html also works when opened directly from disk (file://).
# Run after every change to menu.js or throw.js. race.js (F-05) is not bundled: it is copied
# as is and loaded on the first run.
#
# Every build carries a version id (D-16): short commit hash plus commit time (UTC),
# or VERSION from the environment. It goes into the bundle and into version.json,
# which the running app polls to find out that a newer version is online.
#
#   ./build.sh          bundle and version.json in place (local testing)
#   ./build.sh _site    also assemble the deployable site in _site, with the version
#                       stamped into the service worker's cache name and the bundle URL
set -e
cd "$(dirname "$0")"
if [ -z "$VERSION" ]; then
  VERSION=$(TZ=UTC git log -1 --format='%h-%cd' --date='format-local:%Y%m%d-%H%M' 2>/dev/null || true)
  [ -n "$VERSION" ] || VERSION="local-$(date -u +%Y%m%d-%H%M%S)"
fi
case "$VERSION" in *[!A-Za-z0-9._-]*) echo "VERSION may only contain A-Z a-z 0-9 . _ -" >&2; exit 1;; esac
${ESBUILD:-npx --yes esbuild} menu.js --bundle --format=iife --minify --define:__VERSION__="\"$VERSION\"" --outfile=app.bundle.js
printf '{"version":"%s"}\n' "$VERSION" > version.json
echo "version $VERSION"

[ -n "$1" ] || exit 0
OUT=$1
rm -rf "$OUT"; mkdir -p "$OUT"
# Only what the browser loads, no build script or repo metadata.
cp -R index.html app.bundle.js race.js version.json manifest.webmanifest sw.js icons vendor v1-2d site "$OUT/"
touch "$OUT/.nojekyll"
# A new cache name per version makes the browser install the new service worker and drop
# the old cache; the query string makes even a cache that ignores the worker fetch the new bundle.
sed "s/^const VERSION = 'dev';/const VERSION = '$VERSION';/" sw.js > "$OUT/sw.js"
sed "s|src=\"app.bundle.js\"|src=\"app.bundle.js?v=$VERSION\"|" index.html > "$OUT/index.html"
grep -q "const VERSION = '$VERSION';" "$OUT/sw.js" && grep -q "app.bundle.js?v=$VERSION" "$OUT/index.html" \
  || { echo "version stamp failed" >&2; exit 1; }
