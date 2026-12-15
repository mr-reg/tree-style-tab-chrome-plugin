// panel/app.js — tree renderer + interactivity (FR-100/101/102/109/202/300/301/208/210).
// The panel is a "thin client": no chrome.* except runtime.connect; everything goes through the bridge.
import { createBridge, PORT_NAME } from "../shared/bridge.js";
import { STR } from "../strings/en.js";

const SELFCHK = typeof location !== "undefined" &&
  new URLSearchParams(location.search).has("selfcheck");
let chkRenderDone = false;
function chk(part) {
  if (!SELFCHK) return;
  if (part.startsWith("render:")) { if (chkRenderDone) return; chkRenderDone = true; }
  else if (chkRenderDone) return; // after the first render we don't spoil the title
  document.title = "PANEL:" + part;
}

const $ = (s) => document.querySelector(s);
const treeEl = $("#tree");
const noticeEl = $("#notice");
const ctxEl = $("#ctxmenu");

const state = {
  tree: null,            // {seq, nodes:[...]} — a copy from the SW
  tabs: new Map(),       // id -> LiveTab
  settings: {},
  windowId: null,
  selection: new Set(),  // multi-selection (FR-301)
  groups: new Map(),     // FR-600: native groups id -> {id,title,color,collapsed}
  deeper: new Set(),     // FR-111: nodes the user expanded beyond the depth limit
  filter: "",
  nodeById: new Map(),
  childMap: new Map(),
};

// ---------- bridge ----------
let reqId = 0;
const bridge = createBridge(
  () => chrome.runtime.connect({ name: PORT_NAME }),
  onBridgeMessage,
  { log: (...a) => console.warn("[panel]", ...a) }
);
bridge.onStatus((s) => chk("bridge:" + s));
bridge.connect();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !bridge.connected) bridge.connect();
});

function cmd(msg) { return bridge.request({ ...msg, id: ++reqId }); }

function onBridgeMessage(msg) {
  switch (msg.m) {
    case "Snapshot":
      clearSkeleton();
      chk("snapshot:win=" + msg.windowId);
      state.windowId = msg.windowId ?? state.windowId;
      state.tree = msg.tree;
      state.tabs = new Map(msg.tabs.map((t) => [t.id, t]));
      state.groups = new Map((msg.groups || []).map((g) => [g.id, g]));
      state.settings = msg.settings || state.settings;
      applySettings();
      fullRender();
      break;
    case "Diff": // = WindowTree: all nodes+tabs of the window (M1; virtualization — M3)
      if (msg.windowId && state.windowId && msg.windowId !== state.windowId) break;
      state.tree = msg.tree;
      state.tabs = new Map(msg.tabs.map((t) => [t.id, t]));
      if (msg.groups) state.groups = new Map(msg.groups.map((g) => [g.id, g]));
      if (msg.settings && msg.settings !== state.settings) { // FR-702: theme/density from options — no panel restart
        state.settings = msg.settings;
        applySettings();
      }
      fullRender();
      break;
    case "Notification":
      // review UX: recovery — a quiet banner without Undo (nothing to undo);
      // the button goes to the report and is named by function (UX-rev: "Details" was vague)
      showNotice(msg.text, false, msg.kind === "recovery" ? 20000 : undefined);
      for (const old of noticeEl.querySelectorAll("#notice-details")) old.remove();
      if (msg.kind === "recovery" && msg.lost > 0) {
        const b = document.createElement("button");
        b.textContent = `Show ${msg.lost} unplaced tab${msg.lost > 1 ? "s" : ""}`; b.id = "notice-details";
        b.onclick = openRecoveryReport;
        noticeEl.insertBefore(b, document.getElementById("notice-close"));
      }
      break;
  }
}

async function hello() {
  // Side panel runs in the host window's context (Chrome 116+): getCurrent returns it.
  try { state.windowId = (await chrome.windows.getCurrent()).id; } catch { /* fall back to the SW */ }
  bridge.send({ m: "Hello", v: 1, windowId: state.windowId, panelId: String(Math.random()) });
  chk("hello:win=" + state.windowId);
}
hello();

// ---------- model helpers ----------
function rebuild() {
  state.nodeById = new Map(state.tree.nodes.map((n) => [n.id, n]));
  state.childMap = new Map();
  for (const n of state.tree.nodes) {
    const k = n.parentId ?? null;
    if (!state.childMap.has(k)) state.childMap.set(k, []);
    state.childMap.get(k).push(n.id);
  }
  for (const [k, arr] of state.childMap)
    arr.sort((a, b) => (state.nodeById.get(a).ordinal ?? 0) - (state.nodeById.get(b).ordinal ?? 0) || a - b);
}
function visibleRows() {
  const maxD = (state.settings.maxDepth | 0) || 0; // FR-111
  const out = [];
  const walk = (id, depth, ancestors) => {
    const n = state.nodeById.get(id); if (!n) return;
    const kidsN = (state.childMap.get(id) || []).length;
    const truncated = maxD > 0 && depth >= maxD && kidsN > 0 && !state.deeper.has(id);
    out.push({ id, depth, node: n, ancestors, truncated });
    // with an active filter, collapsed branches are skipped visually (as in TST): a match
    // must not hide behind someone else's "collapse"; the real collapse state is untouched
    if ((!n.collapsed || state.filter) && !truncated)
      for (const c of state.childMap.get(id) || []) walk(c, depth + 1, [...ancestors, id]);
  };
  // FR-108: pinned zone on top — pinned roots come first (stable order inside)
  const roots = state.childMap.get(null) || [];
  const isPinned = (id) => !!tabOf(id)?.pinned;
  for (const r of [...roots.filter(isPinned), ...roots.filter((x) => !isPinned(x))]) walk(r, 0, []);
  return out;
}
const tabOf = (id) => state.tabs.get(id);
function matchesFilter(row) {
  if (!state.filter) return true;
  const t = tabOf(row.id); const n = row.node;
  const hay = `${t?.title || ""} ${t?.url || ""} ${n.kind === "group" ? n.title || "" : ""}`.toLowerCase();
  return hay.includes(state.filter.toLowerCase());
}
function hasMatchingDescendant(row) {
  if (!state.filter) return true;
  const stack = [...(state.childMap.get(row.id) || [])];
  while (stack.length) {
    const id = stack.pop();
    const node = state.nodeById.get(id);
    const r = { id, node, depth: 0, ancestors: row.ancestors };
    if (matchesFilter(r)) return true;
    stack.push(...(state.childMap.get(id) || []));
  }
  return false;
}

