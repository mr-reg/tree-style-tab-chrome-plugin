// shared/debug.js — dev-only interaction tracing (user request 2026-12-18).
//
// Purpose: when the user reports "I clicked X and Y happened", the panel's
// DevTools console shows the exact breadcrumb trail: every row click (which
// region of the row), every command sent over the bridge, every menu choice.
//
// Gating: this flag is the ONLY switch. `bash scripts/build.sh` (the shipping
// build, used by the store package and the docker matrix) rewrites the line
// below to `TT_DEBUG = false`, so release bytes do zero work per event.
// `bash scripts/build.sh --dev` keeps it true for the local demo browser.
export const TT_DEBUG = true;

const ring = [];
const RING_MAX = 300;

/** breadcrumb into the dev console + a retrievable ring (window.__ttTrace) */
export function dbg(...args) {
  if (!TT_DEBUG) return;
  const line = { t: new Date().toISOString().slice(11, 23), parts: [] };
  for (const a of args) {
    try { line.parts.push(typeof a === "string" ? a : JSON.stringify(a)); }
    catch { line.parts.push(String(a)); }
  }
  const text = line.parts.join(" ");
  line.msg = text.slice(0, 300);
  ring.push(line);
  if (ring.length > RING_MAX) ring.shift();
  console.info("[treetab:dbg]", line.t, text); // info, not debug: visible without Verbose level
}

if (TT_DEBUG && typeof globalThis !== "undefined") {
  globalThis.__ttTrace = ring; // e2e/CDP: JSON.stringify(window.__ttTrace)
}
