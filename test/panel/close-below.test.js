// FR-116 "Close tabs below" through the panel: the cut line is the VISUAL tree, not
// the native strip (user 2026-12-16: "the user expects everything actually below to
// close, after manual reorder — not some invisible internal structure").
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, menuClick, menuLabels } from "./harness.js";

// window with tab 12 active; ids 10..17
async function panel(extra = {}) {
  return makePanel(async (chrome) => {
    const spec = ["a", "b", "c", "d", "e", "f", "g"];
    let id = 10;
    for (const name of spec) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
        title: name, active: id === 12, pinned: false, audible: false, muted: false, groupId: -1,
        status: "complete", favIconUrl: "" });
      id++;
    }
    // tree shape (independent of strip order): a -> [c], b, d, e, f, g as roots by ordinal
  }, extra);
}
const ctx = (h, id) => h.rowOf(id).dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(30, 30)));
const below = (h) => h.requestsOf("CloseBelow");
// request ids arrive as strings (chrome.runtime Port JSON): compare as numbers
// jsdom lives in another realm: its Array has a foreign prototype, deepStrictEqual
// rejects it ("same structure but not reference-equal"). Slice = a same-realm copy.
const numIds = (r) => [...(r?.ids || [])].map(Number);
const rowIds = (h) => h.rows().map((r) => Number(r.dataset.id));

async function openMenuAndFind(h, id, re) {
  for (let i = 0; i < 5; i++) {
    ctx(h, id);
    await h.tick(20);
    const labels = menuLabels(h);
    if (labels.some((l) => re.test(l))) return;
  }
  throw new Error("menu never showed the item in " + menuLabels(h));
}