// ---------- render ----------
let rafPending = false;
function updateEmptyState() {
  // UX-review (Olga): with a filter and no matches, the panel must not look dead
  const q = (state.filter || "").trim();
  const visible = treeEl.querySelectorAll(".row:not(.hidden-filter)").length;
  let ph = document.getElementById("empty-hint");
  if ((!q || visible) && !ph) return;
  if (!ph) {
    ph = document.createElement("div");
    ph.id = "empty-hint";
    ph.className = "empty-hint";
    treeEl.insertAdjacentElement("afterend", ph);
  }
  ph.textContent = q && !visible ? STR.noMatches : "";
  ph.hidden = !ph.textContent;
}

function fullRender() {
  rebuild();
  if (rafPending) return;
  rafPending = true;
  // rAF + fallback: hidden/background panels generate no frames,
  // but data still has to update (Chrome draws nothing — yet the DOM is current by the time of showing).
  const fire = () => { if (!rafPending) return; rafPending = false; renderNow(); };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fire);
  setTimeout(fire, 32);
}

function renderNow() {
  const t0 = performance.now();
  try {
    renderInner(t0);
  } catch (e) {
    chk("renderErr:" + String(e && e.message || e).slice(0, 80));
    throw e;
  }
}
function renderInner(t0) {
  treeEl.textContent = "";
  const frag = document.createDocumentFragment();
  const rows = visibleRows();
  for (const row of rows) {
    const n = row.node;
    const t = tabOf(n.id);
    if (!t && n.kind === "tab") continue; // dead tab: the Diff will clean it up
    if (state.filter && !matchesFilter(row) && !hasMatchingDescendant(row)) continue;
    const el = document.createElement("div");
    el.className = "row" + (n.kind === "group" ? " group" : "")
      + (t?.active ? " active" : "") + (t?.discarded ? " discarded" : "")
      + (t?.pinned ? " pinned" : "")
      + (state.selection.has(n.id) ? " selected" : "");
    el.dataset.id = String(n.id);
    el.draggable = true; // HTML5 DnD won't start without the attribute (A7)
    el.setAttribute("role", "treeitem");
    el.setAttribute("aria-expanded", String(!n.collapsed));
    el.style.setProperty("--depth", row.depth);
    el.classList.add("l" + Math.min(row.depth, 6)); // FR-106: highlight by depth

    const twisty = document.createElement("span");
    twisty.className = "twisty" + ((state.childMap.get(n.id) || []).length ? "" : " blank");
    twisty.textContent = n.collapsed ? "▶" : "▼";
    twisty.title = n.collapsed ? "Expand" : "Collapse";
    el.appendChild(twisty);

    const fav = document.createElement("img");
    fav.className = "favicon";
    if (n.kind === "group") { fav.removeAttribute("src"); fav.textContent = "📁"; fav.className = "favicon pinned-ind"; }
    else if (t.pinned) { fav.removeAttribute("src"); fav.textContent = "📌"; fav.className = "favicon pinned-ind"; }
    else if (state.settings.showFavicons !== false && t.favIconUrl) fav.src = t.favIconUrl;
    else fav.removeAttribute("src");
    fav.draggable = false;
    el.appendChild(fav);

    const label = document.createElement("span");
    label.className = "label";
    label.textContent = n.kind === "group" ? (n.title || STR.groupDefaultTitle) : (t.title || t.url || "(new tab)");
    label.title = `${t?.title || ""}\n${t?.url || ""}`.trim();
    el.appendChild(label);

    const badges = document.createElement("span");
    badges.className = "badges";
    if (t?.audible && !t.muted) badges.appendChild(chip("🔊"));
    if (t?.muted) badges.appendChild(chip("🔇"));
    if (t?.pinned) badges.appendChild(chip("📌"));
    if (t?.nativeGroupId && state.settings.linkNativeGroups !== false) { // FR-110/600: native group badge
      const g = state.groups.get(t.nativeGroupId);
      const dot = chip(g?.title || "▉");
      dot.style.color = NATIVE_COLORS[(g?.color || "GREY").toLowerCase()] || "var(--fg-dim)";
      dot.title = g ? `Native group: ${g.title || "(untitled)"}` : "Native group";
      badges.appendChild(dot);
      el.style.borderLeft = `3px solid ${NATIVE_COLORS[(g?.color || "GREY").toLowerCase()] || "transparent"}`;
    }
    if (n.kind === "tab" && !t.active && unread(n, t)) el.classList.add("unread");
    const kids = countTree(n.id);
    if (kids && state.filter) badges.appendChild(chip(String(kids)));
    if (row.truncated) {
      const more = chip(STR.moreCount(countDescendantTabs(n.id)));
      more.classList.add("morechip");
      more.title = "Show deeper";
      more.onclick = (e) => { e.stopPropagation(); state.deeper.add(n.id); fullRender(); };
      badges.insertBefore(more, badges.firstChild);
    }
    const closeBtn = document.createElement("span");
    closeBtn.className = "close"; closeBtn.textContent = "×"; // the policy is in the tooltip (review: "what happens to children")
    {
      const kidsN = countDescendantTabs(n.id); // review: what happens to children is visible BEFORE the click
      closeBtn.title = kidsN === 0 ? "Close"
        : `Close tab — ${kidsN} descendant tab${kidsN === 1 ? "" : "s"} stay open (re-parented up). Right-click → Close tree to close them too`;
    }
    badges.appendChild(closeBtn);
    el.appendChild(badges);

    frag.appendChild(el);
  }
  // FR-108: visual separator for the pinned zone
  {
    const rowsArr = [...frag.children];
    let lastPinned = -1;
    for (let i = 0; i < rowsArr.length; i++)
      if (rowsArr[i].classList.contains("pinned")) lastPinned = i;
    if (lastPinned >= 0 && lastPinned < rowsArr.length - 1) {
      const sep = document.createElement("div");
      sep.className = "pinned-sep";
      frag.insertBefore(sep, rowsArr[lastPinned + 1]);
    }
  }
  treeEl.appendChild(frag);
  updateEmptyState();
  // FR-212: auto-scroll to the active tab (if it scrolled out of view)
  if (state.settings.autoScrollToActive !== false) {
    const act = treeEl.querySelector(".row.active");
    if (act) {
      const r = act.getBoundingClientRect(), tr = treeEl.getBoundingClientRect();
      if (r.top < tr.top || r.bottom > tr.bottom) act.scrollIntoView({ block: "nearest" });
    }
  }
  chk("render:rows=" + treeEl.querySelectorAll(".row").length +
      ":ms=" + Math.round(performance.now() - t0));
}
const NATIVE_COLORS = { grey: "#5f6368", blue: "#1a73e8", red: "#d93025", yellow: "#f9ab00",
  green: "#188038", pink: "#c5228b", purple: "#7b1fa2", cyan: "#00777b", orange: "#e8710a" };
