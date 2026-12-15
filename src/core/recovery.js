// core/recovery.js — matches a tree snapshot to live tabs after a restart (D3).
import { TreeStore } from "./store.js";
// Snapshot (storage.local, key tree.v1):
//   {version:1, seq, windows:[{ordinal, nodes:[{id,url,title,lastAccessed,ordinal,
//                                    parentId,kind:'tab'|'group',collapsed}]}]}
// Tab ids after a restart are DIFFERENT; Helium 152 has no sessionId (M0) → we match by
// (url, index trail, lastAccessed, title). The result is "soft", with a quarantine.
//
// Rules (D3):
//  1. url unique in the snapshot AND in live tabs — exact 1:1 (high confidence);
//  2. ambiguous url — pairing that minimizes |Δordinal| (greedy by delta);
//  3. everything unpaired — live tabs: flat list; snapshot nodes: lost (group nodes
//     are recreated only if something got attached to them);
//  4. confidence: exact | heuristic | quarantined — reported in the FR-800 report.

export function snapshotFromStore(store) {
  const byWin = new Map();
  for (const n of store.nodes.values()) {
    if (!byWin.has(n.windowId)) byWin.set(n.windowId, []);
    byWin.get(n.windowId).push(n);
  }
  return {
    version: 1, seq: store.seq,
    windows: [...byWin.entries()].map(([ordinal, nodes]) => ({
      ordinal,
      nodes: nodes.map((n) => ({ id: n.id, kind: n.kind, url: n.url ?? null,
        title: n.title ?? null, lastAccessed: n.lastAccessed ?? 0, ordinal: n.ordinal,
        parentId: n.parentId, collapsed: n.collapsed })),
    })),
  };
}

/**
 * @param {Array} snapNodes — nodes of one window from the snapshot (kind tab|group)
 * @param {Array<{id:number,url:string,title:string,index:number,lastAccessed:number}>} live
 * @returns {{links: Map<liveId, {snapId, parentId, confidence}>,
 *            quarantine: liveId[], stats:{exact,heuristic,quarantined,snapLost}}}
 */
export function matchWindow(snapNodes, live) {
  const snapTabs = snapNodes.filter((n) => n.kind === "tab" && n.url);
  const links = new Map();
  const stats = { exact: 0, heuristic: 0, quarantined: 0, snapLost: 0 };
  const liveByU = new Map(), snapByU = new Map();
  for (const t of live) {
    const u = normUrl(t.url);
    if (!liveByU.has(u)) liveByU.set(u, []);
    liveByU.get(u).push(t);
  }
  for (const s of snapTabs) {
    const u = normUrl(s.url);
    if (!snapByU.has(u)) snapByU.set(u, []);
    snapByU.get(u).push(s);
  }

  const usedLive = new Set();
  const usedSnap = new Set();
  // 1) unique urls — exact
  for (const [u, snaps] of snapByU) {
    const lives = liveByU.get(u);
    if (!lives || !lives.length) {
      stats.snapLost += snaps.length;
      for (const s of snaps) usedSnap.add(s.id); // don't count the same loss twice
      snapByU.set(u, []);
      continue;
    }
    if (snaps.length === 1 && lives.length === 1) {
      links.set(lives[0].id, { snapId: snaps[0].id, parentId: snaps[0].parentId,
                               confidence: "exact" });
      usedLive.add(lives[0].id); usedSnap.add(snaps[0].id); stats.exact++;
      snapByU.set(u, []); liveByU.set(u, []);
    }
  }
  // 2) ambiguous — greedy by |Δordinal|
  const pairs = [];
  for (const [u, snaps] of snapByU)
    for (const s of snaps) for (const t of (liveByU.get(u) || []))
      pairs.push({ s, t, d: Math.abs((s.ordinal ?? 0) - t.index),
                   dl: Math.abs(((s.lastAccessed || 0) - (t.lastAccessed || 0)) / 3.6e6) });
  pairs.sort((a, b) => a.d - b.d || a.dl - b.dl);
  for (const p of pairs) {
    if (usedLive.has(p.t.id) || usedSnap.has(p.s.id)) continue;
    links.set(p.t.id, { snapId: p.s.id, parentId: p.s.parentId, confidence: "heuristic" });
    usedLive.add(p.t.id); usedSnap.add(p.s.id); stats.heuristic++;
  }
  stats.snapLost += snapTabs.filter((s) => !usedSnap.has(s.id)).length;

  // 3) quarantine
  const quarantine = live.filter((t) => !links.has(t.id)).map((t) => t.id);
  stats.quarantined = quarantine.length;

  // pull parentId up: snapshot parents get re-linked too — second pass
  const snapToLive = new Map();
  for (const [liveId, l] of links) snapToLive.set(l.snapId, liveId);
  for (const [liveId, l] of links) {
    l.parentSnap = l.parentId ?? null; // raw snapshot id (a tab OR a group node)
    const parentLive = l.parentSnap !== null ? snapToLive.get(l.parentSnap) : null;
    l.parentId = parentLive !== undefined && parentLive !== null ? parentLive : null;
  }
  return { links, quarantine, stats };
}

