// bg/sw.js — MV3 service worker: composition of TreeService + panel ports + menus + hotkeys.
// Tree logic lives only in TreeService; this is just wiring (05-architecture §2.1).
import { TreeService } from "./treeService.js";
import { PORT_NAME } from "../shared/protocol.js";
import { STR } from "../strings/en.js";
import { dbg } from "../shared/debug.js";
dbg("sw:BOOT", "service worker started from CURRENT dist — if you see old behavior but no BOOT line in this console, chrome://extensions -> TreeTab -> 'service worker' opens a CACHED inspector, reload the extension first");

// FR-211: ring log buffer for the debug screen (last 200 entries)
const LOG_RING = [];
function ringPush(level, args) {
  LOG_RING.push({ t: Date.now(), level, msg: args.map((a) => {
    try { return typeof a === "string" ? a : JSON.stringify(a); } catch { return String(a); }
  }).join(" ").slice(0, 400) });
  if (LOG_RING.length > 200) LOG_RING.shift();
}
const ctx = { chromeApi: chrome, log: (...a) => { ringPush("warn", a); console.warn("[treetab]", ...a); } };

let service = null;
/** windowId -> Set<port> (usually 0..1, but just in case two panels are open) */
const ports = new Map();

function getService() {
  if (!service) {
    const svc = new TreeService(chrome, { log: ctx.log });
    service = svc;
    svc.__runCommand = runCommand;      // key dispatcher (FR-600) for external calls/e2e
    svc.onChange = (windowId, seq, changes, notification) => broadcast(windowId, seq, changes, notification);
  }
  return service;
}

function broadcast(windowId, seq, changes, notification) {
  if (notification) {
    for (const set of ports.values())
      for (const p of set) trySend(p, { m: "Notification", kind: notification.kind, text: notification.text });
    return;
  }
  const targets = windowId === undefined ? [...ports.values()] : [ports.get(windowId)].filter(Boolean);
  for (const set of targets)
    for (const p of set) {
      const wid = p.__windowId;
      if (windowId !== undefined && wid !== windowId) continue;
      const svc = getService();
      if (changes) trySend(p, { m: "Diff", seq, tree: svc.windowTree(wid), tabs: svc.live.listForWindow(wid), groups: [...svc.live.nativeGroups.values()].filter((g) => g.windowId === wid), settings: svc.settings, windowId: wid });
      else trySend(p, { m: "Snapshot", v: 1, ...svc.snapshot(wid) });
    }
}

function trySend(port, msg) {
  try { port.postMessage(msg); } catch { /* port is dead — will be caught by onDisconnect */ }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;
  let windowId = null;
  const svc = getService();

  const attach = async (msg) => {
    await svc.ready();
    windowId = msg.windowId;
    if (windowId == null) {
      const [w] = await chrome.windows.getAll({ windowTypes: ["normal"] });
      windowId = w ? w.id : chrome.windows.WINDOW_ID_CURRENT;
    }
    port.__windowId = windowId;
    if (!ports.has(windowId)) ports.set(windowId, new Set());
    ports.get(windowId).add(port);
    trySend(port, { m: "Snapshot", v: 1, ...svc.snapshot(windowId) });
    if (svc.recoveryReport && svc.settings.recoveryNotify && !svc._recoveryAnnounced) {
      svc._recoveryAnnounced = true; // review UX: once per browser session, not on every panel open
      const total = { exact: 0, heuristic: 0, quarantined: 0, snapLost: 0 };
      for (const r of svc.recoveryReport)
        for (const k of Object.keys(total)) total[k] += r.stats[k] || 0;
      const ok = total.exact + total.heuristic;
      const lost = total.quarantined + total.snapLost;
      trySend(port, { m: "Notification", kind: "recovery", lost, text: STR.recoveryPartial(ok, lost) });
    }
  };

  port.onMessage.addListener(async (msg) => {
    const t0 = Date.now();
    try {
      await svc.ready();
      if (msg.m === "Hello") { await attach(msg); return; }
      dbg("sw:cmd", msg.m);
      const data = await svc.handle(msg);
      dbg("sw:ok", msg.m, (Date.now() - t0) + "ms");
      trySend(port, { m: "Result", id: msg.id, ok: true, data });
    } catch (e) {
      ctx.log("cmd failed", msg?.m, e);
      dbg("sw:ERR", msg.m, String(e && e.message || e));
      trySend(port, { m: "Result", id: msg?.id, ok: false, error: String(e && e.message || e) });
    }
  });

  port.onDisconnect.addListener(() => {
    if (windowId != null && ports.has(windowId)) {
      ports.get(windowId).delete(port);
      if (!ports.get(windowId).size) ports.delete(windowId);
    }
  });
});