function chip(txt) { const s = document.createElement("span"); s.textContent = txt; return s; }
function countTree(id) { return (state.childMap.get(id) || []).length; }
function unread(n, t) { return n.lastAccessed && t?.status === "complete" && !t.active && n.lastAccessed < (t.lastAccessed || 0); }

// ---------- settings ----------
function applySettings() {
  const s = state.settings;
  // FR-704: theme from settings; auto inherits the system one via prefers-color-scheme in CSS
  document.body.dataset.theme = s.theme || "auto";
  document.body.dataset.scheme = s.rowDensity || "full";
  document.body.dataset.pinned = s.pinnedStyle === "icons" ? "icons" : "full"; // FR-108 "icon only"
  document.body.dataset.anim = s.anim === false ? "off" : "on";
  // UX-rev 2026-12: the "＋" label is honest — in treatOpenedTabsAsChildren mode a new tab
  // from the button lands in the selected branch; the user must know this before clicking
  const nt = document.getElementById("newtab");
  if (nt) nt.title = (s.treatOpenedTabsAsChildren !== false && [...state.tabs.values()].some((t) => t.active))
    ? "New tab inside the selected tab (Alt+T)" : "New tab (Alt+T)";
  $("#topbar").hidden = !state.filter;
  $("#filter").value = state.filter;
  $("#newtab").style.display = s.showNewTabButton === false ? "none" : "";
}

// FR-701 (user decision 2026-12-14): the welcome overlay is removed —
// from first launch the tree is interactive right away; hints live in the context menu
// and on the settings page. firstRunDone is no longer read by anyone.

// ---------- notice (FR-800) ----------
let noticeTimer = null;
// "Recovery report + manual re-attach" (review: "silent ≥95% won't do")
function openRecoveryReport() {
  cmd({ m: "GetRecoveryReport" }).then((reports) => {
    if (!reports || !reports.length) { showNotice("Nothing to report — the tree is in order", false); return; }
    const dlg = document.createElement("div");
    dlg.className = "modal";
    const rows = [];
    for (const rep of reports)
      for (const qid of rep.quarantine || []) {
        const t = [...state.tabs.values()].find((x) => x.id === qid) || state.nodeById.get(qid);
        if (t) rows.push({ id: qid, title: t.title || t.url || "(untitled)", url: t.url || "" });
      }
    dlg.innerHTML = `<div class="modal-box"><h2>Restored session</h2>
      <p>${reports.length} window(s) needed matching; ${rows.length} tab(s) could not be re-linked and are at window level:</p>
      <ul id="qr-list"></ul>
      <p class="fr-hint">Pick “Re-link”, then click the tab that should become the parent.</p>
      <button id="qr-close">Close</button></div>`;
    document.body.appendChild(dlg);
    const ul = dlg.querySelector("#qr-list");
    for (const r of rows) {
      const li = document.createElement("li");
      const a = document.createElement("span"); a.textContent = r.title; a.title = r.url; a.className = "qr-title";
      const b = document.createElement("button"); b.textContent = "Re-link";
      b.onclick = () => {
        showNotice("Now click the future parent tab in the tree", false);
        const on = (e) => {
          const row = e.target.closest(".row"); if (!row) return;
          cmd({ m: "MoveTab", tabId: r.id, parentId: Number(row.dataset.id), refTabId: null, windowId: state.windowId })
            .then(() => showNotice("Re-linked", false)).catch(() => showNotice("Re-link failed", false));
        };
        document.addEventListener("click", on, { once: true, capture: true });
      };
      li.append(a, b); ul.appendChild(li);
    }
    dlg.querySelector("#qr-close").onclick = () => dlg.remove();
    dlg.onclick = (e) => { if (e.target === dlg) dlg.remove(); };
  });
}
function showNotice(text, withUndo, ms) {
  $("#notice-text").textContent = text;
  $("#notice-undo").hidden = !withUndo;
  noticeEl.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { noticeEl.hidden = true; }, ms ?? (withUndo ? 30000 : 8000));
}
$("#notice-close").onclick = () => {
  noticeEl.hidden = true;
  for (const b of noticeEl.querySelectorAll("#notice-details")) b.remove();
  cmd({ m: "AckRecoveryReport" }).catch(() => {});
};
$("#notice-undo").onclick = () => { cmd({ m: "UndoClose", count: 1 }).catch(() => {}); noticeEl.hidden = true; };

// ---------- interaction ----------
let clickTimer = null;
treeEl.addEventListener("click", (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  const id = Number(row.dataset.id);
  if (e.target.classList.contains("twisty") && !e.target.classList.contains("blank")) {
    const n = state.nodeById.get(id);
    cmd({ m: "ToggleCollapse", tabId: id, collapsed: !n.collapsed }).catch(() => {});
    return;
  }
  if (e.target.classList.contains("close")) { closeFromList(id); return; }
  if (e.shiftKey) { rangeSelect(id); return; }
  if (e.ctrlKey || e.metaKey) { toggleSelect(id); return; }
  if (clickTimer) { clearTimeout(clickTimer); clickTimer = null;
    if (state.settings.closeTabOnDoubleClick !== false) closeFromList(id);
    return; }
  clickTimer = setTimeout(() => { clickTimer = null;
    cmd({ m: "Activate", tabId: id, windowId: state.windowId }).catch(() => {}); }, 180);
});
treeEl.addEventListener("auxclick", (e) => {
  if (e.button !== 1) return;
  const row = e.target.closest(".row"); if (!row) return;
  e.preventDefault();
  closeFromList(Number(row.dataset.id));
});
treeEl.addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".row");
  e.preventDefault();
  openContextMenu(row ? Number(row.dataset.id) : null, e.clientX, e.clientY);
});

async function closeFromList(id) {
  try { await cmd({ m: "CloseTab", tabId: id }); showNotice(STR.noticeClosed, true); }
  catch { /* the tab is already dead */ }
}

