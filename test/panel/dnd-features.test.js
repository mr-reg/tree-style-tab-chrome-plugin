// DnD: FR-104 (solo/subtree, child/sibling/reorder), G-07b (external link), FR-107 (multi-drag).
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, dnd, dndLink, pdnd, setActive } from "./harness.js";

async function panel(opts = {}) {
  return makePanel(async (chrome) => {
    let id = 10;
    for (const name of ["a", "b", "c", "d", "e"]) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
        title: name, active: id === 10, pinned: false, audible: false, groupId: -1, status: "complete" });
      id++;
    }
  }, opts);
}
const ids = (rows) => rows.map((r) => Number(r.dataset.id));
// keyboard handler lives on document, but focus must be in the tree (as in the UI)
const keyOn = (h, k, opts = {}) => h.treeEl.dispatchEvent(
  new h.win.KeyboardEvent("keydown", Object.assign({ key: k, bubbles: true, cancelable: true }, opts)));

test("FR-104: drag into the row centre -> child (into)", async () => {
  const h = await panel();
  try {
    const r = await dnd(h, 13, 10, { mode: "into" });
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(13).parentId === 10, 1500, "child of 10");
  } finally { h.cleanup(); }
});

test("FR-104: drag onto the top/bottom edge -> before/after sibling", async () => {
  const h = await panel();
  try {
    let r = await dnd(h, 14, 11, { mode: "before" });
    assert.equal(r.mode, "before");
    await until(() => { const o = ids(h.rows()); return o.indexOf(14) + 1 === o.indexOf(11); }, 1500, "14 directly before 11");
    assert.equal(h.svc.store.get(14).parentId, null);
    r = await dnd(h, 13, 11, { mode: "after" });
    assert.equal(r.mode, "after");
    await tick(150);
    const order = ids(h.rows());
    assert.ok(order.indexOf(11) < order.indexOf(13), "13 after 11: " + order);
  } finally { h.cleanup(); }
});

test("FR-104: dragging a parent moves the whole subtree", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "11 child of 10");
    await dnd(h, 12, 11, { mode: "into" });
    await until(() => h.svc.store.get(12).parentId === 11, 1500, "12 child of 11");
    // now 10 (with children 11->12) is dragged onto 13
    await dnd(h, 10, 13, { mode: "into" });
    await until(() => h.svc.store.get(10).parentId === 13, 1500, "10 -> 13");
    assert.equal(h.svc.store.get(11).parentId, 10, "child moved with parent");
    assert.equal(h.svc.store.get(12).parentId, 11, "grandchild untouched");
    // DOM order: children follow their parent immediately
    const order = ids(h.rows());
    assert.ok(order.indexOf(13) < order.indexOf(10) && order.indexOf(10) < order.indexOf(11), order.join(","));
  } finally { h.cleanup(); }
});

test("FR-104: cycles are forbidden — a parent cannot be dropped onto its own descendant", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "11 child of 10");
    await dnd(h, 10, 11, { mode: "into" }); // 10 -> child of its own child 11
    await tick(200);
    assert.equal(h.svc.store.get(10).parentId, null, "cycle rejected");
    assert.equal(h.svc.store.get(11).parentId, 10);
  } finally { h.cleanup(); }
});

test("FR-107: dragging a multi-selection moves every selected row", async () => {
  const h = await panel();
  try {
    for (const id of [12, 13])
      h.rowOf(id).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    await tick(80);
    assert.equal(h.$$("#tree .row.selected").length, 2);
    // drag starts from selected row 12
    const r = await dnd(h, 12, 10, { mode: "into" });
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(12).parentId === 10 && h.svc.store.get(13).parentId === 10,
      2000, "both selected became children of 10");
  } finally { h.cleanup(); }
});

test("G-07b: a page link dropped on a row opens as a child", async () => {
  const h = await panel();
  try {
    const r = await dndLink(h, 11, "https://example.com/dropped");
    assert.equal(r.mode, "into");
    const req = h.requestsOf("NewTab").at(-1);
    assert.equal(req.parentId, 11);
    assert.equal(req.url, "https://example.com/dropped");
  } finally { h.cleanup(); }
});

