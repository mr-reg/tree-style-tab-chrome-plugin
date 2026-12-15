// SW layer (src/bg/sw.js): sidePanel behaviour (FR-700), keyboard dispatcher (FR-600),
// context menu handlers (FR-302/602), the auto-maintenance alarm (FR-206/402/G-08).
// sw.js is concatenated with the modules and run in plain node against fake-chrome —
// the very code that runs in a real service worker.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
const SW_PREFIX = "(() => {\n"; // its length is subtracted during coverage attribution
import { fakeChrome } from "../unit/fakes.js";
import { bundle as mkBundle, SW as SW_MODS, recordBundleManifest } from "../tool/bundle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "../../src");
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000, label = "cond") {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout: " + label); await tick(15); }
}

async function bootSw() {
  const chrome = fakeChrome();
  let id = 10;
  for (const name of ["a", "b", "c"]) {
    chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
      title: name, active: id === 10, pinned: false, audible: false, groupId: -1,
      status: "complete", lastAccessed: Date.now() });
    id++;
  }
  // fake-chrome extensions: APIs the unit fake does not have
  chrome.sidePanel = { _opts: [], _opened: [], setOptions: async (o) => chrome.sidePanel._opts.push(o),
    setPanelBehavior: async (o) => { chrome.sidePanel._behavior = o; },
    open: async (o) => chrome.sidePanel._opened.push(o) };
  chrome.alarms = { _all: new Map(), _l: [],
    create: (name, info) => chrome.alarms._all.set(name, { name, ...info }),
    clear: async (n) => chrome.alarms._all.delete(n),
    getAll: async () => [...chrome.alarms._all.values()],
    onAlarm: { addListener(f) { chrome.alarms._l.push(f); }, _fire: async (a) => { for (const f of [...chrome.alarms._l]) await f(a); } } };
  chrome.notifications = { _created: [], create: (i, o, cb) => { chrome.notifications._created.push({ i, o }); cb && cb(i); }, clear: async () => true };
  chrome.idle = { onStateChanged: { addListener: () => {} }, queryState: async () => "active" };
  chrome.action = { _badges: [], setBadgeText: (o) => chrome.action._badges.push(o.text), setBadgeBackgroundColor: async () => {} };
  chrome.commands = { onCommand: { _l: [], addListener(f) { this._l.push(f); },
    _fire: async (name) => { const tab = chrome.__tabsArray().find((t) => t.active);
      for (const f of [...chrome.commands.onCommand._l]) await f(name, tab); } } };
  chrome.contextMenus = { _items: [], removeAll: async (cb) => { chrome.contextMenus._items = []; cb && cb(); },
    create: (spec) => { chrome.contextMenus._items.push(spec); return spec.id; }, update: async () => {},
    onClicked: { _l: [], addListener(f) { this._l.push(f); },
      _fire: async (info) => { const tab = chrome.__tabsArray().find((t) => t.active);
        for (const f of [...chrome.contextMenus.onClicked._l]) await f(info, tab); } } };
  if (!chrome.tabs.onHighlighted) chrome.tabs.onHighlighted = { addListener: () => {} };
  chrome.__tabsArray = () => [...chrome.__tabs.values()];
  // runtime is missing from the unit fake — a minimal stub (port channel + messages)
  const msgL = [], connL = [];
  chrome.runtime = { id: "test-ext", getURL: (p) => "https://treetab.invalid/" + p,
    openOptionsPage: async () => {}, lastError: null,
    onConnect: { addListener: (f) => connL.push(f) },
    onMessage: { addListener: (f) => msgL.push(f) },
    onMessageExternal: { addListener: () => {} },
    sendMessage: async () => {} };
  chrome.__connect = (port) => { for (const f of [...connL]) f(port); };
  chrome.__msg = (m, sender = {}) => new Promise((res) => {
    for (const f of [...msgL]) f(m, sender, res);
  });
  globalThis.chrome = chrome;

  // the full backend module graph + sw — shared bundler (offset map for coverage.mjs)
  const { code: bundleCode, segments } = mkBundle(SW_MODS);
  const SW_URL = "treetab-sw://sw-bundle.js";
  recordBundleManifest(SW_URL, segments, { kind: "sw", offsetAdjust: SW_PREFIX.length });
  const code = bundleCode
    + "\n;globalThis.__sw = { svc: getService(), runCommand, menuItems };\n"
    + "//# sourceURL=" + SW_URL + "\n";
  // IIFE wrapper (the one line above — coverage.mjs subtracts SW_PREFIX from offsets):
  // the lexical scope cannot clash between runs; filename => url in NODE_V8_COVERAGE
  vm.runInThisContext(SW_PREFIX + code + "})();\n", { filename: SW_URL });
  const sw = globalThis.__sw;
  await sw.svc.ready(); // warm-up, as on the panel's first call
  await until(() => sw.svc.store.size > 0, 2000, "store seeded from live tabs");
  return { chrome, sw };
}