// ---------- context menus (FR-300) ----------
const MENU_PREFIX = "tt:";
let menuTabId = null;

function menuItems(tab) {
  const svc = getService();
  const node = svc.store.get(tab.id);
  const kids = node ? svc.store.descendants(tab.id).filter((d) => svc.store.get(d).kind === "tab").length : 0;
  const items = [
    { id: MENU_PREFIX + "newChild", title: STR.newTab, contexts: ["tab"] },
    { id: MENU_PREFIX + "newGroup", title: STR.newGroup, contexts: ["tab"] },
    { id: MENU_PREFIX + "sepA", title: "—", type: "separator", contexts: ["tab"] },
    { id: MENU_PREFIX + "collapse", title: kids ? STR.collapseAll : "Collapse", contexts: ["tab"] },
    { id: MENU_PREFIX + "expandAll", title: STR.expandAll, contexts: ["tab"] },
    { id: MENU_PREFIX + "detach", title: STR.detach, contexts: ["tab"] },
    { id: MENU_PREFIX + "dup", title: STR.duplicate, contexts: ["tab"] },
    { id: MENU_PREFIX + "sepB", title: "—", type: "separator", contexts: ["tab"] },
    { id: MENU_PREFIX + "closeTree", title: kids ? STR.closeTreeCount(kids + 1) : STR.closeTree, contexts: ["tab"] },
  ];
  return items;
}

/** FR-302: native tab context menu (contextMenus context "tab"). */
function buildMenus(tab) {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    const svc = getService();
    if (!svc.store.get(tab?.id ?? -1) && tab) return; // not our tab
    for (const it of menuItems(tab || {})) chrome.contextMenus.create(it);
  });
}

if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const svc = await getService();
    if (!tab) return;
    const cmd = String(info.menuItemId).slice(MENU_PREFIX.length);
    try {
      switch (cmd) {
        case "newChild": await svc.cmdNewTab({ parentId: tab.id, windowId: tab.windowId, url: "about:blank" }); break;
        case "newGroup": { const gid = svc.cmdNewGroup({ windowId: tab.windowId });
          await svc.cmdMoveTab({ tabId: tab.id, parentId: gid, windowId: tab.windowId }); break; }
        case "collapse": svc.cmdToggleCollapse({ tabId: tab.id, collapsed: true }); break;
        case "expandAll": svc.cmdExpandAll({ windowId: tab.windowId }); break;
        case "detach": await svc.cmdDetachTab({ tabId: tab.id }); break;
        case "dup": await svc.cmdDuplicateTree({ tabId: tab.id }); break;
        case "closeTree": {
          // FR-118 wave 8: the browser tab menu has no window of its own to ask
          // "really close N tabs?" — route the question through the panel when one
          // is open (same Firefox-style confirm as the row menu). With no panel
          // attached the service-side gate below the threshold keeps the old direct
          // close; only deliberate hotkey paths pass confirmed:true.
          const node = svc.store.get(tab.id);
          const kids = node ? svc.store.descendants(tab.id).filter((d) => svc.store.get(d).kind === "tab").length : 0;
          const set = ports.get(tab.windowId);
          if (kids > 0 && set && set.size) {
            for (const p of set) trySend(p, { m: "ConfirmCloseTree", tabId: tab.id, kids });
          } else {
            await svc.cmdCloseTree({ tabId: tab.id, mode: "cascade" });
          }
          break;
        }
      }
    } catch (e) { ctx.log("menu cmd failed", e); }
  });
  // per-tab update: onHighlighted is cheaper than onSelectionChanged (deprecated)
  chrome.tabs.onHighlighted && chrome.tabs.onHighlighted.addListener(async (info) => {
    const [tabId] = info.tabIds || [];
    if (tabId != null && tabId !== menuTabId) { menuTabId = tabId; buildMenus(await chrome.tabs.get(tabId).catch(() => null)); }
  });
}

