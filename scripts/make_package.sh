#!/usr/bin/env bash
# A8: build the installation package.
# The honest story on .crx: Chrome/Helium 152 refuses .crx from third-party sources
# (drag&drop disabled, CRX2 dead, CRX3 — enterprise policy only).
# So the official v1 install path is the unpacked directory (Load unpacked)
# + a zip archive for transfer. This script builds the zip and computes SHA-256.
set -euo pipefail
cd "$(dirname "$0")/.."
DIST=dist
[ -d "$DIST" ] || { echo "no dist/ — run scripts/build.sh first"; exit 1; }
VER=$(python3 -c "import json;print(json.load(open('dist-src/manifest.json'))['version'])")
OUT="treetab-$VER.zip"
rm -f "$OUT"
(cd "$DIST" && zip -qr "../$OUT" .)
sha256sum "$OUT" | tee "$OUT.sha256"
echo "package: $OUT"
