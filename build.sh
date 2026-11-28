#!/bin/sh
# Packs menu.js, throw.js and the vendored three.js into one classic script,
# so index.html also works when opened directly from disk (file://).
# Run after every change to menu.js or throw.js.
set -e
cd "$(dirname "$0")"
${ESBUILD:-npx --yes esbuild} menu.js --bundle --format=iife --minify --outfile=app.bundle.js
