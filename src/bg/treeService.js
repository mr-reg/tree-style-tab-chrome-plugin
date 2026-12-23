// bg/treeService.js — the tree owner (05-architecture §2.1).
// The only writer of TreeStore; knows the chrome API; proxies panel actions;
// mirrors order into native tabs (D1) and softly recovers after a restart (D3).
import { TreeStore } from "../core/store.js";
import { dbg } from "../shared/debug.js";
import { planClose, planSuccessor, closeImpact } from "../core/policies.js";
import { computeMovePlan, EchoLedger } from "../core/order.js";
import { snapshotFromStore, rebuildStore } from "../core/recovery.js";
import { autoCollapseCandidates, autoPinCandidates } from "../core/auto.js";
import { LiveTabs } from "./liveTabs.js";
import { STR } from "../strings/en.js";
import { mergeSettings } from "../shared/config.js";

const TREE_KEY = "tree.v1";
const UNDO_KEY = "undo.v1";
const RECOVERY_KEY = "recovery.v1";
const BACKUP_PREFIX = "session.bak";  // FR-503 rotation
const BACKUP_MAX = 7;
const ECHO_MS = 300;              // D9
const SAVE_DEBOUNCE_MS = 500;     // 05 §2.3
const UNDO_MAX = 40;

/** Browser-level "new tab" (Ctrl+T / toolbar "+"): the new tab page itself.
 *  Some Chromium forks (Helium) stamp openerTabId on such a tab even though the
 *  user asked for a top-level tab, so it must not be nested under the opener.
 *  A genuine "opened from a tab" (target=_blank / window.open) lands on a real
 *  or about:blank url, never on the browser new-tab page, and still nests. */
export function isBrowserNewTab(t) {
  const u = (t && (t.url || t.pendingUrl)) || "";
  return u === "chrome://newtab/" || u === "about:newtab"
    || /^chrome-extension:\/\/[^/]+\/_\/newtab\b/i.test(u);
}

export class TreeService {
  /** @param {any} chromeApi @param {{onChange?:Function, log?:Function}} hooks */
  constructor(chromeApi, { onChange = () => {}, log = console.warn } = {}) {
    this.api = chromeApi;
    this.onChange = onChange;      // (windowId, seq, changes) → Diff broadcast
    this.log = log;
    this.store = new TreeStore();
    this.live = new LiveTabs(chromeApi);
    this.echo = new EchoLedger(ECHO_MS);
    this.settings = mergeSettings(null);
    this.undoStack = [];           // [{label, entries:[{parentId,tabId}]}] (FR-115)
    this.recoveryReport = null;    // {windowId, stats, quarantine}[] (FR-800)
    this._saveTimer = null;
    this._ready = null;
    this._lastReorder = new Map(); // windowId -> ts (debounce FR-401)
    this._mirrorBusy = 0;          // while >0, onMoved from our own mirroring is ignored
    this._moveGuardUntil = 0;      // after recovery: short chain protection from the onMoved heuristic
    this._moveGuardWin = new Set();
    this._pendingTabs = new Set(); // FR-401 keepPending: drop from the set on activation
  }

  async ready() {
    if (!this._ready) this._ready = this._init();
    return this._ready;
  }

  async _init() {
    await this._loadSettings();
    await this.live.init();
    this._subscribe(); // before recovery: events must not be lost during the initialization window
    await this._loadAndRecover();
    await this._loadUndo();
  }

  // ---------- load / recovery (FR-800, D3) ----------
  async _loadAndRecover() {
    const raw = await this.api.storage.local.get(TREE_KEY);
    let snapWindows = null;
    if (raw[TREE_KEY]) {
      try { snapWindows = new Map(raw[TREE_KEY].windows.map((w) => [w.ordinal, w.nodes])); }
      catch { snapWindows = null; }
    }
    const liveAll = [...this.live.tabs.values()];
    this._recoveryDbg = { snap: !!snapWindows, size: snapWindows ? snapWindows.size : 0, hadRaw: !!raw[TREE_KEY] };
    if (!snapWindows || !snapWindows.size) {
      // first run / no snapshot: build the tree from openerTabId (FR-400 on a cold
      // start); cycles and dangling links → flat roots. Order: parent first.
      const byId = new Map(liveAll.map((t) => [t.id, t]));
      const parentOf = new Map();
      const internalRe = /\/panel\/(group-tab|newtab-action)\.html/;
      for (const t of liveAll) {
        const op = t.openerTabId;
        const ok = this.settings.treatOpenedTabsAsChildren !== false
          && op != null && op !== t.id && byId.has(op)
          && byId.get(op).windowId === t.windowId && !internalRe.test(byId.get(op).url || "")
          && !isBrowserNewTab(t); // same rule as _onCreated: a browser new-tab stays a root
        parentOf.set(t.id, ok ? op : null);
      }
      const placed = new Set();
      const addInOrder = (id) => {
        if (placed.has(id)) return;
        const chain = [];
        let cur = id;
        while (cur != null && !placed.has(cur) && !chain.includes(cur)) {
          chain.push(cur);
          cur = parentOf.get(cur) ?? null;
        }
        for (const k of chain.reverse()) {
          const t = byId.get(k);
          const p = parentOf.get(k);
          const n = this.store.addTab(t.id, {
            parentId: placed.has(p) ? p : null, windowId: t.windowId, ordinal: t.index });
          n.url = t.url; n.title = t.title;
          n.lastAccessed = this.live.lastAccessed.get(t.id) || 0;
          placed.add(k);
        }
      };
      for (const t of liveAll) addInOrder(t.id);
      this._emitAll();
      return;
    }
    const out = rebuildStore(liveAll, snapWindows);
    this.store = out.store;
    // pull lastAccessed from the live cache
    for (const n of this.store.nodes.values())
      if (n.kind === "tab") n.lastAccessed = this.live.lastAccessed.get(n.id) || n.lastAccessed || 0;
    const total = out.totalStats;
    if (total.exact + total.heuristic + total.quarantined > 0 && (total.quarantined > 0 || total.snapLost > 0)) {
      this.recoveryReport = out.reports.filter((r) => r.stats.quarantined || r.stats.snapLost);
      await this.api.storage.local.set({ [RECOVERY_KEY]: { at: Date.now(), stats: total, reports: this.recoveryReport } });
      if (this.settings.recoveryNotify)
        this._notifyAll("recovery", this._recoveryText(total));
    } else {
      // full exact match — stay quiet
      await this.api.storage.local.remove(RECOVERY_KEY);
    }
    // order: after restore the native order may not match the tree — mirror once
    for (const wid of new Set([...this.store.nodes.values()].map((n) => n.windowId))) {
      this._moveGuardUntil = Date.now() + 5000; // restore floods onMoved — leave fresh chains alone
      this._moveGuardWin.add(wid);
      this.mirrorOrder(wid).catch(() => {});
    }
    // initialization race: tabs created between live.init and rebuild (listeners are
    // already attached) — append them, otherwise they settle as reverse ghosts (tree without them)
    for (const t of this.live.tabs.values()) {
      if (this.store.has(t.id)) continue;
      const p = t.openerTabId != null && this.store.has(t.openerTabId) ? t.openerTabId : null;
      const n = this.store.addTab(t.id, { parentId: p, windowId: t.windowId, ordinal: t.index });
      n.url = t.url; n.title = t.title;
    }
    this._emitAll();
  }

  _recoveryText(total) {
    const ok = total.exact + total.heuristic;
    const lost = total.quarantined + total.snapLost;
    return STR.recoveryPartial(ok, lost); // UX-review 2026-12: no "matched/window level"
  }

