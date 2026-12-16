import test from "node:test";
import assert from "node:assert/strict";
import { TreeService } from "../../src/bg/treeService.js";
import { fakeChrome } from "./fakes.js";

async function svc() {
  const api = fakeChrome();
  const s = new TreeService(api, { log: () => {} });
  await s.ready();
  return { api, s };
}

test("cmdNewTab position=firstChild inserts as the first child", async () => {
  const { s } = await svc();
  const p = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/p" });
  const c1 = await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c1" });
  const c2 = await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c2", position: "firstChild" });
  assert.equal(s.store.get(c2.id).parentId, p.id);
  // index c2 < index c1
  const live = s.live;
  assert.ok(live.get(c2.id).index < live.get(c1.id).index);
});

test("cmdNewTab position=independent ignores parentId", async () => {
  const { s } = await svc();
  const p = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/p" });
  const c = await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c", position: "independent" });
  assert.equal(s.store.get(c.id).parentId, null);
});

test("reload/unload/pin apply across the subtree", async () => {
  const { api, s } = await svc();
  const p = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/p" });
  const c = await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c" });
  assert.equal(await s.cmdReloadTree(p.id), 2);
  const pinned = await s.cmdPinTree(p.id, true);
  assert.equal(pinned, 2);
  assert.ok(api.__tabs.get(p.id).pinned && api.__tabs.get(c.id).pinned);
  // unload: c is active so it is left alone, p gets unloaded
  assert.equal(await s.cmdUnloadTree(p.id), 1);
  assert.ok(api.__tabs.get(p.id).discarded && !api.__tabs.get(c.id).discarded);
});

test("cmdCopyLinks returns the subtree urls", async () => {
  const { s } = await svc();
  const p = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/p" });
  await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c" });
  const links = s.cmdCopyLinks(p.id).split("\n");
  assert.deepEqual(links, ["http://a/p", "http://a/c"]);
});

test("cmdReopenClosed goes through sessions.restore", async () => {
  const { api, s } = await svc();
  api.sessions._closed = [{ tab: { entry: { url: "http://a/x" } } }, { tab: { entry: { url: "http://a/y" } } }];
  const n = await s.cmdReopenClosed(2);
  assert.equal(n, 2);
  assert.ok([...s.live.tabs.values()].some((t) => t.url === "http://a/x"));
});

test("FR-503: session backup rotation: at most 7, ring buffer", async () => {
  const { api, s } = await svc();
  s.settings.sessionBackup = true;
  await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/s" });
  await s._saveNow(); // the snapshot should hold at least one node
  for (let i = 0; i < 10; i++) await s._rotateSessionBackups(Date.UTC(2026, 0, 1 + i));
  const list = await s.cmdListSessionBackups();
  assert.equal(list.length, 7);
  assert.ok(list[0].key > list[6].key);
  const ok = await s.cmdRestoreSessionBackup(list[0].key);
  assert.ok(ok);
});

test("import merge adds nodes under new ids and leaves live ones alone", async () => {
  const { s } = await svc();
  const live = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/live" });
  const snap = { version: 1, windows: [{ ordinal: 1, nodes: [
    { id: 91, kind: "tab", url: "http://imp/1", title: "i1", ordinal: 0, parentId: 90 },
    { id: 92, kind: "tab", url: "http://imp/2", title: "i2", ordinal: 1, parentId: null },
    { id: -5, kind: "group", title: "ImpGroup", ordinal: 2, parentId: null },
  ] }] };
  const res = await s.cmdImportSession(JSON.stringify(snap), true);
  assert.equal(res.merged, 3);
  // re-read the applied snapshot
  const raw = await s.api.storage.local.get("tree.v1");
  const nodes = raw["tree.v1"].windows.flatMap((w) => w.nodes);
  const imp1 = nodes.find((n) => n.url === "http://imp/1");
  const grp = nodes.find((n) => n.kind === "group");
  assert.ok(imp1 && imp1.parentId == null); // parent -5 lives in the same window -> re-parented further down
  const g2 = nodes.find((n) => n.id === grp.id);
  assert.ok(g2.id < 0);
  assert.ok(nodes.find((n) => n.url === "http://a/live"));
});

test("expandActiveBranch expands ancestors on activation", async () => {
  const { api, s } = await svc();
  s.settings.expandActiveBranch = true;
  const p = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/p" });
  const c = await s.cmdNewTab({ parentId: p.id, windowId: 1, url: "http://a/c" });
  s.store.setCollapsed(p.id, true);
  await api.__fire("tabs.activated", { tabId: c.id, windowId: 1 });
  assert.equal(s.store.get(p.id).collapsed, false);
});

