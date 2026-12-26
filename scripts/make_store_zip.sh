#!/usr/bin/env bash
# Chrome Web Store package.
#
# The store wants the extension files WITHOUT a wrapper folder (the folder is
# what Load-unpacked takes; unpacking this zip into a directory gives exactly
# that). `zip -D` disables the directory entry so the archive root IS dist/.
#
# dist/ is already store-clean: build.sh strips the developer-only
# `externally_connectable` block, everything is English-only, icons are present.
#
# Output: treetab-store-<version>.zip (+ .sha256) in the repo root.
set -euo pipefail
cd "$(dirname "$0")/.."
DIST=dist
[ -d "$DIST" ] || { echo "no dist/ - run scripts/build.sh first" >&2; exit 1; }
VER=$(python3 -c "import json;print(json.load(open('dist-src/manifest.json'))['version'])")
OUT="$(pwd)/treetab-store-$VER.zip"
rm -f "$OUT" "$OUT.sha256"
(cd "$DIST" && zip -qrD "$OUT" .)
# guard: the package root must be manifest.json, no nesting, no strays
python3 - "$OUT" <<'PY'
import sys, zipfile
names = zipfile.ZipFile(sys.argv[1]).namelist()
assert "manifest.json" in names, "manifest.json must sit at the zip root: " + str(names[:8])
assert not any(n.startswith("dist/") or n.startswith("treetab-") for n in names), "no wrapper folder allowed"
assert not any(n.endswith(".map") for n in names), "no source maps in the store package"
# a --dev dist must never reach the store: debug tracing is compiled out by the
# release build (build.sh without --dev); guard against packing it by mistake
dbg = zipfile.ZipFile(sys.argv[1]).read("shared/debug.js").decode("utf-8", "replace")
assert "export const TT_DEBUG = false;" in dbg, \
    "shared/debug.js still has TT_DEBUG=true — rebuild with plain `bash scripts/build.sh` (no --dev) before packaging"
print("store zip entries:", len(names))
PY
sha256sum "$OUT" | tee "$OUT.sha256"
echo "store package: $(basename "$OUT")"