test("G-07b: a non-link (junk text) creates no tab", async () => {
  const h = await panel();
  try {
    await dndLink(h, 11, "just text not url");
    await tick(120);
    assert.equal(h.requestsOf("NewTab").length, 0);
  } finally { h.cleanup(); }
});

test("FR-104: dragging onto a group row is always into, regardless of the point", async () => {
  const h = await panel();
  try {
    const gid = h.svc.cmdNewGroup({ windowId: 1 });
    await tick(150);
    assert.ok(h.rowOf(gid), "group row rendered");
    const r = await dnd(h, 12, gid, { mode: "after" }); // bottom edge — but it is a group => into
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(12).parentId === gid, 1500, "into group");
  } finally { h.cleanup(); }
});

test("FR-104: the indicator and target highlight only exist while dragging", async () => {
  const h = await panel();
  try {
    const { win, rowOf, treeEl } = h;
    win.__layoutRows();
    const src = rowOf(12), dst = rowOf(10);
    const dt = new win.DataTransfer();
    const r = dst.getBoundingClientRect();
    const mk = (t) => new win.DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 20, clientY: r.top + r.height / 2 });
    src.dispatchEvent(mk("dragstart"));
    await tick(0);
    assert.equal(h.$("#dnd-indicator").hidden, false, "indicator visible during drag");
    assert.ok(src.classList.contains("dragging"));
    dst.dispatchEvent(mk("dragover"));
    await tick(0);
    assert.ok(dst.classList.contains("drop-into"), "target highlighted");
    dst.dispatchEvent(mk("dragend"));
    await tick(0);
    assert.equal(h.$("#dnd-indicator").hidden, true, "indicator hidden after dragend");
    assert.ok(!src.classList.contains("dragging"));
  } finally { h.cleanup(); }
});

// ---------- the pointer engine (the drag path that works in every surface) ----------
test("FR-104: pointer drag onto the row centre -> child", async () => {
  const h = await panel();
  try {
    const r = await pdnd(h, 13, 10, { mode: "into" });
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(13).parentId === 10, 1500, "child of 10");
  } finally { h.cleanup(); }
});

test("FR-104: pointer drag onto the bottom edge -> after (sibling order)", async () => {
  const h = await panel();
  try {
    const r = await pdnd(h, 14, 11, { mode: "after" });
    assert.equal(r.mode, "after");
    await tick(150);
    const order = ids(h.rows());
    assert.ok(order.indexOf(11) < order.indexOf(14), "14 after 11: " + order);
    assert.equal(h.svc.store.get(14).parentId, null, "stays a root");
  } finally { h.cleanup(); }
});

test("FR-104: a small press without movement is a click, not a drag (tab activates)", async () => {
  const h = await panel();
  try {
    const { win, rowOf, tick } = h;
    const row = rowOf(12);
    const P = (type, x, y) => win.document.dispatchEvent(new win.PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: "mouse", button: 0, clientX: x, clientY: y }));
    const r = row.getBoundingClientRect();
    row.dispatchEvent(new win.PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: "mouse", button: 0, clientX: 100, clientY: r.top + 10 }));
    await tick(0);
    P("pointerup", 100, r.top + 10);
    row.dispatchEvent(new win.MouseEvent("click", { bubbles: true, clientX: 100, clientY: r.top + 10 }));
    await tick(300); // the click handler debounces activation by 180ms
    assert.equal(h.requestsOf("MoveTab").length, 0, "no move from a click");
    assert.ok(h.requestsOf("Activate").some((q) => q.tabId === 12), "tab activated");
  } finally { h.cleanup(); }
});

test("FR-104: a pointer drop must not also activate the tab under the cursor", async () => {
  const h = await panel();
  try {
    await pdnd(h, 13, 10, { mode: "into" });
    await tick(400); // a stray click after the drop would activate within the 180ms window
    assert.equal(h.requestsOf("Activate").length, 0, "no activation after a drag");
  } finally { h.cleanup(); }
});