test("collapseOthersOnActivate collapses the other branches", async () => {
  const { api, s } = await svc();
  s.settings.expandActiveBranch = true; s.settings.collapseOthersOnActivate = true;
  const a1 = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/1" });
  await s.cmdNewTab({ parentId: a1.id, windowId: 1, url: "http://a/11" });
  const b = await s.cmdNewTab({ parentId: null, windowId: 1, url: "http://a/b" });
  await s.cmdNewTab({ parentId: b.id, windowId: 1, url: "http://a/b1" });
  await api.__fire("tabs.activated", { tabId: b.id, windowId: 1 });
  assert.equal(s.store.get(a1.id).collapsed, true);
});

test("storage.onChanged picks up settings from options", async () => {
  const { api, s } = await svc();
  assert.ok(api.storage.onChanged, "fake must expose storage.onChanged");
  const next = { ...s.settings, theme: "dark" };
  await api.__fire("storage.changed", { "settings.v1": { newValue: next } }, "sync");
  assert.equal(s.settings.theme, "dark");
});

test("tear off group to popup (FR-120)", async () => {
  const { api, s } = await svc();
  const root = await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://r/" });
  await s.cmdNewTab({ parentId: root.id, windowId: 1, url: "https://a/" });
  const deep = await s.cmdNewTab({ parentId: root.id, windowId: 1, url: "https://b/" });
  await s.cmdNewTab({ parentId: deep.id, windowId: 1, url: "https://c/" });
  const before = api.__tabs.size;
  const res = await s.cmdTearOffGroup(root.id);
  assert.equal(res.moved, 4, "whole subtree including deep levels");
  assert.equal(api.__lastPopup.urls.length, 4);
  assert.equal(api.__tabs.size, before - 4, "source tabs removed");
  assert.ok(!s.store.has(root.id), "store cleaned via remove cascade");
  const undo = await s.cmdUndoClose();
  assert.ok(Array.isArray(undo) && undo.length >= 4, "undo restores torn-off tabs");
  assert.equal(api.__tabs.size, 4);
});

test("close below (FR-116): legacy native-index fallback still works", async () => {
  const { s } = await svc();
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await s.cmdNewTab({ parentId: null, windowId: 1, url: `https://x${i}/` })).id);
  const res = await s.cmdCloseBelow(ids[1]);
  assert.equal(res.closed, 2);
});

test("close below (FR-116, user 2026-12-16): closes the PANEL-GIVEN ids, i.e. tree order, not strip order", async () => {
  const { api, s } = await svc();
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await s.cmdNewTab({ parentId: null, windowId: 1, url: `https://x${i}/` })).id);
  // tree was reordered (drag): the visible order is x0, x2, x1, x3 while the native
  // strip still reads x0,x1,x2,x3. The panel resolves "below x2" = [x1, x3] and sends it.
  const res = await s.cmdCloseBelow(ids[2], [ids[1], ids[3]]);
  assert.equal(res.closed, 2);
  assert.ok(!api.__tabs.has(ids[1]) && !api.__tabs.has(ids[3]), "listed tabs closed");
  assert.ok(api.__tabs.has(ids[0]), "the row ABOVE the anchor survives even if its native index is below");
  assert.ok(api.__tabs.has(ids[2]), "the anchor survives");
});