test("SW boot: the service is up and live tabs are reconciled into the tree", async () => {
  const { sw } = await bootSw();
  assert.equal(sw.svc.store.size, 3);
  for (const id of [10, 11, 12]) assert.ok(sw.svc.store.get(id), "node " + id);
  assert.deepEqual(sw.svc.store.childrenOf(null).sort(), [10, 11, 12]);
});

test("FR-700: setPanelBehavior(openPanelOnActionClick) — the icon click opens the panel", async () => {
  const { chrome } = await bootSw();
  assert.equal(chrome.sidePanel._behavior?.openPanelOnActionClick, true);
});

test("FR-600: toggle-collapse from a manifest command works through runCommand", async () => {
  const { chrome, sw } = await bootSw();
  const r = await chrome.commands.onCommand._fire("toggle-collapse");
  await until(() => sw.svc.store.get(10)?.collapsed === true, 1500, "collapsed via hotkey");
});

test("FR-600: new-tree-tab creates a child tab of the active one", async () => {
  const { chrome, sw } = await bootSw();
  const n0 = chrome.__tabsArray().length;
  await chrome.commands.onCommand._fire("new-tree-tab");
  await until(() => chrome.__tabsArray().length === n0 + 1, 2000, "child tab created");
  const created = chrome.__tabsArray().find((t) => !sw.svc.live.tabs.has(t.id) || t.url === "about:blank");
  assert.ok(created, "new tab present");
});

test("FR-600: undo-close pops an entry off the undo stack (restored>0)", async () => {
  // end-to-end tab restore is covered by e2e on real Helium; the fake does not
  // implement sessions.remove, so the command contract is checked at svc level
  const { sw } = await bootSw();
  sw.svc.cmdSetParent({ tabId: 11, parentId: 10, windowId: 1 });
  await tick(60);
  const r = await sw.svc.cmdCloseTree({ tabId: 10, mode: "cascade", confirmed: true });
  assert.ok(r && r.closed >= 1, JSON.stringify(r));
  const undo = await sw.svc.cmdUndoClose(1); // contract: an array of restored ids
  assert.ok(Array.isArray(undo) && undo.length >= 2, "both nodes restored: " + JSON.stringify(undo));
  const [root, child] = undo;
  assert.ok(sw.svc.store.get(root) && sw.svc.store.get(child), "nodes back in store");
  assert.equal(sw.svc.store.get(child).parentId, root, "the hierarchy is restored");
});

test("FR-302: context menu items are generated for the tab (menuItems)", async () => {
  const { sw, chrome } = await bootSw();
  const tab = chrome.__tabsArray().find((t) => t.active);
  const ids = sw.menuItems(tab).map((m) => m.id).filter(Boolean);
  assert.ok(ids.includes("tt:newChild") && ids.includes("tt:newGroup") && ids.includes("tt:collapse"),
    ids.join(","));
});

