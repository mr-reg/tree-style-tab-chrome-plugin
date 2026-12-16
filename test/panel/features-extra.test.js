// Integration regression on top of a live TreeService + fake chrome (jsdom panel):
// new-tab policy (FR-100/400), pending (FR-401), ReopenClosed (FR-405),
// live theme updates (FR-204), QR for links (FR-505), depth limit (FR-111), first-run (FR-701).
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, dnd, menuClick, menuLabels } from "./harness.js";

async function panel(opts = {}) {
  return makePanel(async (chrome) => {
    const spec = [["a", false], ["b", false], ["c", false], ["d", false], ["e", false]];
    let id = 10;
    for (const [name, pinned] of spec) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
        title: name, active: false, pinned, audible: false, muted: false, groupId: -1,
        status: "complete", favIconUrl: `https://${name}.test/i.ico` });
      id++;
    }
    chrome.__tabs.get(12).active = true;
  }, opts);
}
const ids = (h) => h.rows().map((r) => Number(r.dataset.id));
const titles = (h) => h.rows().map((r) => r.querySelector(".label").textContent.trim());
const setFilter = async (h, q) => {
  const i = h.doc.getElementById("filter");
  i.value = q;
  i.dispatchEvent(new h.win.Event("input", { bubbles: true }));
  await tick(60);
};
const notice = (h) => h.doc.getElementById("notice-text").textContent;
const ctx = (h, id) => h.rowOf(id).dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(30, 30)));

test("FR-400: a tab opened from another tab (openerTabId) becomes a child", async () => {
  const h = await panel();
  try {
    const before = ids(h).length;
    await h.chrome.tabs.create({ url: "https://child.example/", openerTabId: 12, windowId: 1 });
    await until(() => h.rows().length === before + 1, 1500, "new row");
    const row = await until(() => h.rows().find((r) => Number(r.dataset.id) >= 100), 1500, "new row");
    assert.match([...row.classList].join(" "), /l[1-6]/, "nested, not a root row: " + row.className);
    assert.equal(h.svc.store.get(Number(row.dataset.id)).parentId, 12);
  } finally { h.cleanup(); }
});

test("FR-100/400: newTabPosition=firstChild puts the new tab first among the children", async () => {
  const h = await panel({ settings: { newTabPosition: "firstChild", firstRunDone: true } });
  try {
    await h.svc.cmdMoveTab({ tabId: 11, parentId: 10, windowId: 1 });
    await tick(30);
    // panel path: NewTab with a parent (+ button / wheel over a row) — firstChild comes from settings
    const t = await h.svc.cmdNewTab({ parentId: 10, windowId: 1, url: "https://first.example/" });
    await until(() => !!h.rowOf(t.id), 1500, "child row");
    const order = ids(h);
    assert.equal(order[order.indexOf(10) + 1], t.id,
      "the new tab landed as the first child: " + order.join(","));
    assert.equal(h.chrome.__tabs.get(t.id).index < h.chrome.__tabs.get(11).index, true,
      "the native index is ahead of the previous child too");
  } finally { h.cleanup(); }
});

test("FR-401: keepPending — a pending NewTab is discarded right away and marked in the snapshot", async () => {
  const h = await panel({ settings: { keepPending: true, firstRunDone: true } });
  try {
    const t = await h.svc.cmdNewTab({ parentId: null, windowId: 1, url: "https://pending.example/", pending: true });
    await tick(60);
    assert.ok(h.svc._pendingTabs.has(t.id), "it is in the pending set");
    const snap = h.svc.snapshot(1);
    assert.deepEqual(snap.pending, [t.id], "pending made it into the snapshot");
    // activating it clears the mark
    await h.chrome.tabs.update(t.id, { active: true });
    h.chrome.__fire("tabs.activated", { tabId: t.id, windowId: 1 });
    await tick(40);
    assert.equal(h.svc._pendingTabs.has(t.id), false, "activated, so no longer pending");
  } finally { h.cleanup(); }
});

test("FR-405: ReopenClosed goes through sessions.restore (an honest 0 with no history)", async () => {
  const h = await panel();
  try {
    assert.equal(await h.svc.cmdReopenClosed(1), 0, "no history -> 0");
    h.chrome.sessions._closed.push({ tab: { entry: { url: "https://reopened.example/" } } });
    assert.equal(await h.svc.cmdReopenClosed(1), 1, "reopened one");
    await until(() => ids(h).length === 6, 1500, "restored row");
  } finally { h.cleanup(); }
});