test("FR-116: 'Close tabs below' sends the ids of ALL visible rows below the anchor", async () => {
  const h = await panel();
  try {
    await openMenuAndFind(h, 12, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const req = below(h).find((r) => r.confirmed);
    assert.equal(req.tabId, 12, "anchor is the row that was clicked");
    assert.deepEqual(numIds(req), [13, 14, 15, 16], "everything below, nothing above");
  } finally { h.cleanup(); }
});

test("FR-116: after a manual reorder the cut line follows the TREE, not the strip", async () => {
  const h = await panel();
  try {
    // drag-free reorder through the backend, as the panel sends it: move tab 10 AFTER 15
    // (this is what DnD/Alt+I does: ordinals change, native indexes lag or differ)
    h.svc.store.get(10).ordinal = 999; // manual mutation = "the user reordered the tree"
    h.svc._emitWindow(1);
    await until(() => rowIds(h).indexOf(10) === rowIds(h).length - 1, 1500, "row 10 at the bottom");
    const order = rowIds(h);
    assert.ok(order.indexOf(12) < order.indexOf(10), "tree: 12 above 10 now");
    // the STRIP order is untouched: native index of 10 is 0 (above 12). "Below 12" in
    // the tree = 13,14,15,10 — even though 10 sits ABOVE 12 in the native strip.
    await openMenuAndFind(h, 12, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const req = below(h).find((r) => r.confirmed);
    assert.deepEqual(numIds(req), [13, 14, 15, 16, 10], "tree order wins over strip order");
  } finally { h.cleanup(); }
});

test("FR-116: rows of a collapsed branch below the anchor close too (the branch owns them)", async () => {
  const h = await panel();
  try {
    // make 14 the parent of 15 and 16, then collapse it
    h.svc.store.reparent(15, 14); h.svc.store.reparent(16, 14);
    h.svc.cmdToggleCollapse({ tabId: 14, collapsed: true });
    h.svc._emitWindow(1);
    await until(() => !rowIds(h).includes(15), 1500, "15 hidden under collapsed 14");
    await openMenuAndFind(h, 12, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const req = below(h).find((r) => r.confirmed);
    assert.ok(numIds(req).includes(14), "the collapsed branch itself");
    assert.ok(numIds(req).includes(15) && numIds(req).includes(16), "its hidden descendants close with it");
  } finally { h.cleanup(); }
});

test("FR-116: the anchor row itself and everything above it never end up in the list", async () => {
  const h = await panel();
  try {
    await openMenuAndFind(h, 11, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const ids = numIds(below(h).find((r) => r.confirmed));
    assert.ok(!ids.includes(11), "the anchor survives");
    assert.ok(!ids.includes(10), "the row above survives");
  } finally { h.cleanup(); }
});

test("FR-116: on the last row of the tree the command is a silent no-op (no request, no tab dies)", async () => {
  const h = await panel();
  try {
    await openMenuAndFind(h, 16, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await h.tick(80);
    assert.equal(below(h).length, 0, "nothing below -> nothing sent");
  } finally { h.cleanup(); }
});

test("FR-116: with a filter, only visible rows are 'below' (what the user sees is what closes)", async () => {
  const h = await panel();
  try {
    // titles/urls are a..g.test — "f.test" matches only tab 15 ("f")
    h.$("#filter").value = "f.test";
    h.$("#filter").dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await until(() => h.rows().length === 1 && h.rows()[0].dataset.id === "15", 1500, "filter left only row 15");
    // the menu opens over a row that is NOT visible — pick a visible anchor instead:
    // with only row 15 visible there is nothing below it -> silent no-op. That IS the
    // contract: filtered-out rows are not "below", so nothing else dies.
    await openMenuAndFind(h, 15, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await h.tick(80);
    assert.equal(below(h).length, 0, "filtered-out rows are not 'below' -> no request");
    // and with the filter cleared, the same anchor closes 16 again
    h.$("#filter").value = "";
    h.$("#filter").dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await until(() => h.rows().length > 3, 1500, "filter cleared");
    await openMenuAndFind(h, 15, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    assert.deepEqual(numIds(below(h).find((r) => r.confirmed)), [16], "only the row visible below");
  } finally { h.cleanup(); }
});

test("FR-1224 regression: a CHAIN tree (each tab opened from the previous) closes below exactly once per id", async () => {
  // The user's window is a chain: B under A, C under B... Every ancestor visits all of
  // its descendants, so a naive walk emits duplicates — and chrome.tabs.remove THROWS
  // on a repeated id, which killed the whole command silently ("did not close the tree
  // below"). The id list must be duplicate-free while still being the visual tail.
  const h = await panel();
  try {
    h.svc.store.reparent(11, 10); h.svc.store.reparent(12, 11); h.svc.store.reparent(13, 12);
    h.svc.store.reparent(14, 13); h.svc.store.reparent(15, 14); h.svc.store.reparent(16, 15);
    h.svc._emitWindow(1);
    await until(() => rowIds(h).length === 7 && rowIds(h)[6] === 16, 1500, "chain rendered");
    await openMenuAndFind(h, 11, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const ids = numIds(below(h).find((r) => r.confirmed));
    assert.deepEqual(ids, [12, 13, 14, 15, 16], "the whole subtree below, in visual order");
    assert.equal(new Set(ids).size, ids.length, "no duplicates: tabs.remove would throw on them");
  } finally { h.cleanup(); }
});

test("FR-116: a subtree of ANOTHER branch that renders below the anchor closes too", async () => {
  const h = await panel();
  try {
    // move 15 (with 16 under it) under 13, which sits below the anchor 12:
    // rows: 10, 11, 12, 13, 15, 16, 14
    h.svc.store.reparent(15, 13); h.svc.store.reparent(16, 15);
    h.svc._emitWindow(1);
    await until(() => { const o = rowIds(h); return o.indexOf(16) === o.indexOf(15) + 1; },
      1500, "15/16 render under branch 13");
    await openMenuAndFind(h, 12, /Close tabs below/);
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    assert.deepEqual(numIds(below(h).find((r) => r.confirmed)), [13, 15, 16, 14],
      "branch 13 AND its subtree AND the following roots — hierarchy ignored");
  } finally { h.cleanup(); }
});

test("FR-116 wave 6: the pinned strip's 'Close tabs below' cuts the native tail, the pinned tab survives", async () => {
  const h = await panel();
  try {
    await h.svc.cmdPinTab(12, true);
    h.broadcast();
    await until(() => h.doc.querySelector("#pinned-strip .pcell[data-id='12']"), 1500, "strip cell");
    const cell = h.doc.querySelector("#pinned-strip .pcell[data-id='12']");
    cell.dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(20, 20)));
    await until(() => menuLabels(h).some((l) => /Close tabs below/.test(l)), 1500, "strip menu");
    await menuClick(h, /Close tabs below/);
    await until(() => below(h).some((r) => r.confirmed), 1500, "confirmed CloseBelow");
    const req = below(h).find((r) => r.confirmed);
    assert.equal(req.tabId, 12, "the pinned tab anchors the cut");
    assert.deepEqual(numIds(req), [13, 14, 15, 16], "everything after it in native order, the pinned anchor never");
  } finally { h.cleanup(); }
});