test("FR-104: keyboard move — Alt+O moves the row down one, Alt+Shift+O lifts it out of the parent", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await until(() => h.svc.store.get(11).parentId === 10, 1500, "11 under 10");
    await dnd(h, 12, 10, { mode: "into" });
    await until(() => h.svc.store.get(12).parentId === 10, 1500, "12 under 10");
    // operate on row 11 (Alt+* moves the active row), push it down one row
    await setActive(h, 11);
    keyOn(h, "o", { altKey: true });
    await until(() => { const o = ids(h.rows()); return o.indexOf(12) < o.indexOf(11); }, 1500, "11 below 12");
    // lift 11 out of the subtree (Alt+Shift+O): root, behind the old parent's branch
    keyOn(h, "O", { altKey: true, shiftKey: true }); // uppercase, as the browser sends it
    await until(() => h.svc.store.get(11).parentId === null, 1500, "11 promoted to root");
    const order = ids(h.rows());
    assert.ok(order.indexOf(10) < order.indexOf(11) && order.indexOf(12) < order.indexOf(11),
      "11 after the old branch: " + order);
  } finally { h.cleanup(); }
});

test("FR-108: the pin button pins ONE tab natively — it leaves the tree for the icon strip", async () => {
  const h = await panel();
  try {
    await h.svc.cmdPinTab(12, true); // the row pin button is gone (menu/keyboard only)
    await until(() => h.chrome.__tabs.get(12).pinned === true, 1500, "tab 12 pinned");
    const strip = await until(() => h.doc.getElementById("pinned-strip"), 1500, "pinned strip");
    assert.ok(strip.querySelector('.pcell[data-id="12"]'), "icon for the pinned tab");
    assert.ok(!h.rowOf(12), "the tab has NO row anymore (FF model: it lives in the strip)");
    // unpin from the strip's context menu: the row comes back
    const cell = strip.querySelector('.pcell[data-id="12"]');
    cell.dispatchEvent(new h.win.MouseEvent("contextmenu", Object.assign(h.mouseEv(10, 10), { bubbles: true, cancelable: true })));
    await tick(40);
    await h.clickEl([...h.doc.querySelectorAll("#ctxmenu .item")].find((e) => /Unpin tab/.test(e.textContent)));
    await until(() => h.chrome.__tabs.get(12).pinned === false, 1500, "unpinned again");
    await until(() => !!h.rowOf(12), 1500, "row back in the tree");
  } finally { h.cleanup(); }
});

test("FR-108: children of a pinned tab regroup under a synthetic 'Tabs from' row", async () => {
  const h = await panel();
  try {
    // 13 becomes a child of 12 in the real store, then 12 gets pinned
    await h.svc.cmdMoveTab({ tabId: 13, parentId: 12, windowId: 1 });
    await h.svc.cmdPinTab(12, true); // the row pin button is gone (menu/keyboard only)
    await until(() => h.chrome.__tabs.get(12).pinned === true, 1500, "12 pinned");
    const vid = -2000000 - 12;
    const vrow = await until(() => h.rowOf(vid), 1500, "synthetic row");
    assert.match(vrow.querySelector(".label").textContent, /Tabs from c/, "named after the pinned tab");
    const order = ids(h.rows());
    assert.ok(order.indexOf(vid) < order.indexOf(13), "13 hangs under the synthetic row: " + order);
    // FR-108 (user 2026-12-23, second pass): the block is BORN at the start of
    // the list — moving it requires an explicit drop above it, never tab churn
    assert.equal(order[0], vid, "the synthetic block must be the first row");
    assert.ok(!h.rowOf(12), "the pinned tab itself stays an orphan (icon only)");
    assert.ok(!h.svc.store.get(13).parentId === false || h.svc.store.get(13).parentId === 12,
      "the tree in the background is untouched — regrouping is view-side only");
  } finally { h.cleanup(); }
});

