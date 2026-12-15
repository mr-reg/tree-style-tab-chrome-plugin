// Manifest contracts: hotkeys (FR-300), English-only localisation (FR-704).
// Regression for a real incident: a fifth suggested_key makes Helium refuse to
// load the extension at all; locale files break the S-2 scope.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "dist-src/manifest.json"), "utf8"));

test("FR-300: at most 4 suggested_key in total (otherwise Helium refuses to load the extension)", () => {
  const keyed = Object.entries(manifest.commands || {}).filter(([, c]) => c.suggested_key);
  assert.ok(keyed.length <= 4, "suggested_key: " + keyed.map(([k]) => k).join(","));
  const combos = keyed.map(([, c]) => c.suggested_key.default);
  assert.equal(new Set(combos).size, combos.length, "combinations must be unique: " + combos.join(","));
});

test("FR-300: every manifest command is covered — by suggested_key or the sw.js dispatcher", () => {
  const sw = readFileSync(join(ROOT, "src/bg/sw.js"), "utf8");
  for (const name of Object.keys(manifest.commands || {})) {
    if (name === "_execute_action") continue; // handled by the browser itself (panel)
    const wired = sw.includes(`"${name}"`) || sw.includes(`case "${name}"`);
    assert.ok(wired, "command not wired to runCommand: " + name);
  }
});

test("FR-300: the required minimum of TST-equivalent shortcuts is present", () => {
  const cmds = manifest.commands || {};
  for (const need of ["toggle-collapse", "new-tree-tab", "undo-close", "_execute_action"])
    assert.ok(cmds[need], "missing command " + need);
  assert.equal(cmds["_execute_action"].suggested_key.default, "Alt+Shift+S",
    "opening the panel is bound to the alternate key");
});

test("FR-704: English only — no _locales and no default_locale (S-2)", () => {
  assert.equal(manifest.default_locale, undefined, "default_locale is not allowed in v1");
  assert.equal(existsSync(join(ROOT, "src/_locales")), false, "we do not add _locales");
  assert.ok(!existsSync(join(ROOT, "_locales")), "no root-level _locales either");
});

test("FR-704: all UI strings live in strings/en.js and the panel hardcodes nothing beside it", () => {
  const en = readFileSync(join(ROOT, "src/strings/en.js"), "utf8");
  assert.match(en, /export (const|default) STR/, "single string table");
  const app = readFileSync(join(ROOT, "src/panel/app.js"), "utf8");
  assert.match(app, /from "\.\.\/strings\/en\.js"/, "the panel imports strings from the module");
  // the only sanctioned source of menu labels is STR.*
  const menuLabels = [...app.matchAll(/label: "([^"]{6,})"/g)].map((m) => m[1]);
  const allowed = ["New child of active", "Reopen closed tab", "Open group as tab", "Close tab",
    "New tab with no parent", "Close subtree"]; // historical inline exceptions
  for (const l of menuLabels)
    assert.ok(allowed.some((a) => l.startsWith(a)), "string bypassing STR: " + l);
});

test("regression: the sidePanel permission is declared (without it chrome.sidePanel is undefined and the panel is dead)", () => {
  assert.ok((manifest.permissions || []).includes("sidePanel"),
    "manifest.permissions must contain 'sidePanel'");
  assert.ok(manifest.side_panel && manifest.side_panel.default_path, "side_panel.default_path is required");
});
