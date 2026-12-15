// API probe: assembled from the findings in 03-chrome-capabilities.md.
// Runs from the Service Worker (sw.js) and from the panel (panel.js).
// The result is POSTed to http://127.0.0.1:8791/ (see sink.py) and to storage.local.
const SINK = "http://127.0.0.1:8791/";
const APIS = ["tabs","windows","sessions","tabGroups","sidePanel","contextMenus","commands",
  "bookmarks","storage","action","theme","search","readingList","alarms","idle","management",
  "webNavigation","system","runtime","permissions","topSites","tabCapture","debugger","devtools",
  "offscreen","scripting","userScripts","dom","tts","power","browsingData","history","proxy",
  "webRequest","declarativeNetRequest","contentSettings","tabStrip","readingList",
  // Helium/Brave specifics (G-12)
  "braveContainers","braveAdBlock","braveRewards","braveShields","braveVpn","braveLeo",
  "profiles","enterprise","logging"];

// IMPORTANT: extension-API methods do NOT live on the prototype (the prototype is
// Object.prototype) but as own properties/getters of the object itself. So we enumerate
// own props and additionally check concrete names via typeof (the first version of the
// probe returned empty method lists — a false "no API").
function own(o) {
  const out = [];
  if (!o) return out;
  for (const k of Object.getOwnPropertyNames(o)) out.push(k);
  return out;
}
const proto = own;
const has = (o, k) => { try { return typeof o?.[k] === "function"; } catch (e) { return "ERR"; } }

