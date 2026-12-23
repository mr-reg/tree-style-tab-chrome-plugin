// TreeService tests on top of a fake chrome (M1b).
import test from "node:test";
import assert from "node:assert/strict";
import { TreeService } from "../../src/bg/treeService.js";
import { fakeChrome } from "./fakes.js";

async function makeService(api) {
  // three tabs up front
  const t1 = { id: 1, windowId: 1, index: 0, url: "https://a.ru", title: "A", active: false };
  const t2 = { id: 2, windowId: 1, index: 1, url: "https://b.ru", title: "B", active: false };
  const t3 = { id: 3, windowId: 1, index: 2, url: "https://c.ru", title: "C", active: true };
  for (const t of [t1, t2, t3]) api.__tabs.set(t.id, { ...t });
  const svc = new TreeService(api, { log: () => {} });
  await svc.ready();
  return svc;
}

test("init: a flat tree from live tabs, panel snapshot", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  assert.deepEqual(svc.store.roots(1), [1, 2, 3]);
  const snap = svc.snapshot(1);
  assert.equal(snap.tabs.length, 3);
  assert.equal(snap.tree.nodes.length, 3);
});

test("treatOpenedTabsAsChildren: newTab from a parent becomes a child", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const created = { id: 50, windowId: 1, index: 3, url: "https://d.ru", title: "D", active: true, openerTabId: 2 };
  api.__tabs.set(50, { ...created });
  await api.__fire("tabs.created", created);
  assert.equal(svc.store.get(50).parentId, 2);
});

// FR-119/400 bug (Helium fork): the browser's own "new tab" (Ctrl+T / "+") arrives
// WITH openerTabId set. It is a top-level user action — it must stay a ROOT,
// while a real "opened from a tab" (the test above) still nests.
test("browser new-tab (chrome://newtab) with opener stays a ROOT", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const created = { id: 51, windowId: 1, index: 3, url: "", pendingUrl: "chrome://newtab/", active: true, openerTabId: 3 };
  api.__tabs.set(51, { ...created });
  await api.__fire("tabs.created", created);
  assert.equal(svc.store.get(51).parentId, null);
});

test("browser new-tab url already committed also stays a ROOT", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const created = { id: 52, windowId: 1, index: 3, url: "chrome://newtab/", active: true, openerTabId: 2 };
  api.__tabs.set(52, { ...created });
  await api.__fire("tabs.created", created);
  assert.equal(svc.store.get(52).parentId, null);
});

test("target=_blank with about:blank start still nests (not a new-tab page)", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const created = { id: 53, windowId: 1, index: 3, url: "", pendingUrl: "about:blank", active: true, openerTabId: 2 };
  api.__tabs.set(53, { ...created });
  await api.__fire("tabs.created", created);
  assert.equal(svc.store.get(53).parentId, 2);
});

test("SetParent + mirrored tabs.move (D1)", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 1, windowId: 1 });
  assert.equal(svc.store.get(3).parentId, 1);
  const moves = [];
  api.on("tabs.moved", (id, info) => moves.push([id, info.toIndex]));
  const n = await svc.mirrorOrder(1); // DFS 1,3,2 -> tab 3 moves to index 1
  assert.equal(n, 1);
});

test("echo: our own move does not re-parent the tree", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  svc.echo.expect([3], 1);
  const before = svc.store.get(3).parentId;
  svc._onMoved(3, { windowId: 1, toIndex: 1 });
  assert.equal(svc.store.get(3).parentId, before);
});

test("manual move: the left neighbour becomes the parent", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  // tabs: 1,2,3 ; move 3 to position 1 (between 1 and 2)
  const arr = [...api.__tabs.values()].sort((a, b) => a.index - b.index);
  const t3 = api.__tabs.get(3);
  arr.splice(arr.findIndex((t) => t.id === 3), 1);
  arr.splice(1, 0, t3);
  arr.forEach((t, i) => { t.index = i; });
  svc._onMoved(3, { windowId: 1, toIndex: 1 });
  assert.equal(svc.store.get(3).parentId, 1);
});

test("CloseTree cascade: closes the subtree, children go to undo, successor = parent", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: 1, windowId: 1 });
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 2, windowId: 1 });
  const res = await svc.handle({ m: "CloseTree", tabId: 1, mode: "cascade" });
  assert.equal(res.closed, 3);
  assert.equal(api.__tabs.size, 0);
  assert.equal(svc.undoStack.length, 1);
});

test("CloseTree liberate: children survive", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 1, windowId: 1 });
  const res = await svc.handle({ m: "CloseTree", tabId: 1, mode: "liberate" });
  assert.equal(res.closed, 1);
  assert.ok(api.__tabs.has(3));
  assert.equal(svc.store.get(3).parentId, null);
});

test("groups: NewGroup + a child + RenameGroup", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const gid = await svc.handle({ m: "NewGroup", windowId: 1, title: "Work" });
  assert.ok(gid < 0);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: gid, windowId: 1 });
  assert.deepEqual(svc.store.childrenOf(gid), [2]);
  await svc.handle({ m: "RenameGroup", groupId: gid, title: "Reading" });
  assert.equal(svc.store.get(gid).title, "Reading");
});

test("a cycle reparent is rejected", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: 1, windowId: 1 });
  await assert.rejects(() => svc.handle({ m: "SetParent", tabId: 1, parentId: 2, windowId: 1 }));
});

