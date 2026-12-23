// test/tool/bundle.js — concatenation of src/ ES modules into one classic script for
// jsdom/node sandboxes (no import there) + an EXACT map "offset in the bundle -> position
// in the src/module". scripts/coverage.mjs uses the map to attribute V8 coverage of the
// injected bundles to src/* files line by line.
//
// Accuracy invariants:
//  - strip() blanks import/export lines into EMPTY lines: the line count never changes;
//  - markers `// <<MOD rel>>` are comment lines, dedupe never removes them;
//  - segment lineMap: output line i (0-based from the first body line of the module)
//    maps to src line lineMap[i]+1 (1-based); null — line removed by dedupe;
//  - harness injections go AFTER the end of the last segment and are not in the map.
import { readFileSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SRC = resolve(HERE, "../../src");
export const ROOT = resolve(HERE, "../..");

export const BACKEND = ["shared/protocol.js", "shared/config.js", "shared/debug.js", "core/ids.js", "core/store.js",
  "core/policies.js", "core/order.js", "core/recovery.js", "core/auto.js", "strings/en.js",
  "bg/liveTabs.js", "bg/treeService.js"];
export const PANEL = ["shared/protocol.js", "shared/bridge.js", "shared/debug.js", "strings/en.js", "panel/app.js"];
export const GROUP_TAB = ["shared/protocol.js", "shared/bridge.js", "panel/group-tab.js"];
export const OPTIONS = ["shared/config.js", "options/options.js"];
export const SW = [...BACKEND, "bg/sw.js"];

/** import/export -> blank lines: classic script, THE LINE COUNT NEVER CHANGES. */
export function strip(code) {
  return code
    .replace(/^import\s+\{[^}]*\}\s+from\s+"[^"]*"\s*;?\s*$/gm, "")
    .replace(/^export\s+(const|function|class|let)\s+/gm, "$1 ")
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, "");
}

export const MARK = "// <<MOD ";

/**
 * @returns {{code: string, segments: Array<{rel:string,start:number,lineMap:(number|null)[]}>}}
 */
export function bundle(mods, { base = SRC, post = (s, rel) => s } = {}) {
  // 1) line-aligned concatenation: EVERY module gets marker+body,
  //    recorded (markerLine — the marker's line in concat, 0-based)
  const lines = ["// TT-BUNDLE"];
  const modsMeta = [];
  for (const rel of mods) {
    const srcText = post(strip(readFileSync(join(base, rel), "utf8")), rel);
    const markerLine = lines.length;
    lines.push(MARK + rel + ">>");
    const bodyStart = lines.length; // first body line
    lines.push(...srcText.split("\n"));
    modsMeta.push({ rel, markerLine, bodyStart, bodyEnd: lines.length }); // end exclusive
  }
  const concatLines = lines;
  // 2) dedupe with tracing: outIndex -> concatIndex
  const { outLines, concatOf } = dedupeKeepMarkers(concatLines);
  // 3) segments by markers in the OUTPUT
  const outJoined = outLines.join("\n") + "\n;\n//# BUNDLE-END\n";
  const nl = lineIndex(outJoined);
  const outMark = [];
  outLines.forEach((ln, i) => { if (ln.startsWith(MARK)) outMark.push({ i, rel: ln.slice(MARK.length, -2) }); });
  const segments = [];
  for (let m = 0; m < outMark.length; m++) {
    const bodyFirst = outMark[m].i + 1; // first output line of the body
    const bodyLast = (m + 1 < outMark.length ? outMark[m + 1].i : outLines.length); // exclusive
    const lineMap = [];
    for (let o = bodyFirst; o < bodyLast; o++) {
      const cl = concatOf[o];
      const meta = modsMeta[m];
      lineMap.push(cl == null || cl < meta.bodyStart ? null : cl - meta.bodyStart); // 0-based in the src body
    }
    segments.push({ rel: outMark[m].rel, start: nl[bodyFirst] ?? 0, lineMap });
  }
  return { code: outJoined, segments };
}

/** dedupe repeated top-level const/let/var; markers stay intact. */
export function dedupeKeepMarkers(concatLines) {
  const declared = new Set();
  const outLines = [], concatOf = [];
  let skipBrace = 0, skipSemi = false;
  concatLines.forEach((line, cl) => {
    if (line.startsWith(MARK)) { outLines.push(line); concatOf.push(cl); return; }
    if (skipBrace > 0) { skipBrace += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length; return; }
    if (skipSemi) { if (/;\s*$/.test(line)) skipSemi = false; return; }
    const m = line.match(/^(?:const|let|var)\s+(\w+)\b/);
    if (m) {
      if (declared.has(m[1])) {
        const open = (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (open > 0) skipBrace = open;
        else if (!/;\s*$/.test(line)) skipSemi = true;
        return;
      }
      declared.add(m[1]);
    }
    outLines.push(line);
    concatOf.push(cl);
  });
  return { outLines, concatOf };
}

/** Line-start indexes: nl[L] — offset of line L (0-based). */
export function lineIndex(text) {
  const nl = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) nl.push(i + 1);
  return nl;
}

/**
 * Offset->src map for a specific bundle: {rel, line(1-based), col}.
 * Outside segments (trailing injections) — null.
 */
export function makeOffsetMapper(segments, code) {
  const nl = lineIndex(code);
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  // index of the first line whose offset >= seg.start, for each segment
  const firstLine = sorted.map((s) => {
    let lo = 0, hi = nl.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nl[mid] <= s.start) lo = mid; else hi = mid - 1; }
    return lo; // 0-based index of the bundle line containing start
  });
  return function mapOffset(offset) {
    let si = -1;
    for (let i = 0; i < sorted.length; i++) { if (sorted[i].start <= offset) si = i; else break; }
    if (si < 0) return null;
    // bundle line
    let lo = 0, hi = nl.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nl[mid] <= offset) lo = mid; else hi = mid - 1; }
    const lineIdx = lo;
    if (lineIdx < firstLine[si]) return null;
    const seg = sorted[si];
    const segLine = lineIdx - firstLine[si]; // 0-based in the segment body
    let rel2 = seg.lineMap[segLine];
    if (rel2 == null) {
      for (let k = segLine; k >= 0 && rel2 == null; k--) rel2 = seg.lineMap[k];
      if (rel2 == null) return { rel: seg.rel, line: 1, col: 0 };
    }
    return { rel: seg.rel, line: rel2 + 1, col: offset - nl[lineIdx] };
  };
}

/**
 * If TT_COV_MANIFEST is set — append a bundle-map record for coverage.mjs.
 * extra — arbitrary fields (kind etc.).
 */
export function recordBundleManifest(url, segments, extra = {}) {
  const p = process.env.TT_COV_MANIFEST;
  if (!p) return;
  appendFileSync(p, JSON.stringify({ url, segments, ...extra }) + "\n");
}

export const srcPath = (rel) => join(SRC, rel);
export const readSrc = (rel) => readFileSync(join(SRC, rel), "utf8");