async function probe() {
  const C = chrome;
  const out = { _env: {}, _apis: {}, _sidePanel: {}, _tabs: {}, _sessions: {}, _groups: {},
                _menus: {}, _windows: {}, _storage: {}, _favicons: {}, _misc: {} };
  out._env.ua = navigator.userAgent;
  try { out._env.platform = await C.runtime.getPlatformInfo(); } catch (e) {}
  try { out._env.manifest = C.runtime.getManifest(); } catch (e) {}

  for (const a of APIS) out._apis[a] = !!C[a];
  out._sidePanel.methods = proto(C.sidePanel);
  out._sidePanel.hasGetLayout = has(C.sidePanel, "getLayout");
  out._sidePanel.hasClose = has(C.sidePanel, "close");
  out._sidePanel.hasOpen = has(C.sidePanel, "open");
  out._sidePanel.hasSetOptions = has(C.sidePanel, "setOptions");
  out._sidePanel.hasOnOpened = !!C.sidePanel?.onOpened;
  out._sidePanel.hasOnClosed = !!C.sidePanel?.onClosed;
  try { out._sidePanel.layout = await C.sidePanel.getLayout(); } catch (e) { out._sidePanel.layout = "ERR " + e.message; }
  try { out._sidePanel.behavior = await C.sidePanel.getPanelBehavior(); } catch (e) {}
  try { out._sidePanel.options = await C.sidePanel.getOptions({}); } catch (e) { out._sidePanel.options = "ERR " + e.message; }

  out._tabs.methods = proto(C.tabs);
  out._tabs.tabsKeys = own(C.tabs).slice(0, 80);
  out._tabs.events = ["onCreated","onRemoved","onUpdated","onActivated","onMoved","onAttached",
    "onDetached","onReplaced","onHighlighted","onSelectionChanged","onZoomChange","onActiveChanged"]
    .filter((e) => !!C.tabs[e]);
  out._tabs.createSplit = has(C.tabs, "createSplit");
  out._tabs.unsplit = has(C.tabs, "unsplit");
  out._tabs.captureTab = has(C.tabs, "captureTab");
  out._tabs.captureVisibleTab = has(C.tabs, "captureVisibleTab");
  out._tabs.hide = has(C.tabs, "hide");
  out._tabs.show = has(C.tabs, "show");
  out._tabs.label = has(C.tabs, "label");
  out._tabs.group = has(C.tabs, "group");
  out._tabs.highlight = has(C.tabs, "highlight");
  out._tabs.mute = has(C.tabs, "mute");
  out._tabs.discard = has(C.tabs, "discard");

  out._sessions.methods = proto(C.sessions);
  out._sessions.hasSetTabValue = has(C.sessions, "setTabValue");
  out._sessions.hasGetTabValue = has(C.sessions, "getTabValue");
  out._sessions.hasSetWindowValue = has(C.sessions, "setWindowValue");
  try { out._sessions.recentlyClosed = (await C.sessions.getRecentlyClosed({ maxResults: 3 })).length; } catch (e) { out._sessions.recentlyClosed = "ERR " + e.message; }

  out._groups.methods = proto(C.tabGroups);
  try { out._groups.query = await C.tabGroups.query({}); } catch (e) { out._groups.query = "ERR " + e.message; }

  // Context menu on a tab (FR-302) — whether "tab" is actually accepted
  const mid = "probe-tab-" + Date.now();
  try { C.contextMenus.create({ id: mid, title: "Probe: Close Tree", contexts: ["tab"] });
        out._menus.tabContext = "accepted"; C.contextMenus.remove(mid); }
  catch (e) { out._menus.tabContext = "ERR " + e.message; }
  try { C.contextMenus.create({ id: mid + "2", title: "Probe: submenu", contexts: ["tab"],
        parentId: undefined }); C.contextMenus.remove(mid + "2"); } catch (e) {}

  // "tree from openerTabId" check + Tab.sessionId / lastAccessed / splitViewId
  try {
    const p = await C.tabs.create({ url: "about:blank", active: true });
    const c = await C.tabs.create({ url: "about:blank", openerTabId: p.id, active: false });
    const ct = await C.tabs.get(c.id);
    out._tabs.probe = {
      openerOk: ct.openerTabId === p.id,
      hasSessionId: "sessionId" in ct, sessionId: ct.sessionId,
      hasLastAccessed: typeof ct.lastAccessed, hasSplitViewId: "splitViewId" in ct,
      hasFrozen: typeof ct.frozen, hasAutoDiscardable: typeof ct.autoDiscardable,
      hasIncognito: typeof ct.incognito, hasHeight: typeof ct.height,
      hasGroupId: typeof ct.groupId, hasFavIconUrl: "favIconUrl" in ct,
      highlightedIsArray: Array.isArray((await C.tabs.query({ currentWindow: true })).map(t=>t.highlighted)),
    };
    // G-01: can the opener of an existing tab be RE-assigned (tabs.update)?
    try {
      // assign p.id as parent of c.id (last time we mistakenly wrote c.id to itself)
      await C.tabs.update(c.id, { openerTabId: p.id });
      const after = await C.tabs.get(c.id);
      out._tabs.updateOpener = { accepted: after.openerTabId === p.id, value: after.openerTabId };
    } catch (e) { out._tabs.updateOpener = "ERR " + e.message; }
    // close the parent and see whether the child still has openerTabId (G-01!)
    try {
      await C.tabs.remove(p.id);
      const orph = await C.tabs.get(c.id);
      out._tabs.openerAfterParentClosed = { present: "openerTabId" in orph, value: orph.openerTabId };
    } catch (e) { out._tabs.openerAfterParentClosed = "ERR " + e.message; }
    // G-01: "find all children" — query has no openerTabId filter; measure the cost
    try {
      const t0 = performance.now();
      const all = await C.tabs.query({});
      out._tabs.queryAllCostMs = +(performance.now() - t0).toFixed(1);
      out._tabs.queryAllCount = all.length;
      out._tabs.queryHasOpenerParam = "openerTabId" in (C.tabs.QUERY_OPTIONS || {});
    } catch (e) {}
    // sessionId/favIconUrl on a REAL page (the last measurement was about:blank —
    // favIconUrl was absent there by definition)
    try {
      const r = await C.tabs.create({ url: "https://example.com/", active: false });
      await new Promise((res) => {
        const l = (id, info) => { if (id === r.id && info.status === "complete") { C.tabs.onUpdated.removeListener(l); res(); } };
        C.tabs.onUpdated.addListener(l); setTimeout(res, 6000);
      });
      const rt = await C.tabs.get(r.id);
      out._tabs.realPage = { sessionId: "sessionId" in rt ? rt.sessionId : "ABSENT",
        favIconUrl: "favIconUrl" in rt ? String(rt.favIconUrl).slice(0, 40) : "ABSENT",
        title: rt.title, status: rt.status, url: String(rt.url).slice(0, 40) };
      await C.tabs.remove(r.id);
    } catch (e) { out._tabs.realPage = "ERR " + e.message; }
    // "splitWithTabId" (Chrome 155+) — are the params accepted on 152?
    try { const s = await C.tabs.create({ url: "about:blank", openerTabId: p.id, splitWithTabId: p.id });
          out._tabs.splitWithTabId = "accepted:" + (s.splitViewId !== undefined); await C.tabs.remove(s.id); }
    catch (e) { out._tabs.splitWithTabId = "ERR " + e.message; }
    await C.tabs.remove([p.id, c.id]);
  } catch (e) { out._tabs.probe = "ERR " + e.message; }

  // Windows: panel/popup and tabIds support (a window with specific tabs — expectedly no)
  try { const w = await C.windows.create({ url: "about:blank", type: "panel", focused: false });
        out._windows.panel = { type: w.type, id: w.id, props: Object.keys(w) };
        await C.windows.remove(w.id); } catch (e) { out._windows.panel = "ERR " + e.message; }
  try { const w2 = await C.windows.create({ url: "about:blank", type: "popup", focused: false,
          width: 700, height: 500, top: 40, left: 40 });
        out._windows.popup = { type: w2.type, bounds: { top: w2.top, left: w2.left, width: w2.width } };
        await C.windows.remove(w2.id); } catch (e) { out._windows.popup = "ERR " + e.message; }
  try { const w3 = await C.windows.create({ tabIds: [1], focused: false });
        out._windows.tabIdsAccepted = true; await C.windows.remove(w3.id); }
  catch (e) { out._windows.tabIdsAccepted = "rejected: " + e.message; }

  out._storage.quota = { local: C.storage.local.QUOTA_BYTES, sync: C.storage.sync.QUOTA_BYTES,
    syncPerItem: C.storage.sync.QUOTA_BYTES_PER_ITEM, syncMaxItems: C.storage.sync.MAX_ITEMS,
    hasUnlimited: C.runtime.getManifest().permissions.includes("unlimitedStorage") };

  // Favicon endpoint (G-17) — needed for icons without <all_urls>
  for (const u of ["https://example.com/", "https://www.google.com/"]) {
    for (const size of [16, 32]) {
      const url = chrome.runtime.getURL("_favicon/?pageUrl=" + encodeURIComponent(u) + "&size=" + size);
      try { const r = await fetch(url); out._favicons[u + ":" + size] = r.status + " " + (r.headers.get("content-type") || ""); }
      catch (e) { out._favicons[u + ":" + size] = "ERR " + e.message; }
    }
  }
  // FR-213 / G-19.4: does a regular extension have access to settingsPrivate
  // (the only way to toggle helium.browser.layout from the extension). Expected: undefined.
  out._misc.settingsPrivate = typeof C.settingsPrivate;
  out._misc.settingsPrivateMethods = proto(C.settingsPrivate);
  try { if (C.settingsPrivate?.getPref) {
    const p1 = await C.settingsPrivate.getPref("helium.browser.layout");
    out._misc.layoutPref = p1 && p1.value; } } catch (e) { out._misc.layoutPref = "ERR " + e.message; }
  out._misc.tabStripApi = typeof C.tabStrip;           // in case of new versions (04 §G-19)
  // chrome.search (FR-203) and readingList (FR-507) — not called, surface only
  out._misc.searchQuery = typeof C.search?.query;
  out._misc.readingList = proto(C.readingList);
  out._misc.permissionsRequest = typeof C.permissions?.request;
  out._misc.themeGet = has(C.theme, "get") + "/" + has(C.theme, "getColor");
  try { out._misc.theme = await (C.theme.getColor ? C.theme.getColor() : C.theme.get()); } catch (e) { out._misc.theme = "ERR " + e.message; }
  out._misc.commands = C.runtime.getManifest().commands;
  try { out._misc.devices = (await C.sessions.getDevices()).length; } catch (e) { out._misc.devices = "ERR " + e.message; }
  return out;
}

async function report(where) {
  let r;
  try { r = await probe(); }
  catch (e) { r = { _fatal: String(e && e.stack || e), _tabs: {}, _sidePanel: {} }; }
  r._from = where;
  r._ts = Date.now();
  try { await chrome.storage.local.set({ probeResults: r }); } catch (e) {}
  try { const res = await fetch(SINK, { method: "POST", body: JSON.stringify(r, null, 1) });
        console.log("probe posted", res.status); }
  catch (e) { console.log("probe post failed:", e.message); }
  return r;
}

export { probe, report, SINK };
