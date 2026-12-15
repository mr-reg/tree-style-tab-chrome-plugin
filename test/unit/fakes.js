// Shared fake-chrome factory for background-layer unit tests.
export function fakeChrome() {
  let nextTabId = 100;
  const tabs = new Map();
  const win = { id: 1, windowTypes: "normal" };
  const extraWindows = [{ id: 1, type: "normal" }];
  const lastPopup = { urls: null };
  const mk = (props) => {
    const id = ++nextTabId;
    const t = { id, windowId: props.windowId ?? 1, index: tabs.size, url: props.url || "about:blank",
      title: props.title || "", active: props.active !== false, pinned: false, audible: false,
      groupId: -1, status: "complete", incognito: false, ...(props.extra || {}),
      ...(props.openerTabId != null ? { openerTabId: props.openerTabId } : {}) }; // real Chrome returns it on the Tab
    return t;
  };
  const listeners = {};
  const fire = (ev, ...args) => Promise.allSettled((listeners[ev] || []).map((f) => f(...args)));
  const api = {
    __tabs: tabs,
    __fire: fire,
    on: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
    storage: {
      local: { _d: {}, async get(k) { if (k == null) return { ...this._d };
          const o = {}; for (const key of [].concat(k)) if (key in this._d) o[key] = this._d[key]; return o; },
        async set(o) { Object.assign(this._d, o); }, async remove(k) { for (const key of [].concat(k)) delete this._d[key]; } },
      sync: { _d: {}, async get(k) { const o = {}; for (const key of [].concat(k)) if (key in this._d) o[key] = this._d[key]; return o; },
        async set(o) {
          const prev = {}; for (const k of Object.keys(o)) if (k in this._d) prev[k] = this._d[k];
          Object.assign(this._d, o);
          const changes = {}; for (const k of Object.keys(o)) changes[k] = { oldValue: prev[k], newValue: o[k] };
          await fire("storage.changed", changes, "sync"); // as in real chrome
        } },
      onChanged: { addListener: (f) => api.on("storage.changed", f) },
    },
    tabs: {
      async query() { return [...tabs.values()]; },
      async create(props = {}) {
        const t = mk(props);
        tabs.set(t.id, t);
        // real Chrome semantics: tabs are inserted in a row by index, neighbours shift
        const arr = [...tabs.values()].filter((x) => x.windowId === t.windowId && x.id !== t.id)
          .sort((a, b) => a.index - b.index);
        if (props.index != null) arr.splice(Math.max(0, Math.min(props.index, arr.length)), 0, t);
        else arr.push(t);
        arr.forEach((x, i) => { x.index = i; });
        for (const x of tabs.values()) if (x.windowId === t.windowId && x.id !== t.id) x.active = false;
        await fire("tabs.created", t);
        await fire("tabs.activated", { tabId: t.id, windowId: t.windowId });
        return t;
      },
      async remove(ids) {
        for (const id of [].concat(ids)) { tabs.delete(id); await fire("tabs.removed", id, { windowId: 1 }); }
      },
      async update(id, props) {
        const t = tabs.get(id); if (!t) throw new Error("no tab " + id);
        Object.assign(t, props);
        await fire("tabs.updated", id, props, t);
        return t;
      },
      async move(idOrIds, { index }) {
        const ids = [].concat(idOrIds);
        const arr = [...tabs.values()].filter((t) => t.windowId === 1).sort((a, b) => a.index - b.index);
        const moved = [];
        for (const id of ids) { const i = arr.findIndex((t) => t.id === id); if (i >= 0) moved.push(arr.splice(i, 1)[0]); }
        arr.splice(Math.min(index ?? arr.length, arr.length), 0, ...moved);
        arr.forEach((t, i) => { t.index = i; });
        for (const t of moved) await fire("tabs.moved", t.id, { windowId: 1, toIndex: t.index });
        return moved.length === 1 ? moved[0] : moved;
      },
      async group({ tabIds, createProperties }) { const gid = Math.floor(Math.random() * 1e6) + 1;
        api.__groups.set(gid, { id: gid, title: "", color: "grey", collapsed: false, windowId: createProperties?.windowId ?? 1 });
        for (const id of tabIds) { const t = tabs.get(id); if (t) t.groupId = gid; }
        return gid; },
      async reload(id) { const t = tabs.get(id); if (t) await fire("tabs.updated", id, { status: "loading" }, t); },
      async discard(id) { const t = tabs.get(id); if (!t) throw new Error("no tab"); t.discarded = true;
        await fire("tabs.updated", id, { discarded: true }, t); },
      onCreated: { addListener: (f) => api.on("tabs.created", f) },
      onRemoved: { addListener: (f) => api.on("tabs.removed", f) },
      onUpdated: { addListener: (f) => api.on("tabs.updated", f) },
      onMoved: { addListener: (f) => api.on("tabs.moved", f) },
      onActivated: { addListener: (f) => api.on("tabs.activated", f) },
      onAttached: { addListener: (f) => api.on("tabs.attached", f) } },
    sessions: { _closed: [], async getRecentlyClosed() { return this._closed; },
      async restore() { const e = this._closed.pop(); if (!e) throw new Error("empty"); 
        return api.tabs.create({ url: e.tab.entry.url }); } },
    windows: { async getAll() { return extraWindows.map((w) => ({ id: w.id })); }, async getCurrent() { return win; }, async create(p) {
      const w = { id: 40 + extraWindows.length, type: p.type || "normal" };
      extraWindows.push(w); lastPopup.urls = Array.isArray(p.url) ? p.url : [p.url];
      return { id: w.id, tabs: [] };
    },
      onCreated: { addListener: (f) => api.on("windows.created", f) },
      onRemoved: { addListener: (f) => api.on("windows.removed", f) } },
    __groups: new Map(),
    tabGroups: { async query() { return [...api.__groups.values()]; },
      async update(groupIdOrTab, props = {}) {
        if (props && typeof props.groupId === "number") { const t = tabs.get(groupIdOrTab); if (t) t.groupId = props.groupId; return props.groupId; }
        const g = api.__groups.get(groupIdOrTab) || { id: groupIdOrTab, title: "", color: "grey", collapsed: false, windowId: 1 };
        Object.assign(g, props); api.__groups.set(groupIdOrTab, g); return { ...g };
      },
      onUpdated: { addListener: (f) => api.on("tabGroups.updated", f) },
      onRemoved: { addListener: (f) => api.on("tabGroups.removed", f) },
      async get(id) { const g = api.__groups.get(id); if (g) return { ...g }; return { id, title: "", color: "none", collapsed: false, windowId: 1 }; } },
    __bmTree: [{ id: "0", children: [{ id: "1", title: "bar", children: [] }] }],
    bookmarks: { async getTree() { return api.__bmTree; },
      async getSubTree(id) { const walk = (n) => n.id === id ? n : (n.children || []).map(walk).find(Boolean); return [walk({ id: "0", children: api.__bmTree[0].children })]; },
      // real Chrome: create() returns a BookmarkTreeNode — a folder has children
      async create(b) { return { id: "bm" + Math.random(), dateAdded: "1", ...b, ...(b.url ? {} : { children: [] }) }; } },
  };
  api.__lastPopup = lastPopup;
  return api;
}

