import test from "node:test";
import assert from "node:assert/strict";
import { TreeStore } from "../../src/core/store.js";
import { planClose, planSuccessor, closeImpact } from "../../src/core/policies.js";

const T = (s, id, parentId = null, ordinal = id) => s.addTab(id, { parentId, windowId: 1, ordinal });

test("planClose cascade closes the whole subtree (group children included)", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 2); T(s, 4);
  const p = planClose(s, [1], "cascade");
  assert.deepEqual(p.closeTabIds.sort(), [1, 2, 3]);
  assert.ok(s.has(2), "the plan does not mutate the store");
});

test("planClose none/liberate maps onto the store's liberate", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1);
  assert.equal(planClose(s, [1], "none").storePlan[0].mode, "liberate");
  assert.equal(planClose(s, [1], "liberate").storePlan[0].mode, "liberate");
});

test("planClose promote vs no children", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3);
  assert.equal(planClose(s, [1], "promote").storePlan[0].mode, "promote");
  assert.equal(planClose(s, [3], "promote").storePlan[0].mode, "liberate");
});

test("groupify creates a group once children reach the threshold", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 1);
  const p = planClose(s, [1], "groupify", { groupifyThreshold: 2 });
  assert.equal(p.storePlan[0].groupify, true);
  assert.deepEqual(p.closeTabIds, [1]);
});

test("a group node always closes as a cascade", () => {
  const s = new TreeStore();
  const g = s.createGroup({ windowId: 1 });
  T(s, 5, g); T(s, 6, g);
  const p = planClose(s, [g], "liberate");
  assert.deepEqual(p.closeTabIds.sort(), [5, 6]);
  assert.equal(p.storePlan[0].mode, "cascade");
});

test("planSuccessor: parent/next/prev/none", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3); T(s, 4);
  const tabs = [{ id: 1, windowId: 1, index: 0 }, { id: 2, windowId: 1, index: 1 },
                { id: 3, windowId: 1, index: 2 }, { id: 4, windowId: 1, index: 3 }];
  assert.equal(planSuccessor(s, [2], 2, tabs, "parent"), 1);
  assert.equal(planSuccessor(s, [1, 2], 2, tabs, "parent"), 3); // the parent is closed -> next
  assert.equal(planSuccessor(s, [2], 2, tabs, "next"), 3);
  assert.equal(planSuccessor(s, [2], 2, tabs, "prev"), 1);
  assert.equal(planSuccessor(s, [2], 2, tabs, "none"), null);
  assert.equal(planSuccessor(s, [1, 2, 3, 4], 2, tabs, "next"), null);
});

test("closeImpact counts tabs including descendants", () => {
  const s = new TreeStore();
  T(s, 1); T(s, 2, 1); T(s, 3, 2); T(s, 4);
  assert.equal(closeImpact(s, [1]), 3);
  assert.equal(closeImpact(s, [1, 4]), 4);
});
