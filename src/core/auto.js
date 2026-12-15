// core/auto.js — auto-collapse (FR-206/207) and auto-pin (FR-402): pure functions.
// Input — "raw" lists (no chrome.*); output — ids to act on. Testable without a browser.

/**
 * @param {Object} o
 * @param {Array} o.nodes  [{id, kind, parentId, collapsed}]
 * @param {Map|Object} o.tabs  id -> {active,pinned,audible,muted,lastAccessed,incognito}
 * @param {Set<number>} o.neverSleep  excluded ids (FR-207)
 * @param {Object} o.cfg  {enabled, timeoutMin, excludePinned, excludeAudible, excludeUnread}
 * @param {number} o.now  epoch ms
 * @param {number} o.windowId
 * @returns {number[]} ids of nodes to collapse
 */
export function autoCollapseCandidates({ nodes, tabs, neverSleep = new Set(), cfg, now, windowId }) {
  if (!cfg?.enabled) return [];
  if (!(cfg.timeoutMin > 0)) return []; // UX-rev 2026-12: 0/empty field ≠ "collapse everything"
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kids = new Map();
  for (const n of nodes) {
    const k = n.parentId ?? null;
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(n.id);
  }
  const tab = (id) => (tabs instanceof Map ? tabs.get(id) : tabs[id]);
  const cutoff = now - cfg.timeoutMin * 60_000;
  const out = [];
  // bottom-up: collapse a node only when its whole subtree is "asleep"
  const sleepInfo = (id) => {
    const ids = [];
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      ids.push(cur);
      stack.push(...(kids.get(cur) || []));
    }
    let maxLa = 0, blocked = false;
    for (const x of ids) {
      const n = byId.get(x);
      if (!n || n.windowId !== windowId) continue;
      const t = tab(x);
      if (!t) continue;
      if (n.kind !== "tab") continue;
      if (t.active) { blocked = true; }
      if (cfg.excludePinned && t.pinned) blocked = true;
      if (cfg.excludeAudible && t.audible && !t.muted) blocked = true;
      if (cfg.excludeUnread && !t.lastAccessed && !t.active) blocked = true;
      if (t.incognito) blocked = true;
      if (neverSleep.has(x)) blocked = true;
      maxLa = Math.max(maxLa, t.lastAccessed || 0);
    }
    return { blocked, maxLa };
  };
  for (const n of nodes) {
    if (n.windowId !== windowId || n.collapsed) continue;
    const childIds = kids.get(n.id) || [];
    if (!childIds.length) continue; // nothing to collapse
    // a branch is active if a direct child tab is active (user is "inside" the tree)
    if (childIds.some((c) => byId.get(c)?.kind === "tab" && tab(c)?.active)) continue;
    const { blocked, maxLa } = sleepInfo(n.id);
    if (blocked) continue;
    if (maxLa && maxLa < cutoff) out.push(n.id);
  }
  return out;
}

/** FR-402: tabs idle for timeoutMin minutes → pinned. exclude — url substrings. */
export function autoPinCandidates({ tabs, cfg, now, excludeNewTabs = true }) {
  if (!cfg?.enabled || !(cfg.timeoutMin > 0)) return [];
  const cutoff = now - cfg.timeoutMin * 60_000;
  const list = tabs instanceof Map ? [...tabs.values()] : Object.values(tabs);
  return list.filter((t) => !t.active && !t.pinned && !t.audible && !t.incognito
    && !(excludeNewTabs && !t.url)
    && (!cfg.exclude || !cfg.exclude.some((frag) => frag && t.url.includes(frag)))
    && t.lastAccessed && t.lastAccessed < cutoff).map((t) => t.id);
}
