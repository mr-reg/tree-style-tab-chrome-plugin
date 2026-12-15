// Property tests for ordering: a plan applied to any permutation must yield DFS,
// and must do nothing when the order is already correct.
import test from "node:test";
import assert from "node:assert/strict";
import { TreeStore } from "../../src/core/store.js";
import { computeMovePlan } from "../../src/core/order.js";

function rnd(n) { return Math.floor(Math.random() * n); }

function randomTree(windowId, size) {
  const s = new TreeStore();
  const ids = [];
  for (let i = 1; i <= size; i++) {
    const parent = ids.length && rnd(3) === 0 ? ids[rnd(ids.length)] : null;
    s.addTab(i, { parentId: parent, windowId, ordinal: i });
    ids.push(i);
  }
  return s;
}

function dfs(store, windowId) {
  const out = [];
  const push = (id) => { const n = store.get(id); if (!n) return;
    if (n.kind === "tab") out.push(id); for (const c of store.childrenOf(id)) push(c); };
  for (const r of store.roots(windowId)) push(r);
  return out;
}

function simulate(order, plan) {
  const a = [...order];
  for (const m of plan) {
    for (const id of m.tabIds) {
      const i = a.indexOf(id); if (i < 0) continue;
      a.splice(i, 1); a.splice(Math.min(m.index, a.length), 0, id);
    }
  }
  return a;
}

test("fuzz: the plan always converges to DFS in at most N moves", () => {
  for (let iter = 0; iter < 300; iter++) {
    const size = 1 + rnd(30);
    const s = randomTree(1, size);
    const want = dfs(s, 1);
    const shuffled = [...want];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = rnd(i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const tabs = shuffled.map((id, index) => ({ id, index, windowId: 1, pinned: false }));
    const plan = computeMovePlan(s, tabs, 1);
    assert.ok(plan.length <= size, `plan longer than N: ${plan.length} > ${size}`);
    assert.deepEqual(simulate(shuffled, plan), want, `iter ${iter}`);
  }
});

test("fuzz: correct order -> empty plan", () => {
  for (let iter = 0; iter < 100; iter++) {
    const s = randomTree(1, 1 + rnd(20));
    const want = dfs(s, 1);
    const tabs = want.map((id, index) => ({ id, index, windowId: 1, pinned: false }));
    assert.deepEqual(computeMovePlan(s, tabs, 1), []);
  }
});

test("fuzz: with a pinned prefix", () => {
  for (let iter = 0; iter < 100; iter++) {
    const s = randomTree(1, 1 + rnd(15));
    const want = dfs(s, 1);
    const pinned = want.slice(0, 2).filter(() => Math.random() > 0.5);
    const rest = want.filter((id) => !pinned.includes(id));
    for (let i = rest.length - 1; i > 0; i--) { const j = rnd(i + 1); [rest[i], rest[j]] = [rest[j], rest[i]]; }
    const order = [...pinned, ...rest];
    const tabs = order.map((id, index) => ({ id, index, windowId: 1, pinned: pinned.includes(id) }));
    const plan = computeMovePlan(s, tabs, 1);
    const after = simulate(order, plan);
    assert.deepEqual(after, [...pinned, ...want.filter((id) => !pinned.includes(id))]);
    const expectedTarget = [...pinned, ...want.filter((id) => !pinned.includes(id))];
    assert.deepEqual(after, expectedTarget);
    for (const m of plan) assert.ok(m.index >= pinned.length);
  }
});