function toggleSelect(id) {
  if (state.selection.has(id)) state.selection.delete(id); else state.selection.add(id);
  fullRender();
}
function rangeSelect(id) {
  // range over visible rows from the last selected/active one
  const rows = visibleRows().map((r) => r.id);
  const anchor = [...state.selection].pop() ?? rows.find((rid) => tabOf(rid)?.active);
  if (anchor == null) { toggleSelect(id); return; }
  const a = rows.indexOf(anchor), b = rows.indexOf(id);
  if (a < 0 || b < 0) { toggleSelect(id); return; }
  for (const rid of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) state.selection.add(rid);
  fullRender();
}

// ---------- context menu (FR-300; panel positions = our coordinates) ----------
function openContextMenu(id, x, y) {
  ctxEl.textContent = "";
  const n = id != null ? state.nodeById.get(id) : null;
  const t = id != null ? tabOf(id) : null;
  const kids = n ? countDescendantTabs(id) : 0;
  const items = [];
  if (n) {
    items.push({ label: STR.newTab, run: () => cmd({ m: "NewTab", parentId: id, windowId: state.windowId, url: "about:blank" }) });
    if (state.selection.size > 1) {
      const sel = [...state.selection];
      items.push({ label: `${STR.closeTree} (${sel.length})`, danger: true,
        run: () => Promise.all(sel.map((sid) => cmd({ m: "CloseTab", tabId: sid }))) });
      items.push({ label: `Mute subtree (${sel.length})`, run: () => Promise.all(sel.map((sid) => cmd({ m: "MuteTree", tabId: sid, muted: true }))) });
      items.push({ label: STR.reloadTree + ` (${sel.length})`, run: () => Promise.all(sel.map((sid) => cmd({ m: "ReloadTree", tabId: sid }))) });
      items.push({ label: STR.bookmarkTree + ` (${sel.length})`, run: () => Promise.all(sel.map((sid) => cmd({ m: "BookmarkTree", tabId: sid }))) });
      items.push({ sep: true });
    }
    if (kids) {
      items.push({ label: n.collapsed ? "Expand subtree" : STR.collapseAll,
        run: () => cmd({ m: "ToggleCollapse", tabId: id, collapsed: !n.collapsed }) });
    }
    if (n.kind === "group") {
      items.push({ label: STR.renameGroup, run: () => renameGroup(id) });
      items.push({ label: "Open group as tab", run: () => cmd({ m: "NewGroupTab", groupId: id, windowId: state.windowId }) });
      items.push({ label: STR.ungroup, run: () => ungroup(id) });
    } else {
      items.push({ label: STR.newGroup, run: () => newGroupWith(id) });
    }
    items.push({ sep: true });
    if (state.selection.size > 1) {
      items.push({ label: STR.selectNone, run: () => { state.selection.clear(); fullRender(); } });
      items.push({ label: STR.invertSelection, run: () => {
        for (const r of visibleRows()) state.selection.has(r.id) ? state.selection.delete(r.id) : state.selection.add(r.id);
        fullRender();
      } });
      items.push({ sep: true });
    }
    items.push({ label: STR.reloadTree, hint: STR.subtreeHint, run: () => cmd({ m: "ReloadTree", tabId: id }) });
    if (kids) items.push({ label: STR.sleepTree, hint: STR.subtreeHint, run: () => cmd({ m: "UnloadTree", tabId: id }) });
    else if (t?.discarded) items.push({ label: STR.wakeUpTree, hint: STR.subtreeHint, run: () => cmd({ m: "Activate", tabId: id, windowId: state.windowId }) });
    items.push({ label: t?.pinned ? STR.unpinTree : STR.pinTree, hint: STR.subtreeHint,
      run: () => cmd({ m: "PinTree", tabId: id, pinned: !t?.pinned }) });
    items.push({ label: STR.detach, run: () => cmd({ m: "DetachTab", tabId: id }) });
    items.push({ label: STR.tearOffGroup, run: () => cmd({ m: "TearOffGroup", tabId: id }) });
    items.push({ label: STR.duplicate, run: () => cmd({ m: "DuplicateTree", tabId: id }) });
    items.push({ label: t?.muted ? STR.unmuteTree : STR.muteTree, hint: STR.subtreeHint,
      run: () => cmd({ m: "MuteTree", tabId: id, muted: !t?.muted }) });
    items.push({ label: STR.copyLinks, hint: STR.subtreeHint, run: () => copyLinksQr(id) });
    items.push({ label: STR.bookmarkTree, hint: STR.subtreeHint, run: () => cmd({ m: "BookmarkTree", tabId: id }) });
    items.push({ label: STR.bookmarkTreeFolders, run: () => cmd({ m: "BookmarkTreeAsFolders", tabId: id }) });
    if (state.settings.linkNativeGroups !== false && n.kind === "tab") {
      items.push({ label: t?.nativeGroupId ? STR.nativeGroupOut : STR.nativeGroupIn,
        run: () => nativeGroupDialog(id, t) });
    }
    items.push({ label: STR.closeTabsBelow, danger: true, run: () => cmd({ m: "CloseBelow", tabId: id }) });
    items.push({ label: STR.closeOthers, danger: true, run: () => closeOthersWithConfirm(id) });
    if (kids) {
      items.push({ sep: true });
      items.push({ label: STR.closeTreeCount(kids + 1), danger: true, hint: STR.subtreeHint,
        run: () => closeTreeWithConfirm(id, kids + 1) });
      items.push({ label: STR.closeDescendants, danger: true,
        run: () => cmd({ m: "CloseTree", tabId: id, mode: "liberate" }) });
    } else {
      items.push({ sep: true });
      items.push({ label: "Close tab", danger: true, run: () => cmd({ m: "CloseTab", tabId: id }) });
    }
  } else {
    items.push({ label: STR.newTab, run: () => cmd({ m: "NewTab", parentId: null, windowId: state.windowId }) });
    items.push({ label: STR.newGroup, run: () => cmd({ m: "NewGroup", windowId: state.windowId }).then((gid) => cmd({ m: "RenameGroup", groupId: gid, title: "" })) });
    items.push({ sep: true });
    items.push({ label: STR.expandAll, run: () => cmd({ m: "ExpandAll", windowId: state.windowId }) });
    items.push({ label: STR.undoClose, kbd: "Ctrl+Shift+T", run: () => undoLast() });
    items.push({ label: STR.reopenClosed, run: () => cmd({ m: "ReopenClosed", count: 1 }) });
    items.push({ label: STR.dedupeTabs, run: () => dedupeDialog() });
    items.push({ label: STR.openFolderAsTree, run: () => folderPicker() });
    // FR-213: a plugin cannot change the tab-bar layout — we route the user to the Helium setting
    items.push({ label: STR.heliumLayout, hint: STR.heliumLayoutHint, run: async () => {
      try { await chrome.tabs.create({ url: "chrome://settings/appearance" }); } catch { /* no API */ }
    } });
    items.push({ label: STR.sessionBackups, run: () => backupsMenu() });
    items.push({ sep: true });
    items.push({ label: STR.copyLinks, run: () => copyLinksQr(null) });
    items.push({ label: STR.settingsAndKeys, run: () => chrome.runtime.openOptionsPage() });
  }
  for (const it of items) {
    if (it.sep) { const s = document.createElement("div"); s.className = "sep"; ctxEl.appendChild(s); continue; }
    const el = document.createElement("div");
    el.className = "item" + (it.danger ? " danger" : "");
    el.innerHTML = `<span>${escapeHtml(it.label)}</span>` + (it.kbd ? `<span class="kbd">${it.kbd}</span>` : "");
    if (it.hint) el.title = it.hint; // UX-review: the hint (e.g. about the left side) goes to the tooltip
    el.onclick = () => { closeContextMenu(); it.run().catch((e) => console.warn(e)); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, innerHeight - r.height - 4) + "px";
}
/** FR-505: subtree links — to the clipboard + QR modal (vendor qrcode-generator, MIT). */
async function copyLinksQr(id) {
  const text = await cmd({ m: "CopyLinks", tabId: id });
  if (!text) { showNotice("No http(s) links in subtree", false); return; }
  try { await navigator.clipboard.writeText(text); showNotice("Links copied", false); } catch { window.prompt("Copy links:", text); }
  try {
    if (state.settings.qrEnabled === false) return; // FR-505: disabled in settings
    // (rev UX-review: it used to be `settings.qrEnabled` — window.settings is <button id=settings>, the toggle never worked)
    if (typeof window.qrcode !== "function") return; // vendor script didn't load — copying is enough
    const q = window.qrcode(0, "L");
    q.addData(text); q.make();
    const dlg = document.createElement("div");
    dlg.className = "modal";
    dlg.innerHTML = `<div class="modal-box"><h2>Subtree links as QR</h2>
      <div id="qr-cell" style="display:inline-block"></div>
      <p class="fr-hint">${String(text).split("\n").length} link(s). Scan or copy below.</p>
      <textarea id="qr-text" rows="4" style="width:100%"></textarea>
      <button id="qr-close2">Close</button></div>`;
    document.body.appendChild(dlg);
    dlg.querySelector("#qr-text").value = text;
    const n = q.getModuleCount();
    const tbl = document.createElement("table");
    tbl.style.borderCollapse = "collapse";
    for (let r = 0; r < n; r++) {
      const tr = document.createElement("tr");
      for (let c = 0; c < n; c++) {
        const td = document.createElement("td");
        td.style.cssText = "width:3px;height:3px;padding:0;background:" + (q.isDark(r, c) ? "#000" : "#fff");
        tr.appendChild(td);
      }
      tbl.appendChild(tr);
    }
    dlg.querySelector("#qr-cell").appendChild(tbl);
    dlg.querySelector("#qr-close2").onclick = () => dlg.remove();
    dlg.onclick = (e) => { if (e.target === dlg) dlg.remove(); };
  } catch { /* QR didn't fit (too many links) — no big deal */ }
}
async function undoLast() {
  const n = await cmd({ m: "GetUndoCount" }).catch(() => 0);
  await cmd({ m: "UndoClose", count: 1 });
  if (n > 1) showNotice(`More undo steps: ${n - 1}`, false);
}
async function nativeGroupDialog(id, t) {
  if (t?.nativeGroupId) { await cmd({ m: "SetNativeGroup", tabId: id, groupId: -1 }); return; }
  const colors = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];
  ctxEl.textContent = "";
  for (const c of colors) {
    const el = document.createElement("div");
    el.className = "item";
    el.textContent = "● " + c;
    el.style.color = c;
    el.onclick = async () => { closeContextMenu();
      await cmd({ m: "CreateNativeGroup", tabIds: [id], color: c.toLowerCase(), windowId: state.windowId }).catch(() => {});
    };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
}
async function folderPicker() {
  const folders = await cmd({ m: "ListBookmarkFolders" }).catch(() => []);
  ctxEl.textContent = "";
  const none = document.createElement("div");
  none.className = "item"; none.textContent = "— pick a folder —"; none.style.opacity = ".6";
  ctxEl.appendChild(none);
  for (const f of folders) {
    const el = document.createElement("div");
    el.className = "item";
    el.textContent = f.path || f.id;
    el.onclick = () => { closeContextMenu(); cmd({ m: "OpenFolderAsTree", bookmarkId: f.id, windowId: state.windowId }).catch((e) => showNotice(String(e.message || e), false)); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
}
async function backupsMenu() {
  const list = await cmd({ m: "ListSessionBackups" }).catch(() => []);
  ctxEl.textContent = "";
  for (const b of list) {
    const el = document.createElement("div");
    el.className = "item";
    el.innerHTML = `<span>restore ${escapeHtml(b.at)} (${b.windows} win)</span>`;
    el.onclick = () => { closeContextMenu();
      if (window.confirm(`Restore session from ${b.at}? Live tabs will be matched by URL after a window reload.`))
        cmd({ m: "RestoreSessionBackup", key: b.key }).then(() => showNotice("Backup applied — reload window to match tabs", false)).catch(() => {});
    };
    ctxEl.appendChild(el);
  }
  if (!list.length) { const el = document.createElement("div"); el.className = "item"; el.textContent = "(no backups yet)"; ctxEl.appendChild(el); }
  ctxEl.hidden = false;
}
async function closeOthersWithConfirm(id) {
  const r = await cmd({ m: "CloseOthers", tabId: id });
  if (r && r.needConfirm && !window.confirm(`Close ${r.impact} other tabs? (pinned are kept)`)) return;
  await cmd({ m: "CloseOthers", tabId: id, confirmed: true });
}
async function closeTreeWithConfirm(id, count) {
  const thr = state.settings.closeConfirmThreshold ?? 15; // FR-118: 0 = never
  if (thr <= 0 || count < thr || window.confirm(`Close ${count} tabs in this subtree?`))
    await cmd({ m: "CloseTree", tabId: id, mode: "cascade", confirmed: true });
}

function closeContextMenu() { ctxEl.hidden = true; }
document.addEventListener("pointerdown", (e) => { if (!ctxEl.hidden && !ctxEl.contains(e.target)) closeContextMenu(); }, true);
window.addEventListener("blur", closeContextMenu);
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function countDescendantTabs(id) {
  let n = 0; const stack = [...(state.childMap.get(id) || [])];
  while (stack.length) { const cur = stack.pop(); const node = state.nodeById.get(cur);
    if (node.kind === "tab") n++; stack.push(...(state.childMap.get(cur) || [])); }
  return n;
}

async function renameGroup(id) {
  const cur = state.nodeById.get(id)?.title || "";
  const title = window.prompt(STR.renameGroup, cur);
  if (title != null) await cmd({ m: "RenameGroup", groupId: id, title });
}
async function newGroupWith(id) {
  const gid = await cmd({ m: "NewGroup", windowId: state.windowId });
  await cmd({ m: "MoveTab", tabId: id, parentId: gid, windowId: state.windowId });
  await renameGroup(gid);
}
async function ungroup(id) {
  const kids = state.childMap.get(id) || [];
  const node = state.nodeById.get(id);
  for (const k of kids) await cmd({ m: "MoveTab", tabId: k, parentId: node.parentId ?? null, windowId: state.windowId });
  await cmd({ m: "CloseTab", tabId: id }).catch(() => {}); // the group node is cleaned up on the SW side
}
function dedupeDialog() {
  cmd({ m: "Deduplicate", windowId: state.windowId }).then((groups) => {
    if (!groups?.length) { showNotice("No duplicate tabs", false); return; }
    openDedupeMenu(groups);
  });
}
function openDedupeMenu(groups) {
  ctxEl.textContent = "";
  for (const g of groups) {
    const t = tabOf(g[0]);
    const el = document.createElement("div");
    el.className = "item";
    el.innerHTML = `<span>${escapeHtml(t?.title || t?.url || "?")}</span><span class="kbd">${g.length}×</span>`;
    el.onclick = () => { closeContextMenu(); cmd({ m: "DedupeTabsActivate", tabIds: g, windowId: state.windowId }).catch(() => {}); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
}

// ---------- DnD (HTML5; FR-301: moving in the tree, runner-up) ----------
// FR-104: DnD inside the panel (solo/whole tree via multiselect FR-107), child/sibling/reorder + G-07b link
let dragIds = null;
// FR-211/G-03: the "panel lives, background thinks" skeleton while the SW hasn't answered
function showSkeleton() {
  if (state.tree) return;
  treeEl.innerHTML = "";
  for (let i = 0; i < 8; i++) {
    const d = document.createElement("div");
    d.className = "skeleton-row";
    d.style.width = (45 + ((i * 37) % 50)) + "%";
    treeEl.appendChild(d);
  }
}
function clearSkeleton() { for (const el of [...treeEl.children]) if (el.classList.contains("skeleton-row")) el.remove(); }
showSkeleton();
setTimeout(() => { if (!state.tree) showNotice("Background is starting…", false); }, 1500);

treeEl.addEventListener("dragstart", (e) => {
  const row = e.target.closest(".row"); if (!row) { e.preventDefault(); return; }
  const id = Number(row.dataset.id);
  dragIds = state.selection.has(id) ? [...state.selection] : [id];
  e.dataTransfer.setData("text/x-treetab", JSON.stringify(dragIds));
  e.dataTransfer.effectAllowed = "move";
  row.classList.add("dragging");
  indicator(`${dragIds.length} tab${dragIds.length > 1 ? "s" : ""}`, e.clientX, e.clientY);
});
treeEl.addEventListener("dragend", () => { clearDrag(); });
treeEl.addEventListener("dragover", (e) => {
  const row = e.target.closest(".row");
  if (!dragIds) { // G-07b: external drag (a link from the page) — allow drop as a new child
    if (row && e.dataTransfer && Array.from(e.dataTransfer.types).some((t) => t === "text/uri-list" || t === "text/plain")) {
      e.preventDefault();
      clearDropMarks();
      row.dataset.dropmode = "into";
      row.classList.add("drop-into");
      indicator("open link", e.clientX, e.clientY);
    }
    return;
  }
  e.preventDefault();
  clearDropMarks();
  if (!row) return;
  const id = Number(row.dataset.id);
  if (dragIds.includes(id)) return;
  const r = row.getBoundingClientRect();
  const rel = (e.clientY - r.top) / r.height;
  const node = state.nodeById.get(id);
  const hasKids = (state.childMap.get(id) || []).length > 0;
  if (node.kind === "group" || (rel > 0.25 && rel < 0.75) || (hasKids && node.collapsed)) {
    row.classList.add("drop-into"); row.dataset.dropmode = "into";
  } else if (rel <= 0.25) { row.classList.add("drop-line-before"); row.dataset.dropmode = "before"; }
  else { row.classList.add("drop-line-after"); row.dataset.dropmode = "after"; }
  autoScroll(e.clientY);
  indicator("move", e.clientX, e.clientY);
});
treeEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  const row = e.target.closest(".row");
  if (!dragIds) { // G-07b: a link from the page → new child of the row
    if (!row) return;
    const url = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "")
      .split(/\r?\n/)[0].trim();
    clearDropMarks();
    if (!/^https?:\/\/\S+$/.test(url)) return;
    await cmd({ m: "NewTab", parentId: Number(row.dataset.id), windowId: state.windowId, url }).catch(() => {});
    return;
  }
  const mode = row?.dataset.dropmode;
  const targetId = row ? Number(row.dataset.id) : null;
  const ids = dragIds;   // IMPORTANT: read before clearDrag() — it nulls dragIds
  clearDrag();
  if (!mode || targetId == null) return;
  const tnode = state.nodeById.get(targetId);
  try {
    for (const id of ids) {
      if (mode === "into") {
        if (tabOf(targetId)?.pinned && state.settings.dropToPin !== false) { // FR-108 drop-to-pin
          await cmd({ m: "PinTree", tabId: id, pinned: true });
          continue;
        }
        if (state.settings.linkNativeGroups !== false) { // FR-110: drop onto a native group's tab → join it
          const gid = tabOf(targetId)?.nativeGroupId;
          if (gid && !(await cmd({ m: "SetNativeGroup", tabId: id, groupId: gid }).catch(() => null))) throw new Error("native group join failed");
        }
        await cmd({ m: "MoveTab", tabId: id, parentId: targetId, refTabId: null, windowId: state.windowId });
      } else {
        const parentId = tnode.parentId ?? null;
        await cmd({ m: "MoveTab", tabId: id, parentId, refTabId: targetId, before: mode === "before", windowId: state.windowId });
      }
    }
  } catch (err) { console.warn(err); }
});

let indEl = $("#dnd-indicator");
function indicator(text, x, y) { indEl.hidden = false; indEl.textContent = text;
  indEl.style.left = x + 12 + "px"; indEl.style.top = y + 12 + "px"; }
function clearDrag() { indEl.hidden = true; dragIds = null; clearDropMarks();
  for (const el of treeEl.querySelectorAll(".dragging")) el.classList.remove("dragging"); }
function clearDropMarks() {
  for (const el of treeEl.querySelectorAll(".drop-into,.drop-line-before,.drop-line-after"))
    el.classList.remove("drop-into", "drop-line-before", "drop-line-after");
}

// edge autoscroll (FR-108, simplified: edge-hover)
let scrollDir = 0, scrollTimer = null;
function autoScroll(clientY) {
  const r = treeEl.getBoundingClientRect();
  const speed = clientY < r.top + 24 ? -1 : clientY > r.bottom - 24 ? 1 : 0;
  if (speed === scrollDir) return;
  scrollDir = speed;
  clearInterval(scrollTimer);
  if (speed) scrollTimer = setInterval(() => treeEl.scrollTop += speed * 8, 16);
}
treeEl.addEventListener("dragleave", (e) => { if (e.target === treeEl) { scrollDir = 0; clearInterval(scrollTimer); } });
document.addEventListener("drop", (e) => e.preventDefault(), true);

// ---------- selfcheck: synthetic DnD (A7) ----------
// Headless can't do trusted drag (no CDP drag events via chromedriver),
// but zone/command handlers are verified with synthetic DragEvents.
if (SELFCHK && new URLSearchParams(location.search).get("selfcheck") === "dnd") {
  const t = setInterval(() => {
    const rows = [...treeEl.querySelectorAll(".row")];
    if (rows.length < 3) return;
    clearInterval(t);
    const [a, b] = rows;
    const srcId = Number(b.dataset.id), dstId = Number(a.dataset.id);
    const before = state.nodeById.get(srcId)?.parentId ?? null;
    const dt = new DataTransfer();
    const fire = (el, type) => {
      const r = el.getBoundingClientRect();
      return el.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: true, dataTransfer: dt, clientX: 20,
        clientY: r.top + r.height * 0.5 }));
    };
    let err = "";
    try {
      fire(b, "dragstart");
      const dragOk = !!dragIds;
      fire(a, "dragover");
      const mode = a.dataset.dropmode || "?";
      fire(a, "drop");
      setTimeout(async () => {
        try {
          let snap = await cmd({ m: "GetSnapshot", windowId: state.windowId });
          let n2 = (snap.tree?.nodes || []).find((n) => n.id === srcId);
          let after = n2 ? (n2.parentId ?? null) : "gone";
          let probe = "";
          if (after !== dstId) { // second attempt with an explicit await: shows the reason if MoveTab fails
            try { await cmd({ m: "MoveTab", tabId: srcId, parentId: dstId, refTabId: null, windowId: state.windowId }); probe = "retried"; }
            catch (e3) { probe = "moveErr:" + String(e3.message || e3).slice(0, 50); }
            await new Promise((r) => setTimeout(r, 400));
            snap = await cmd({ m: "GetSnapshot", windowId: state.windowId });
            n2 = (snap.tree?.nodes || []).find((n) => n.id === srcId);
            after = n2 ? (n2.parentId ?? null) : "gone";
          }
          document.title = "PANEL:dnd:" + (after === dstId ? "ok" : `bad:${before}->${after}|drag:${dragOk}|mode:${mode}|${probe}`);
        } catch (e2) { document.title = "PANEL:dnd:err2:" + String(e2.message).slice(0, 40); }
      }, 900);
    } catch (e) { err = String(e.message || e).slice(0, 60); }
    if (err) document.title = "PANEL:dnd:err:" + err;
  }, 250);
}
document.addEventListener("dragover", (e) => e.preventDefault(), true);

