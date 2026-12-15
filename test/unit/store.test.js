import test from "node:test";
import assert from "node:assert/strict";
import { TreeStore } from "../../src/core/store.js";

const T = (s, id, parentId = null, windowId = 1, ordinal = id) => s.addTab(id, { parentId, windowId, ordinal });

test("addTab/roots/children/depth", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 1); T(s, 4, 2);
  assert.deepEqual(s.roots(), [1]);
  assert.deepEqual(s.childrenOf(1), [2, 3]);
  assert.deepEqual(s.childrenOf(2), [4]);
  assert.equal(s.depthOf(4), 2);
  assert.deepEqual(s.descendants(1).sort(), [2, 3, 4]);
  assert.ok(s.isDescendant(4, 1) && !s.isDescendant(1, 4));
});

test("ordinal sorts siblings", () => {
  const s = new TreeStore();
  T(s, 1); s.addTab(2, { parentId: 1, ordinal: 5 }); s.addTab(3, { parentId: 1, ordinal: 2 });
  assert.deepEqual(s.childrenOf(1), [3, 2]);
});

test("reparent: cycles are forbidden", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 2);
  assert.equal(s.reparent(1, 2), false);
  assert.equal(s.reparent(1, 3), false);
  assert.equal(s.reparent(2, null), true);
  assert.deepEqual(s.roots().sort(), [1, 2]);
  assert.equal(s.reparent(1, 999), false); // non-existent parent
});

test("remove: liberate / cascade / promote", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 1); T(s, 4, 2);
  const a = s.remove(1, "liberate");
  assert.deepEqual(a.removed, [1]);
  assert.deepEqual(a.reparented.sort(), [2, 3]);
  assert.equal(s.get(2).parentId, null);
  assert.ok(s.has(4));

  const s2 = new TreeStore();
  T(s2, 1); T(s2, 2, 1); T(s2, 3, 2);
  const b = s2.remove(1, "cascade");
  assert.deepEqual(b.removed.sort(), [1, 2, 3]);
  assert.equal(s2.size, 0);

  const s3 = new TreeStore();
  T(s3, 1); T(s3, 2, 1); T(s3, 3, 1);
  const c = s3.remove(1, "promote");
  assert.equal(c.promoted, 2);
  assert.equal(s3.get(2).parentId, null);
  assert.equal(s3.get(3).parentId, null);
});

test("group nodes: creation, children, addTab idempotence", () => {
  const s = new TreeStore();
  const g = s.createGroup({ windowId: 1 });
  assert.ok(g < 0);
  T(s, 10, g); T(s, 11, g);
  assert.deepEqual(s.childrenOf(g), [10, 11]);
  const before = s.seq;
  s.addTab(10, { parentId: g, windowId: 1, ordinal: 10 }); // no change
  assert.equal(s.seq, before);
});

test("visibleList honours collapsed", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 2); T(s, 4, 1);
  s.setCollapsed(2, true);
  const list = s.visibleList(1).map((x) => x.id);
  assert.deepEqual(list, [1, 2, 4]);
  s.setCollapsed(1, true);
  assert.deepEqual(s.visibleList(1).map((x) => x.id), [1]);
});

test("JSON round-trip + cleanup of dangling parentId", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 1);
  const json = JSON.parse(JSON.stringify(s.toJSON()));
  json.nodes.push({ id: 77, kind: "tab", parentId: 999, windowId: 1, ordinal: 0, collapsed: false });
  const s2 = TreeStore.fromJSON(json);
  assert.equal(s2.get(77).parentId, null);
  assert.deepEqual(s2.childrenOf(1).sort(), [2, 3]);
});

test("prune", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1, 2); T(s, 3, 2, 2);
  const n = s.prune((x) => x.windowId === 2);
  assert.equal(n, 2);
  assert.equal(s.has(2), false);
  assert.equal(s.get(1).parentId, null);
  assert.ok(s.has(1));
});