export function normUrl(u) {
  if (!u) return "";
  try {
    const x = new URL(u);
    if (x.protocol === "about:" || x.protocol === "chrome:" || x.protocol === "chrome-extension:")
      return x.href;
    x.hash = "";
    x.search = x.search.replace(/[?&]$/, "");
    return x.href.replace(/\/$/, "");
  } catch { return u; }
}

/**
 * Builds the restored store from live tabs + matching. Returns a TreeStore.
 * live: [{id, windowId, index, url, title, lastAccessed, pinned}]
 * snapsByWindow: Map<windowOrdinal, snapNodes[]>
 */
export function rebuildStore(live, snapsByWindow, { maxHeuristicRatio = 0.6 } = {}) {
  // windowOrdinal is unknown after a restart: map snapshot windows to live windows
  // greedily by the number of exact url matches.
  const liveByWindow = new Map();
  for (const t of live) {
    if (!liveByWindow.has(t.windowId)) liveByWindow.set(t.windowId, []);
    liveByWindow.get(t.windowId).push(t);
  }
  const result = { store: null, reports: [], totalStats: { exact: 0, heuristic: 0, quarantined: 0, snapLost: 0 } };
  const store = new TreeStore();
  // url intersection matrix
  const snapWindows = [...snapsByWindow.values()];
  const winLinks = new Map(); // liveWindowId -> {snapNodes, links, quarantine, stats}
  const taken = new Set();
  const cand = [];
  for (const [lw, ltabs] of liveByWindow)
    snapWindows.forEach((sn, si) => {
      const su = new Set(sn.filter((n) => n.kind === "tab" && n.url).map((n) => normUrl(n.url)));
      const lu = ltabs.map((t) => normUrl(t.url));
      const hits = lu.filter((u) => su.has(u)).length;
      cand.push({ lw, si, hits });
    });
  cand.sort((a, b) => b.hits - a.hits);
  const snapTaken = new Set(), liveTaken = new Set();
  for (const c of cand) {
    if (snapTaken.has(c.si) || liveTaken.has(c.lw)) continue;
    snapTaken.add(c.si); liveTaken.add(c.lw);
    winLinks.set(c.lw, snapWindows[c.si]);
  }

  for (const [lw, ltabs] of liveByWindow) {
    const snapNodes = winLinks.get(lw) || [];
    const { links, quarantine, stats } = matchWindow(snapNodes, ltabs);
    for (const k of Object.keys(result.totalStats)) result.totalStats[k] += stats[k];
    result.reports.push({ windowId: lw, stats, quarantine });
    for (const t of ltabs) store.addTab(t.id, { parentId: null, windowId: lw, ordinal: t.index });
    // 1) snapshot group nodes with surviving matches — recreate them (FR-120/D3)
    const snapById = new Map(snapNodes.map((n) => [n.id, n]));
    const groupRemap = new Map(); // snapGroupId -> newGroupId
    for (const [, l] of links) {
      let pid = l.parentSnap;
      while (pid != null && !groupRemap.has(pid) && snapById.get(pid)?.kind === "group") {
        const g = snapById.get(pid);
        groupRemap.set(pid, store.createGroup({ windowId: lw, ordinal: g.ordinal ?? 0, title: g.title || "" }));
        pid = g.parentId; // nested group — create the parent as well
      }
    }
    // group links: new id → new parent group
    for (const [snapG, newG] of groupRemap) {
      const pg = snapById.get(snapG)?.parentId;
      const newParent = pg != null ? (groupRemap.get(pg) ?? (links.has(pg) ? pg : null)) : null;
      if (newParent != null) store.reparent(newG, newParent);
      for (const [liveId, l] of links)
        if (l.parentSnap != null && groupRemap.get(l.parentSnap) === newG) l.parentId = newG;
      if (snapById.get(snapG)?.collapsed) store.setCollapsed(newG, true);
    }
    // 2) apply attachments top-down (parent before child): sorted by snapshot depth
    const depthOf = (snapId) => { let d = 0, s = snapById.get(snapId);
      const seen = new Set();
      while (s && s.parentId != null && !seen.has(s.parentId)) { seen.add(s.parentId);
        d++; s = snapById.get(s.parentId); }
      return d; };
    const sorted = [...links.entries()].sort((a, b) => depthOf(a[1].snapId) - depthOf(b[1].snapId));
    for (const [liveId, l] of sorted) if (l.parentId && store.has(l.parentId))
      store.reparent(liveId, l.parentId);
    // 3) collapse heritage (exact matches only)
    for (const [liveId, l] of sorted) {
      if (l.confidence !== "exact") continue;
      const sn = snapById.get(l.snapId);
      if (sn?.collapsed) store.setCollapsed(liveId, true);
    }
    // ordinal heritage: keep the previous relative sibling order
    for (const [liveId, l] of links) {
      const sn = snapById.get(l.snapId);
      if (sn?.ordinal != null) store.setOrdinal(liveId, sn.ordinal);
    }
  }
  result.store = store;
  const total = result.totalStats;
  total.ratio = (total.exact + total.heuristic) / Math.max(1, total.exact + total.heuristic + total.quarantined);
  return result;
}


