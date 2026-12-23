#!/usr/bin/env node
// scripts/coverage.mjs — src/* coverage across all layers in a single run:
//   node --test test/unit/ test/panel/ with NODE_V8_COVERAGE + TT_COV_MANIFEST.
// Coverage sources:
//   A) file://.../src/*.js — ES modules imported directly by the tests (units);
//   B) bundles (panel/options/sw/group-tab) injected into jsdom/vm: the url comes
//      from //# sourceURL / the vm filename; the segment map (test/tool/bundle.js,
//      written by recordBundleManifest) translates bundle offsets into src/* lines.
// V8 subtleties without which the numbers lie:
//  - ranges are nested: deepest-wins (paint long ranges first, short ones
//    repaint over them), else the script-level [0..len] count=1 gives a false 100%;
//  - ranges MUST NOT be mixed across profile entries (processes): a zero block of one
//    process would wipe another's coverage; the mask is computed per entry and only then OR'ed;
//  - the script-level fallback (functionName "" + isBlockCoverage=false) means "loaded", not "executed".
// Output: a table over src/**.js, .coverage/merged.json, threshold --min <pct>.
//
// Run: node scripts/coverage.mjs [--min 70] [node --test arguments...]
import { readdirSync, readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { bundle, PANEL, OPTIONS, SW, GROUP_TAB, makeOffsetMapper, ROOT } from "../test/tool/bundle.js";

const COV = join(ROOT, ".coverage");
const V8DIR = join(COV, "v8");
const MANIFEST = join(COV, "bundles.jsonl");
const argv = process.argv.slice(2);
let minLine = 0;
// A gate is only honest on the version CI runs. `node --test <dir>` silently
// "passed" nothing on Node <23 while 26 happily ran the suite (v0.3.1/v0.3.2
// releases: GitHub gate red, local green). Refuse loud mismatches.
const WANT = 22; // keep in sync with .nvmrc and .github/workflows/*.yml
const MAJOR = Number(process.versions.node.split(".")[0]);
if (MAJOR < WANT) {
  console.error(`coverage.mjs: Node >= ${WANT} required (CI runs ${WANT}.x), running ${process.versions.node}.`);
  process.exit(2);
}
if (MAJOR !== WANT && process.env.TT_ALLOW_NODE !== "1") {
  console.error(`coverage.mjs: WARNING — CI gates on Node ${WANT}.x, this is ${process.versions.node}. ` +
    `Newer runners can swallow real failures (v0.3.1/0.3.2: local green, CI red). ` +
    `A green run here promises nothing for the release gate; set TT_ALLOW_NODE=1 to silence.`);
}

const mi = argv.indexOf("--min");
if (mi >= 0) { minLine = Number(argv[mi + 1]); argv.splice(mi, 2); }

rmSync(COV, { recursive: true, force: true });
mkdirSync(V8DIR, { recursive: true });
writeFileSync(MANIFEST, "");

// Explicit FILE list, not directory args: `node --test <dir>` exists only in
// Node >= 23 (CI runs 22: "Cannot find module .../test/unit"). The list is also
// deterministic across shells — no glob quoting traps.
const testFiles = ["test/unit", "test/panel"]
  .flatMap((d) => readdirSync(join(ROOT, d)).filter((f) => f.endsWith(".test.js")).sort().map((f) => d + "/" + f));
const run = spawnSync(process.execPath,
  ["--test", "--test-reporter=dot", ...testFiles, ...argv],
  { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_V8_COVERAGE: V8DIR, TT_COV_MANIFEST: MANIFEST },
    maxBuffer: 64 * 1024 * 1024 });
const out = (run.stdout || "").toString() + (run.stderr || "").toString();
// Node 26's dot-reporter prints no summary to the pipe — the exit code is the source of truth
const testsFailed = run.status !== 0;
if (testsFailed) console.log(out.slice(-2500));

// ---------- V8: profile entry -> mask, then OR across entries ----------
function loadGroups() {
  const groups = []; // {url, ranges} — one entry per (profile, script)
  for (const f of readdirSync(V8DIR).filter((x) => x.endsWith(".json"))) {
    let d; try { d = JSON.parse(readFileSync(join(V8DIR, f), "utf8")); } catch { continue; }
    for (const r of d.result || []) {
      if (!r.url) continue;
      const ranges = [];
      for (const fn of r.functions || []) {
        if (fn.functionName === "" && fn.isBlockCoverage === false) continue; // "loaded"
        const block = fn.isBlockCoverage !== false;
        for (const rg of fn.ranges || [])
          ranges.push({ start: rg.startOffset, end: rg.endOffset, count: block ? rg.count : 0 });
      }
      if (ranges.length) groups.push({ url: r.url, ranges });
    }
  }
  return groups;
}
function coveredMask(len, ranges) {
  const covered = new Uint8Array(len);
  const sorted = [...ranges].sort((a, b) =>
    (b.end - b.start) - (a.end - a.start) || (a.start - b.start));
  for (const rg of sorted) {
    const s = Math.max(0, rg.start), e = Math.min(len, rg.end);
    if (e <= s) continue;
    covered.fill(rg.count > 0 ? 1 : 0, s, e);
  }
  return covered;
}
/** OR of masks from all entries with the given url; shift — prelude shift (vm IIFE wrapper). */
function unionMask(groups, url, len, shift = 0) {
  let mask = null;
  for (const g of groups) {
    if (g.url !== url) continue;
    let m;
    if (!shift) m = coveredMask(len, g.ranges);
    else {
      m = new Uint8Array(len);
      const raw = coveredMask(len + shift, g.ranges); // ranges in shifted coordinates
      m.set(raw.subarray(shift, shift + len));
    }
    if (!mask) mask = new Uint8Array(len);
    for (let i = 0; i < len; i++) mask[i] |= m[i];
  }
  return mask;
}

