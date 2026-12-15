// DnD: FR-104 (solo/subtree, child/sibling/reorder), G-07b (external link), FR-107 (multi-drag).
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, dnd, dndLink } from "./harness.js";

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
