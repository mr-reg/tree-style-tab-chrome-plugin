// Tree features through the panel: FR-100..114. The panel is a live DOM, the backend a
// live TreeService. Note: fake tabs.remove throws on sessions.remove (no mock), so the
// "active" tab 12 is never closed in these tests; children hang off inactive nodes.
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, dnd, menuClick, menuLabels } from "./harness.js";

async function panel(opts = {}) {
  return makePanel(async (chrome) => {
    const spec = [["a", false], ["b", false], ["c", false], ["d", false], ["pin1", true]];
    let id = 10;
    for (const [name, pinned] of spec) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
        title: name, active: false, pinned, audible: false, muted: false, groupId: -1,
        status: "complete", favIconUrl: `https://${name}.test/i.ico` });
      id++;
    }
    chrome.__tabs.get(12).active = true; // "c" is active
  }, opts);
}
const ids = (rows) => rows.map((r) => Number(r.dataset.id));
const ctx = (h, id) => h.rowOf(id).dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(30, 30)));

test("FR-100: clicking a row sends Activate with that tabId", async () => {
  const h = await panel();
  try {
    await h.activateRow(10);
    assert.equal(h.chrome.__tabs.get(10).active, true);
  } finally { h.cleanup(); }
});

test("FR-100/202 (user decision 2026-12-16): the New tab row opens a ROOT tab on the browser New Tab page", async () => {
  const h = await panel();
  try {
    await h.clickEl(h.$("#newtab"));
    const req = h.requestsOf("NewTab").at(-1);
    assert.ok(req, "no NewTab request; all=" + JSON.stringify(h.requests));
    // never a child of the selected tab: "+" is a window action, the tree attaches
    // by real openerTabId (links), and the menu has an explicit "New child of active"
    assert.equal(req.parentId, null, "the New tab row must open at window level");
    assert.equal(req.url, undefined, "foreground: no url -> the browser New Tab page (cursor in the address bar)");
    await until(() => h.svc.store.get(101), 1500, "node for new tab (fake create id=101)");
    assert.equal(h.svc.store.get(101).parentId, null);
    await until(() => !!h.rowOf(101), 1500, "new row appears");
  } finally { h.cleanup(); }
});

test("FR-100: background New tab stays blank (nothing loads unseen)", async () => {
  const h = await panel({ settings: { newTabBg: true } });
  try {
    await h.clickEl(h.$("#newtab"));
    const req = h.requestsOf("NewTab").at(-1);
    assert.equal(req.url, "about:blank");
  } finally { h.cleanup(); }
});

test("FR-100 (independent setting): the new tab is a root", async () => {
  const h = await panel({ settings: { newTabPosition: "independent" } });
  try {
    await h.clickEl(h.$("#newtab"));
    await until(() => h.svc.store.get(101), 1500, "new node");
    assert.equal(h.svc.store.get(101).parentId, null);
  } finally { h.cleanup(); }
});

test("FR-101: DnD re-parenting is stored in our own tree (not openerTabId)", async () => {
  const h = await panel();
  try {
    await dnd(h, 13, 10, { mode: "into" });
    await until(() => h.svc.store.get(13).parentId === 10, 1500, "reparented in store");
    const node = h.svc.store.get(13);
    assert.equal(node.parentId, 10);
    assert.equal(h.chrome.__tabs.get(13).openerTabId, undefined); // the chrome hierarchy was not used
    await until(() => ids(h.rows()).indexOf(13) === ids(h.rows()).indexOf(10) + 1, 1500, "DOM order");
  } finally { h.cleanup(); }
});

test("FR-102: the twisty collapses/expands a branch", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "child visible");
    await h.clickPart(10, ".twisty");
    await until(() => !h.rowOf(11), 1500, "child hidden");
    assert.equal(h.svc.store.get(10).collapsed, true);
    await h.clickPart(10, ".twisty");
    await until(() => !!h.rowOf(11), 1500, "child back");
  } finally { h.cleanup(); }
});

test("FR-102: context menu Collapse subtree / Expand subtree", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await dnd(h, 13, 10, { mode: "into" });
    await until(() => h.svc.store.get(13).parentId === 10, 1500, "kids");
    ctx(h, 10);
    assert.ok(menuLabels(h).some((l) => /Collapse|Expand/i.test(l)), "has collapse item");
    await menuClick(h, /Collapse/i);
    await until(() => !h.rowOf(11) && !h.rowOf(13), 1500, "both hidden");
    ctx(h, 10);
    await menuClick(h, /Expand/i);
    await until(() => !!h.rowOf(11) && !!h.rowOf(13), 1500, "both back");
  } finally { h.cleanup(); }
});

test("FR-103: the branch auto-expands on activation (expandActiveBranch)", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "child");
    h.svc.cmdToggleCollapse({ tabId: 10, collapsed: true });
    await until(() => !h.rowOf(11), 1500, "collapsed");
    await h.chrome.__fire("tabs.activated", { tabId: 11, windowId: 1 });
    await until(() => !!h.rowOf(11), 1500, "auto-expanded on activate");
  } finally { h.cleanup(); }
});

