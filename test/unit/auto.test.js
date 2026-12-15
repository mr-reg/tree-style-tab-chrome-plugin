import test from "node:test";
import assert from "node:assert/strict";
import { autoCollapseCandidates, autoPinCandidates } from "../../src/core/auto.js";

const T = (o) => ({ active: false, pinned: false, audible: false, muted: false,
  lastAccessed: 0, incognito: false, url: "https://x/", ...o });
const CFG = { enabled: true, timeoutMin: 30, excludePinned: true, excludeAudible: true, excludeUnread: false };
const NOW = 10_000_000_000;

test("collapse: timeoutMin=0/NaN collapses nothing (no instant collapse-all)", () => {
  const nodes = [{ id: 1, kind: "tab", parentId: null, windowId: 1, collapsed: false }];
  const tabs = new Map([[1, T({ lastAccessed: 0 })]]);
  for (const bad of [0, -5, NaN, undefined]) {
    const cfg = { ...CFG, timeoutMin: bad };
    assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg, now: NOW, windowId: 1 }), [],
      "timeoutMin=" + bad);
  }
});

test("collapse: a branch idle past the timeout is a candidate; an active descendant disqualifies it", () => {
  const nodes = [
    { id: 1, kind: "tab", parentId: null, windowId: 1, collapsed: false },
    { id: 2, kind: "tab", parentId: 1, windowId: 1, collapsed: false },
    { id: 3, kind: "tab", parentId: 2, windowId: 1, collapsed: false },
  ];
  const tabs = new Map([[1, T({ lastAccessed: NOW - 3600e3 })],
                        [2, T({ lastAccessed: NOW - 3600e3 })],
                        [3, T({ lastAccessed: NOW - 3600e3 })]]);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: CFG, now: NOW, windowId: 1 }), [1, 2]);

  tabs.set(3, T({ lastAccessed: NOW - 3600e3, active: true }));
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: CFG, now: NOW, windowId: 1 }), []);
});

test("collapse: recent activity / neverSleep / a pinned descendant all block collapsing", () => {
  const nodes = [{ id: 1, kind: "tab", parentId: null, windowId: 1, collapsed: false },
                 { id: 2, kind: "tab", parentId: 1, windowId: 1, collapsed: false }];
  let tabs = new Map([[1, T({ lastAccessed: NOW - 60e3 })], [2, T({ lastAccessed: NOW - 3600e3 })]]);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: CFG, now: NOW, windowId: 1 }), []);
  tabs = new Map([[1, T({ lastAccessed: NOW - 3600e3 })], [2, T({ lastAccessed: NOW - 3600e3, pinned: true })]]);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: CFG, now: NOW, windowId: 1 }), []);
  tabs = new Map([[1, T({ lastAccessed: NOW - 3600e3 })], [2, T({ lastAccessed: NOW - 3600e3 })]]);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, neverSleep: new Set([2]), cfg: CFG, now: NOW, windowId: 1 }), []);
});

test("collapse: disabled / no children / other window", () => {
  const nodes = [{ id: 1, kind: "tab", parentId: null, windowId: 1, collapsed: false },
                 { id: 2, kind: "tab", parentId: 1, windowId: 1, collapsed: false },
                 { id: 9, kind: "tab", parentId: null, windowId: 2, collapsed: false },
                 { id: 10, kind: "tab", parentId: 9, windowId: 2, collapsed: false }];
  const tabs = new Map([[1, T({ lastAccessed: NOW - 3600e3 })], [2, T({ lastAccessed: NOW - 3600e3 })],
                        [9, T({ lastAccessed: NOW - 3600e3 })], [10, T({ lastAccessed: NOW - 3600e3 })]]);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: { ...CFG, enabled: false }, now: NOW, windowId: 1 }), []);
  assert.deepEqual(autoCollapseCandidates({ nodes, tabs, cfg: CFG, now: NOW, windowId: 2 }), [9]);
});

test("autoPin: picks old inactive tabs, skips pinned/active/audible/excluded", () => {
  const tabs = new Map([
    [1, T({ id: 1, lastAccessed: NOW - 7200e3 })],
    [2, T({ id: 2, lastAccessed: NOW - 7200e3, pinned: true })],
    [3, T({ id: 3, lastAccessed: NOW - 7200e3, active: true })],
    [4, T({ id: 4, lastAccessed: NOW - 7200e3, audible: true })],
    [5, T({ id: 5, lastAccessed: NOW - 120e3 })],
    [6, T({ id: 6, lastAccessed: NOW - 7200e3, url: "https://mail.ru/x" })],
  ]);
  const cfg = { enabled: true, timeoutMin: 30, exclude: ["mail.ru"] };
  assert.deepEqual(autoPinCandidates({ tabs, cfg, now: NOW }), [1]);
});