test("FR-108: keyboard pin Alt+Shift+P toggles the current row", async () => {
  const h = await panel();
  try {
    await setActive(h, 12);
    // A REAL browser sends the uppercase key when Shift is held — guard that too.
    keyOn(h, "P", { altKey: true, shiftKey: true });
    await until(() => h.chrome.__tabs.get(12).pinned === true, 1500, "pinned by Alt+Shift+P");
  } finally { h.cleanup(); }
});

test("FR-104: a pointer drop below the last row moves the tab to the root level, at the end", async () => {
  const h = await panel();
  try {
    await dnd(h, 12, 10, { mode: "into" });
    await until(() => h.svc.store.get(12).parentId === 10, 1500, "12 under 10");
    // Drag a NON-tail root to the empty zone below every row. (Dragging the very
    // last row onto the tail is a no-op by design — it is already last.)
    const last = h.rows()[h.rows().length - 1];
    const y = last.getBoundingClientRect().bottom + 4;
    const P = (type, x, yy) => h.win.document.dispatchEvent(new h.win.PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 5, pointerType: "mouse", button: 0, clientX: x, clientY: yy }));
    assert.equal(h.svc.store.get(10).parentId, null, "fixture: 10 is a root");
    const src = h.rowOf(10);
    await h.tick(0);
    const sr = src.getBoundingClientRect();
    src.dispatchEvent(new h.win.PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 5, pointerType: "mouse", button: 0, clientX: 100, clientY: sr.top + 10 }));
    await h.tick(0);
    P("pointermove", 100, sr.top + 20);
    await h.tick(0);
    P("pointermove", 100, y);
    await h.tick(0);
    const marked = h.treeEl.className + "|" + (h.rows()[h.rows().length - 1].dataset.dropmode || "none");
    assert.ok(h.treeEl.classList.contains("drop-tail"), "tail highlight while over the empty zone (" + marked + ")");
    P("pointerup", 100, y);
    // DFS paint: the moved root 10 goes to the tail of the root level, its own
    // child 12 keeps following it
    await until(() => { const o = ids(h.rows()); return o[0] === 11 && o.indexOf(10) > o.indexOf(14); },
      1500, "10 moved from the head of the root level to its tail");
    assert.equal(h.svc.store.get(10).parentId, null, "still a root");
  } finally { h.cleanup(); }
});
test("FR-108: a child under 'Tabs from X' moves by keyboard among the ROOT level, not the virtual node", async () => {
  const h = await panel();
  try {
    await h.svc.cmdMoveTab({ tabId: 13, parentId: 12, windowId: 1 });
    await h.svc.cmdPinTab(12, true); // the row pin button is gone (menu/keyboard only)
    await until(() => h.chrome.__tabs.get(12).pinned === true, 1500, "12 pinned");
    const vid = -2000000 - 12;
    await until(() => h.rowOf(vid), 1500, "synthetic row");
    // 14 is a root, 13 hangs under the virtual row: Alt+O must re-apply against
    // the real tree (parentId null = root level), never parentId = -1000012
    await setActive(h, 13);
    const moves = h.requestsOf("MoveTab");
    keyOn(h, "o", { altKey: true });
    await until(() => h.requestsOf("MoveTab").length > moves.length, 1500, "MoveTab sent");
    const mv = h.requestsOf("MoveTab").at(-1);
    assert.equal(mv.parentId, null, "keyboard move of a pinned-tab child targets the root level");
    await until(() => h.svc.store.get(13).parentId === null, 1500, "13 became a root via keyboard");
  } finally { h.cleanup(); }
});

// FR-108 (user 2026-12-23): "Tabs from X" was a black hole — every drop was
// silently rejected and the row could not be closed at all.
async function panelWithPinnedChild() {
  const h = await panel();
  // real tree: 13 is a child of 12, then 12 gets pinned -> virtual row appears
  await h.svc.cmdMoveTab({ tabId: 13, parentId: 12, windowId: 1 });
  await h.svc.cmdPinTab(12, true);
  const vid = -2000000 - 12;
  await until(() => h.rowOf(vid), 1500, "synthetic row");
  return { h, vid };
}