const groups = loadGroups();
const total = new Map(); // rel(src/...) -> Map(line -> bool)
function ensure(rel) { if (!total.has(rel)) total.set(rel, new Map()); return total.get(rel); }
function isMeaningful(raw) { return !!raw.trim() && !/^\s*(\/\/|\*|\/\*|import\s|export\s*\{)/.test(raw); }
function markFromMask(rel, text, mask) {
  const t = ensure(rel);
  let off = 0, ln = 0;
  for (const rawLine of text.split("\n")) {
    ln++;
    const start = off, end = off + rawLine.length;
    off = end + 1;
    if (!isMeaningful(rawLine)) continue;
    let hit = false;
    for (let i = start; i < end; i++) { const c = text[i]; if (c === " " || c === "\t") continue; hit = !!mask[i]; break; }
    t.set(ln, (t.get(ln) === true) || hit);
  }
}

// A) ES modules directly (file://.../src/*.js)
for (const url of new Set(groups.map((g) => g.url))) {
  if (!url.startsWith("file://")) continue;
  const path = decodeURIComponent(url.replace("file://", ""));
  if (!path.startsWith(join(ROOT, "src")) || !path.endsWith(".js") || !existsSync(path)) continue;
  const rel = path.slice(ROOT.length + 1);
  const text = readFileSync(path, "utf8");
  const mask = unionMask(groups, url, text.length);
  if (mask) markFromMask(rel, text, mask);
}

// B) bundles per manifest: bundle mask -> src lines via the segment map
const srcTextCache = new Map();
function srcTextOf(rel) {
  if (!srcTextCache.has(rel)) srcTextCache.set(rel, readFileSync(join(ROOT, "src", rel), "utf8").split("\n"));
  return srcTextCache.get(rel);
}
const modsFor = { panel: PANEL, options: OPTIONS, sw: SW, "group-tab": GROUP_TAB };
const byUrl = new Map();
for (const line of readFileSync(MANIFEST, "utf8").split("\n").filter(Boolean)) {
  const b = JSON.parse(line);
  if (!byUrl.has(b.url)) byUrl.set(b.url, b);
}
for (const [url, b] of byUrl) {
  const mods = modsFor[b.kind];
  if (!mods || !groups.some((g) => g.url === url)) continue;
  const { code } = bundle(mods);
  const mapOffset = makeOffsetMapper(b.segments, code);
  const adjust = b.offsetAdjust || 0;
  const mask = unionMask(groups, url, code.length, adjust);
  if (!mask) continue;
  // covered intervals: one point per bundle line -> src line
  let run = -1;
  for (let i = 0; i <= mask.length; i++) {
    if (mask[i]) { if (run < 0) run = i; continue; }
    if (run < 0) continue;
    let off = run;
    while (off >= 0 && off < i) {
      const mm = mapOffset(off);
      if (mm) {
        // meaningful-filter at marking time: otherwise mapOffset onto map "holes"
        // (empty/comment lines, tails) inflates the covered counter
        const srcText = srcTextOf(mm.rel);
        const raw = srcText[(mm.line ?? 1) - 1] ?? "";
        if (isMeaningful(raw)) { const t = ensure("src/" + mm.rel); if (!t.get(mm.line)) t.set(mm.line, true); }
      }
      const nl = code.indexOf("\n", off);
      if (nl < 0 || nl + 1 > i) break;
      off = nl + 1;
    }
    run = -1;
  }
}

// ---------- report ----------
const srcFiles = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p); else if (e.name.endsWith(".js") && !e.name.includes("bundle-snap")) srcFiles.push(p);
  }
})(join(ROOT, "src"));
// vendor (qrcode-generator, MIT) — not our code, dropped from the report (as in any coverage gate)
const vendored = (rel) => rel.startsWith("src/vendor/");
for (let i = srcFiles.length - 1; i >= 0; i--) if (vendored(srcFiles[i].slice(ROOT.length + 1))) srcFiles.splice(i, 1);
const rows = [];
let allL = 0, allC = 0;
for (const p of srcFiles) {
  const rel = p.slice(ROOT.length + 1);
  const text = readFileSync(p, "utf8");
  const meaningful = text.split("\n").filter(isMeaningful).length;
  const t = total.get(rel) || new Map();
  let c = 0; for (const v of t.values()) if (v) c++;
  const covered = Math.min(c, meaningful);
  rows.push({ rel, total: meaningful, covered, pct: meaningful ? 100 * covered / meaningful : 100 });
  allL += meaningful; allC += covered;
}
rows.sort((a, b) => a.pct - b.pct);
const w = Math.max(...rows.map((r) => r.rel.length));
for (const r of rows)
  console.log((r.rel + " ").padEnd(w + 1, "."), String(r.covered).padStart(4) + "/" + String(r.total).padEnd(4),
    (r.pct.toFixed(1) + "%").padStart(6));
const pct = allL ? 100 * allC / allL : 0;
console.log("-".repeat(w + 15));
console.log("ALL src/".padEnd(w + 1, ".") + String(allC).padStart(4) + "/" + String(allL).padEnd(4) + (pct.toFixed(1) + "%").padStart(6));
writeFileSync(join(COV, "merged.json"), JSON.stringify({ pct, rows }, null, 1));
console.log("detail: " + join(COV, "merged.json"));
if (testsFailed) { console.log("TESTS FAILED"); process.exit(1); }
if (minLine && pct < minLine) { console.log(`BELOW THRESHOLD ${minLine}%`); process.exit(2); }