// ---------- hotkeys (FR-600) ----------
async function runCommand(command) {
  const svc = await getService();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return null;
  switch (command) {
    case "toggle-collapse": { const n = svc.store.get(tab.id); svc.cmdToggleCollapse({ tabId: tab.id, collapsed: !(n?.collapsed) }); return { collapsed: !n?.collapsed }; }
    case "new-tree-tab": { // FR-100: a new tab is a tree ROOT (the browser knows no better parent); foreground → the New Tab page with the cursor in the address bar
      const t = await svc.cmdNewTab({ parentId: null, windowId: tab.windowId,
        url: svc.settings?.newTabBg === true ? "about:blank" : undefined }); return { id: t.id }; }
    case "undo-close": return await svc.cmdUndoClose(1);
    case "collapse-others": svc.cmdCollapseAllBut({ tabId: tab.id }); return true;
    case "close-tree": return await svc.cmdCloseTree({ tabId: tab.id, mode: "cascade", confirmed: true });
    case "detach-tree": return (await svc.cmdDetachTab({ tabId: tab.id }))?.id ?? true;
    case "detach-subtree": { const n = svc.store.get(tab.id); // detach the subtree to window roots
      if (!n) return false;
      const r = await svc.cmdMoveTab({ tabId: tab.id, parentId: null, refTabId: null, windowId: tab.windowId });
      return r ?? true; }
    case "cycle-native-group": return svc.cmdCycleNativeGroup(tab);
    case "pin-tab": return await svc.cmdPinTab(tab.id, tab.pinned === false); // FR-108: works with the browser focused too
    default: throw new Error("unknown command: " + command);
  }
}
chrome.commands && chrome.commands.onCommand.addListener((c) =>
  runCommand(c).catch((e) => ctx.log("command failed", c, e)));

// ---------- side panel wiring ----------
if (chrome.sidePanel) {
  chrome.sidePanel.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
}

// ---------- auto-maintenance (FR-206/402) ----------
if (chrome.alarms) {
  chrome.alarms.create("tt.auto", { periodInMinutes: 5 });
  chrome.alarms.onAlarm.addListener(async (a) => {
    if (a.name !== "tt.auto") return;
    const svc = await getService();
    await svc.ready();
    if (svc.settings.autoCollapse?.enabled || svc.settings.autoPin?.enabled)
      svc.runAutoMaintenance().catch((e) => ctx.log("auto failed", e));
    svc.pruneOrphanTabNodes(); // FR-801: self-cleanup of settled "ghosts"
  });
}

// ---------- options page (runtime.sendMessage) ----------
chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || typeof msg.m !== "string" || msg.m === "Hello") return;
  if (msg.m === "GetLogs") { respond({ ok: true, data: LOG_RING }); return; }
  (async () => {
    const svc = await getService();
    await svc.ready();
    try { const data = await svc.handle(msg); respond({ ok: true, data }); }
    catch (e) { respond({ ok: false, error: String(e && e.message || e) }); }
  })();
  return true;
});

// ---------- external trigger (e2e; removed in release) ----------
chrome.runtime.onMessageExternal && chrome.runtime.onMessageExternal.addListener(async (msg, sender, respond) => {
  if (msg?.m === "tt.e2e") {
    const svc = await getService();
    await svc.ready();
    respond({ ok: true, nodes: svc.store.size, tabs: svc.live.tabs.size });
    return true;
  }
  if (msg?.m === "tt.logs") { respond({ ok: true, data: LOG_RING }); return true; }
  if (msg?.m === "tt.openPanel") { // e2e/diagnostics: open the side panel programmatically
    const diag = { hasSidePanel: !!chrome.sidePanel, hasOpen: typeof chrome.sidePanel?.open,
      hasSetBehavior: typeof chrome.sidePanel?.setPanelBehavior,
      hasGetOptions: typeof chrome.sidePanel?.getOptions };
    const ws = await chrome.windows.getAll({ windowTypes: ["normal"] });
    diag.windows = ws.map((w) => w.id);
    try {
      await chrome.sidePanel.open({ windowId: ws[0].id });
      diag.opened = true;
      // sidePanel.getOptions reads state — if the panel is really open, no error will be thrown
      try { diag.options = await chrome.sidePanel.getOptions({ windowId: ws[0].id }); } catch (e) { diag.optErr = String(e.message || e); }
    } catch (e) { diag.opened = false; diag.error = String(e.message || e); }
    respond({ ok: diag.opened !== false, diag });
    return true;
  }
  if (msg?.m === "tt.cmd") {
    const svc = await getService();
    await svc.ready();
    try {
      const m = { ...msg.msg };
      if (m.windowId === undefined || m.windowId === null) {
        const [w] = await chrome.windows.getAll({ windowTypes: ["normal"] });
        if (w) m.windowId = w.id;
      }
      const data = await svc.handle(m);
      respond({ ok: true, data });
    } catch (e) { respond({ ok: false, error: String(e.message || e) }); }
    return true;
  }
});

// warm-up: tabs.* subscriptions are attached immediately at SW start — otherwise tabs
// opened before the panel's first connection are lost to the tree (the "random"
// flat tree / missed closures class of bugs). ready() is idempotent (memoize).
getService().ready().catch(() => {});