test("FR-108: an edge drop on the 'Tabs from X' row lands at ROOT level before the block", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    // the tree paints in root order; the block sits where the pinned tab lived.
    // 14 is a root at the tail: an edge drop must land it DIRECTLY above the block.
    const r = await pdnd(h, 14, vid, { mode: "before" });
    assert.equal(r.mode, "before", "the virtual row's top edge is a real drop zone now");
    await until(() => h.svc.store.get(14).parentId === null, 1500, "14 stays a root");
    await until(() => {
      const o = ids(h.rows());
      return o.indexOf(14) >= 0 && o.indexOf(14) + 1 === o.indexOf(vid);
    }, 1500, "14 renders directly above the pinned block");
  } finally { h.cleanup(); }
});

test("FR-108 (user 2026-12-23): the synthetic row never enters the selection — a stale fake id in a drag batch poisoned it with 'Move failed'", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    // ctrl+click on the synthetic row: it is a view fiction, not a draggable tab
    h.rowOf(vid).dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(10, 10, { ctrlKey: true })));
    await h.tick(120);
    assert.equal(h.rowOf(vid).className.includes("selected"), false, "the fake row must not paint as selected");
    // Alt+A (select all) then Ctrl+A both must skip it as well
    keyOn(h, "a", { altKey: true }); await h.tick(120);
    assert.equal(h.rowOf(vid).className.includes("selected"), false, "select-all must skip the fake row");
    // and a normal drag still works with the block on screen
    const r = await pdnd(h, 14, 10, { mode: "into" });
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(14).parentId === 10, 1500, "14 child of 10");
    assert.equal(h.requestsOf("MoveTab").some((q) => q.tabId === vid), false, "no MoveTab may carry the fake id");
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): a second 'before the block' drop lands on the shown line (directly above the block), never stacked invisibly, no ordinal tie", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    let r = await pdnd(h, 14, vid, { mode: "before" });
    assert.equal(r.mode, "before");
    await until(() => h.svc.store.get(14).parentId === null, 1500, "14 parked above the block");
    await h.tick(120); // repaint must settle before the next grab (rowOf needs fresh DOM)
    r = await pdnd(h, 11, vid, { mode: "before" });   // 11 is a root in this fixture
    assert.equal(r.mode, "before");
    await until(() => h.svc.store.get(11).parentId === null, 1500, "11 parked too");
    await until(() => {
      const o = ids(h.rows());
      return o.indexOf(14) >= 0 && o.indexOf(11) + 1 === o.indexOf(vid); // 11 on the AIMED line, directly above the block
    }, 1500, "second before-drop must land directly above the block: " + ids(h.rows()).join(","));
    const o = ids(h.rows());
    assert.ok(o.indexOf(14) < o.indexOf(11), "earlier parked row stays above the newer one");
    const ords = new Set([13, 14, 11, 10].map((k) => h.svc.store.get(k).ordinal));
    assert.equal(ords.size, 4, "no ordinal ties between parked rows and roots: " + [...ords].join(","));
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): releasing a tab ON ITSELF is a silent no-op, not a 'Move failed' poison", async () => {
  const h = await panel();
  try {
    const before = h.requestsOf("MoveTab").length;
    const r = await pdnd(h, 13, 13, { mode: "into" }); // press, move, release on its own row
    await h.tick(150);
    assert.equal(h.requestsOf("MoveTab").length, before, "self-drop must not send any move");
    assert.equal([...h.doc.querySelectorAll(".notice,#notice")].some((n) => /Move failed/.test(n.textContent)), false,
      "no failure toast for a cancelled self-drop");
    assert.ok(h.svc.store.get(13), "the tab is intact");
    void r;
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): the drop target resolves at RELEASE — a lost final pointermove cannot drop onto a stale row", async () => {
  const h = await panel(); const { win, rowOf, tick } = h;
  try {
    const y = (el) => 10 + [...el.parentNode.children].filter((c) => c.classList.contains("row")).indexOf(el) * 20 + 10;
    const src = rowOf(13), mid = rowOf(10), dst = rowOf(11);
    const P = (t, y2) => win.document.dispatchEvent(new win.PointerEvent(t, {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: "mouse", button: 0, clientX: 100, clientY: y2 }));
    src.dispatchEvent(new win.PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 9, pointerType: "mouse", button: 0, clientX: 100, clientY: y(src) }));
    await tick(0);
    P("pointermove", y(mid)); // the last move Chromium delivers...
    await tick(0);
    P("pointerup", y(dst));   // ...but the pointer is actually released over ANOTHER row
    await until(() => h.svc.store.get(13).parentId === 11, 1500, "13 must follow the release point, not the stale move");
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): edge autoscroll dies with the gesture — no zombie interval dragging the list to the top", async () => {
  const h = await panel(); const { win, rowOf, tick } = h;
  try {
    const tree = h.doc.getElementById("tree");
    const src = rowOf(13);
    const y = (el) => 10 + [...el.parentNode.children].filter((c) => c.classList.contains("row")).indexOf(el) * 20 + 10;
    const P = (t, y2) => win.document.dispatchEvent(new win.PointerEvent(t, {
      bubbles: true, cancelable: true, pointerId: 8, pointerType: "mouse", button: 0, clientX: 100, clientY: y2 }));
    src.dispatchEvent(new win.PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 8, pointerType: "mouse", button: 0, clientX: 100, clientY: y(src) }));
    await tick(0);
    P("pointermove", y(src) - 8);      // arm the drag
    await tick(0);
    P("pointermove", 12);              // hover the TOP edge band -> autoscroll must start
    tree.scrollTop = 100;              // reading position
    const during = tree.scrollTop;
    await tick(80);                    // if the loop runs, it eats 8px/16ms
    assert.ok(Math.abs(tree.scrollTop - during) > 1, "autoscroll should be active mid-drag (sanity of the setup)");
    P("pointerup", 12);                // release INSIDE the top band — the historic zombie trigger
    tree.scrollTop = 100;              // the user scrolls back, annoyed
    const t0 = tree.scrollTop;
    await tick(120);                   // 7+ interval periods
    assert.equal(tree.scrollTop, t0, "no interval may outlive the drag — the list snapped to the top by itself");
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): when the LAST child leaves the block, parked rows keep the promised TOP position", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    // 13 is the only child in this fixture; park a root row above the block first
    await pdnd(h, 14, vid, { mode: "before" });
    await until(() => h.svc.store.get(14).parentId === null, 1500, "14 parked");
    await h.tick(120);
    const r = await pdnd(h, 13, vid, { mode: "before" }); // the last child: the block dies
    assert.equal(r.mode, "before");
    await until(() => !ids(h.rows()).includes(vid), 1500, "block gone with its last child");
    await h.tick(120);
    const o = ids(h.rows());
    assert.ok(o.indexOf(14) < o.indexOf(13), "14 must stay above 13 (the line was aimed top-down): " + o.join(","));
    assert.ok(o.indexOf(14) <= 1 && o.indexOf(13) <= 2,
      "parked rows keep the top of the list, they must not sink to the ordinal tail: " + o.join(","));
  } finally { h.cleanup(); }
});