// ---------- filter + keyboard (FR-203, FR-209, D2: Ctrl+F focus) ----------
const filterEl = $("#filter");
filterEl.addEventListener("input", () => { state.filter = filterEl.value; applySettings(); fullRender(); });
filterEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { filterEl.value = ""; state.filter = ""; $("#topbar").hidden = true; fullRender(); treeEl.focus(); }
  // FR-203: Enter = activate the first match (UX-review: NOT the first visible
  // row — ancestors are visible without matching, and the panel's own tab used to come first)
  if (e.key === "Enter") {
    const q = state.filter.trim().toLowerCase();
    const first = [...treeEl.querySelectorAll(".row")].find((r) => {
      if (r.classList.contains("hidden-filter")) return false;
      if (!q) return true;
      const t = tabOf(Number(r.dataset.id));
      return !!t && ((t.title || "").toLowerCase().includes(q) ||
                     (t.url || "").toLowerCase().includes(q));
    });
    if (first) { const id = Number(first.dataset.id);
      cmd({ m: "Activate", tabId: id, windowId: state.windowId }).catch(() => {});
  toggleFilter(false); treeEl.focus(); }  // a11y: keyboard goes back to the tree
  }
});
$("#filter-toggle").addEventListener("click", () => toggleFilter());
function toggleFilter(force) {
  const show = force ?? $("#topbar").hidden;
  $("#topbar").hidden = !show;
  if (show) filterEl.focus();
  else { filterEl.value = ""; state.filter = ""; }
  fullRender();
}