  // ---------- chrome events ----------
  _subscribe() {
    const a = this.api;
    a.tabs.onCreated.addListener((t) => this._onCreated(t));
    a.tabs.onRemoved.addListener((id, info) => this._onRemoved(id, info));
    a.tabs.onUpdated.addListener((id, ci, t) => this._onUpdated(id, ci, t));
    a.tabs.onMoved && a.tabs.onMoved.addListener((id, info) => this._onMoved(id, info));
    a.tabs.onAttached && a.tabs.onAttached.addListener((id, info) => this._onAttached(id, info));
    a.tabs.onActivated.addListener((info) => this._onActivated(info));
    a.windows.onCreated.addListener((w) => { this.live.onWindowCreated(w); this._emit(w.id); });
    a.windows.onRemoved.addListener((id) => this._onWindowRemoved(id));
    if (a.tabGroups) {
      a.tabGroups.onUpdated.addListener((g) => { this.live.onNativeGroupUpdated(g); this.live.pruneEmptyNativeGroups(); this._emit(g.windowId); });
      a.tabGroups.onRemoved && a.tabGroups.onRemoved.addListener((g) => { this.live.nativeGroups.delete(g.id); this._emit(g.windowId); });
    }
    // FR-702: settings are edited on the options page — catch changes and re-emit the snapshot
    if (a.storage?.onChanged) {
      a.storage.onChanged.addListener((changes, area) => {
        if (area !== "sync" || !changes["settings.v1"]) return;
        const nv = changes["settings.v1"].newValue;
        if (!nv) return;
        this.settings = mergeSettings(nv);
        this._emitAll();
      });
    }
  }

  _touchStore(changes, windowId) { this._emit(windowId, changes); this._scheduleSave(); }

  /** FR-109: a group with no children auto-closes (like "close when ≤N children"). */
  _pruneEmptyGroups(windowId) {
    let changed = false;
    for (const n of [...this.store.nodes.values()]) {
      if (n.kind !== "group" || (windowId != null && n.windowId !== windowId)) continue;
      if (this.store.childrenOf(n.id).length === 0) { this.store.remove(n.id, "liberate"); changed = true; }
    }
    if (changed) { this._emitWindow(windowId); this._scheduleSave(); }
  }

  _onCreated(t) {
    if (!t || t.windowId == null) return;
    dbg("svc:created", { id: t.id, opener: t.openerTabId, index: t.index, win: t.windowId });
    this.live.onCreated(t);
    let parentId = null;
    const internal = /\/panel\/(group-tab|newtab-action)\.html/.test(t.url || "");
    // Browser-level "new tab" (Ctrl+T / toolbar "+"): some Chromium forks (Helium) stamp
    // openerTabId on it even though the user asked for a top-level tab. Such a tab must
    // stay a ROOT; a real "opened from a tab" (target=_blank, window.open) still nests.
    const browserNewTab = isBrowserNewTab(t);
    if (!internal && !browserNewTab && this.settings.treatOpenedTabsAsChildren && t.openerTabId != null) { // FR-400/119 best-effort «open as child»
      const openerNode = this.store.get(t.openerTabId);
      if (openerNode && openerNode.windowId === t.windowId) parentId = t.openerTabId;
    }
    if (parentId == null) {
      // runner-up: if the parent has a next sibling — insert into its subtree (as TST does)
      // (simplified: we stay at the root; branching is decided by UI/DnD)
    }
    this.store.addTab(t.id, { parentId, windowId: t.windowId, ordinal: t.index,
      lastAccessed: t.active ? Date.now() : (this.live.lastAccessed.get(t.id) || 0) });
    this._reindexSiblings(parentId); // order within the parent — by native index (FR-100)
    const nn = this.store.get(t.id);
    if (nn) { nn.url = t.url || ""; nn.title = t.title || ""; }
    if (this.settings.autoAttachExpand && parentId != null) this.store.setCollapsed(parentId, false);
    this._touchStore([{ op: "add", id: t.id, parentId, windowId: t.windowId }], t.windowId);
  }

  async _onRemoved(id, info) {
    const node = this.store.get(id);
    dbg("svc:removed", { id, kids: node ? this.store.childrenOf(id).length : 0, parent: node?.parentId });
    const win = node ? node.windowId : (info && info.windowId);
    this.live.onRemoved(id);
    if (node) {
      // FR-118 wave 8: children follow the CLOSED tab's policy even when the
      // browser itself closed it (Ctrl+W / native strip): re-parent to the
      // grandparent in place, never scatter the branch to the window root.
      this.store.remove(id, "reparent");
      this._touchStore([{ op: "remove", id, windowId: win }], win);
      this._pruneEmptyGroups(win);
    }
  }

  _onUpdated(id, ci, t) {
    this.live.onUpdated(id, ci, t);
    const node = this.store.get(id);
    if (node) {
      if (ci && "title" in ci) node.title = ci.title;
      if (t && t.url && node.url !== t.url) node.url = t.url;
    }
    if (node && t && t.windowId != null && node.windowId !== t.windowId) {
      // transfer between windows (dragging included)
      node.windowId = t.windowId; node.parentId = null; node.ordinal = t.index;
      this._touchStore([{ op: "move", id, parentId: null, windowId: t.windowId }], t.windowId);
    }
    // re-render on any visual change (FR-200: loading/discarded/muted/pinned…)
    if (ci && Object.keys(ci).length) this._emit(t ? t.windowId : null);
  }

  _onMoved(id, info) {
    dbg("svc:moved", { id, index: info?.index, win: info?.windowId, mirroring: this._mirrorBusy > 0 });
    this.live.onMoved(id, info);
    if (this._mirrorBusy > 0) return; // events inside our own bulk-move (D9)
    const movedNode = this.store.get(id);
    const movedWin = movedNode ? movedNode.windowId : info.windowId;
    if (Date.now() < this._moveGuardUntil && this._moveGuardWin.has(movedWin)) {
      this._touchStore([{ op: "move", id, parentId: movedNode?.parentId ?? null, windowId: movedWin }], movedWin);
      return; // events after restore/window load — recovery already decided the hierarchy
    }
    if (this.echo.consume(id, info.toIndex)) return; // our own rearrangement
    // user's manual move: re-attach the parent to the prefix neighbor (TST heuristic)
    const node = this.store.get(id);
    if (!node) return;
    const win = this.live.listForWindow(node.windowId);
    const idx = win.findIndex((t) => t.id === id);
    let parentId = null;
    // walk back over unpinned tabs: the nearest unpinned tab on the left becomes the parent,
    // while its depth >= depth(moved) — the "reverse runner-up" heuristic
    for (let i = idx - 1; i >= 0; i--) {
      const cand = this.store.get(win[i].id);
      if (!cand || win[i].pinned) break;
      parentId = win[i].id; break;
    }
    if (parentId !== node.parentId) {
      this.store.reparent(id, parentId);
      this._touchStore([{ op: "move", id, parentId, windowId: node.windowId }], node.windowId);
    } else this._scheduleSave();
  }

  _onAttached(id, info) {
    this.live.init().then(() => {
      const node = this.store.get(id) || this.store.addTab(id, { windowId: info.newWindowId, ordinal: info.newPosition });
      node.windowId = info.newWindowId; node.parentId = null; node.ordinal = info.newPosition;
      this._touchStore([{ op: "add", id, parentId: null, windowId: info.newWindowId }], info.newWindowId);
    });
  }

  _onActivated(info) {
    this.live.onActivated(info.tabId, info.windowId);
    this._pendingTabs.delete(info.tabId); // FR-401: became active — no longer pending
    const n = this.store.get(info.tabId);
    if (n) { n.lastAccessed = Date.now(); this._scheduleSave(); }
    if (n && this.settings.expandActiveBranch && n) this._expandAncestors(n); // FR-103: both flags are independent
    if (this.settings.collapseOthersOnActivate && n) this._autoCollapseSiblings(info.tabId);
    this._emit(info.windowId);
  }