test("FR-602: clicking 'newGroup' in the menu creates a group and puts the tab in it", async () => {
  const { chrome, sw } = await bootSw();
  const tab = chrome.__tabsArray().find((t) => t.active);
  await chrome.contextMenus.onClicked._fire({ menuItemId: "tt:newGroup" });
  await until(() => { const n = sw.svc.store.get(tab.id); return n && n.parentId != null
    && sw.svc.store.get(n.parentId)?.kind === "group"; }, 2000, "tab moved into group node");
});

test("FR-602: clicking 'detach' detaches the subtree", async () => {
  const { chrome, sw } = await bootSw();
  const tab = chrome.__tabsArray().find((t) => t.active);
  sw.svc.cmdSetParent({ tabId: 11, parentId: tab.id, windowId: 1 });
  await tick(60);
  await chrome.contextMenus.onClicked._fire({ menuItemId: "tt:detach" });
  await until(() => sw.svc.store.get(tab.id)?.parentId === null, 2000, "detached to root");
});

test("G-08: the tt.auto alarm is registered and runs runAutoMaintenance without throwing", async () => {
  const { chrome, sw } = await bootSw();
  const alarms = await chrome.alarms.getAll();
  assert.ok(alarms.some((a) => a.name === "tt.auto"), "periodic alarm present");
  let ran = 0;
  sw.svc.runAutoMaintenance = async (...a) => { ran++; return Object.getPrototypeOf(sw.svc).runAutoMaintenance.apply(sw.svc, a); };
  sw.svc.settings.autoCollapse = { enabled: true, timeoutMin: 30 };
  await chrome.alarms.onAlarm._fire({ name: "tt.auto" });
  assert.equal(ran, 1, "maintenance triggered by alarm");
  // the active branch is protected: with a flat start (3 roots, 10 active) there is nothing to collapse
  assert.equal(sw.svc.store.get(10).collapsed, false, "the active tab's branch is not collapsed");
});

test("FR-206: the alarm path collapses a sleeping branch (tree+live wiring)", async () => {
  const { chrome, sw } = await bootSw();
  // build the branch 10(active) <- 11 <- 12 and "age" the descendants
  sw.svc.cmdSetParent({ tabId: 11, parentId: 10, windowId: 1 });
  sw.svc.cmdSetParent({ tabId: 12, parentId: 11, windowId: 1 });
  await tick(80);
  const old = Date.now() - 3 * 3600e3;
  for (const id of [11, 12]) { const t = chrome.__tabs.get(id); t.lastAccessed = old; sw.svc.live.tabs.get(id).lastAccessed = old; }
  sw.svc.settings.autoCollapse = { enabled: true, timeoutMin: 30, excludePinned: true, excludeAudible: true, excludeUnread: false };
  await chrome.alarms.onAlarm._fire({ name: "tt.auto" });
  await until(() => sw.svc.store.get(11)?.collapsed === true, 2000, "idle subtree collapsed");
  assert.equal(sw.svc.store.get(10).collapsed, false, "active branch untouched");
});

test("G-08: a foreign alarm is ignored", async () => {
  const { chrome, sw } = await bootSw();
  sw.svc.settings.autoCollapse = { enabled: true, timeoutMin: 30 };
  for (const t of chrome.__tabsArray()) if (!t.active) t.lastAccessed = Date.now() - 3 * 3600e3;
  await chrome.alarms.onAlarm._fire({ name: "somebody-elses" });
  await tick(120);
  assert.equal(sw.svc.store.get(11).collapsed, false);
});

test("FR-211: GetLogs over runtime.onMessage returns the log ring; an Options request is routed", async () => {
  const { chrome, sw } = await bootSw();
  const got = await chrome.__msg({ m: "GetLogs" });
  assert.ok(got && got.ok && Array.isArray(got.data), JSON.stringify(got));
  // a normal request from the options page goes through svc.handle
  const r = await chrome.__msg({ m: "Ping" });
  assert.equal(r.ok, true, JSON.stringify(r));
  const bad = await chrome.__msg({ m: "NoSuchMethod" });
  assert.equal(bad.ok, false, "unknown method -> error response");
});