document.addEventListener("keydown", (e) => {
  const inInput = e.target.tagName === "INPUT";
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !e.shiftKey) { e.preventDefault(); toggleFilter(true); return; }
  if (inInput) return;
// "type = filter" as in TST: a letter pressed on the tree opens the filter with that character
  if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && /[\p{L}\p{N}\/.]/u.test(e.key)) {
    e.preventDefault(); toggleFilter(true); filterEl.value = state.filter = e.key;
    if (filterEl.setSelectionRange) filterEl.setSelectionRange(1, 1); // jsdom compatibility
    applySettings(); fullRender(); return;
  }
  const active = document.activeElement === treeEl || treeEl.contains(document.activeElement);
  const rows = visibleRows().filter((r) => { const rr = treeEl.querySelector(`.row[data-id="${r.id}"]`); return rr && !rr.classList.contains("hidden-filter"); });
  const curId = rows.length ? Number(treeEl.querySelector(".row.active")?.dataset.id ?? rows[0].id) : null;
  const idx = rows.findIndex((r) => r.id === curId);
  switch (e.key) {
    case "ArrowDown": e.preventDefault(); if (rows[Math.min(idx + 1, rows.length - 1)]) cmd({ m: "Activate", tabId: rows[Math.min(idx + 1, rows.length - 1)].id, windowId: state.windowId }); break;
    case "ArrowUp": e.preventDefault(); if (rows[Math.max(idx - 1, 0)]) cmd({ m: "Activate", tabId: rows[Math.max(idx - 1, 0)].id, windowId: state.windowId }); break;
    case "ArrowRight": if (curId != null) { const n = state.nodeById.get(curId); if (n?.collapsed) cmd({ m: "ToggleCollapse", tabId: curId, collapsed: false }); } break;
    case "ArrowLeft": if (curId != null) { const n = state.nodeById.get(curId); if (n && !n.collapsed && (state.childMap.get(curId) || []).length) cmd({ m: "ToggleCollapse", tabId: curId, collapsed: true }); else if (n?.parentId != null) cmd({ m: "Activate", tabId: n.parentId, windowId: state.windowId }); } break;
    case "Delete": case "Backspace": if (curId != null) { e.preventDefault();
      if (e.shiftKey && state.settings.shiftDeleteClosesTree !== false) closeTreeWithConfirm(curId, countDescendantTabs(curId) + 1);
      else cmd({ m: "CloseTab", tabId: curId });
    } break;
    case " ": if (curId != null) { e.preventDefault(); toggleSelect(curId); } break;
    case "a": if (e.ctrlKey || e.metaKey) { e.preventDefault(); for (const r of rows) state.selection.add(r.id); fullRender(); } break;
    case "b": if ((e.ctrlKey || e.metaKey) && curId != null) { // FR-301: new sibling
      e.preventDefault();
      const n = state.nodeById.get(curId);
      cmd({ m: "NewTab", parentId: n?.parentId ?? null, windowId: state.windowId });
    } break;
    case "t": if ((e.ctrlKey || e.metaKey) && !e.shiftKey && curId != null) { // FR-301: new child
      e.preventDefault(); cmd({ m: "NewTab", parentId: curId, windowId: state.windowId });
    } break;
    case "e": if ((e.ctrlKey || e.metaKey) && curId != null) { // rename via group rename or title copy
      e.preventDefault();
      const t2 = tabOf(curId);
      if (t2) navigator.clipboard?.writeText(t2.url || "").catch(() => {});
    } break;
    case "=": case "+": if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(1); } break; // FR-303
    case "-": if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(-1); } break;
    case "0": if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(-zoomLevel); } break;
  }
});