test("close below: pinned, foreign-window and dead ids in the list are never closed", async () => {
  const { api, s } = await svc();
  const a = (await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://a/" })).id;
  const b = (await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://b/" })).id;
  const p = (await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://p/" })).id;
  await s.cmdPinTab(p, true);
  const w2 = (await s.cmdNewTab({ parentId: null, windowId: 2, url: "https://w2/" })).id;
  const res = await s.cmdCloseBelow(a, [b, p, w2, 999999]);
  assert.equal(res.closed, 1, "only the live unpinned same-window tab");
  assert.ok(!api.__tabs.has(b));
  assert.ok(api.__tabs.has(p) && api.__tabs.has(w2));
});

test("close below: threshold asks first, confirmed closes (same contract as Close others)", async () => {
  const { api, s } = await svc();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await s.cmdNewTab({ parentId: null, windowId: 1, url: `https://t${i}/` })).id);
  s.settings.closeConfirmThreshold = 2;
  const r = await s.cmdCloseBelow(ids[0], [ids[1], ids[2]]);
  assert.deepEqual(r, { needConfirm: true, impact: 2 });
  const r2 = await s.cmdCloseBelow(ids[0], [ids[1], ids[2]], true);
  assert.equal(r2.closed, 2);
  assert.ok(api.__tabs.has(ids[0]) && !api.__tabs.has(ids[1]));
});

test("close below: undo restores the closed set (FR-115)", async () => {
  const { api, s } = await svc();
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push((await s.cmdNewTab({ parentId: null, windowId: 1, url: `https://u${i}/` })).id);
  await s.cmdCloseBelow(ids[0], [ids[1], ids[2]]);
  assert.ok(!api.__tabs.has(ids[1]) && !api.__tabs.has(ids[2]));
  const back = await s.cmdUndoClose();
  assert.ok(Array.isArray(back) && back.length === 2, "two tabs come back");
});

test("empty group auto-closes (FR-109)", async () => {
  const { s } = await svc();
  const gid = await s.cmdNewGroup({ windowId: 1, title: "G" });
  const t = await s.cmdNewTab({ parentId: gid, windowId: 1, url: "https://k/" });
  assert.ok(s.store.has(gid));
  await s.cmdCloseTab({ tabId: t.id });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(!s.store.has(gid), "group vanished with last child");
});

test("OpenFolderAsTree builds a tree from bookmarks", async () => {
  const { api, s } = await svc();
  api.__bmTree = [{ id: "0", children: [{ id: "1", title: "bar", children: [
    { id: "f1", title: "Docs", children: [ { id: "b1", title: "MDN", url: "https://mdn.dev" } ] },
    { id: "b2", title: "News", url: "https://news.dev" },
  ] }] }];
  const root = await s.cmdOpenFolderAsTree("1", 1);
  const kids = s.store.childrenOf(root).map((id) => { const c = s.store.get(id);
    return c.kind === "group" ? "g:" + c.title : "t:" + s.live.get(id).url; });
  assert.ok(kids.includes("g:Docs"), kids.join());
  assert.ok(kids.includes("t:https://news.dev"), kids.join());
  const docsId = s.store.childrenOf(root).find((id) => s.store.get(id).kind === "group");
  const docs = s.store.childrenOf(docsId).filter((id) => s.store.get(id).kind === "tab");
  assert.equal(docs.length, 1);
  assert.equal(s.live.get(docs[0]).url, "https://mdn.dev");
});

test("cycle native group collapse (FR-601)", async () => {
  const { api, s } = await svc();
  const a = await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://n1/" });
  const b = await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://n2/" });
  const gid = await s.cmdCreateNativeGroup({ tabIds: [a.id, b.id], windowId: 1 });
  api.__groups.set(gid, { id: gid, title: "", color: "grey", collapsed: false, windowId: 1 });
  s.live.nativeGroups.set(gid, { id: gid, title: "", color: "grey", collapsed: false, windowId: 1 });
  const liveA = s.live.get(a.id); liveA.nativeGroupId = gid;
  const ok1 = await s.cmdCycleNativeGroup({ id: a.id });
  assert.equal(ok1, true);
  assert.equal((await api.tabGroups.get(gid)).collapsed, true, "collapsed after first cycle");
  await s.cmdCycleNativeGroup({ id: a.id });
  assert.equal((await api.tabGroups.get(gid)).collapsed, false, "expanded after second cycle");
  const okNone = await s.cmdCycleNativeGroup({ id: 99999 });
  assert.equal(okNone, false, "tab outside any group -> false");
});

test("FR-506: BookmarkTree / BookmarkTreeAsFolders write the subtree to bookmarks (fake bookmarks)", async () => {
  const { api, s } = await svc();
  const created = [];
  api.bookmarks.create = async (b) => { created.push(b); return { id: "bm" + created.length, ...b }; };
  const p1 = await s.cmdNewTab({ parentId: null, windowId: 1, url: "https://ex.test/1" });
  const c1 = await s.cmdNewTab({ parentId: p1.id, windowId: 1, url: "https://ex.test/2" });
  // leaf: a single bookmark
  assert.equal(await s.cmdBookmarkTree({ tabId: c1.id }), true);
  assert.ok(created.some((b) => b.url === "https://ex.test/2"), "child bookmark created");
  created.length = 0;
  // subtree as folders: folder + nested folder
  const ok = await s.cmdBookmarkTreeAsFolders(p1.id);
  assert.ok(ok, "eksport ok");
  const folders = created.filter((b) => !b.url);
  const leaves = created.filter((b) => b.url);
  // TST contract: a tab with children = folder (its url is dropped on purpose), a leaf = bookmark
  assert.ok(folders.length >= 2, "folders should be TreeTab + branch: " + JSON.stringify(folders.map((f) => f.title)));
  assert.ok(leaves.some((b) => b.url === "https://ex.test/2"), "leaf child saved as a bookmark");
  // non-http tabs are skipped
  const n = await s.cmdNewTab({ parentId: null, windowId: 1, url: "chrome://settings" });
  assert.equal(await s.cmdBookmarkTree({ tabId: n.id }), null, "no http scheme -> null");
});
