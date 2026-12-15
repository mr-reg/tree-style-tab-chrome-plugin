// FR-400 (cold start): the first `_loadAndRecover` must build the tree from
// openerTabId rather than a flat list. Real bug class: a tab with a child,
// opened before the panel connected for the first time, settled as two roots.
import test from "node:test";
import assert from "node:assert/strict";
import { fakeChrome } from "./fakes.js";
import { TreeService } from "../../src/bg/treeService.js";

function seed(api) {
  const mk = (id, index, url, openerTabId) => ({
    id, windowId: 1, index, url, title: url, active: id === 10,
    pinned: false, audible: false, muted: false, groupId: -1, status: "complete",
    favIconUrl: "", discarded: false, ...(openerTabId != null ? { openerTabId } : {}),
  });
  const list = [mk(10, 0, "https://a/"), mk(11, 1, "https://b/", 10),
                mk(12, 2, "https://c/", 11), mk(20, 3, "https://d/", 999)];
  for (const t of list) api.__tabs.set(t.id, t);
  return list;
}

test("FR-400: cold start without a snapshot honours openerTabId", async () => {
  const api = fakeChrome();
  seed(api);
  const svc = new TreeService(api, { log: () => {} });
  await svc.ready();
  assert.equal(svc.store.get(10).parentId, null);
  assert.equal(svc.store.get(11).parentId, 10, "opener became the parent");
  assert.equal(svc.store.get(12).parentId, 11, "chain 10->11->12");
  assert.equal(svc.store.get(20).parentId, null, "unknown opener -> root");
});

test("FR-400: an openerTabId cycle does not hang startup; cycle broken at the root", async () => {
  const api = fakeChrome();
  const list = seed(api);
  api.__tabs.set(10, { ...api.__tabs.get(10), openerTabId: 12 }); // 10<-11<-12<-10
  void list;
  const svc = new TreeService(api, { log: () => {} });
  await svc.ready(); // must neither hang nor throw
  for (const id of [10, 11, 12]) assert.ok(svc.store.has(id), `node ${id} is present`);
  const roots = [10, 11, 12].filter((i) => svc.store.get(i).parentId === null);
  assert.ok(roots.length >= 1, "cycle broken at the root");
});

test("FR-400: treatOpenedTabsAsChildren=false keeps everything flat", async () => {
  const api = fakeChrome();
  seed(api);
  await api.storage.sync.set({ "settings.v1": { treatOpenedTabsAsChildren: false } });
  const svc = new TreeService(api, { log: () => {} });
  await svc.ready();
  assert.equal(svc.store.get(11).parentId, null);
  assert.equal(svc.store.get(12).parentId, null);
});
