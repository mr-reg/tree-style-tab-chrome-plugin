// Options: settings load/save (FR-700/702), session (FR-502), settings file
// (FR-303), debug logs (FR-211), shortcuts (FR-304). options.js runs inside jsdom,
// chrome.storage/runtime are fakes; the config.js import is resolved by concatenation.
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DEFAULTS, mergeSettings } from "../../src/shared/config.js";
import { bundle as mkBundle, OPTIONS as OPTIONS_MODS, recordBundleManifest } from "../tool/bundle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "../../src");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 1500, label = "cond") {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout: " + label); await tick(10); }
}

async function makeOptions({ messages = {}, storage = {} } = {}) {
  const html = readFileSync(join(SRC, "options/options.html"), "utf8");
  const dom = new JSDOM(html, { url: "https://treetab.invalid/options/options.html",
    runScripts: "dangerously", pretendToBeVisual: true });
  const win = dom.window;
  // jsdom has no window.structuredClone (Chrome has had it since 2017)
  if (!win.structuredClone) win.structuredClone = (x) => JSON.parse(JSON.stringify(x));
  const sent = [], anchors = [];
  win.chrome = {
    storage: { sync: { _d: structuredClone(storage),
      async get(k) { const o = {}; for (const key of [].concat(k == null ? Object.keys(this._d) : k))
        if (key in this._d) o[key] = structuredClone(this._d[key]); return o; },
      async set(o) { Object.assign(this._d, structuredClone(o)); } } },
    runtime: { async sendMessage(msg) { sent.push(msg); return messages[msg.m] ?? { ok: true, data: null }; } },
    commands: { getAll: async () => ([{ name: "toggle-collapse", description: "Collapse/expand subtree", shortcut: "Alt+Shift+T" },
      { name: "close-tree", description: "Close tree", shortcut: "" }]) },
    tabs: { create: async () => {} },
  };
  win.URL.createObjectURL = () => "blob:fake";
  const origCreate = win.document.createElement.bind(win.document);
  win.document.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "a") { anchors.push(el); el.click = () => { el.clicked = true; }; }
    return el;
  };
  return { dom, win, sent, anchors, ...wrap(win), tick, until };
}
function wrap(win) {
  const doc = win.document;
  return {
    doc, $: (q) => doc.querySelector(q), $$: (q) => [...doc.querySelectorAll(q)],
    fire: (el, type) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true })),
    setAndChange: (el, v) => {
      if (el.type === "checkbox") el.checked = v; else el.value = v;
      el.dispatchEvent(new win.Event("change", { bubbles: true }));
    },
    status: () => doc.querySelector("#status").textContent,
    fileInto: (inputSel, text, name = "f.json") => {
      const f = new win.File([text], name, { type: "application/json" });
      Object.defineProperty(doc.querySelector(inputSel), "files", { value: [f], configurable: true });
      doc.querySelector(inputSel).dispatchEvent(new win.Event("change", { bubbles: true }));
    },
  };
}
// src/options/options.html already has <script src="options.js"> — jsdom will not load it
// (no resource loader), so the concatenation is injected manually once chrome exists.
async function boot(dom) {
  const win = dom.window;
  const OPT_URL = "treetab-opt://options-bundle.js";
  const { code: bundleCode, segments } = mkBundle(OPTIONS_MODS, { base: SRC });
  recordBundleManifest(OPT_URL, segments, { kind: "options" });
  const code = bundleCode + "\n//# sourceURL=" + OPT_URL;
  const err = [];
  win.addEventListener("error", (e) => err.push(e.message));
  const s = win.document.createElement("script");
  s.textContent = code;
  win.document.body.appendChild(s);
  if (err.length) throw new Error("options script error: " + err.join("; "));
  await tick(100); // load() is async
}

test("FR-700/702: settings from storage.sync are applied to the fields", async () => {
  const h = await makeOptions({ storage: { "settings.v1": { theme: "dark", maxDepth: 3, autoCollapse: { enabled: true } } } });
  try {
    await boot(h.dom);
    assert.equal(h.$('select[data-key="theme"]').value, "dark");
    assert.equal(h.$('input[data-key="maxDepth"]').value, "3");
    assert.equal(h.$('input[data-key="autoCollapse.enabled"]').checked, true);
  } finally { h.dom.window.close(); }
});

