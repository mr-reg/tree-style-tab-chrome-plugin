// FR-801 (live find 2026-12-14): tab "ghosts" settle into the tree when
// tabs.onRemoved events get lost (MV3 SW sleep / browser restart). The auto service
// must prune nodes that are no longer alive and leave restore-guarded windows alone.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeChrome } from "./fakes.js";
import { TreeService } from "../../src/bg/treeService.js";

function svcWith(chrome) {
  return new TreeService(chrome, { log: () => {} });
}

test("FR-801: pruneOrphanTabNodes removes nodes of dead tabs", async () => {
  const chrome = fakeChrome();
  const svc = svcWith(chrome);
  await svc.ready();
  // alive: 10, 11 (window 1); the store also holds ghost 99
  for (const id of [10, 11]) {
    svc.live.tabs.set(id, { id, windowId: 1, index: id, url: `https://x${id}/`, title: `t${id}`,
      active: id === 10, pinned: false, audible: false, muted: false, groupId: -1,
      status: "complete", favIconUrl: "", nativeGroupId: 0, discarded: false });
    svc.store.addTab(id, { parentId: null, windowId: 1, ordinal: id });
  }
  svc.live.normalWindows.add(1);
  svc.store.addTab(99, { parentId: 10, windowId: 1, ordinal: 5 });
  svc._moveGuardUntil = 0;
  assert.equal(svc.store.has(99), true);
  const removed = svc.pruneOrphanTabNodes();
  assert.equal(removed, 1);
  assert.equal(svc.store.has(99), false, "ghost removed");
  assert.equal(svc.store.has(10), true);
  assert.equal(svc.store.has(11), true, "live tabs untouched");
});

test("FR-801: under the restore/onMoved guard prune deletes nothing", async () => {
  const chrome = fakeChrome();
  const svc = svcWith(chrome);
  await svc.ready();
  svc.live.normalWindows.add(1);
  svc.store.addTab(42, { parentId: null, windowId: 1, ordinal: 0 });
  svc._moveGuardUntil = Date.now() + 60_000; // restore window
  assert.equal(svc.pruneOrphanTabNodes(), 0);
  assert.equal(svc.store.has(42), true);
});

test("FR-801: foreign windows (non-normal/invisible) are not pruned", async () => {
  const chrome = fakeChrome();
  const svc = svcWith(chrome);
  await svc.ready();
  svc.live.normalWindows.add(1);
  svc.store.addTab(7, { parentId: null, windowId: 99, ordinal: 0 }); // window not in normalWindows
  assert.equal(svc.pruneOrphanTabNodes(), 0);
  assert.equal(svc.store.has(7), true);
});

test("FR-801: group nodes are never pruned (they are not tabs)", async () => {
  const chrome = fakeChrome();
  const svc = svcWith(chrome);
  await svc.ready();
  svc.live.normalWindows.add(1);
  const gid = svc.store.createGroup({ windowId: 1 });
  assert.equal(svc.pruneOrphanTabNodes(), 0);
  assert.equal(svc.store.has(gid), true, "the virtual group node is untouched");
});
