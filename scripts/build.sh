#!/usr/bin/env bash
# build.sh — build dist/ without a bundler: MV3 tolerates ES modules in both the SW and the panel.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist"
rm -rf "$out"
mkdir -p "$out"
cp -r "$root/src/." "$out/"
cp "$root/dist-src/manifest.json" "$out/manifest.json"
# FR-705: the changelog ships with the extension so the About section can show it
[ -f "$root/CHANGELOG.md" ] && cp "$root/CHANGELOG.md" "$out/CHANGELOG.md"
# sanity: the whole SW ESM graph must import under a mock environment (catches syntax bugs)
OUT="$out" node --input-type=module - <<'EOF'
const noop = () => {};
const a = () => ({ addListener: noop });
globalThis.chrome = {
  runtime: { onConnect: a(), onMessage: a(), onMessageExternal: a(), getURL: (p) => p, connect: noop },
  tabs: { query: async () => [], create: async () => ({}), remove: async () => ({}), update: async () => ({}), move: async () => ({}),
    onCreated: a(), onRemoved: a(), onUpdated: a(), onMoved: a(), onActivated: a(), onAttached: a(), onHighlighted: a(), onSelectionChanged: a() },
  windows: { getAll: async () => [], create: async () => ({}), getCurrent: async () => ({ id: 1 }), WINDOW_ID_CURRENT: -1,
    onCreated: a(), onRemoved: a() },
  tabGroups: { query: async () => [], get: async () => ({}), onUpdated: a(), onRemoved: a() },
  storage: { local: { get: async () => ({}), set: async () => ({}), remove: async () => ({}) },
             sync: { get: async () => ({}), set: async () => ({}) } },
  bookmarks: { getTree: async () => [{ id: "0" }], create: async () => ({}) },
  commands: { onCommand: a() },
  contextMenus: { removeAll: (f) => f && f(), create: noop, onClicked: a() },
  sidePanel: { setPanelBehavior: async () => ({}) },
};
await import(new URL("bg/sw.js", `file://${process.env.OUT}/`).href);
await import(new URL("panel/app.js", `file://${process.env.OUT}/`).href).catch((e) => {
  if (String(e).includes("document") || String(e).includes("window")) return; // the panel expects a DOM
  throw e;
});
console.log("[build] ESM graph OK");
EOF
# Developer hooks are stripped by DEFAULT (this is what ships and what the store
# reviews): the external trigger in sw.js + externally_connectable exist only for
# scripts/sidebar_probe.py. Pass --dev to keep them (build a local debug dist).
if [[ "${1:-}" != "--dev" ]]; then
  # click/command tracing is dev-console-only: hard-compile TT_DEBUG=false so
  # release bytes do zero work per event and log nothing (user rule 2026-12-18)
  python3 - "$out/shared/debug.js" <<'EOF'
import sys
p = sys.argv[1]
s = open(p).read()
s2 = s.replace("export const TT_DEBUG = true;", "export const TT_DEBUG = false;")
assert "export const TT_DEBUG = false;" in s2, "TT_DEBUG flag vanished from debug.js — update build.sh"
open(p, "w").write(s2)
EOF
  python3 - "$out/bg/sw.js" <<'EOF'
import re, sys
p = sys.argv[1]
s = open(p).read()
s = re.sub(r"// ---------- external trigger.*?\n(?=getService\(\))", "", s, flags=re.S)
open(p, "w").write(s)
EOF
  python3 - "$out/manifest.json" <<'EOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m.pop("externally_connectable", None)
json.dump(m, open(p, "w"), indent=2)
EOF
fi
echo "dist: $out ($(find "$out" -type f | wc -l) files)"
