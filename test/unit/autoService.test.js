import test from "node:test";
import assert from "node:assert/strict";
import { TreeService } from "../../src/bg/treeService.js";
import { fakeChrome } from "./fakes.js";

async function svcWithTree() {
  const api = fakeChrome();
  const NOW = Date.now();
  for (const [id, url, la] of [[1, "http://a/1", NOW - 3600e3], [2, "http://a/2", NOW - 3600e3], [3, "http://a/3", NOW - 3600e3]]) {
    api.__tabs.set(id, { id, windowId: 1, index: id, url, title: url, active: false });
  }
  const svc = new TreeService(api, { log: () => {} });
  await svc.ready();
  for (const [id, , la] of [[1, 0, NOW - 3600e3], [2, 0, NOW - 3600e3], [3, 0, NOW - 3600e3]]) {
    svc.live.tabs.get(id).lastAccessed = la;
    svc.live.lastAccessed.set(id, la);
    svc.store.get(id).lastAccessed = la;
  }
  svc.store.reparent(2, 1); svc.store.reparent(3, 2);
  return { api, svc, NOW };
}

test("runAutoMaintenance collapses sleeping branches", async () => {
  const { svc, NOW } = await svcWithTree();
  svc.settings.autoCollapse = { enabled: true, timeoutMin: 30, excludePinned: true, excludeAudible: true, excludeUnread: false };
  const res = await svc.runAutoMaintenance(NOW);
  assert.deepEqual(res.collapsed.sort(), [1, 2]);
  assert.ok(svc.store.get(1).collapsed && svc.store.get(2).collapsed);
  assert.ok(!svc.store.get(3).collapsed);
});

test("runAutoMaintenance pins stale tabs and spares the active branch", async () => {
  const { api, svc, NOW } = await svcWithTree();
  svc.settings.autoPin = { enabled: true, timeoutMin: 30, exclude: [] };
  svc.live.tabs.get(1).active = true; // the active tab
  const res = await svc.runAutoMaintenance(NOW);
  assert.deepEqual(res.pinned.sort(), [2, 3]);
  assert.ok(api.__tabs.get(2).pinned && api.__tabs.get(3).pinned);
  assert.ok(!api.__tabs.get(1).pinned);
});