test("FR-103: collapseOthersOnActivate collapses the neighbouring branches", async () => {
  const h = await panel({ settings: { collapseOthersOnActivate: true } });
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "child");
    await h.chrome.__fire("tabs.activated", { tabId: 12, windowId: 1 });
    // 12 is active (other branch); branch 10 does not contain the active tab -> collapsed
    await until(() => h.svc.store.get(10).collapsed === true, 1500, "other branch collapsed");
  } finally { h.cleanup(); }
});

test("FR-105: the X on a parent closes just that tab and liberates the children", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "child");
    await h.clickPart(10, ".close");
    await until(() => !h.chrome.__tabs.has(10), 1500, "parent closed");
    assert.ok(h.chrome.__tabs.has(11), "child survives");
    assert.equal(h.svc.store.get(11).parentId, null);
  } finally { h.cleanup(); }
});

test("FR-105: Close subtree from the menu closes the whole subtree", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await dnd(h, 13, 10, { mode: "into" });
    await until(() => h.svc.store.get(13).parentId === 10, 1500, "kids");
    ctx(h, 10);
    // FR-118 wave 8: a subtree with children always confirms (user: "Firefox asks")
    h.win.confirm = () => true;
    await menuClick(h, /Close subtree/i);
    await until(() => !h.chrome.__tabs.has(11) && !h.chrome.__tabs.has(13), 2000, "children closed");
    assert.ok(h.chrome.__tabs.has(12) && h.chrome.__tabs.has(14), "unrelated tabs alive");
  } finally { h.cleanup(); }
});

test("FR-105: Close tabs opened from this one (liberate) keeps children and makes them roots", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "child");
    ctx(h, 10);
    await menuClick(h, /Close tabs opened from this one/i);
    await until(() => !h.chrome.__tabs.has(10) && h.chrome.__tabs.has(11), 1500, "liberated");
    assert.equal(h.svc.store.get(11).parentId, null);
  } finally { h.cleanup(); }
});

test("FR-106: depth classes l0..lN on the rows", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await dnd(h, 13, 11, { mode: "into" });
    await until(() => h.rowOf(13)?.classList.contains("l2"), 2000, "depth class l2");
    assert.ok(h.rowOf(10).classList.contains("l0"));
    assert.ok(h.rowOf(11).classList.contains("l1"));
  } finally { h.cleanup(); }
});

test("FR-107: Ctrl/Shift-click multi-selection + bulk close from the context menu", async () => {
  const h = await panel();
  try {
    h.rowOf(10).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    h.rowOf(11).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    await tick(80);
    assert.equal(h.$$("#tree .row.selected").length, 2);
    h.rowOf(13).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { shiftKey: true })));
    await tick(80);
    const sel = h.$$("#tree .row.selected").map((r) => Number(r.dataset.id));
    assert.ok(sel.length >= 3, "range selected: " + sel);
    ctx(h, 13);
    const label = menuLabels(h).find((l) => /^Close subtree \(\d+\)$/.test(l));
    assert.ok(label, "bulk close item present, got: " + menuLabels(h));
    assert.equal(Number(label.match(/\((\d+)\)/)[1]), sel.length, "count matches selection");
    await menuClick(h, /^Close subtree \(\d+\)$/);
    await until(() => sel.every((id) => !h.chrome.__tabs.has(id)), 2000, "selection closed");
  } finally { h.cleanup(); }
});

test("FR-107: invert selection from the context menu", async () => {
  const h = await panel();
  try {
    h.rowOf(10).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    h.rowOf(11).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    await tick(80);
    ctx(h, 11);
    await menuClick(h, /Invert selection/);
    await tick(80);
    const sel = h.$$("#tree .row.selected").map((r) => Number(r.dataset.id));
    assert.ok(!sel.includes(10) && !sel.includes(11), "old selection dropped");
    // the pinned tab 14 has no row (FR-108) — inverting selects the two free tabs
    assert.equal(sel.length, 2, "others inverted: " + sel);
    assert.ok(!sel.includes(14), "a pinned tab cannot be selected from a tree it is not in");
  } finally { h.cleanup(); }
});

test("FR-108: a pinned tab has NO row — it is an icon in the strip on top", async () => {
  const h = await panel();
  try {
    assert.ok(!h.rowOf(14), "pinned tab is not a tree row");
    const strip = h.doc.getElementById("pinned-strip");
    assert.ok(strip, "strip rendered");
    const cell = strip.querySelector('.pcell[data-id="14"]');
    assert.ok(cell, "icon cell for pinned tab 14");
    assert.ok(!h.doc.getElementById("pinned-strip").hidden, "strip visible while pinned tabs exist");
    // click the icon = activate that tab
    await h.clickEl(cell);
    assert.ok(h.requestsOf("Activate").some((r) => r.tabId === 14), "click activates the pinned tab");
    // with no pinned tabs left, the strip must not linger (empty box = the old bug)
    h.chrome.__tabs.get(14).pinned = false;
    h.svc.live.onUpdated(14, { pinned: false });
    h.broadcast();
    await until(() => h.doc.getElementById("pinned-strip").hidden, 1500, "strip hides when nothing is pinned");
  } finally { h.cleanup(); }
});

