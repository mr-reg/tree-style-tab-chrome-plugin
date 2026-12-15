// UX-review 2026-12: string resource hygiene — no FR-*/technical wording in
// user-facing text; the recovery text explains the situation in plain language.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { STR } from "../../src/strings/en.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("FR labels: no FR-* markers in UI strings", () => {
  const src = readFileSync(join(root, "src/strings/en.js"), "utf8");
  const values = Object.values(STR)
    .filter((v) => typeof v === "string")
    .concat(Object.values(STR).filter((v) => typeof v === "function")
      .flatMap((f) => [0, 1, 2, 3].map((n) => { try { return f(n, n); } catch { return ""; } })));
  for (const v of values) assert.doesNotMatch(String(v), /\bFR-\d/, `FR label inside a UI string: ${v}`);
  // and none in the HTML either
  for (const f of ["src/panel/panel.html", "src/options/options.html"]) {
    const html = readFileSync(join(root, f), "utf8");
    const body = html.replace(/<!--[\s\S]*?-->/g, "");
    assert.doesNotMatch(body, /\bFR-\d{3}/, `${f}: FR label in markup`);
  }
  void src;
});

test("recoveryPartial: plain language, no \"window level/matched\" jargon", () => {
  const t = STR.recoveryPartial(7, 2);
  assert.match(t, /restored 7 tabs/i);
  assert.match(t, /parent tab was closed/i, "must explain the CAUSE, not a system term");
  assert.doesNotMatch(t, /window level|matched|quarantin/i);
  assert.doesNotMatch(STR.recoveryPartial(5, 0), /2 could not/, "lost=0 must not lie about losses");
  assert.match(STR.recoveryPartial(5, 0), /restored 5 tabs/);
});

test("no filter matches — a clear hint exists (UX-review)", () => {
  assert.ok(STR.noMatches && /match/i.test(STR.noMatches));
});

test("layout entry: label shorter than the command, hint walks you through it", () => {
  assert.match(STR.heliumLayout, /panel position/i);
  assert.doesNotMatch(STR.heliumLayout, /….*…/, "one ellipsis is enough");
  assert.match(STR.heliumLayoutHint, /settings/i);
  assert.match(STR.heliumLayoutHint, /Appearance/i);
  assert.match(STR.heliumLayoutHint, /left/i, "the hint mentions the left side (user request)");
});
test("audit: strings/en.js has no dead keys (a string with no owner is a fake UI promise)", () => {
  const en = readFileSync(join(root, "src/strings/en.js"), "utf8");
  const keys = [...en.matchAll(/^  ([A-Za-z]+)[:(]/gm)].map((m) => m[1]);
  assert.ok(keys.length > 20, "keys found");
  // collect every STR.<key> reference across src and dist-src
  const files = [];
  (function walk(dir) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const pth = join(dir, f.name);
      if (f.isDirectory()) walk(pth);
      else if (/\.(js|html)$/.test(f.name) && !pth.endsWith("strings/en.js")) files.push(pth);
    }
  })(join(root, "src"));
  const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const dead = keys.filter((k) => !new RegExp("STR\\." + k + "\\b").test(all));
  assert.deepEqual(dead, [], "dead strings: " + dead.join(", "));
});

test("UX-review fixes: settings wording and description are understandable", () => {
  const manifest = JSON.parse(readFileSync(join(root, "dist-src/manifest.json"), "utf8"));
  assert.match(manifest.description, /which tab was opened from which/i,
    "the description must sell the benefit, not mention TST");
  assert.doesNotMatch(manifest.description, /Tree Style Tab/i);
  const html = readFileSync(join(root, "src/options/options.html"), "utf8");
  assert.match(html, /Inside the group, at the end/, "new tabs: positions spelled out in plain words");
  assert.match(html, /newest 7 kept/, "backups: the unit (7) is named honestly");
  assert.match(html, /autoCollapse\.excludeUnread/, "the implemented excludeUnread option is exposed in the UI");
});

test("UX-review: Enter in the filter opens the first MATCH, not the first visible row", () => {
  const app = readFileSync(join(root, "src/panel/app.js"), "utf8");
  const seg = app.slice(app.indexOf('if (e.key === "Enter")'));
  assert.ok(seg.length, "Enter handler found");
  assert.match(seg.slice(0, 900), /hidden-filter.*state\.filter|q[\s\S]{0,400}includes\(q\)/,
    "Enter must match a filter hit, not the first visible row (otherwise it activates an ancestor/panel)");
});

test("UX-review: the QR toggle no longer reads window.settings (the #settings button)", () => {
  const app = readFileSync(join(root, "src/panel/app.js"), "utf8");
  // named global access: <button id="settings"> is exposed as window.settings — a trap
  assert.doesNotMatch(app, /if \(settings\.qrEnabled/,
    "must be state.settings.qrEnabled (bare this/state refers to the named-global button)");
});