  /** FR-103: expand the branch to the root (no emit — we do a shared emit). */
  _expandAncestors(n) {
    let changed = false, pid = n.parentId, guard = 0;
    while (pid != null && guard++ < 200) {
      const p = this.store.get(pid);
      if (!p) break;
      if (p.collapsed) { this.store.setCollapsed(pid, false); changed = true; }
      pid = p.parentId;
    }
    if (changed) this._scheduleSave();
    return changed;
  }
  /** FR-103: collapse everything except ancestors and descendants of the active tab. */
  _autoCollapseSiblings(tabId) {
    const n = this.store.get(tabId); if (!n) return;
    const keep = new Set();
    let pid = n.parentId, guard = 0;
    while (pid != null && guard++ < 200) { keep.add(pid); pid = this.store.get(pid)?.parentId ?? null; }
    for (const id of this.store.descendants(tabId)) keep.add(id);
    keep.add(tabId);
    let changed = false;
    for (const node of this.store.nodes.values()) {
      if (node.windowId !== n.windowId) continue;
      if (!keep.has(node.id) && !node.collapsed && this.store.childrenOf(node.id).length) {
        this.store.setCollapsed(node.id, true); changed = true;
      }
    }
    if (changed) this._scheduleSave();
  }

  _onWindowRemoved(id) {
    this.live.onWindowRemoved(id);
    this.store.prune((n) => n.windowId === id);
    this._emit(id); this._scheduleSave();
  }