test("FR-700: a field change writes to storage.sync merged with defaults; status Saved", async () => {
  const h = await makeOptions();
  try {
    await boot(h.dom);
    h.setAndChange(h.$('select[data-key="theme"]'), "contrast");
    await until(() => h.win.chrome.storage.sync._d["settings.v1"]?.theme === "contrast", 1500, "theme saved");
    const s = h.win.chrome.storage.sync._d["settings.v1"];
    assert.equal(s.maxDepth, DEFAULTS.maxDepth, "the other keys stay defaults (mergeSettings)");
    await until(() => /Saved/.test(h.status()), 1500, "status flash");
  } finally { h.dom.window.close(); }
});

test("FR-700: a number field becomes a number, nested key autoCollapse.timeoutMin", async () => {
  const h = await makeOptions();
  try {
    await boot(h.dom);
    h.setAndChange(h.$('input[data-key="maxDepth"]'), "7");
    await until(() => h.win.chrome.storage.sync._d["settings.v1"]?.maxDepth === 7, 1500, "numeric");
    h.setAndChange(h.$('input[data-key="autoCollapse.timeoutMin"]'), "45");
    await until(() => h.win.chrome.storage.sync._d["settings.v1"]?.autoCollapse?.timeoutMin === 45, 1500, "nested numeric");
  } finally { h.dom.window.close(); }
});

test("FR-502: session export downloads JSON; import honours the merge checkbox", async () => {
  const h = await makeOptions({ messages: { ExportSession: { ok: true, data: '{"windows":[]}' } } });
  try {
    await boot(h.dom);
    h.fire(h.$("#export"), "click");
    await until(() => h.anchors.some((a) => a.clicked && a.download.startsWith("treetab-session-")), 1500, "session anchor");
    assert.ok(h.sent.some((m) => m.m === "ExportSession"));
    await until(() => /Exported/.test(h.status()), 1500, "exported status");
    h.$("#import-merge").checked = true;
    h.fileInto("#file", '{"windows":[]}');
    await until(() => h.sent.some((m) => m.m === "ImportSession" && m.merge === true && m.json.includes("windows")), 1500, "import+merge");
  } finally { h.dom.window.close(); }
});

test("FR-303: settings export; import of a valid and a broken file", async () => {
  const h = await makeOptions({ storage: { "settings.v1": { theme: "dark" } } });
  try {
    await boot(h.dom);
    h.fire(h.$("#export-settings"), "click");
    await until(() => h.anchors.some((a) => a.clicked && a.download.startsWith("treetab-settings-")), 1500, "settings anchor");
    h.fileInto("#file-settings", "not json {{");
    await until(() => /Bad settings/.test(h.status()), 1500, "bad rejected");
    h.fileInto("#file-settings", JSON.stringify({ theme: "contrast", garbageKey: 1 }));
    await until(() => /imported/i.test(h.status()), 1500, "imported");
    const s = h.win.chrome.storage.sync._d["settings.v1"];
    assert.equal(s.theme, "contrast");
    assert.equal("garbageKey" in s, false, "mergeSettings strips garbage keys");
  } finally { h.dom.window.close(); }
});

test("FR-211: the logs button shows the GetLogs ring; FR-304: shortcuts come from commands.getAll", async () => {
  const h = await makeOptions({ messages: { GetLogs: { ok: true, data: [{ t: Date.now(), level: "warn", msg: "sw-hello" }] } } });
  try {
    await boot(h.dom);
    h.fire(h.$("#logs"), "click");
    await until(() => h.$("#logbox").textContent.includes("sw-hello"), 1500, "log line");
    assert.equal(h.$("#logbox").style.display, "block");
    const tb = h.$("#shortcuts tbody").textContent;
    assert.ok(tb.includes("Alt+Shift+T"), "assigned shortcut shown: " + tb);
    assert.ok(/not assigned/.test(tb), "unassigned marker shown");
  } finally { h.dom.window.close(); }
});

test("UX-rev: colorScheme migrates to rowDensity (an old settings export keeps its density)", () => {
  const m = mergeSettings({ colorScheme: "compact" });
  assert.equal(m.rowDensity, "compact", "it migrated");
  const m2 = mergeSettings({ colorScheme: "compact", rowDensity: "full" });
  assert.equal(m2.rowDensity, "full", "an explicit rowDensity beats the old name");
});

test("FR-702: mergeSettings deep-merges a partial (options contract check)", () => {
  const m = mergeSettings({ autoCollapse: { enabled: true }, theme: "dark" });
  assert.equal(m.autoCollapse.enabled, true);
  assert.equal(m.autoCollapse.timeoutMin, DEFAULTS.autoCollapse.timeoutMin, "sibling fields of the nested object survive");
  assert.equal(m.theme, "dark");
});