test("FR-204: the theme from settings reaches body[data-theme] and updates live, without a panel restart", async () => {
  const h = await panel({ settings: { theme: "dark", firstRunDone: true } });
  try {
    assert.equal(h.doc.body.dataset.theme, "dark");
    await h.chrome.storage.sync.set({ "settings.v1": { theme: "light", firstRunDone: true } });
    await until(() => h.doc.body.dataset.theme === "light", 1500, "theme=light");
  } finally { h.cleanup(); }
});

test("FR-505: Copy links copies the subtree and draws the QR modal", async () => {
  const h = await panel();
  try {
    h.win.qrcode = () => {
      const n = 8;
      return { addData() {}, make() {}, getModuleCount: () => n, isDark: (r, c) => (r + c) % 2 === 0 };
    };
    ctx(h, 10);
    await tick(40);
    await menuClick(h, /Copy links/i);
    await until(() => !!h.doc.querySelector("textarea#qr-text"), 1500, "QR modal");
    // FR-802: a routine action must NOT raise the notice (that surface is for errors only);
    // the copy is verified through the clipboard itself.
    assert.equal(h.$("#notice").hidden, true, "no banner for a routine copy; notice=" + notice(h));
    assert.match(h.clip._v, /^https?:\/\//, "the links reached the clipboard");
    assert.match(h.doc.querySelector("textarea#qr-text").value, /^https?:\/\/\S+$/m, "the text holds the links");
    assert.ok(h.doc.querySelector("#qr-cell table tr td"), "the QR is rendered");
  } finally { h.cleanup(); }
});

test("FR-505: qrEnabled=false copies only, with no modal", async () => {
  const h = await panel({ settings: { qrEnabled: false, firstRunDone: true } });
  try {
    // UX-rev: spy on the call itself (the throw was swallowed by an outer catch, making the test unkillable)
    let qrCalled = false;
    h.win.qrcode = () => { qrCalled = true; return { addData() {}, make() {}, getModuleCount: () => 1, isDark: () => false } };
    ctx(h, 10);
    await tick(40);
    await menuClick(h, /Copy links/i);
    await until(() => /https?:\/\//.test(h.clip._v), 1500, "links in the clipboard");
    await tick(100);
    assert.equal(h.$("#notice").hidden, true, "FR-802: no banner for a routine copy");
    assert.equal(h.doc.querySelector("textarea#qr-text"), null, "no modal");
    assert.equal(qrCalled, false, "qrcode() must not be called when qrEnabled=false");
  } finally { h.cleanup(); }
});

test("FR-111: maxDepth=2 truncates the branch; clicking +K reveals deeper", async () => {
  const h = await panel({ settings: { maxDepth: 2, firstRunDone: true } });
  try {
    // chain 10 > 11 > 12(active) > 13 > 14
    await h.svc.cmdMoveTab({ tabId: 11, parentId: 10, windowId: 1 });
    await h.svc.cmdMoveTab({ tabId: 12, parentId: 11, windowId: 1 });
    await h.svc.cmdMoveTab({ tabId: 13, parentId: 12, windowId: 1 });
    await h.svc.cmdMoveTab({ tabId: 14, parentId: 13, windowId: 1 });
    await tick(60);
    const depthOf = (r) => Number(([...r.classList].find((c) => /^l\d$/.test(c)) || "l0").slice(1));
    assert.equal(h.rows().every((r) => depthOf(r) <= 2), true,
      "no rows deeper than the limit: " + h.rows().map((r) => depthOf(r)).join(","));
    const more = h.rows().find((r) => /show deeper/i.test(r.querySelector(".morechip")?.title || ""));
    assert.ok(more, "the Show deeper button exists");
    await h.clickEl(more.querySelector(".morechip"));
    await tick(60);
    const depthOf2 = (r) => Number(([...r.classList].find((c) => /^l\d$/.test(c)) || "l0").slice(1));
    assert.ok(h.rows().some((r) => depthOf2(r) > 2), "it revealed deeper rows");
  } finally { h.cleanup(); }
});

test("FR-202: New Tab button — a click opens a tab; a long-press (550 ms) opens the action picker", async () => {
  const h = await panel();
  try {
    await h.clickEl(h.$("#newtab"));
    assert.ok(h.requestsOf("NewTab").length >= 1, "click: a NewTab request");
    // long-press: pointerdown, wait 550 ms, pointerup
    const nb = h.$("#newtab");
    nb.dispatchEvent(new h.win.MouseEvent("pointerdown", h.mouseEv(5, 5)));
    await tick(650);
    nb.dispatchEvent(new h.win.MouseEvent("pointerup", h.mouseEv(5, 5)));
    await tick(40);
    const labels = menuLabels(h);
    assert.ok(labels.length >= 3, "action menu after long-press: " + labels.join(" | "));
    assert.ok(labels.some((l) => /Reopen closed/i.test(l)), "Reopen closed tab is present");
    // pick "New child of active" -> NewTab parentId = whatever was active at click time
    // (after the first click in this test that is tab 101; NewTab itself moves activity to 102)
    const activeId = [...h.chrome.__tabs.values()].find((t) => t.active).id;
    await menuClick(h, /New child of active/i);
    const req = h.requestsOf("NewTab").at(-1);
    assert.equal(req.parentId, activeId, "a new child of the active tab");
  } finally { h.cleanup(); }
});

test("FR-201: the tab context menu contains the mandatory B1 set", async () => {
  const h = await panel();
  try {
    // hanging branch: 11 is a child of 10 (for close-descendants/close-tree)
    await h.svc.cmdMoveTab({ tabId: 11, parentId: 10, windowId: 1 });
    await tick(40);
    ctx(h, 10);
    await tick(40);
    const labels = menuLabels(h).join(" | ");
    for (const re of [/close subtree/i, /close tabs opened from this one/i, /close other/i, /duplicate/i, /reload/i,
                      /mute/i, /detach/i, /tear off/i, /copy links/i, /close tabs below/i])
      assert.match(labels, re, "menu: " + labels);
  } finally { h.cleanup(); }
});

test("FR-110: dropping a tab on a native group title pulls it into that group", async () => {
  const h = await panel();
  try {
    // 14 is already in a native group; 10 is not. Dropping "into" 14 must pull 10 into the same group
    const gid = await h.chrome.tabs.group({ tabIds: [14], createProperties: { windowId: 1 } });
    h.chrome.__fire("tabs.updated", 14, { groupId: gid }, h.chrome.__tabs.get(14));
    await tick(40);
    await dnd(h, 10, 14, { mode: "into" });
    await until(() => (h.chrome.__tabs.get(10).groupId ?? -1) === gid, 1500, "tab joined native group");
    assert.equal(h.chrome.__tabs.get(10).groupId, h.chrome.__tabs.get(14).groupId);
    // the panel now shows a native group badge on the tab
    await tick(60);
    assert.match(h.rowOf(10).textContent, /▉|Native|G/i, "the group badge is on the row");
  } finally { h.cleanup(); }
});

test("FR-203: the filter reveals matches even inside collapsed branches", async () => {
  const h = await panel();
  try {
    const before = ids(h).length;
    assert.equal(before, 5);
    await h.svc.cmdMoveTab({ tabId: 12, parentId: 11, windowId: 1 }); // b > c > d
    await h.svc.cmdMoveTab({ tabId: 13, parentId: 12, windowId: 1 });
    await tick(40);
    assert.equal(ids(h).length, 5, "hierarchy: children are not shown, the same 5 rows stay");
    await h.svc.cmdToggleCollapse({ tabId: 11, collapsed: true });
    await tick(40);
    assert.deepEqual(ids(h), [10, 11, 14], "collapsed: 12/13 are hidden");
    await setFilter(h, "d"); // title 'd' = id 13 inside collapsed 11
    await until(() => ids(h).join(",") === "11,12,13", 1500, "the chain to the match is visible");
    assert.match(titles(h).at(-1), /^d$/, "the leaf match is visible");
    await setFilter(h, "");
    await until(() => ids(h).join(",") === "10,11,14", 1500, "collapse is restored after filtering");
    assert.equal(h.rowOf(11).getAttribute("aria-expanded"), "false", "the real state was not changed");
  } finally { h.cleanup(); }
});

test("FR-701 (v1.1): no welcome dialog — the tree is interactive from the first run", async () => {
  const h = await panel();
  try {
    assert.equal(h.doc.getElementById("firstrun"), null, "the dialog is gone from the markup");
    assert.ok(h.rows().length >= 5, "tree rows are on screen right away");
    // nothing intercepts clicks: clicking a row works
    await h.activateRow(10);
    assert.equal(h.chrome.__tabs.get(10).active, true);
  } finally { h.cleanup(); }
});

test("FR-213: the root menu has a live Helium layout settings entry", async () => {
  const h = await panel();
  try {
    h.treeEl.dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(30, 30)));
    await tick(40);
    assert.ok(menuLabels(h).some((l) => /panel position/i.test(l)), menuLabels(h).join(" | "));
    await menuClick(h, /panel position/i);
    await until(() => (h.win.__tabsCreated || []).length > 0, 1500, "settings tab requested");
    assert.match(h.win.__tabsCreated[0].url, /settings\/appearance/);
  } finally { h.cleanup(); }
});
