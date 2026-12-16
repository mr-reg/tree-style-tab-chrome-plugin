#!/usr/bin/env bash
# A8: build the installation package.
# The honest story on .crx: Chrome/Helium 152 refuses .crx from third-party sources
# (drag&drop disabled, CRX2 dead, CRX3 — enterprise policy only).
# So the official v1 install path is the unpacked directory (Load unpacked)
# + a zip archive for transfer. FR-705: the zip unpacks to a SINGLE folder
# treetab-<version>/ (not a file dump into the current directory), so the user
# points "Load unpacked" at exactly one folder. This script builds the zip and
# computes SHA-256.
set -euo pipefail
cd "$(dirname "$0")/.."
DIST=dist
[ -d "$DIST" ] || { echo "no dist/ — run scripts/build.sh first"; exit 1; }
VER=$(python3 -c "import json;print(json.load(open('dist-src/manifest.json'))['version'])")
NAME="treetab-$VER"
OUT="$(pwd)/$NAME.zip"
rm -f "$OUT" "$OUT.sha256"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$NAME"
cp -r "$DIST/." "$stage/$NAME/"
cat > "$stage/$NAME/INSTALL.txt" <<'TXT'
TreeTab — installation

1. Unpack this archive: you get a single folder treetab-<version>/.
2. Open chrome://extensions in the browser.
3. Turn on "Developer mode" (top right).
4. Click "Load unpacked" and select the treetab-<version> folder
   (the one that contains manifest.json).
5. The TreeTab toolbar button (or Alt+Shift+S) opens the panel.

Notes:
- The extension id is derived from the folder's absolute path: after loading,
  do not move the folder. Update via the reload (↻) button on the extension
  card, not by swapping the folder in place.
- Chrome refuses third-party .crx files; "Load unpacked" is the official path.
TXT
(cd "$stage" && zip -qr "$OUT" "$NAME")
sha256sum "$OUT" | tee "$OUT.sha256"
echo "package: $(basename "$OUT")"
