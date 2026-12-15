import test from "node:test";
import assert from "node:assert/strict";
import { matchWindow, normUrl, snapshotFromStore, rebuildStore } from "../../src/core/recovery.js";
import { TreeStore } from "../../src/core/store.js";

const live = (id, url, index, extra = {}) =>
  ({ id, url, index, lastAccessed: 1000 + index, title: url, ...extra });
const snap = (id, url, parentId, ordinal, extra = {}) =>
  ({ id, kind: "tab", url, parentId, ordinal, collapsed: false, title: url, lastAccessed: 0, ...extra });

test("normUrl: trailing slashes/hashes", () => {
  assert.equal(normUrl("https://a.ru/x/#frag"), normUrl("https://a.ru/x/"));
  assert.equal(normUrl("https://a.ru/x"), normUrl("https://a.ru/x/"));
  assert.notEqual(normUrl("https://a.ru/x?a=1"), normUrl("https://a.ru/x?a=2"));
});

test("exact matching of unique urls + quarantine for foreign ones", () => {
  const snaps = [snap(1, "https://a.ru", null, 0), snap(2, "https://b.ru", 1, 1)];
  const l = [live(101, "https://a.ru", 0), live(102, "https://b.ru", 1), live(103, "https://new.ru", 2)];
  const r = matchWindow(snaps, l);
  assert.equal(r.stats.exact, 2);
  assert.deepEqual(r.quarantine, [103]);
  assert.equal(r.links.get(102).parentId, 101); // the parent is re-linked to a live id
  assert.equal(r.links.get(101).parentId, null);
});

test("ambiguous: smallest |Δindex| wins, nothing claimed twice", () => {
  const snaps = [snap(1, "https://g.ru/1", null, 0), snap(2, "https://g.ru/1", null, 5)];
  const l = [live(11, "https://g.ru/1", 5), live(12, "https://g.ru/1", 0)];
  const r = matchWindow(snaps, l);
  assert.equal(r.stats.heuristic, 2);
  assert.equal(r.links.get(12).snapId, 1); // ordinal0 -> index0
  assert.equal(r.links.get(11).snapId, 2);
});

test("snapshot losses are not dumped onto live tabs", () => {
  const snaps = [snap(1, "https://gone.ru", null, 0)];
  const r = matchWindow(snaps, [live(1, "https://other.ru", 0)]);
  assert.equal(r.stats.snapLost, 1);
  assert.deepEqual(r.quarantine, [1]);
});

test("snapshotFromStore -> rebuildStore preserves the hierarchy", () => {
  const s = new TreeStore();
  s.addTab(1, { windowId: 1, ordinal: 0 });
  s.nodes.get(1).url = "https://a.ru";
  s.addTab(2, { parentId: 1, windowId: 1, ordinal: 1 });
  s.nodes.get(2).url = "https://b.ru";
  s.addTab(3, { parentId: 2, windowId: 1, ordinal: 2 });
  s.nodes.get(3).url = "https://c.ru";

  const snapshot = snapshotFromStore(s);
  const snapsByWindow = new Map(snapshot.windows.map((w) => [w.ordinal, w.nodes]));
  // "after restart": different ids, same order and urls
  const l = [live(501, "https://a.ru", 0, { windowId: 9 }),
             live(502, "https://b.ru", 1, { windowId: 9 }),
             live(503, "https://c.ru", 2, { windowId: 9 })];
  const out = rebuildStore(l, snapsByWindow);
  assert.equal(out.store.get(502).parentId, 501);
  assert.equal(out.store.get(503).parentId, 502);
  assert.equal(out.totalStats.exact, 3);
});

test("rebuildStore: a group node survives the restart (children re-attach)", () => {
  const s = new TreeStore();
  const g = s.createGroup({ windowId: 1, title: "Work" });
  s.nodes.get(g).ordinal = 0;
  for (const [id, url, ord] of [[1, "https://a.ru", 1], [2, "https://b.ru", 2]]) {
    s.addTab(id, { parentId: g, windowId: 1, ordinal: ord });
    s.nodes.get(id).url = url; s.nodes.get(id).title = url;
  }
  const snapshot = snapshotFromStore(s);
  const snapsByWindow = new Map(snapshot.windows.map((w) => [w.ordinal, w.nodes]));
  const l = [live(501, "https://a.ru", 0, { windowId: 9 }),
             live(502, "https://b.ru", 1, { windowId: 9 })];
  const out = rebuildStore(l, snapsByWindow);
  const g2 = [...out.store.nodes.values()].find((n) => n.kind === "group");
  assert.ok(g2, "the group was recreated");
  assert.equal(g2.title, "Work");
  assert.equal(out.store.get(501).parentId, g2.id);
  assert.equal(out.store.get(502).parentId, g2.id);
});

test("rebuildStore: a partial snapshot -> quarantine plus a report", () => {
  const snapsByWindow = new Map([[1, [snap(1, "https://a.ru", null, 0)]]]);
  const l = [live(1, "https://a.ru", 0, { windowId: 7 }), live(2, "https://x.ru", 1, { windowId: 7 })];
  const out = rebuildStore(l, snapsByWindow);
  assert.equal(out.reports[0].quarantine.length, 1);
  assert.equal(out.store.get(1).parentId, null);
  assert.ok(out.store.has(2));
});