  // ---------- emit and persist ----------
  _emit(windowId, changes = null) { this.onChange(windowId, this.store.seq, changes); }
  _emitAll() { this.onChange(undefined, this.store.seq, null); }
  _notifyAll(kind, text) { this.onChange(undefined, this.store.seq, null, { kind, text }); }
  _scheduleSave() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this._saveNow(), SAVE_DEBOUNCE_MS);
  }
  async _saveNow() {
    try { await this.api.storage.local.set({ [TREE_KEY]: snapshotFromStore(this.store) }); }
    catch (e) { this.log("save failed", e); return; }
    await this._rotateSessionBackups().catch((e) => this.log("backup failed", e));
  }

  // ---------- settings ----------
  async _loadSettings() {
    const raw = await this.api.storage.sync.get("settings.v1");
    this.settings = mergeSettings(raw["settings.v1"]);
  }
  async setSetting(key, value) {
    const clone = mergeSettings(this.settings);
    if (!(key in clone)) throw new Error("unknown setting: " + key);
    clone[key] = value;
    this.settings = clone;
    await this.api.storage.sync.set({ "settings.v1": clone });
    this._emitAll();
  }

  /** Nodes of one window for the Diff stream (WindowTree, M1). */
  windowTree(windowId) {
    return { seq: this.store.seq,
      nodes: [...this.store.nodes.values()].filter((n) => n.windowId === windowId).map((n) => ({ ...n })) };
  }

  // ---------- snapshot for the panel ----------
  snapshot(windowId) {
    return {
      tree: this.store.toJSON(),
      tabs: this.live.listForWindow(windowId),
      groups: [...this.live.nativeGroups.values()].filter((g) => g.windowId === windowId),
      settings: this.settings,
      pending: [...(this._pendingTabs || [])], // FR-401: not-yet-loaded tabs
      windowId,
    };
  }

  // ---------- panel commands (protocol) ----------
  /** @returns {Promise<any>|any} */
  async handle(msg) {
    switch (msg.m) {
      case "Ping": return "pong";
      case "GetSnapshot": return this.snapshot(msg.windowId);
      case "GetSettings": return this.settings;
      case "SetSetting": return this.setSetting(msg.key, msg.value);
      case "MirrorNow": return this.mirrorOrder(msg.windowId ?? this.store.get(msg.tabIds?.[0])?.windowId);
      case "SaveNow": await this._saveNow(); return true;
      case "AutoMaintenance": return this.runAutoMaintenance();
      case "RunCommand": return this.__runCommand ? this.__runCommand(msg.command) : Promise.reject(new Error("command runner not wired"));
      case "GetRecoveryReport": return this.recoveryReport ?? (this._recoveryDbg ? { dbg: this._recoveryDbg } : null);
      case "AckRecoveryReport": this.recoveryReport = null; await this.api.storage.local.remove(RECOVERY_KEY); return true;

      case "SetParent": return this.cmdSetParent(msg);
      case "NewGroup": return this.cmdNewGroup(msg);
      case "NewGroupTab": return this.cmdNewGroupTab(msg);
      case "RenameGroup": return this.cmdRenameGroup(msg);
      case "RemoveGroup": return this.cmdRemoveGroup(msg.groupId);
      case "MoveGroup": return this.cmdMoveGroup(msg);
      case "ToggleCollapse": return this.cmdToggleCollapse(msg);
      case "CollapseAllButAncestorsOf": return this.cmdCollapseAllBut(msg);
      case "ExpandAll": return this.cmdExpandAll(msg);
      case "CloseTree": return this.cmdCloseTree(msg);
      case "CloseDescendants": return this.cmdCloseDescendants(msg);
      case "CloseTab": return this.cmdCloseTab(msg);
      case "Activate": return this.api.tabs.update(msg.tabId, { active: true });
      case "NewTab": return this.cmdNewTab(msg);
      case "MoveTab": return this.cmdMoveTab(msg);
      case "DetachTab": return this.cmdDetachTab(msg);
      case "DuplicateTree": return this.cmdDuplicateTree(msg);
      case "MuteTree": return this.cmdMuteTree(msg);
      case "BookmarkTree": return this.cmdBookmarkTree(msg);
      case "UndoClose": return this.cmdUndoClose(msg.count || 1);
      case "GetUndoCount": return this.undoStack.length;
      case "Deduplicate": return this.cmdDeduplicate(msg.windowId);
      case "ReloadTree": return this.cmdReloadTree(msg.tabId);
      case "CloseBelow": return this.cmdCloseBelow(msg.tabId, msg.ids, msg.confirmed);
      case "CloseOthers": return this.cmdCloseOthers(msg.tabId, msg.confirmed === true);
      case "UnloadTree": return this.cmdUnloadTree(msg.tabId);
      case "PinTab": return this.cmdPinTab(msg.tabId, msg.pinned);
      case "CopyLinks": return this.cmdCopyLinks(msg.tabId ?? null);
      case "ReopenClosed": return this.cmdReopenClosed(msg.count ?? 1);
      case "OpenFolderAsTree": return this.cmdOpenFolderAsTree(msg.bookmarkId, msg.windowId);
      case "ListBookmarkFolders": return this.cmdListBookmarkFolders();
      case "BookmarkTreeAsFolders": return this.cmdBookmarkTreeAsFolders(msg.tabId);
      case "SetNativeGroup": return this.cmdSetNativeGroup(msg.tabId, msg.groupId ?? -1);
      case "CreateNativeGroup": return this.cmdCreateNativeGroup(msg);
      case "TearOffGroup": return this.cmdTearOffGroup(msg.tabId);
      case "NewTabClipboard": return this.cmdNewTabClipboard(msg);
      case "ListSessionBackups": return this.cmdListSessionBackups();
      case "RestoreSessionBackup": return this.cmdRestoreSessionBackup(msg.key);
      case "NativeExport": return this.cmdNativeExport(msg.windowId);
      case "NativeImport": return this.cmdNativeImport(msg.url, msg.windowId);
      case "DedupeTabsActivate": return this.cmdDedupeActivate(msg);
      case "ExportSession": return JSON.stringify(snapshotFromStore(this.store), null, 1);
      case "DbgStorageKeys": { const all = await this.api.storage.local.get(null);
        return Object.entries(all).map(([k, v]) => `${k}:${typeof v === "string" ? v.length : JSON.stringify(v)?.length ?? 0}`).join(","); }
      case "ImportSession": return this.cmdImportSession(msg.json, msg.merge === true);
      default: throw new Error("unknown message: " + msg.m);
    }
  }

  _emitWindow(windowId) { this._emit(windowId); this._scheduleSave(); }

  cmdSetParent({ tabId, parentId }) {
    const ok = this.store.reparent(tabId, parentId);
    if (!ok) throw new Error("reparent rejected (cycle or unknown node)");
    this._emitWindow(this.store.get(tabId).windowId);
    return true;
  }

  cmdNewGroup({ windowId, parentId = null, title }) {
    const gid = this.store.createGroup({ windowId, parentId, title: title || "Group" });
    this._emitWindow(windowId);
    return gid;
  }

  /** Remove a group node: children move to its place (under its parent). */
  cmdRemoveGroup(groupId) {
    const n = this.store.get(groupId);
    if (!n || n.kind !== "group") throw new Error("not a group");
    const win = n.windowId;
    const parent = n.parentId;
    const kids = this.store.childrenOf(groupId);
    const ord = n.ordinal;
    this.store.remove(groupId, "liberate");
    kids.forEach((k, i) => {
      if (parent != null) this.store.reparent(k, parent);
      this.store.setOrdinal(k, ord + i / 100);
    });
    this._emitWindow(win);
    return true;
  }

  /** "Open group as tab": a real viewer tab at group-tab.html#gid (FR-121). */
  async cmdNewGroupTab({ groupId, windowId }) {
    const n = this.store.get(groupId);
    if (!n || n.kind !== "group") throw new Error("not a group");
    const url = this.api.runtime?.getURL
      ? `${this.api.runtime.getURL("panel/group-tab.html")}#${groupId}`
      : null;
    if (!url) throw new Error("no runtime.getURL");
    const t = await this.api.tabs.create({ windowId: windowId ?? n.windowId, url, active: true });
    return t;
  }

  cmdRenameGroup({ groupId, title }) {
    const n = this.store.get(groupId);
    if (!n || n.kind !== "group") throw new Error("not a group");
    n.title = String(title).slice(0, 200);
    this._emitWindow(n.windowId);
    return true;
  }

  cmdMoveGroup({ groupId, parentId, refTabId, before, windowId }) {
    if (parentId != null && !this.store.reparent(groupId, parentId)) throw new Error("reparent rejected");
    if (refTabId != null) {
      const ref = this.store.get(refTabId);
      const node = this.store.get(groupId);
      if (ref && node && ref.parentId === (parentId ?? null)) {
        const sibs = this.store.childrenOf(parentId ?? null).filter((x) => x !== groupId);
        const ri = sibs.indexOf(refTabId);
        const ordinals = sibs.map((x) => this.store.get(x).ordinal);
        const pos = ri < 0 ? ordinals.length : (before ? ri : ri + 1);
        const beforeVal = ordinals[pos - 1] ?? (node.ordinal - 2);
        const afterVal = ordinals[pos] ?? (beforeVal + 2);
        node.ordinal = Math.floor((beforeVal + afterVal) / 2) || pos;
        this.store.seq++;
      }
    }
    this._emitWindow(windowId ?? this.store.get(groupId).windowId);
    return true;
  }

  /** FR-102: collapse/expand a node (click/hotkey); state kept in the store. */
  cmdToggleCollapse({ tabId, collapsed }) {
    this.store.setCollapsed(tabId, collapsed);
    this._emitWindow(this.store.get(tabId)?.windowId);
    return true;
  }

  cmdCollapseAllBut({ tabId }) {
    const n = this.store.get(tabId); if (!n) return false;
    const keep = new Set();
    for (let p = n.parentId; p != null; p = this.store.get(p)?.parentId ?? null) keep.add(p);
    keep.add(tabId);
    for (const node of this.store.nodes.values())
      if (node.windowId === n.windowId && !keep.has(node.id)) node.collapsed = true;
    this._emitWindow(n.windowId);
    return true;
  }

  cmdExpandAll({ windowId }) {
    this.store.expandAll(windowId);
    this._emitWindow(windowId);
    return true;
  }

  async cmdCloseTree({ tabId, mode, confirmed = false }) {
    const node = this.store.get(tabId); if (!node) return null;
    const impact = closeImpact(this.store, [tabId]);
    const thr = this.settings.closeConfirmThreshold ?? 15;
    if (!confirmed && thr > 0 && impact >= thr)
      return { needConfirm: true, impact };
    const plan = planClose(this.store, [tabId], mode);
    // successor BEFORE closing (FR-114)
    const win = this.live.listForWindow(node.windowId);
    const successor = planSuccessor(this.store, plan.closeTabIds, tabId, win, this.settings.successorMode || "parent");
    this._recordDead(plan.closeTabIds);
    // undo snapshot (FR-115)
    this._pushUndo("Close subtree", plan.closeTabIds.map((id) => {
      const n = this.store.get(id);
      return { parentId: n.parentId, tabId: id, windowId: n.windowId, ordinal: n.ordinal };
    }));
    await this.api.tabs.remove(plan.closeTabIds.filter((id) => this.live.tabs.has(id)));
    for (const s of plan.storePlan) this.store.remove(s.id, s.mode, { title: this.store.get(s.id)?.title });
    this._emitWindow(node.windowId);
    if (successor != null && this.live.tabs.has(successor)) await this.api.tabs.update(successor, { active: true });
    return { closed: plan.closeTabIds.length };
  }

  async cmdCloseDescendants({ tabId, confirmed = false }) {
    // FR-108 (user 2026-12-23): the × on the synthetic "Tabs from X" row. The
    // blast radius is the subtree of the pinned tab; the pinned tab itself
    // stays pinned — its icon in the strip is not a tree row and not a target.
    const node = this.store.get(tabId); if (!node) return null;
    const kids = this.store.childrenOf(tabId);
    const doomed = [];
    for (const k of kids) doomed.push(k, ...this.store.descendants(k));
    if (!doomed.length) return { closed: 0 };
    const thr = this.settings.closeConfirmThreshold ?? 15;
    if (!confirmed && thr > 0 && doomed.length >= thr)
      return { needConfirm: true, impact: doomed.length };
    const win = this.live.listForWindow(node.windowId);
    const activeWasDoomed = win.some((t) => t.active && doomed.includes(t.id));
    this._recordDead(doomed);
    this._pushUndo("Close tabs from pinned", doomed.map((id) => {
      const n = this.store.get(id);
      return { parentId: n.parentId, tabId: id, windowId: n.windowId, ordinal: n.ordinal };
    }));
    await this.api.tabs.remove(doomed.filter((id) => this.live.tabs.has(id)));
    for (const k of kids) this.store.remove(k, "cascade");
    this._emitWindow(node.windowId);
    if (activeWasDoomed && this.live.tabs.has(tabId))
      await this.api.tabs.update(tabId, { active: true }).catch(() => {});
    return { closed: doomed.length };
  }

  async cmdCloseTab({ tabId }) {
    const node = this.store.get(tabId);
    if (node?.kind === "group") return this.cmdRemoveGroup(tabId);
    if (!node) { await this.api.tabs.remove(tabId); return null; }
    const win = this.live.listForWindow(node.windowId);
    const successor = planSuccessor(this.store, [tabId], tabId, win, this.settings.successorMode || "parent");
    this._recordDead([tabId, ...this.store.descendants(tabId)]);
    this._pushUndo("Close tab", [{ parentId: node.parentId, tabId, windowId: node.windowId, ordinal: node.ordinal }]);
    await this.api.tabs.remove(tabId);
    dbg("svc:CloseTab", { tabId, kids: this.store.childrenOf(tabId).length, parent: node.parentId });
    // FR-118 wave 8: a PLAIN close re-parents children to the closing tab's own
    // parent (grandparent), keeping the spot — NOT to the window root, which
    // scattered a whole branch across the top level (user 2026-12-17). The
    // explicit "Close tabs opened from this one" (CloseTree/liberate) still frees.
    this.store.remove(tabId, "reparent", { title: node.title });
    this._emitWindow(node.windowId);
    this._pruneEmptyGroups(node.windowId); // FR-109
    if (successor != null && this.live.tabs.has(successor)) await this.api.tabs.update(successor, { active: true });
    return true;
  }

  async cmdNewTab({ parentId, windowId, url, index, position, pending }) {
    const props = { windowId };
    if (url) props.url = url;
    const active = this.settings.newTabBg !== true; // foreground by default
    if (!active) props.active = false;
    const pos = position || this.settings.newTabPosition || "lastChild";
    if (parentId != null && pos !== "independent") {
      if (pos === "firstChild") {
        const first = this._firstTabIndexInSubtree(parentId);
        const p = this.live.get(parentId);
        props.index = first != null ? first : (p ? p.index + 1 : undefined);
      } else if (pos === "nextSibling") {
        const pn = this.store.get(parentId);
        const sibs = this.store.childrenOf(pn?.parentId ?? null).filter((id) => this.store.get(id)?.kind === "tab");
        const after = sibs.indexOf(parentId);
        const tail = sibs.slice(after + 1).map((id) => this.live.get(id)?.index).filter((v) => v != null);
        if (tail.length) props.index = Math.min(...tail);
        else { const last = this._lastTabIndexInSubtree(parentId); if (last != null) props.index = last + 1; }
      } else { // lastChild
        const parentLive = this._lastTabIndexInSubtree(parentId);
        if (parentLive != null) props.index = parentLive + 1;
      }
      // mirror both the tree and the native order: a newly created tab's ordinal
      // is computed below (_reindexSiblings); for now — by the insertion point
      void 0;
    } else if (pos === "independent") {
      parentId = null;
    }
    if (index != null) props.index = index;
    const keep = pending ?? this.settings.keepPending;
    const t = await this.api.tabs.create(props);
    if (keep) { // FR-401: created — discard immediately; activate will wake it
      // UX-rev 2026-12: no url condition — empty (about:blank) new tabs get discarded too
      this._pendingTabs = this._pendingTabs || new Set(); this._pendingTabs.add(t.id);
      this.api.tabs.discard?.(t.id).catch?.(() => {});
    }
    // the tree is set in onCreated (openerTabId); if the parent was given explicitly — append it
    if (parentId != null && t.id != null) {
      // onCreated may have already attached via openerTabId; rewrite to the explicit parent
      const n = this.store.get(t.id);
      if (n && n.parentId !== parentId) {
        this.store.reparent(t.id, parentId);
        this._reindexSiblings(parentId); // order by native index, no tie-breaks (FR-100)
      }
      this.store.setCollapsed(parentId, false);
      this._emitWindow(windowId);
    }
    return t;
  }

  /** FR-100: a new tab lands in the middle of a row — neighbors' ordinals go stale
   *  (stored values ≠ native row). Pack the parent's children tightly by live.index:
   *  the tree already mirrors the native DFS (cmdMoveTab), so the order does not change,
   *  and the ordinal tie-breaks are gone. */
  _reindexSiblings(parentId) {
    const sibs = this.store.childrenOf(parentId).filter((id) => this.store.get(id)?.kind === "tab" && this.live.tabs.has(id));
    sibs.sort((a, b) => (this.live.get(a)?.index ?? 0) - (this.live.get(b)?.index ?? 0));
    sibs.forEach((id, i) => { const n = this.store.get(id); if (n) n.ordinal = (i + 1) * 10; });
  }

  _firstTabIndexInSubtree(rootId) {
    const kids = this.store.childrenOf(rootId).filter((id) => this.store.get(id)?.kind === "tab");
    let best = null;
    for (const id of kids) { const t = this.live.get(id); if (t && (best == null || t.index < best)) best = t.index; }
    return best;
  }
  _lastTabIndexInSubtree(rootId) {
    const ids = new Set(this.store.descendants(rootId)); ids.add(rootId);
    let best = null;
    for (const id of ids) { const t = this.live.get(id); if (t && (best == null || t.index > best)) best = t.index; }
    return best;
  }

  async cmdMoveTab({ tabId, parentId, refTabId, before, windowId, ordinal }) {
    // 1) the tree — source of truth. parentId is sent by every caller (panel/selfcheck);
    // an explicit null means "to the root level" even together with refTabId —
    // that is how "drag a child onto a root row's edge / move out of the parent" arrives.
    if (parentId !== undefined) {
      const targetParent = parentId === null ? null : parentId;
      if (targetParent !== null && !this.store.reparent(tabId, targetParent)) throw new Error("reparent rejected");
      if (targetParent === null) this.store.reparent(tabId, null);
    }
    const node = this.store.get(tabId);
    // 2) position among siblings
    if (ordinal != null && refTabId == null) {
      // FR-108 (user 2026-12-23): an explicit ordinal lands the tab between two
      // rows that are neighbors in the VIEW only (e.g. right above the synthetic
      // "Tabs from X" block, which is not a tab) — no ref tab exists to split on.
      node.ordinal = ordinal;
      this.store.seq++;
    } else if (refTabId != null) {
      const sibs = this.store.childrenOf(node.parentId).filter((x) => x !== tabId);
      const ri = sibs.indexOf(refTabId);
      const pos = ri < 0 ? sibs.length : (before ? ri : ri + 1);
      // dense reindex (step 10): a 'before' insert cannot collide with
      // a neighbor's ordinal — the old mid-point gave a tie (0||pos) and "before" turned into "after"
      sibs.splice(pos, 0, tabId);
      sibs.forEach((x, i) => { const n = this.store.get(x); if (n) n.ordinal = (i + 1) * 10; });
      this.store.seq++;
    }
    this._emitWindow(windowId ?? node.windowId);
    // 3) mirror the order (D1)
    await this.mirrorOrder(windowId ?? node.windowId);
    return true;
  }

  async mirrorOrder(windowId) {
    const now = Date.now();
    if ((this._lastReorder.get(windowId) || 0) > now - 60) return; // debounce
    this._lastReorder.set(windowId, now);
    const tabs = this.live.listForWindow(windowId);
    const plan = computeMovePlan(this.store, tabs, windowId);
    this._mirrorBusy = (this._mirrorBusy || 0) + 1; // "mirror window": every onMoved counts as ours
    try {
      for (const mv of plan) {
        this.echo.expect(mv.tabIds, mv.index, now);
        try { await this.api.tabs.move(mv.tabIds.length === 1 ? mv.tabIds[0] : mv.tabIds, { index: mv.index }); }
        catch (e) { this.log("mirror move failed", e); }
      }
    } finally { this._mirrorBusy--; }
    return plan.length;
  }

  async cmdDetachTab({ tabId, index }) {
    const node = this.store.get(tabId);
    const oldWin = node?.windowId;
    // detach = its own window (in TST that is a window; an index seed loses meaning)
    const w = await this.api.windows.create({ tabId });
    if (node) { this.store.reparent(tabId, null); if (oldWin != null) this._emitWindow(oldWin); }
    return w;
  }

  async cmdDuplicateTree({ tabId }) {
    const ids = [tabId, ...this.store.descendants(tabId)].filter((id) => this.store.get(id)?.kind === "tab");
    const tabs = ids.map((id) => this.live.get(id)).filter(Boolean);
    const clones = [];
    const idMap = new Map();
    for (const t of tabs) {
      const c = await this.api.tabs.create({ windowId: t.windowId, url: t.url, index: (t.index ?? 0) + 1 + clones.length, active: false });
      idMap.set(t.id, c.id);
      clones.push(c.id);
    }
    for (const t of tabs) {
      const c = idMap.get(t.id); const n = this.store.get(t.id);
      if (c == null || !n) continue;
      const parentClone = n.parentId != null ? idMap.get(n.parentId) : null;
      this.store.addTab(c, { parentId: parentClone ?? null, windowId: t.windowId, ordinal: (n.ordinal ?? 0) + 0.5 });
      if (parentClone != null) this.store.setCollapsed(parentClone, false);
    }
    this._emitWindow(tabs[0]?.windowId);
    await this.mirrorOrder(tabs[0]?.windowId);
    return clones;
  }

  async cmdMuteTree({ tabId, muted }) {
    const ids = [tabId, ...this.store.descendants(tabId)].filter((id) => this.store.get(id)?.kind === "tab");
    await Promise.all(ids.map((id) => this.api.tabs.update(id, { muted })));
    return ids.length;
  }

  _treeTabIds(tabId) {
    if (tabId == null) return [...this.live.tabs.values()].map((t) => t.id);
    return [tabId, ...this.store.descendants(tabId)].filter((id) => this.store.get(id)?.kind === "tab");
  }

  /** FR-112: reload the whole tree; the topmost node stays active. */
  async cmdReloadTree(tabId) {
    const ids = this._treeTabIds(tabId).filter((id) => this.live.tabs.has(id));
    if (tabId != null && this.live.tabs.get(tabId)?.active) {
      const t = this.live.get(tabId);
      await this.api.tabs.update(t.id, { active: true });
      await this.api.tabs.reload(t.id);
      for (const id of ids) if (id !== t.id) await this.api.tabs.reload(id).catch?.(() => {});
    } else {
      for (const id of ids) await this.api.tabs.reload(id).catch?.(() => {});
    }
    return ids.length;
  }
  /** FR-201: close every tab in the window except the node's subtree ("close others" from B1). */
  /** The extension's own tabs (panel opened as a tab, options) are not "others":
   *  a tab manager does not close its own UI (like TST never touching its sidebar). */
  _isSelfTab(t) {
    const origin = this.api.runtime?.getURL?.("") || "";
    return !!origin && typeof t?.url === "string" && t.url.startsWith(origin);
  }

  async cmdCloseOthers(tabId, confirmed = false) {
    const node = this.store.get(tabId); if (!node) return null;
    const keep = new Set(this._treeTabIds(tabId));
    const win = this.live.listForWindow(node.windowId).filter((t) => !keep.has(t.id) && !t.pinned && !this._isSelfTab(t));
    const thr = this.settings.closeConfirmThreshold ?? 15;
    // UX-rev 2026-12: the threshold applies to this command too — the setting label says so honestly
    if (!confirmed && thr > 0 && win.length >= thr) return { needConfirm: true, impact: win.length };
    const ids = win.map((t) => t.id);
    if (!ids.length) return { closed: 0 };
    this._recordDead(ids);
    this._pushUndo("Close others", ids.map((id) => { const n = this.store.get(id);
      return { parentId: n?.parentId ?? null, tabId: id, windowId: node.windowId, ordinal: n?.ordinal ?? 0 }; }));
    await this.api.tabs.remove(ids);
    for (const id of ids) if (this.store.has(id)) this.store.remove(id, "liberate");
    this._emitWindow(node.windowId);
    return { closed: ids.length };
  }
  /**
   * FR-116 (v2, user decision 2026-12-16): "close tabs below" is a VISUAL cut line —
   * the panel sends the concrete ids it shows from the anchor row down (the anchor
   * included), and they close as given: children, foreign roots, other windows'
   * tabs that the panel lists here. Structure is NOT re-derived here; only safety
   * filters run: the id must be alive, unpinned, and never the extension's own tab.
   * Without `ids` (keyboard/legacy callers) fall back to native index below the anchor.
   */
  async cmdCloseBelow(tabId, ids, confirmed = false) {
    const node = this.store.get(tabId); if (!node) return null;
    let win;
    if (Array.isArray(ids)) {
      // dedup defensively: chrome.tabs.remove throws on a repeated id and then the
      // whole command dies silently (the chain-tree walk bug of 2026-12-16)
      win = [...new Set(ids)].filter((id) => {
        const t = this.live.get(id);
        return t && !t.pinned && !this._isSelfTab(t);
      });
    } else {
      const anchor = this.live.get(tabId);
      if (!anchor) return null; // group rows have no live tab: nothing to anchor by index
      win = this.live.listForWindow(node.windowId)
        .filter((t) => t.index > anchor.index && !t.pinned && !this._isSelfTab(t));
    }
    const thr = this.settings.closeConfirmThreshold ?? 15;
    if (!confirmed && thr > 0 && win.length >= thr) return { needConfirm: true, impact: win.length };
    ids = win.map((t) => t.id ?? t);
    if (!ids.length) return { closed: 0 };
    this._recordDead(ids);
    this._pushUndo("Close below", ids.map((id) => { const n = this.store.get(id); const t = this.live.get(id);
      return { parentId: n?.parentId ?? null, tabId: id, windowId: t?.windowId ?? n?.windowId ?? node.windowId,
        ordinal: n?.ordinal ?? 0 }; }));
    await this.api.tabs.remove(ids);
    for (const id of ids) if (this.store.has(id)) this.store.remove(id, "liberate");
    this._emitWindow(node.windowId);
    return { closed: ids.length };
  }
  /** FR-112b: unload (discard) the whole tree except the active tab. */
  async cmdUnloadTree(tabId) {
    const ids = this._treeTabIds(tabId).filter((id) => this.live.tabs.has(id) && !this.live.tabs.get(id)?.active);
    let n = 0;
    for (const id of ids) { try { await this.api.tabs.discard(id); n++; } catch { /* no API */ } }
    this._emit(this.store.get(tabId ?? ids[0])?.windowId);
    return n;
  }
  /** FR-402: pin/unpin the whole tree. */
  /** FR-120: tear off — the node's children into a popup window (windows.create with a url list: tabIds rejected in M0). */
  async cmdTearOffGroup(tabId) {
    const kids = [];
    const dfs = (id) => { for (const c of this.store.childrenOf(id)) { const n = this.store.get(c);
      if (!n) continue; if (n.kind === "tab" && n.id > 0) kids.push(n.id); dfs(c); } };
    if (this.store.get(tabId)?.kind === "tab") kids.unshift(tabId);
    dfs(tabId);
    const urls = [];
    for (const id of kids) { const t = this.live.get(id); if (t?.url && !/^(chrome|chrome-extension|devtools|edge|view-source):/.test(t.url)) urls.push(t.url); }
    if (!urls.length) return null;
    await this.api.windows.create({ url: urls, type: "popup", width: 1000, height: 760 });
    this._recordDead(kids);
    this._pushUndo("Tear off", kids.map((id) => { const n = this.store.get(id);
      return { parentId: n?.parentId ?? null, tabId: id, windowId: n?.windowId ?? -1, ordinal: n?.ordinal ?? 0 }; }));
    await this.api.tabs.remove(kids);
    this._emitAll();
    return { moved: urls.length };
  }
  async cmdPinTab(tabId, pinned) {
    // FR-108 (FF-style): pin/unpin ONE tab natively. The tab leaves/joins the
    // panel's pinned strip; its children regroup under a synthetic parent there.
    try { await this.api.tabs.update(tabId, { pinned: pinned !== false }); } catch { /* closed */ }
    this.live.onUpdated(tabId, { pinned: pinned !== false });
    this._emit(this.store.get(tabId)?.windowId);
    return true;
  }
  async cmdPinTree(tabId, pinned) {
    const ids = this._treeTabIds(tabId);
    for (const id of ids) {
      try { await this.api.tabs.update(id, { pinned: pinned !== false }); this.live.onUpdated(id, { pinned: pinned !== false }); } catch { /* closed */ }
    }
    this._emitWindow(this.store.get(tabId)?.windowId);
    return ids.length;
  }
  /** FR-505: subtree links to the clipboard (plain text). */
  cmdCopyLinks(tabId) {
    const urls = this._treeTabIds(tabId).map((id) => this.live.get(id)?.url).filter((u) => u && /^https?:/.test(u));
    return urls.join("\n");
  }
  /** FR-406: reopen N recently closed tabs. */
  async cmdReopenClosed(count = 1) {
    if (!this.api.sessions) return 0;
    let n = 0;
    for (let i = 0; i < count; i++) {
      try { const t = await this.api.sessions.restore(); if (t) n++; else break; } catch { break; }
    }
    return n;
  }
  /** FR-501: "Open All as a Tree" from a bookmark folder (recursively, subtree under the active tab). */
  async cmdOpenFolderAsTree(bookmarkId, windowId, parentId) {
    const tree = await this.api.bookmarks.getSubTree(bookmarkId);
    const win = windowId ?? (await this.api.windows.getCurrent?.())?.id ?? -1;
    const root = await this.cmdNewGroup({ windowId: win, title: tree[0]?.title || "Bookmarks" });
    if (parentId != null) this.store.reparent(root, parentId);
    const walk = async (node, parentGroupId, depth) => {
      if (depth > 8) return;
      for (const ch of node.children || []) {
        if (ch.url) {
          if (!/^https?:/.test(ch.url)) continue;
          await this.cmdNewTab({ parentId: parentGroupId, windowId: win, url: ch.url });
        } else if (ch.children) {
          const g = await this.cmdNewGroup({ windowId: win, title: ch.title || "Folder" });
          this.store.reparent(g, parentGroupId);
          await walk(ch, g, depth + 1);
        }
      }
    };
    await walk(tree[0], root, 0);
    this.store.setCollapsed(parentId ?? root, false);
    await this.mirrorOrder(win);
    this._emitWindow(win);
    return root;
  }
  async cmdListBookmarkFolders() {
    const tree = await this.api.bookmarks.getTree();
    const out = [];
    const walk = (node, path) => {
      if (node.url) return;
      const p = node.parentId ? path + " / " + node.title : node.title || "";
      if (node.parentId) out.push({ id: node.id, path: p.replace(/^Bookmarks \//, "") });
      for (const ch of node.children || []) walk(ch, p);
    };
    walk(tree[0], "");
    return out.slice(0, 500);
  }
  /** FR-506: save the tree as a bookmark folder with nesting (folders = levels). */
  async cmdBookmarkTreeAsFolders(tabId) {
    const node = this.store.get(tabId); if (!node) return null;
    const parent = await this._ensureBookmarkFolder(["TreeTab"]);
    const mk = async (nodeId, parentId) => {
      for (const cid of this.store.childrenOf(nodeId)) {
        const c = this.store.get(cid); const t = this.live.get(cid);
        if (!c) continue;
        const hasKids = this.store.childrenOf(cid).length > 0;
        if (c.kind === "tab" && t && /^https?:/.test(t.url) && !hasKids)
          await this.api.bookmarks.create({ parentId, title: t.title || t.url, url: t.url });
        else { // group or parent branch → folder named after the tab/group
          const f = await this.api.bookmarks.create({ parentId, title: c.title || t?.title || "Branch" });
          await mk(cid, f.id);
        }
      }
    };
    const title = this.live.get(tabId)?.title || node.title || "TreeTab";
    const url = this.live.get(tabId)?.url;
    if (!this.store.childrenOf(tabId).length) {
      if (url && /^https?:/.test(url)) await this.api.bookmarks.create({ parentId: parent.id, title, url });
    } else { // root with children — folder named after it, children inside (TST semantics "save subtree as folders")
      const rootFolder = await this.api.bookmarks.create({ parentId: parent.id, title });
      await mk(tabId, rootFolder.id);
      return true;
    }
    await mk(tabId, parent.id);
    return true;
  }
  /** FR-601: drop onto a native group zone / the head — add/remove the tab from the group. */
  async cmdSetNativeGroup(tabId, groupId) {
    const res = await this.api.tabGroups?.tabGroups?.update?.(tabId, { groupId })
      ?? await this.api.tabGroups?.update?.(tabId, { groupId });
    this.live.onUpdated(tabId, { groupId });
    this._emitWindow(this.store.get(tabId)?.windowId);
    return res;
  }
  /** FR-601: collapse/expand the native group of the active tab (the panel survives this). */
  async cmdCycleNativeGroup(tab) {
    const gid = this.live.tabs.get(tab.id)?.nativeGroupId ?? tab.groupId ?? -1;
    if (gid == null || gid === -1 || !this.api.tabGroups?.update) return false;
    const g = await this.api.tabGroups.get(gid).catch(() => null);
    if (!g) return false;
    await this.api.tabGroups.update(gid, { collapsed: !g.collapsed });
    return true;
  }
  /** FR-601: create a native group from tabs (chrome.tabs.group). */
  async cmdCreateNativeGroup({ tabIds, title, color, windowId }) {
    const ids = (Array.isArray(tabIds) ? tabIds : [tabIds]).filter((x) => x != null && this.live.tabs.has(x));
    if (!ids.length) throw new Error("no live tabs to group");
    const gid = await this.api.tabs.group({ tabIds: ids, createProperties: { windowId } });
    if ((title != null || color) && this.api.tabGroups?.update) {
      // Chrome tabGroups.Color — lowercase (grey/blue/...); M0: enum tabGroups.Color
      const col = color ? String(color).toLowerCase() : null;
      try { await this.api.tabGroups.update(gid, { ...(title != null ? { title } : {}), ...(col ? { color: col } : {}) }); } catch { /* ignore */ }
    }
    this._emitWindow(windowId ?? this.store.get(ids[0])?.windowId);
    return gid;
  }
  /** FR-404 (no clipboard API — the panel reads the clipboard via paste and sends the url here). */
  async cmdNewTabClipboard(msg) { return this.cmdNewTab({ ...msg, url: msg.url || undefined }); }

  async cmdBookmarkTree({ tabId }) {
    const ids = [tabId, ...this.store.descendants(tabId)].filter((id) => this.store.get(id)?.kind === "tab")
      .map((id) => this.live.get(id)).filter((t) => t && /^https?:/.test(t.url));
    if (!ids.length) return null;
    const node = this.store.get(tabId);
    const title = node?.title || this.live.get(tabId)?.title || "TreeTab";
    const parent = await this._ensureBookmarkFolder(["TreeTab"]);
    for (const t of ids) await this.api.bookmarks.create({ parentId: parent.id, title: t.title || t.url, url: t.url });
    return true;
  }

  async _ensureBookmarkFolder(names) {
    const tree = await this.api.bookmarks.getTree();
    let node = tree[0];
    for (const name of names) {
      const kids = (node.children || []).filter((c) => !c.url);
      node = kids.find((c) => c.title === name) || await this.api.bookmarks.create({ parentId: node.id, title: name });
    }
    return node;
  }

  // ---------- undo (FR-115) ----------
  _pushUndo(label, entries) {
    this.undoStack.push({ label, entries });
    while (this.undoStack.length > UNDO_MAX) this.undoStack.shift();
    this._saveUndo();
  }
  async _saveUndo() { await this.api.storage.local.set({ [UNDO_KEY]: this.undoStack }); }
  async _loadUndo() {
    const raw = await this.api.storage.local.get(UNDO_KEY);
    this.undoStack = Array.isArray(raw[UNDO_KEY]) ? raw[UNDO_KEY] : [];
  }
  async cmdUndoClose(count = 1) {
    // Restore: urls from the undo snapshot, hierarchy via an old→new map (FR-115).
    const restored = [];
    for (let i = 0; i < count && this.undoStack.length; i++) {
      const frame = this.undoStack.pop();
      const idMap = new Map(); // oldNodeId -> newTabId
      for (const e of frame.entries) {
        const url = this._deadUrls.get(e.tabId);
        if (!url) continue;
        const old = this.store.get(e.tabId);
        const t = await this.api.tabs.create({ url, windowId: e.windowId ?? old?.windowId, active: false });
        idMap.set(e.tabId, t.id);
        restored.push(t.id);
      }
      // second pass: wire hierarchy + ordering (entries in preorder: parent first)
      for (const e of frame.entries) {
        const newId = idMap.get(e.tabId);
        if (newId == null) continue;
        const old = this.store.get(e.tabId);
        const n = this.store.addTab(newId, { parentId: null, windowId: e.windowId ?? old?.windowId ?? -1,
          ordinal: e.ordinal ?? old?.ordinal ?? 0 });
        n.url = this._deadUrls.get(e.tabId) || n.url;
        n.title = old?.title || n.title;
        const newParent = e.parentId != null ? idMap.get(e.parentId) : null;
        if (newParent != null) { this.store.reparent(newId, newParent); this.store.setCollapsed(newParent, false); }
        this._deadUrls.delete(e.tabId);
      }
      const win = frame.entries.length ? this.store.get(restored[restored.length - 1])?.windowId : null;
      if (win != null) await this.mirrorOrder(win);
      this._emitAll();
    }
    // if the snapshots yielded nothing — fall back to native restore
    if (!restored.length && this.api.sessions?.restore) {
      try { const t = await this.api.sessions.restore(); if (t) restored.push(t.id); } catch { /* no API */ }
    }
    await this._saveUndo();
    return restored;
  }
  // bounded "dead id → url" map for undoing closed trees
  _deadUrls = new Map();
  _recordDead(ids) {
    for (const id of ids) {
      const n = this.store.get(id); const t = this.live.get(id);
      const url = n?.url || t?.url;
      if (n?.kind === "tab" && url && !/^chrome(-extension)?:|^devtools:/.test(url)) {
        this._deadUrls.set(id, url);
        if (this._deadUrls.size > 200) this._deadUrls.delete(this._deadUrls.keys().next().value);
      }
    }
  }

  async cmdDeduplicate(windowId) {
    const tabs = this.live.listForWindow(windowId).filter((t) => /^https?:/.test(t.url));
    const byUrl = new Map();
    for (const t of tabs) { const k = t.url; if (!byUrl.has(k)) byUrl.set(k, []); byUrl.get(k).push(t.id); }
    return [...byUrl.values()].filter((g) => g.length > 1);
  }
  async cmdDedupeActivate({ tabIds, windowId }) {
    const [keep, ...rest] = tabIds;
    if (rest.length) {
      this._pushUndo("Deduplicate", rest.map((id) => { const n = this.store.get(id);
        return { parentId: n?.parentId ?? null, tabId: id, windowId: n?.windowId, ordinal: n?.ordinal }; }));
      await this.api.tabs.remove(rest);
      for (const id of rest) this.store.remove(id, "liberate");
      this._emitWindow(windowId);
    }
    await this.api.tabs.update(keep, { active: true });
    return true;
  }

  /** FR-206/207 + FR-402: auto-collapse and auto-pin (run by an alarm). */
  /** FR-801: remove tab nodes from the store when they are no longer alive (onRemoved lost
   *  while the SW slept). Skips a window right after restore / while the onMoved guard is on. */
  pruneOrphanTabNodes() {
    if (Date.now() < this._moveGuardUntil) return 0;
    const doomed = [];
    for (const n of this.store.nodes.values()) {
      if (n.kind !== "tab" || n.id <= 0) continue;
      if (!this.live.normalWindows.has(n.windowId)) continue; // foreign window — leave alone
      if (!this.live.tabs.has(n.id)) doomed.push(n.id);
    }
    if (!doomed.length) return 0;
    for (const id of doomed) this.store.remove(id, "liberate");
    this._emitAll(); this._scheduleSave();
    return doomed.length;
  }

  async runAutoMaintenance(now = Date.now()) {
    const collapsed = [], pinned = [];
    // the branch of the active tab is never collapsed (otherwise the user loses context)
    const activeKeep = new Set();
    for (const t of this.live.tabs.values()) if (t.active) {
      let pid = this.store.get(t.id)?.parentId, guard = 0;
      activeKeep.add(t.id);
      while (pid != null && guard++ < 200) { activeKeep.add(pid); pid = this.store.get(pid)?.parentId ?? null; }
    }
    const winIds = new Set([...this.store.nodes.values()].map((n) => n.windowId));
    for (const wid of winIds) {
      const cand = autoCollapseCandidates({
        nodes: [...this.store.nodes.values()], tabs: this.live.tabs,
        neverSleep: new Set(this.settings.neverSleep || []), cfg: this.settings.autoCollapse, now, windowId: wid });
      for (const id of cand) if (!activeKeep.has(id) && this.store.setCollapsed(id, true)) collapsed.push(id);
    }
    const pinCand = autoPinCandidates({ tabs: this.live.tabs, cfg: this.settings.autoPin, now });
    for (const id of pinCand) {
      try { await this.api.tabs.update(id, { pinned: true }); this.live.onUpdated(id, { pinned: true }); pinned.push(id); }
      catch { /* the tab may have closed */ }
    }
    if (collapsed.length) this._emitAll();
    if (collapsed.length || pinned.length) this._scheduleSave();
    return { collapsed, pinned };
  }

  /**
   * FR-502: session import. merge=false — replace the snapshot wholesale (applies after
   * a window reload, since tab ids cannot be created externally); merge=true — add
   * the snapshot's nodes on top of the current tree (new ids = maxId+1, no conflicts: ids are monotonic).
   * In both cases a copy of the current state is saved (backup slot 0).
   */
  async cmdImportSession(json, merge = false) {
    const data = JSON.parse(json);
    if (!data || data.version !== 1 || !Array.isArray(data.windows)) throw new Error("bad session format");
    await this._rotateSessionBackups();
    if (!merge) {
      await this.api.storage.local.set({ [TREE_KEY]: data });
      return { replaced: true };
    }
    const cur = snapshotFromStore(this.store);
    const byWin = new Map(cur.windows.map((w) => [w.ordinal, w]));
    let maxId = 0;
    for (const n of this.store.nodes.values()) maxId = Math.max(maxId, Math.abs(n.id));
    let nextId = Math.max(maxId + 1, 1_000_000);
    // pass 1: new ids for all nodes of the file
    const remap = new Map(), placed = [];
    for (const w of data.windows) for (const n of w.nodes) {
      const target = byWin.get(w.ordinal);
      if (n.kind === "tab" && target && target.nodes.some((x) => x.id === n.id)) continue; // live id
      const nid = n.kind === "group" ? -(nextId++) : nextId++;
      remap.set(n.id, nid); placed.push({ w, n, nid });
    }
    // pass 2: insert with links
    for (const { w, n, nid } of placed) {
      const target = byWin.get(w.ordinal) || (cur.windows.push({ ordinal: w.ordinal, nodes: [] }),
        byWin.set(w.ordinal, cur.windows[cur.windows.length - 1]) && byWin.get(w.ordinal));
      target.nodes.push({ ...n, id: nid, parentId: n.parentId != null ? (remap.get(n.parentId) ?? null) : null });
    }
    await this.api.storage.local.set({ [TREE_KEY]: cur });
    return { merged: remap.size };
  }

  /** FR-503: rotate tree.v1 snapshots into session.bakN (7 copies, ring buffer). */
  async _rotateSessionBackups(now = Date.now()) {
    if (!this.settings.sessionBackup) return;
    const raw = await this.api.storage.local.get(TREE_KEY);
    const snap = raw[TREE_KEY]; if (!snap) return;
    const stamp = new Date(now).toISOString().slice(0, 10);
    const key = `${BACKUP_PREFIX}${stamp}`;
    const all = await this.api.storage.local.get(null);
    const backups = Object.keys(all).filter((k) => k.startsWith(BACKUP_PREFIX)).sort();
    if (backups.includes(key)) { await this.api.storage.local.set({ [key]: snap }); return; }
    while (backups.length >= BACKUP_MAX) await this.api.storage.local.remove(backups.shift());
    await this.api.storage.local.set({ [key]: snap });
  }
  async cmdListSessionBackups() {
    const all = await this.api.storage.local.get(null);
    return Object.keys(all).filter((k) => k.startsWith(BACKUP_PREFIX)).sort().reverse()
      .map((k) => ({ key: k, at: k.slice(BACKUP_PREFIX.length), windows: (all[k].windows || []).length }));
  }
  async cmdRestoreSessionBackup(key) {
    const raw = await this.api.storage.local.get(key);
    const snap = raw[key]; if (!snap) throw new Error("no backup: " + key);
    await this.api.storage.local.set({ [TREE_KEY]: snap });
    return true; // applies after a window reload (ids cannot be assigned externally)
  }
  /** FR-504: "native" export via the tabs API — a string Chrome tabs understand. */
  async cmdNativeExport(windowId) {
    if (!this.api.tabs?.export) return null;
    const ids = this.live.listForWindow(windowId).map((t) => t.id);
    return new Promise((res) => { try { this.api.tabs.export(ids, s => res(s)); } catch { res(null); } });
  }
  async cmdNativeImport(url, windowId) {
    if (!this.api.tabs?.import) return 0;
    const ids = await this.api.tabs.import(windowId, url);
    return [...ids].length;
  }
}