test("FR-109: New group from the context menu (rename prompt), group row", async () => {
  const h = await panel();
  try {
    h.win.prompt = () => "Work";
    ctx(h, 10);
    await menuClick(h, /^New group$/);
    // RACE (found by the Node 22 gate, v0.3.2 release): NewGroup creates the node
    // empty, renameGroup renames it a moment later — wait for the RENAME, not for
    // the birth, or the assertion loses against the event loop.
    const gid = await until(() => {
      const g = [...h.svc.store.toJSON().nodes].find((n) => n.kind === "group"
        && n.title === "Work" && h.svc.store.get(10).parentId === n.id);
      return g ? g.id : false;
    }, 2000, "group node renamed to 'Work' with child 10");
    assert.equal(h.svc.store.get(gid).title, "Work");
    await until(() => h.rowOf(gid), 1500, "group row rendered"); // re-render after the diff
    assert.ok(h.rowOf(gid).classList.contains("group"), "group row rendered");
  } finally { h.cleanup(); }
});

test("FR-109: closing a group's last child auto-deletes the group", async () => {
  const h = await panel();
  try {
    const gid = h.svc.cmdNewGroup({ windowId: 1 });
    await h.svc.cmdMoveTab({ tabId: 10, parentId: gid, windowId: 1 });
    await until(() => !!h.rowOf(10), 1000, "row");
    await h.clickPart(10, ".close");
    await until(() => !h.svc.store.get(gid), 2000, "empty group pruned");
  } finally { h.cleanup(); }
});

test("FR-111: maxDepth truncates the branch, the +N chip expands it", async () => {
  const h = await panel({ settings: { maxDepth: 1 } });
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await dnd(h, 13, 11, { mode: "into" });
    await until(() => h.svc.store.get(13).parentId === 11, 1500, "chain");
    assert.ok(!h.rowOf(13), "l2 hidden under maxDepth");
    const chipEl = await h.fresh('.row[data-id="11"] .morechip');
    assert.ok(/\+1/.test(chipEl.textContent), "more chip +1, got: " + chipEl.textContent);
    chipEl.dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(50, 5)));
    await until(() => !!h.rowOf(13), 1500, "expanded past limit");
  } finally { h.cleanup(); }
});

test("FR-112: the serialized tree survives a 'restart' (store round-trip)", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "stored");
    const dump = h.svc.store.toJSON();
    const { TreeStore } = await import("../../src/core/store.js");
    const s2 = TreeStore.fromJSON(JSON.parse(JSON.stringify(dump)));
    assert.equal(s2.get(11).parentId, 10);
    // a dangling parent is repaired to null
    const broken = { nodes: [{ id: 5, parentId: 999 }] };
    assert.equal(TreeStore.fromJSON(broken).get(5).parentId, null);
  } finally { h.cleanup(); }
});

test("FR-113: closing a NON-active tab leaves focus alone", async () => {
  const h = await panel();
  try {
    await h.clickPart(10, ".close");
    await until(() => !h.chrome.__tabs.has(10), 1500, "closed");
    assert.ok(h.chrome.__tabs.get(12).active, "active tab untouched");
  } finally { h.cleanup(); }
});

test("FR-113 (unit layer): successor parent/next/prev/none from policies", async () => {
  const { planSuccessor } = await import("../../src/core/policies.js");
  const { TreeStore } = await import("../../src/core/store.js");
  const store = TreeStore.fromJSON({ nodes: [
    { id: 2, parentId: 1 }, { id: 1, parentId: null }, { id: 3, parentId: null }] });
  const tabs = [{ id: 1, index: 0, windowId: 1 }, { id: 2, index: 1, windowId: 1 }, { id: 3, index: 2, windowId: 1 }];
  assert.equal(planSuccessor(store, [2], 2, tabs, "parent"), 1);      // parent of 2 is 1
  assert.equal(planSuccessor(store, [2], 2, tabs, "next"), 3);
  assert.equal(planSuccessor(store, [2], 2, tabs, "prev"), 1);
  assert.equal(planSuccessor(store, [2], 2, tabs, "none"), null);
});

test("FR-114: a bulk close >= threshold asks for confirm and is cancelled", async () => {
  const h = await panel({ settings: { closeConfirmThreshold: 2 } });
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "kid");
    let asked = null;
    h.win.confirm = (msg) => { asked = msg; return false; };
    ctx(h, 10);
    await menuClick(h, /Close subtree/i); // subtree = 2 tabs, threshold 2 -> it will ask
    await tick(120);
    assert.ok(asked && /Close this tab and 1 tab opened from it/.test(asked),
      "confirm must count the children it closes, got: " + asked);
    assert.ok(h.chrome.__tabs.has(10) && h.chrome.__tabs.has(11), "cancelled — nothing closed");
  } finally { h.cleanup(); }
});
