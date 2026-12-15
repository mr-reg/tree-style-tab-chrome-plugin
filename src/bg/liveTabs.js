// bg/liveTabs.js — cache of live tabs/windows/groups (read-only for the panel).
// Owner is TreeService; this class knows the chrome API and nothing about the tree.

export class LiveTabs {
  /** @param {any} chromeApi injectable chrome (or a fake in tests) */
  constructor(chromeApi) {
    this.api = chromeApi;
    /** @type {Map<number, any>} */ this.tabs = new Map();
    /** @type {Set<number>} */ this.normalWindows = new Set();
    /** @type {Map<number, any>} native tabGroups: id -> {id,title,color,windowId} */
    this.nativeGroups = new Map();
    /** @type {Map<number, number>} lastAccessed per tab (tracked by us — G-02) */
    this.lastAccessed = new Map();
  }

  async init() {
    const [tabs, windows, groups] = await Promise.all([
      this.api.tabs.query({}),
      this.api.windows.getAll({ windowTypes: ["normal"] }),
      this.api.tabGroups ? this.api.tabGroups.query({}) : [],
    ]);
    this.tabs.clear(); this.normalWindows.clear(); this.nativeGroups.clear();
    for (const w of windows) this.normalWindows.add(w.id);
    for (const t of tabs) if (this.normalWindows.has(t.windowId)) this._put(t);
    for (const g of groups || []) this.nativeGroups.set(g.id, g);
  }

  _put(t) {
    const prev = this.tabs.get(t.id);
    const la = this.lastAccessed.get(t.id) || 0;
    this.tabs.set(t.id, { ...this._shape(t), lastAccessed: t.active ? Date.now() : la });
    if (t.active && (!prev || !prev.active)) this.lastAccessed.set(t.id, Date.now());
  }
  _shape(t) {
    return { id: t.id, windowId: t.windowId, index: t.index, title: t.title || "",
      url: t.url || "", active: !!t.active, pinned: !!t.pinned, audible: !!t.audible,
      muted: !!(t.mutedInfo && t.mutedInfo.muted), favIconUrl: t.favIconUrl || "",
      nativeGroupId: t.groupId && t.groupId !== -1 ? t.groupId : 0,
      status: t.status || "complete", incognito: !!t.incognito,
      discarded: !!(t.discarded || t.pending),
      openerTabId: t.openerTabId ?? null }; /* FR-400: cold start reads it */
  }

  onCreated(t) {
    if (!this.normalWindows.has(t.windowId)) return;
    // Chrome sends no events about shifted neighbors — we keep the index invariant ourselves
    this._shiftFrom(t.windowId, t.index ?? this._countWindow(t.windowId), 1, t.id);
    this._put(t);
  }
  onRemoved(id) {
    const t = this.tabs.get(id);
    this.tabs.delete(id);
    if (t) this._shiftFrom(t.windowId, t.index + 1, -1, id);
  }
  /** shift tab indices of a window from `from` by `delta` (except exceptId). */
  _shiftFrom(windowId, from, delta, exceptId = -1) {
    for (const t of this.tabs.values())
      if (t.windowId === windowId && t.id !== exceptId && t.index >= from) t.index += delta;
  }
  _countWindow(windowId) { let n = 0; for (const t of this.tabs.values()) if (t.windowId === windowId) n++; return n; }
  onUpdated(id, changeInfo, t) { if (t) this._put(t); else { const c = this.tabs.get(id); if (c) this.tabs.set(id, { ...c, ...this._pick(changeInfo) }); } }
  _pick(ci) {
    const out = {};
    if ("title" in ci) out.title = ci.title;
    if ("url" in ci) out.url = ci.url;
    if ("status" in ci) out.status = ci.status;
    if ("pinned" in ci) out.pinned = ci.pinned;
    if ("audible" in ci) out.audible = ci.audible;
    if ("favIconUrl" in ci) out.favIconUrl = ci.favIconUrl;
    if ("groupId" in ci) out.nativeGroupId = ci.groupId && ci.groupId !== -1 ? ci.groupId : 0;
    if ("discarded" in ci) out.discarded = !!ci.discarded;
    return out;
  }
  onMoved(id, info) {
    // reindex the whole window: onMoved only gives from/to
    const arr = [...this.tabs.values()].filter((t) => t.windowId === info.windowId)
      .sort((a, b) => a.index - b.index);
    const i = arr.findIndex((t) => t.id === id);
    if (i >= 0) {
      const [t] = arr.splice(i, 1);
      arr.splice(Math.min(info.toIndex, arr.length), 0, t);
      arr.forEach((t, ix) => { t.index = ix; });
    } else if (info.tab) this._put(info.tab);
  }
  onActivated(tabId, windowId) {
    for (const t of this.tabs.values()) if (t.windowId === windowId && t.id !== tabId) t.active = false;
    const t = this.tabs.get(tabId);
    if (t) { t.active = true; this.lastAccessed.set(tabId, Date.now()); t.lastAccessed = Date.now(); }
  }
  onWindowCreated(w) { if (!w.type || w.type === "normal") this.normalWindows.add(w.id); }
  onWindowRemoved(w) {
    this.normalWindows.delete(w.id);
    for (const id of [...this.tabs.keys()]) if (this.tabs.get(id).windowId === w.id) this.tabs.delete(id);
    for (const gid of [...this.nativeGroups.keys()]) if (this.nativeGroups.get(gid).windowId === w.id) this.nativeGroups.delete(gid);
  }
  onNativeGroupUpdated(g) {
    if (g && (g.title === "" && g.color === "none" || g.title === undefined && g.color === undefined)) { /* partial */ }
    if (g && g.id != null) {
      const existing = this.nativeGroups.get(g.id);
      const upd = { ...(existing || {}), ...g };
      // an empty group is dropped from the cache
      this.nativeGroups.set(g.id, upd);
    }
  }
  /** remove empty native groups (after bulk changes) */
  pruneEmptyNativeGroups() {
    const used = new Set();
    for (const t of this.tabs.values()) if (t.nativeGroupId) used.add(t.nativeGroupId);
    for (const gid of [...this.nativeGroups.keys()]) if (!used.has(gid)) this.nativeGroups.delete(gid);
  }

  listForWindow(windowId) {
    return [...this.tabs.values()].filter((t) => t.windowId === windowId).sort((a, b) => a.index - b.index);
  }
  get(id) { return this.tabs.get(id); }
}