test("save -> reload: the snapshot survives a 'restart' and matches back", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: 1, windowId: 1 });
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 2, windowId: 1 });
  await svc._saveNow();
  // "restart": a new service on the same storage, but DIFFERENT tab ids
  const saved = structuredClone(api.storage.local._d);
  const api2 = fakeChrome();
  api2.storage.local._d = saved;
  api2.__tabs.clear();
  for (const [oldId, url] of [[1, "https://a.ru"], [2, "https://b.ru"], [3, "https://c.ru"]]) {
    api2.__tabs.set(900 + oldId, { id: 900 + oldId, windowId: 1, index: oldId - 1, url, title: url, active: false });
  }
  const svc2 = new TreeService(api2, { log: () => {} });
  await svc2.ready();
  assert.equal(svc2.store.get(902).parentId, 901);
  assert.equal(svc2.store.get(903).parentId, 902);
  assert.ok(!svc2.recoveryReport, "a full exact match stays quiet");
});

test("recovery: an unknown tab -> quarantine + report", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: 1, windowId: 1 });
  await svc._saveNow();
  const saved = structuredClone(api.storage.local._d);
  const api2 = fakeChrome();
  api2.storage.local._d = saved;
  api2.__tabs.clear();
  api2.__tabs.set(901, { id: 901, windowId: 1, index: 0, url: "https://a.ru", title: "", active: false });
  api2.__tabs.set(903, { id: 903, windowId: 1, index: 1, url: "https://stranger.ru", title: "", active: false });
  const svc2 = new TreeService(api2, { log: () => {} });
  await svc2.ready();
  assert.ok(svc2.recoveryReport && svc2.recoveryReport.length === 1);
  assert.equal(svc2.store.get(903).parentId, null);
  assert.equal(svc2.store.has(902), false);
});

test("DetachTab -> a new window, as a root", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 1, windowId: 1 });
  await svc.handle({ m: "DetachTab", tabId: 3 });
  assert.equal(svc.store.get(3).parentId, null);
});

test("Dedupe: groups of identical urls + duplicate removal", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  const dup = { id: 60, windowId: 1, index: 3, url: "https://b.ru", title: "B2", active: false };
  api.__tabs.set(60, dup);
  await api.__fire("tabs.created", dup);
  const groups = await svc.handle({ m: "Deduplicate", windowId: 1 });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].sort(), [2, 60]);
  await svc.handle({ m: "DedupeTabsActivate", tabIds: [2, 60], windowId: 1 });
  assert.ok(!api.__tabs.has(60));
  assert.ok(api.__tabs.get(2).active);
});

test("undo cascade: the hierarchy is restored (parent->children)", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetParent", tabId: 2, parentId: 1, windowId: 1 });
  await svc.handle({ m: "SetParent", tabId: 3, parentId: 2, windowId: 1 });
  await svc.handle({ m: "CloseTree", tabId: 1, mode: "cascade" });
  const restored = await svc.handle({ m: "UndoClose", count: 4 });
  assert.equal(restored.length, 3);
  // links: the 2nd is restored under the 1st, the 3rd under the 2nd
  const [r1, r2, r3] = restored;
  assert.equal(svc.store.get(r2).parentId, r1);
  assert.equal(svc.store.get(r3).parentId, r2);
  assert.ok(svc.store.get(r1).url.includes("a.ru"));
});

test("settings: setSetting persists to sync and reaches the snapshot", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  await svc.handle({ m: "SetSetting", key: "showFavicons", value: false });
  assert.equal(svc.snapshot(1).settings.showFavicons, false);
  assert.equal(api.storage.sync._d["settings.v1"].showFavicons, false);
});

test("FR-118 wave 8: plain close re-parents children to the grandparent IN PLACE (user: no scattering to root)", async () => {
  const api = fakeChrome();
  const svc = await makeService(api);
  // tree: 1 -> [2 -> [20, 21, 22]], 3 root
  svc.store.reparent(2, 1);
  svc.store.addTab(20, { parentId: 2, windowId: 1, ordinal: 20 });
  svc.store.addTab(21, { parentId: 2, windowId: 1, ordinal: 21 });
  svc.store.addTab(22, { parentId: 2, windowId: 1, ordinal: 22 });
  api.__tabs.set(20, { id: 20, windowId: 1, index: 10, url: "https://x/20" });
  api.__tabs.set(21, { id: 21, windowId: 1, index: 11, url: "https://x/21" });
  api.__tabs.set(22, { id: 22, windowId: 1, index: 12, url: "https://x/22" });
  await svc.cmdCloseTab({ tabId: 20 }); // close a CHILD tab (its parent survives)
  // close the PARENT: children must land under 1, at 2's spot — not at the root
  await svc.cmdCloseTab({ tabId: 2 });
  assert.equal(svc.store.get(21).parentId, 1, "child joins the grandparent");
  assert.equal(svc.store.get(22).parentId, 1, "child joins the grandparent");
  // dense splice renumber (fix 2026-12-23: inherited ordinals could TIE with a
  // sibling's after an FR-100 reindex and scramble the block) — assert the ORDER
  const kidsOf1 = svc.store.childrenOf(1);
  assert.deepEqual(kidsOf1, [21, 22], "children keep their place among the siblings");
  assert.ok(svc.store.get(21).ordinal < svc.store.get(22).ordinal, "child order preserved");
  // and the explicit liberate command still frees to the root (unchanged contract)
  const r = await svc.cmdCloseTree({ tabId: 1, mode: "liberate" });
  assert.ok(r.closed >= 1);
  assert.equal(svc.store.get(21).parentId, null, "CloseTree/liberate still frees");
});