// ——— FR-303: panel row zoom ———
let zoomLevel = Number(localStorage.getItem("tt.zoom") || 0);
function applyZoom() { treeEl.style.setProperty("--row-zoom", String(1 + zoomLevel * 0.1)); }
function setZoom(delta) { zoomLevel = Math.max(-5, Math.min(6, zoomLevel + delta));
  localStorage.setItem("tt.zoom", String(zoomLevel)); applyZoom(); }
applyZoom();

// newtab button
$("#newtab").addEventListener("auxclick", async (e) => { // FR-403: middle-click — URL from the clipboard
  if (e.button !== 1) return;
  e.preventDefault();
  let text = "";
  try { text = (await navigator.clipboard.readText()).trim(); } catch { showNotice("Clipboard not readable", false); return; }
  const url = text.match(/^https?:\/\/\S+/)?.[0];
  if (!url) { showNotice("Clipboard has no URL", false); return; }
  const active = [...state.tabs.values()].find((t) => t.active);
  cmd({ m: "NewTab", parentId: state.settings.treatOpenedTabsAsChildren !== false && active ? active.id : null,
    windowId: state.windowId, url });
});
{ // FR-202: long-press/hover New Tab button = action selector
  let pressTimer = null;
  const nb = $("#newtab");
  const newTabMenu = (x, y) => {
    const items = [
      { label: STR.newTab, run: () => cmd({ m: "NewTab", parentId: null, windowId: state.windowId }) },
      { label: "New child of active", run: () => { const a = [...state.tabs.values()].find((t) => t.active);
        return cmd({ m: "NewTab", parentId: a ? a.id : null, windowId: state.windowId }); } },
      { label: STR.reopenClosed, run: () => cmd({ m: "ReopenClosed", count: 1 }) },
    ];
    openMenuAt(items, x, y);
  };
  nb.addEventListener("pointerdown", () => { pressTimer = setTimeout(() => { pressTimer = "done"; window.__ttLongPress = true;
    const r = nb.getBoundingClientRect(); newTabMenu(r.left, r.bottom - 4); }, 550); });
  nb.addEventListener("pointerup", () => { if (pressTimer && pressTimer !== "done") clearTimeout(pressTimer); pressTimer = null; });
  nb.addEventListener("pointerleave", () => { if (pressTimer && pressTimer !== "done") clearTimeout(pressTimer); pressTimer = null; });
  nb.addEventListener("contextmenu", (e) => { e.preventDefault(); newTabMenu(e.clientX, e.clientY); });
}
function openMenuAt(items, x, y) {
  ctxEl.textContent = "";
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "item" + (it.danger ? " danger" : "");
    el.textContent = it.label;
    if (it.hint) el.title = it.hint; // the item's hint goes to the tooltip, not into the menu row
    el.onclick = () => { closeContextMenu(); Promise.resolve(it.run()).catch((e) => console.warn(e)); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, innerHeight - r.height - 4) + "px";
}
$("#newtab").addEventListener("click", () => {
  if (window.__ttLongPress) { window.__ttLongPress = false; return; } // long-press already opened the menu
  const active = [...state.tabs.values()].find((t) => t.active);
  cmd({ m: "NewTab", parentId: state.settings.treatOpenedTabsAsChildren !== false && active ? active.id : null, windowId: state.windowId, url: "about:blank" });
});
$("#settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

// window switcher: Ctrl+Tab-like behavior stays with the browser; the panel tracks windows via the SW.
