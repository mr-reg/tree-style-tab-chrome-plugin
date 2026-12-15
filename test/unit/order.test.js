import test from "node:test";
import assert from "node:assert/strict";
import { TreeStore } from "../../src/core/store.js";
import { computeMovePlan, longestIncreasingSubsequence, EchoLedger } from "../../src/core/order.js";

const build = (spec, windowId = 1) => {
  // spec: [[id, parentId], ...]
  const s = new TreeStore();
  for (const [id, p] of spec) s.addTab(id, { parentId: p ?? null, windowId, ordinal: id });
  return s;
};
const tabs = (ids, windowId = 1) => ids.map((id, index) => ({ id, index, windowId, pinned: false }));

test("LIS basics", () => {
  assert.deepEqual(longestIncreasingSubsequence([3, 1, 2]), [1, 2]);
  assert.deepEqual(longestIncreasingSubsequence([0, 1, 2]), [0, 1, 2]);
});

test("plan is empty when the order is already DFS", () => {
  const s = build([[1, null], [2, 1], [3, 1], [4, null]]);
  const plan = computeMovePlan(s, tabs([1, 2, 3, 4]), 1);
  assert.deepEqual(plan, []);
});

test("plan restores DFS from a shuffled order", () => {
  // target DFS: 1,2,3,4 (2 and 3 are children of 1)
  const s = build([[1, null], [2, 1], [3, 1], [4, null]]);
  const plan = computeMovePlan(s, tabs([4, 3, 2, 1]), 1);
  assert.ok(plan.length > 0);
  // simulate
  const finalOrder = simulate(tabs([4, 3, 2, 1]).map((t) => t.id), plan);
  assert.deepEqual(finalOrder, [1, 2, 3, 4]);
});

test("unknown tabs are neither moved to the front nor lost", () => {
  const s = build([[1, null], [2, 1]]);
  const plan = computeMovePlan(s, tabs([9, 1, 2]), 1); // 9 is outside the tree
  const finalOrder = simulate([9, 1, 2], plan);
  // DFS=1,2 ; unknown sits at the tail of the target relative order => 1,2,9
  assert.deepEqual(finalOrder, [1, 2, 9]);
});

test("pinned tabs never move: the plan indexes past the pinned block", () => {
  const s = build([[1, null], [2, 1]]);
  const t = [{ id: 100, index: 0, windowId: 1, pinned: true },
             { id: 2, index: 1, windowId: 1, pinned: false },
             { id: 1, index: 2, windowId: 1, pinned: false }];
  const plan = computeMovePlan(s, t, 1);
  for (const m of plan) assert.ok(m.index >= 1);
  const after = simulate([2, 1], plan.map((m) => ({ ...m, index: m.index - 1 })));
  assert.deepEqual(after, [1, 2]);
});

test("tabs gone from the browser are ignored by the plan", () => {
  const s = build([[1, null], [2, 1], [3, 1]]);
  const plan = computeMovePlan(s, tabs([3, 1]), 1); // 2 is dead
  const after = simulate([3, 1], plan);
  assert.deepEqual(after, [1, 3]);
});

test("EchoLedger: the expected event is consumed, a foreign one is not", () => {
  const l = new EchoLedger(1000);
  const now = 10_000;
  l.expect([5, 6], 3, now);
  assert.equal(l.consume(5, 3, now), true);
  assert.equal(l.consume(6, 7, now), true);  // a neighbouring move of the same tab is ours too
  assert.equal(l.consume(77, 3, now), false); // someone else's tab
  assert.equal(l.pending(now), true);         // the window lives for its TTL, still pending
});

test("EchoLedger: TTL", () => {
  const l = new EchoLedger(100);
  l.expect([5], 0, 1000);
  assert.equal(l.pending(1050), true);
  assert.equal(l.pending(1200), false);
  assert.equal(l.consume(5, 9, 1200), false);
});

// ---- helpers ---------------------------------------------------------------
function simulate(order, plan) {
  const a = [...order];
  for (const m of plan) {
    for (const id of m.tabIds) {
      const i = a.indexOf(id);
      if (i < 0) continue;
      a.splice(i, 1);
      a.splice(Math.min(m.index, a.length), 0, id);
    }
  }
  return a;
}