test("FR-214 (user 2026-12-25): a drop aimed at the block line is NEVER swallowed when the snapshot killed the row one frame earlier", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    // The race in production: releasing the LAST child above the block kills the
    // synthetic row via snapshot BEFORE the click path resolves — the drop used to
    // die in `if (!tnode) return;` silently: "sometimes nothing happens".
    h.svc.store.remove(vid, "liberate"); // the block node is gone from the model
    await h.tick(60);
    assert.ok(!h.svc.store.get(vid), "precondition: the row node is dead");
    await h.win.__ttApplyDrop([14], vid, "before"); // user releases on the remembered line
    await until(() => h.svc.store.get(14).parentId === null, 1500,
      "a parked drop on a vanished block row must still land at the root level");
    await h.tick(120);
    const o = ids(h.rows());
    assert.ok(o.indexOf(14) <= 1, "the parked row must sit at the promised top, got: " + o.join(","));
  } finally { h.cleanup(); }
});

test("FR-108: the centre drop on 'Tabs from X' joins the block (parent = the pinned tab)", async () => {
  const { h, vid } = await panelWithPinnedChild();
  try {
    const r = await pdnd(h, 14, vid, { mode: "into" });
    assert.equal(r.mode, "into");
    await until(() => h.svc.store.get(14).parentId === 12, 1500, "14 joined the pinned tab's subtree");
  } finally { h.cleanup(); }
});

test("FR-108 (user 2026-12-23): X on an EXPANDED 'Tabs from X' frees the tabs, kills nothing (identical to a normal tab)", async () => {
  const { h, vid } = await panelWithPinnedChild();
  const log = [];
  h.win.confirm = (msg) => { log.push(msg); return true; };
  try {
    const close = h.rowOf(vid).querySelector(".close");
    assert.ok(close && !close.hidden, "the synthetic row has a working X now");
    await h.clickEl(close);
    await h.tick(200);
    assert.equal(log.length, 0, "expanded children: no confirm, same as any tab row");
    assert.ok(h.chrome.__tabs.has(13), "wave-8 contract: a plain close destroys NOTHING");
    await until(() => h.svc.store.get(13).parentId === null, 1500, "the block tab freed to the window level");
    // user 2026-12-23 ("its children flew to the END"): freed tabs take the BLOCK's
    // slot (it was first) — never the tail of the root list
    await until(() => ids(h.rows())[0] === 13, 1500, "freed 13 must render FIRST, where the block was: " + ids(h.rows()).join(","));
    assert.ok(h.chrome.__tabs.has(12) && h.chrome.__tabs.get(12).pinned, "the pinned owner survives");
    await until(() => !h.rowOf(vid), 1500, "the empty block disappears");
  } finally { h.cleanup(); }
});

test("FR-108: X on a COLLAPSED 'Tabs from X' asks, then closes the block (owner survives)", async () => {
  const { h, vid } = await panelWithPinnedChild();
  const log = [];
  h.win.confirm = (msg) => { log.push(msg); return true; };
  try {
    await h.clickEl(h.rowOf(vid).querySelector(".twisty")); // collapse the block
    await until(() => !h.rowOf(13), 1500, "block children hidden");
    await h.clickEl(h.rowOf(vid).querySelector(".close"));
    await until(() => log.length === 1, 1500, "confirm asked for the hidden package");
    assert.match(log[0], /1 tab opened from this pinned tab/, `confirm text: ${log[0]}`);
    await until(() => !h.chrome.__tabs.has(13), 1500, "the block closed");
    assert.ok(h.chrome.__tabs.has(12), "the pinned tab itself stays open");
    assert.equal(h.chrome.__tabs.get(12).pinned, true, "still pinned");
    await until(() => !h.rowOf(vid), 1500, "the empty synthetic row disappears");
  } finally { h.cleanup(); }
});

test("FR-108: declining the COLLAPSED block close asks and closes nothing", async () => {
  const { h, vid } = await panelWithPinnedChild();
  const log = [];
  h.win.confirm = (msg) => { log.push(msg); return false; };
  try {
    await h.clickEl(h.rowOf(vid).querySelector(".twisty")); // collapse the block
    await until(() => !h.rowOf(13), 1500, "block children hidden");
    await h.clickEl(h.rowOf(vid).querySelector(".close"));
    await until(() => log.length === 1, 1500, "confirm asked");
    await h.tick(150);
    assert.ok(h.chrome.__tabs.has(13), "nothing was closed on decline");
    assert.equal(h.requestsOf("CloseDescendants").length, 0, "no close command left the panel");
  } finally { h.cleanup(); }
});
