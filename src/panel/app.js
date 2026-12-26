// panel/app.js — tree renderer + interactivity (FR-100/101/102/109/202/300/301/208/210).
// The panel is a "thin client": no chrome.* except runtime.connect; everything goes through the bridge.
import { createBridge, PORT_NAME } from "../shared/bridge.js";
import { dbg, TT_DEBUG } from "../shared/debug.js";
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
  pinnedVirtual: new Set(), // FR-108: synthetic parent ids for pinned tabs' children
  pinnedCollapsed: new Set(), // FR-108: owners (pinned tab ids) whose virtual row is collapsed
  pinnedBefore: new Map(), // FR-108 (user 2026-12-23): owner id -> ids the user placed ABOVE the block
};

// ---------- bridge ----------
let reqId = 0;
const bridge = createBridge(
  () => chrome.runtime.connect({ name: PORT_NAME }),
  onBridgeMessage,
  { log: (...a) => console.warn("[panel]", ...a) }
);
bridge.onStatus((s) => {
  chk("bridge:" + s);
  // The field bug (Chromium 145): since Chrome 114 an OPEN port does not keep the
  // SW alive — only traffic through it does. The idle SW dies after ~30 s; the port
  // then half-breaks: commands still reach a freshly woken SW, but the port is not
  // in its registry, so live Diff/Snapshot broadcasts never arrive (reopening the
  // panel helped because it re-ran Hello). Fix: Hello on every connect — and keep
  // traffic flowing so the SW never goes idle while the panel is visible.
  if (s === "up") hello();
});
bridge.connect();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !bridge.connected) bridge.connect();
  else if (!document.hidden) keepAlivePing();
});
// Keep-alive by traffic: while the panel is visible, a Ping every 20 s resets the
// SW idle timer (30 s), so the eviction never happens while the user is looking.
// The bridge's 10 s reply timeout is the zombie watchdog: if a Ping never answers,
// the port is not in the (woken) SW's registry — reload the panel clean.
setInterval(() => { if (!document.hidden) keepAlivePing(); }, 20_000);
function keepAlivePing(retry) {
  bridge.request({ m: "Ping" }).catch((e) => {
    if (String(e && e.message).includes("bridge down") && !retry) {
      // clean disconnect: the bridge is already reconnecting (Hello on "up" re-registers)
      setTimeout(() => keepAlivePing(true), 2500);
      return;
    }
    // zombie port: the page is talking to nothing (SW died without closing it) —
    // only a fresh page reliably heals this
    showNotice("Connection to the background was lost — reopening the panel", false, 8000);
    setTimeout(() => location.reload(), 800);
  });
}
window.__ttKeepAlive = keepAlivePing; // test hook
window.__ttApplyDrop = applyDrop;      // test hook: aim a drop at a point the DOM no longer has
window.__ttBridge = bridge;          // test hook: watchdog scenarios

function cmd(msg) {
  if (TT_DEBUG) dbg("cmd→", msg.m, JSON.stringify(msg, (k, v) => (k === "json" || k === "url" || k === "ids" ? undefined : v)).slice(0, 160));
  return bridge.request({ ...msg, id: ++reqId }).then((r) => {
    if (TT_DEBUG) dbg("cmd←", msg.m, "ok");
    return r;
  }, (e) => { if (TT_DEBUG) dbg("cmd✗", msg.m, String(e && e.message || e)); throw e; });
}

function onBridgeMessage(msg) {
  switch (msg.m) {
    case "Snapshot":
      clearSkeleton();
      chk("snapshot:win=" + msg.windowId);
      state.windowId = msg.windowId ?? state.windowId;
      state.tree = msg.tree;
      state.tabs = new Map(msg.tabs.map((t) => [t.id, t]));
      state._tabCount = msg.tabs.length; // the Diff close-detector counts from here
      state.groups = new Map((msg.groups || []).map((g) => [g.id, g]));
      state.settings = msg.settings || state.settings;
      applySettings();
      fullRender();
      break;
    case "Diff": // = WindowTree: all nodes+tabs of the window (M1; virtualization — M3)
      if (msg.windowId && state.windowId && msg.windowId !== state.windowId) break;
      // FR-803: remember HERE (before the model is replaced) which rows this diff
      // kills — renderInner mounts the spacer synchronously from this knowledge,
      // before the frame is painted, so the browser never gets a chance to clamp
      // scrollTop and jump the list.
      pendingClosed = null;
      if (state.tree && state._tabCount != null && msg.tabs.length < state._tabCount) {
        const alive = new Set(msg.tabs.map((x) => String(x.id)));
        const dying = new Set();
        for (const id of state.tabs.keys()) if (!alive.has(String(id))) dying.add(String(id));
        pendingClosed = dying;
      }
      state.tree = msg.tree;
      state.tabs = new Map(msg.tabs.map((t) => [t.id, t]));
      // FR-802: closes are silent, so the footer Undo pill is what shows an undo
      // exists — refresh it whenever tabs died, whoever closed them (strip middle
      // click, context menu, Ctrl+W in the browser, batch closes). Debounced: a
      // burst of closes is one GetUndoCount.
      if (state._tabCount != null && msg.tabs.length < state._tabCount) {
        scheduleUndoPill();
        lastCloseAt = Date.now(); // FR-803: hold FR-212 (see renderInner) — the survivor's
      }                            // activation diff rides behind the close, timing is loose
      state._tabCount = msg.tabs.length;
      if (msg.groups) state.groups = new Map(msg.groups.map((g) => [g.id, g]));
      if (msg.settings && msg.settings !== state.settings) { // FR-702: theme/density from options — no panel restart
        state.settings = msg.settings;
        applySettings();
      }
      fullRender();
      break;
    case "ConfirmCloseTree": {
      // FR-118 wave 8: the browser tab's native menu asked us to confirm a subtree
      // close (a service worker has no window to ask in). Same question as the row
      // menu; declining answers nothing — the branch stays.
      const kids = msg.kids | 0;
      if (window.confirm(`Close this tab and ${kids} tab${kids === 1 ? "" : "s"} opened from it?`))
        cmd({ m: "CloseTree", tabId: msg.tabId, mode: "cascade", confirmed: true });
      break;
    }
    case "Notification":
      // FR-802: only the recovery kind (the tree lost something = catastrophe) may
      // take the notice; routine notifications (tab closed etc.) are not shown.
      if (msg.kind !== "recovery") break;
      showNotice(msg.text, false, 20000);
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
// hello() is sent by onStatus("up") — on first connect and after every reconnect

// ---------- model helpers ----------
function rebuild() {
  // shallow copies: the pinned transform below reparents nodes for display, and
  // rebuild() runs many times per snapshot — state.tree (SW data) is never mutated
  state.nodeById = new Map(state.tree.nodes.map((n) => [n.id, { ...n }]));
  state.childMap = new Map();
  for (const n of state.nodeById.values()) {
    const k = n.parentId ?? null;
    if (!state.childMap.has(k)) state.childMap.set(k, []);
    state.childMap.get(k).push(n.id);
  }
  for (const [k, arr] of state.childMap)
    arr.sort((a, b) => (state.nodeById.get(a).ordinal ?? 0) - (state.nodeById.get(b).ordinal ?? 0) || a - b);

  // FR-108 (FF-style): a pinned tab leaves the tree — it becomes an icon in the
  // strip. Its children (whole subtrees) move under one synthetic parent
  // ("Tabs from X"), so tabs opened from a pinned tab never dangle. The pinned
  // tab itself stays an orphan: the strip icon is its only representation.
  // FR-108 (user 2026-12-23): ids live below -2_000_000. The old base of
  // -1_000_000 was NOT free: group nodes use -(counter)-10^6, so a synthetic
  // row could equal group #tabId and the panel treated one as the other.
  state.pinnedVirtual = new Set();
  state.rowsSkip = new Set();
  for (const t of state.tabs.values()) {
    if (!t.pinned) continue;
    const P = state.nodeById.get(t.id);
    if (!P || P.kind !== "tab") continue;
    state.rowsSkip.add(t.id);
    const vid = -2000000 - t.id;
    const kids = state.childMap.get(t.id) || [];
    if (!kids.length) { // FF behaviour: a pinned tab without children is just the strip
      // icon — no synthetic row, and no orphan branch. Hanging P under its (hidden,
      // keyless) virtual node keeps the childless state derivable: if a child shows
      // up later, the same virtual node reappears with it.
      if (P.parentId != null && P.parentId !== vid) {
        const sib = state.childMap.get(P.parentId);
        if (sib) { const i = sib.indexOf(t.id); if (i >= 0) sib.splice(i, 1); }
      }
      P.parentId = vid;
      state.childMap.set(t.id, []);
      state.childMap.set(vid, [t.id]); // hidden: no vnode => walk() never reaches it
      continue;
    }
    if (!state.nodeById.has(vid)) {
      // FR-108 (user 2026-12-23, third pass): the block is born FIRST in the list.
      // Its slot is a RULE in visibleRows (blocks first, then the rest), never an
      // ordinal trick: Chromium tab ids reach ~2.1e9 on this browser, so the old
      // `-1e8 + tabId` anchor was a POSITIVE huge number and the block sorted LAST.
      const vnode = { id: vid, kind: "pinned-virtual", parentId: null, ordinal: 0, pinnedOwner: t.id, collapsed: false };
      state.nodeById.set(vid, vnode); // view-side only: never pushed into state.tree
      (state.childMap.get(null) || state.childMap.set(null, []).get(null)).push(vid);
      state.pinnedVirtual.add(vid);
    }
    const vkids = state.childMap.get(vid) || state.childMap.set(vid, []).get(vid);
    for (const c of kids) { // P's children -> under the virtual node
      const cn = state.nodeById.get(c); if (cn) cn.parentId = vid;
      vkids.push(c);
    }
    state.childMap.set(t.id, []);
    if (P.parentId != null && P.parentId !== vid) { // P: detach from its old parent, hang (skipped) under its virtual
      const sib = state.childMap.get(P.parentId);
      if (sib) { const i = sib.indexOf(t.id); if (i >= 0) sib.splice(i, 1); }
      P.parentId = vid;
    }
    vkids.push(t.id); // P stays an orphan: rowsSkip hides it, the icon is its row
    vkids.sort((a, b) => (state.nodeById.get(a).ordinal ?? 0) - (state.nodeById.get(b).ordinal ?? 0) || a - b);
  }
  const rootsArr = state.childMap.get(null) || [];
  rootsArr.sort((a, b) => (state.nodeById.get(a).ordinal ?? 0) - (state.nodeById.get(b).ordinal ?? 0) || a - b);
}
function isCollapsed(n) {
  // FR-108: the virtual "Tabs from X" row is a panel-side fiction: no tree node
  // exists in the SW, so its collapse state lives in state.pinnedCollapsed.
  return n.kind === "pinned-virtual" ? state.pinnedCollapsed.has(n.pinnedOwner) : !!n.collapsed;
}
function visibleRows() {
  const maxD = (state.settings.maxDepth | 0) || 0; // FR-111
  const out = [];
  const walk = (id, depth, ancestors) => {
    const n = state.nodeById.get(id); if (!n) return;
    const kidsN = (state.childMap.get(id) || []).length;
    const truncated = maxD > 0 && depth >= maxD && kidsN > 0 && !state.deeper.has(id);
    out.push({ id, depth, node: n, ancestors, truncated });
    const collapsed = isCollapsed(n);
    // with an active filter, collapsed branches are skipped visually (as in TST): a match
    // must not hide behind someone else's "collapse"; the real collapse state is untouched
    if ((!collapsed || state.filter) && !truncated)
      for (const c of state.childMap.get(id) || []) walk(c, depth + 1, [...ancestors, id]);
  };
  // FR-108 (user 2026-12-23): "Tabs from X" blocks render FIRST, then the real
  // roots — a positional RULE, never an ordinal trick: Chromium tab ids here
  // reach ~2.1e9, so every numeric anchor collides with real ordinals (the old
  // `-1e8 + tabId` anchor turned POSITIVE and the block sank to the very end —
  // the user's "appeared at the end"). Tabs the user explicitly dropped above a
  // block are pinned before it (pinnedBefore); everything else keeps ordinal order.
  const roots = state.childMap.get(null) || [];
  const blocks = roots.filter((id) => state.pinnedVirtual.has(id));
  const rest = new Set(roots.filter((id) => !state.pinnedVirtual.has(id)));
  const order = [];
  // FR-214 (user 2026-12-25): pulling the LAST child out deletes the block row —
  // but the rows parked ABOVE it must keep their promise (they were aimed at the
  // very top) instead of sinking to the ordinal tail: "took the child out in front
  // of the tree and it went somewhere".
  for (const [owner, set] of state.pinnedBefore) {
    if (state.pinnedVirtual.has(-2000000 - owner)) continue; // live block orders its own
    for (const t of [...set].filter((x) => rest.has(x))) { order.push(t); rest.delete(t); }
  }
  for (const vid of blocks) {
    const owner = state.nodeById.get(vid)?.pinnedOwner;
    for (const t of [...(state.pinnedBefore.get(owner) || [])].filter((x) => rest.has(x))) {
      order.push(t); rest.delete(t);
    }
    order.push(vid);
  }
  for (const r of roots) if (rest.has(r)) order.push(r);
  for (const r of order) walk(r, 0, []);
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

let lastCloseAt = 0; // when a close was last observed (Diff detector / anchor pass) — FR-212 hold
// ---------- FR-803: scroll anchoring on close ----------
// User contract: closing a row must never slide the list under the pointer — the
// row that was BELOW the closed one must end up exactly under the cursor, and at
// the bottom of a scrolled list the content must NOT jump up to fill the hole
// (a temporary invisible gap is taken instead, released on the first user scroll).
// Deterministic math, so native anchoring is switched off in CSS (overflow-anchor:
// none) and we own every adjustment. Proof of the formula (T=scrollTop, d=doc top
// of the closed row, h=its height): a row below it sits at screen y - T before and
// at y - h - T' after the DOM removal; stability wants T' = T - min(d, T) — which
// covers all three cases at once: closed below the viewport (d >= T+h -> no
// change), straddling the viewport top (d < T < d+h -> no change: the visible part
// dies, the row below lands on its top), closed entirely above (d <= T -> subtract
// d, and the rows above that shift down stay glued). One subtlety: "below" means
// DOM order — several rows closing at once (Close below / Close subtree) each shift
// the rows under THEM, so only the LAST (bottom-most) closed row matters; its d is
// the largest, and the formula uses min(d, T) anyway, so pass the bottom-most.
let lastPointerY = null; // client Y inside the panel; null until the mouse moves
treeEl.addEventListener("pointermove", (e) => { lastPointerY = e.clientY; }, { passive: true });

// FR-803 close contract state: pendingClosed = ids the incoming diff kills (set by
// the Diff handler); anchorCap/anchorClosed = what the current render is working with;
// anchorSynced marks a render whose contract was applied synchronously in renderInner.
let pendingClosed = null;
let anchorCap = null, anchorClosed = null, anchorSynced = null;
function captureScrollAnchor() {
  if (!state.tree) return null;
  const rect = treeEl.getBoundingClientRect();
  const geo = new Map();
  for (const r of treeEl.querySelectorAll(".row")) {
    const b = r.getBoundingClientRect();
    geo.set(r.dataset.id, { top: b.top - rect.top + treeEl.scrollTop, h: b.height });
  }
  if (!geo.size) return null;
  return { t: treeEl.scrollTop, geo, tabs: state.tabs };
}
// does the DOM about to be rendered delete rows the user was looking at? decided
// from the snapshot the render is about to paint (state.tabs is already the NEW one)
function willDeleteRows(cap) {
  // cap.geo is the rendered view (captured BEFORE state was applied); a rendered tab
  // id that the model no longer has means this repaint deletes its row.
  for (const id of cap.geo.keys()) {
    const n = Number(id);
    if (!Number.isInteger(n) || n < 0) continue; // synthetic/virtual rows never gate
    if (!state.tabs.has(n)) return true;
  }
  return false;
}
function applyScrollAnchor(cap) {
  if (!cap) return;
  // The renderInner pass already applied the contract synchronously for this exact
  // render (spacer mounted, scrollTop pinned BEFORE the frame painted). All that is
  // left is to keep it true after any later repaint of the settled state.
  if (anchorSynced === cap) {
    anchorSynced = null;
    maintainGap();
    return;
  }
  const alive = new Set([...treeEl.querySelectorAll(".row")].map((r) => r.dataset.id));
  let delAbove = 0; // height of closed rows entirely above the viewport top
  let anyClosed = false;
  for (const [id, g] of cap.geo) {
    if (alive.has(id)) continue;
    if (cap.tabs.has(Number(id))) { removeCloseGap(); return; } // filter/collapse repaint, not a close
    anyClosed = true;
    if (g.top + g.h <= cap.t + 0.5) delAbove += g.h;
  }
  if (anyClosed) {
    lastCloseAt = Date.now(); // FR-212 hold (belt: the Diff detector already stamped)
    // Rows still above the fold must not slide: subtract what was removed from the
    // region before the fold. Everything at/below the fold compacts the ordinary way —
    // the row under the cursor is exactly what a compaction lists there. The viewport
    // itself NEVER moves (T' = T unless content above the fold shrank): at the bottom
    // of the list the shortened content would clamp scrollTop and jump the whole page,
    // so a temporary invisible spacer (#close-gap) buys back the missing height —
    // the "gap at the bottom" the user approved, released on the first user scroll.
    const target = Math.max(0, cap.t - delAbove);
    gapTop = target;
    setCloseGap(target + treeEl.clientHeight - treeEl.scrollHeight);
    if (Math.abs(treeEl.scrollTop - target) > 0.5) treeEl.scrollTop = target;
    return;
  }
  // A repaint that deleted nothing (a title update, the survivor's activation diff):
  // keep the close contract alive.
  maintainGap();
}
// Re-assert the gap after repaints that changed nothing about the close. Render
// wiped the spacer with the rest of the DOM, the content is short again, and the
// browser CLAMPS scrollTop to the new bottom — that clamp IS the jump the user
// hates, so remount and put the viewport back. A user gesture must not be fought:
// a browser clamp always lands exactly at the maximum, so a scrollTop difference
// that is NOT the clamp can only be the user (wheel/keys release eagerly through
// listeners anyway; this also catches scrollbar drags, which fire no element events).
function maintainGap() {
  if (gapH == null) return;
  const maxTop = treeEl.scrollHeight - treeEl.clientHeight;
  if (Math.abs(treeEl.scrollTop - gapTop) > 0.5) {
    const clamped = gapTop > maxTop + 0.5 && Math.abs(treeEl.scrollTop - maxTop) <= 1.5;
    if (!clamped) { removeCloseGap(); return; } // the user moved us: the contract is spent
  }
  mountCloseGap();
  if (treeEl.scrollTop !== gapTop) treeEl.scrollTop = gapTop;
}

// ---------- the temporary bottom gap (#close-gap) ----------
// gapH = wanted spacer height (null: none). It survives repaints (renderInner wipes
// #tree children): every repaint remounts it from gapH until a user gesture clears it.
let gapEl = null, gapH = null, gapTop = null; // gapTop: the anchored scrollTop the gap protects
function setCloseGap(shortfall) {
  const h = Math.ceil(shortfall);
  if (h <= 0) { removeCloseGap(); return; } // the content is tall again: no gap needed
  gapH = h;
  mountCloseGap();
}
function mountCloseGap() {
  if (gapH == null) return;
  if (!gapEl || !treeEl.contains(gapEl)) {
    gapEl = document.createElement("div");
    gapEl.id = "close-gap";
    gapEl.setAttribute("aria-hidden", "true");
    treeEl.appendChild(gapEl);
  }
  gapEl.style.height = gapH + "px";
}
function removeCloseGap() {
  gapH = null; gapTop = null;
  if (!gapEl) return;
  gapEl.remove();
  gapEl = null;
}
// FR-803: "it is temporary — when I scroll, it goes away". Every USER scroll gesture
// releases it; at the bottom of the list a wheel-up is the only gesture that even
// produces a scroll event, and wheel always reaches us.
treeEl.addEventListener("wheel", removeCloseGap, { passive: true });
treeEl.addEventListener("touchstart", removeCloseGap, { passive: true });
treeEl.addEventListener("keydown", removeCloseGap);

function renderNow() {
  const cap = captureScrollAnchor();
  anchorCap = cap; anchorClosed = pendingClosed; pendingClosed = null;
  const t0 = performance.now();
  // a repaint that deletes rows is a CLOSE: the FR-803 anchor owns the viewport
  // (and FR-212 must not fight it — closing a tab activates the neighbour, whose
  // "scroll it into view" is exactly the jump the user is complaining about)
  state._closing = cap ? willDeleteRows(cap) : false;
  try {
    renderInner(t0, cap);
  } catch (e) {
    chk("renderErr:" + String(e && e.message || e).slice(0, 80));
    throw e;
  }
  // FR-803 runs AFTER layout: the spacer math reads scrollHeight, and the DOM that
  // renderInner just mounted has no geometry until a frame passes (measuring now
  // sees a collapsed 0-height list and clamps scrollTop to garbage).
  if (cap) scheduleAnchorFix(cap);
}
function scheduleAnchorFix(cap) {
  let done = false;
  const fix = () => { if (done) return; done = true; applyScrollAnchor(cap); };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(fix, 0));
  setTimeout(fix, 32); // hidden panels get no frames; still better than a mis-clamp
}
function renderInner(t0, cap) {
  // FR-803 wave 7 (the "closing makes tabs twitch" regression): Chromium clamps
  // scrollTop during the repaint — wiping #tree collapses scrollHeight, the scroll
  // position goes illegal, the browser pulls it toward 0 inside the same frame and
  // the rAF re-pin brakes one frame later: the visible jerk. Fix: size the bottom
  // spacer BEFORE the wipe so the list is NEVER shorter than the viewport needs,
  // re-mount it immediately after the wipe (pseudo-proof against mid-render layout
  // reads), and only once the fresh rows exist trim it to its exact residual.
  // Trimming keeps scrollHeight >= scrollTop + clientHeight by construction
  // (gap = target + clientHeight - contentWithoutGap), so no clamp can fire at any
  // point: rows above keep their pixels, rows below slide up, the missing bottom
  // grows as a temporary gap — the user's contract, zero scroll events.
  let closing = !!cap && state._closing;
  let preTarget = null;
  if (closing) {
    const t = treeEl.scrollTop;
    let delAbove = 0, deadH = 0;
    for (const [id, g] of cap.geo) {
      const n = Number(id);
      if (!(Number.isInteger(n) && n >= 0) || state.tabs.has(n)) continue; // survivor
      deadH += g.h;
      if (g.top + g.h <= t + 0.5) delAbove += g.h; // entirely above the fold
    }
    preTarget = Math.max(0, t - delAbove);
    gapTop = preTarget;
    const oldGap = gapEl && treeEl.contains(gapEl) ? gapEl.offsetHeight : 0;
    // worst case for the wipe window: every dead row disappears at once
    const pad0 = Math.ceil(t + treeEl.clientHeight - (treeEl.scrollHeight - oldGap) + deadH);
    if (pad0 > 0) gapH = pad0;
  } else if (gapH != null && gapTop != null
      && Math.abs(treeEl.scrollTop - gapTop) > 0.5) {
    // not a close, and the viewport is not where the contract pins it: either the
    // user moved (contract spent — release) or an outside clamp moved it (keep it)
    const maxTop = treeEl.scrollHeight - treeEl.clientHeight;
    if (Math.abs(treeEl.scrollTop - maxTop) > 1.5) { gapH = null; gapTop = null; if (gapEl) { gapEl.remove(); gapEl = null; } }
  }
treeEl.textContent = "";
  const frag = document.createDocumentFragment();
  const rows = visibleRows();
  for (const row of rows) {
    const n = row.node;
    const t = tabOf(n.id);
    if (!t && n.kind === "tab") continue; // dead tab: the Diff will clean it up
    if (n.kind === "tab" && state.rowsSkip?.has(n.id)) continue; // pinned: icon strip only
    if (state.filter && !matchesFilter(row) && !hasMatchingDescendant(row)) continue;
    const el = document.createElement("div");
    el.className = "row" + (n.kind === "group" || n.kind === "pinned-virtual" ? " group" : "")
      + (t?.active ? " active" : "") + (t?.discarded ? " discarded" : "")
      + (state.selection.has(n.id) ? " selected" : "");
    el.dataset.id = String(n.id);
    // Deliberately NOT draggable: Chromium's native HTML5 drag is unreliable in
    // embedded surfaces (side panel) and swallows the pointer stream. Row movement
    // is the pointer engine below; rows stay valid DROP targets for external drags.
    el.setAttribute("role", "treeitem");
    el.setAttribute("aria-expanded", String(!isCollapsed(n)));
    el.style.setProperty("--depth", row.depth);
    el.classList.add("l" + Math.min(row.depth, 6)); // FR-106: highlight by depth

    const twisty = document.createElement("span");
    const collapsed = isCollapsed(n);
    twisty.className = "twisty" + ((state.childMap.get(n.id) || []).length ? "" : " blank");
    twisty.textContent = collapsed ? "▶" : "▼";
    twisty.title = collapsed ? "Expand" : "Collapse";
    el.appendChild(twisty);

    const fav = document.createElement("img");
    fav.className = "favicon";
    if (n.kind === "group") { fav.removeAttribute("src"); fav.textContent = "📁"; fav.className = "favicon pinned-ind"; }
    else if (n.kind === "pinned-virtual") { fav.removeAttribute("src"); fav.textContent = "📌"; fav.className = "favicon pinned-ind"; }
    else if (state.settings.showFavicons !== false && t.favIconUrl) fav.src = t.favIconUrl;
    else fav.removeAttribute("src");
    fav.draggable = false;
    el.appendChild(fav);

    const label = document.createElement("span");
    label.className = "label";
    label.textContent = n.kind === "group" ? (n.title || STR.groupDefaultTitle)
      : n.kind === "pinned-virtual" ? STR.pinnedChildren(tabOf(n.pinnedOwner)?.title || "")
      : (t.title || t.url || "(new tab)");
    label.title = n.kind === "pinned-virtual" ? STR.pinnedChildrenHint
      : `${t?.title || ""}\n${t?.url || ""}`.trim();
    el.appendChild(label);

    const badges = document.createElement("span");
    badges.className = "badges";
    if (t?.audible && !t.muted) badges.appendChild(chip("🔊"));
    if (t?.muted) badges.appendChild(chip("🔇"));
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
    // FR-108 (user 2026-12-16): NO per-row pin button — a once-a-week control does
    // not earn an icon on every row (it fought the close button for space). Pinning
    // lives in the context menu, the strip menu, and Alt+Shift+P.
    const closeBtn = document.createElement("span");
    closeBtn.className = "close";
    // FR-116 wave: a real ✕ icon, always visible — the tiny faint "×" was a hover
    // treasure hunt, and the policy about children stays in the tooltip.
    closeBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">'
      + '<path d="M4.6 4.6 11.4 11.4 M11.4 4.6 4.6 11.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    if (n.kind === "pinned-virtual") {
      // FR-108 (user 2026-12-23): the row used to have NO close at all — not an
      // X, not a menu — so a finished "Tabs from X" block could never be closed
      // from the tree. The X closes the block (the pinned tab itself survives).
      closeBtn.title = STR.closePinnedChildren;
    } else {
      const kidsN = countDescendantTabs(n.id); // review: what happens to children is visible BEFORE the click
      closeBtn.title = kidsN === 0 ? "Close"
        : `Close tab — ${kidsN} descendant tab${kidsN === 1 ? "" : "s"} stay open (re-parented up). Collapse this branch first and the X closes the whole tree`;
    }
    badges.appendChild(closeBtn);
    el.appendChild(badges);

    frag.appendChild(el);
  }
  // FR-108 (FF-style): pinned tabs live in their own icon strip above the tree
  renderPinnedStrip();
  treeEl.appendChild(frag);
  // FR-201 (Firefox model): "New Tab" is not a toolbar button — it is the last
  // row of the tree, looking like a tab. Not class="row": not a tab, invisible
  // to DnD/selection/row-menus; hidden while filtering.
  const s = state.settings;
  if (s.showNewTabButton !== false && !state.filter) {
    const nb = document.createElement("div");
    nb.id = "newtab";
    nb.className = "newtab-row";
    nb.title = ntTitle(s);
    nb.textContent = "＋ New tab";
    initNewTabRow(nb);
    treeEl.appendChild(nb);
  }
  if (gapH != null) mountCloseGap(); // spacer re-survives the wipe, padded size
  // FR-803 wave 7: trim the spacer to its exact residual against the fresh rows.
  // Pin the viewport FIRST (content is >= needed thanks to the pad, so writing
  // scrollTop cannot clamp), then shrink the gap to exactly
  // target + clientHeight - contentWithoutGap — the legal boundary, never below.
  {
    const anchorT = closing ? preTarget : gapTop;
    if (anchorT != null && gapH != null) {
      if (treeEl.scrollTop !== anchorT) treeEl.scrollTop = anchorT;
      const withoutGap = treeEl.scrollHeight
        - (gapEl && treeEl.contains(gapEl) ? gapEl.offsetHeight : 0);
      const need = Math.ceil(anchorT + treeEl.clientHeight - withoutGap);
      if (need > 0) { gapH = need; mountCloseGap(); }
      else { gapH = null; gapTop = null; removeCloseGap(); }
    }
    if (closing) {
      lastCloseAt = Date.now(); // FR-212 hold: closing must not yank the viewport
      anchorSynced = cap;       // applyScrollAnchor: this render is done, only maintain
    }
  }
  updateEmptyState();
  // FR-212: auto-scroll to the active tab (if it scrolled out of view).
  // FR-803 override: while a close is settling (this repaint deletes rows, or one
  // happened in the last moment — activation of the survivor arrives as a SEPARATE
  // diff a tick later), the newly active neighbour must not pull the viewport.
  if (state.settings.autoScrollToActive !== false) {
    // FR-212 wave 8 (user: "a long list always scrolls to the bottom"): following
    // the active row on EVERY repaint is a yank — with the active tab near the
    // bottom (the usual freshly-opened state), any unrelated diff (tab move,
    // favicon, title) drags the viewport away from wherever the user was reading.
    // The feature is "when YOU switch tabs, show me the switch": track the active
    // id and follow ONLY on a real activation change.
    const act = treeEl.querySelector(".row.active");
    const actId = act ? act.dataset.id : null;
    const changed = state._activeRowId !== actId;
    state._activeRowId = actId;
    if (act && changed) {
      const r = act.getBoundingClientRect(), tr = treeEl.getBoundingClientRect();
      const out = r.top < tr.top || r.bottom > tr.bottom;
      if (out && (state._closing || Date.now() - lastCloseAt <= 1500)) {
        // FR-803 hold. Re-stamp on every declined attempt: under load the survivor's
        // activation diff can arrive LATE (or in bursts), and a fixed window from the
        // close itself expires while the survivor keeps trying — that expired-hold
        // pull was the "tabs twitch after closing" regression. The hold now ends 1.5 s
        // after the LAST close-related repaint, not the first.
        lastCloseAt = Date.now();
      } else if (out) act.scrollIntoView({ block: "nearest" });
    }
  }
  chk("render:rows=" + treeEl.querySelectorAll(".row").length +
      ":ms=" + Math.round(performance.now() - t0));
}
const NATIVE_COLORS = { grey: "#5f6368", blue: "#1a73e8", red: "#d93025", yellow: "#f9ab00",
  green: "#188038", pink: "#c5228b", purple: "#7b1fa2", cyan: "#00777b", orange: "#e8710a" };

// ---------- pinned strip (FR-108, Firefox-style) ----------
// Pinned tabs are NOT rows: they are icons in a strip above the tree — the same
// model as Firefox's pinned tabs. Click = activate, middle-click = close,
// right-click = unpin. Dragging an icon onto a tree row reparents that tab.
function renderPinnedStrip() {
  let strip = document.getElementById("pinned-strip");
  const pinned = [...state.tabs.values()].filter((t) => t.pinned)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (!pinned.length) {
    if (strip) strip.textContent = "";
    if (strip) strip.hidden = true;
    treeEl.classList.remove("has-pinned");
    return;
  }
  if (!strip) {
    strip = document.createElement("div");
    strip.id = "pinned-strip";
    strip.setAttribute("role", "listbox");
    strip.setAttribute("aria-label", STR.pinnedStripLabel);
    treeEl.parentElement.insertBefore(strip, treeEl);
    strip.addEventListener("click", (e) => {
      const cell = e.target.closest(".pcell"); if (!cell) return;
      if (Date.now() < clickBlockUntil) return; // ended a drag — not a click
      cmd({ m: "Activate", tabId: Number(cell.dataset.id), windowId: state.windowId }).catch(() => {});
    });
    strip.addEventListener("auxclick", (e) => {
      const cell = e.target.closest(".pcell"); if (!cell || e.button !== 1) return;
      e.preventDefault();
      cmd({ m: "CloseTab", tabId: Number(cell.dataset.id) }).catch(() => {});
    });
    strip.addEventListener("contextmenu", (e) => {
      const cell = e.target.closest(".pcell"); if (!cell) return;
      e.preventDefault();
      const id = Number(cell.dataset.id);
      openPinnedContextMenu(id, e.clientX, e.clientY);
    });
  }
  strip.hidden = false;
  treeEl.classList.add("has-pinned");
  strip.textContent = "";
  const frag = document.createDocumentFragment();
  for (const t of pinned) {
    const cell = document.createElement("div");
    cell.className = "pcell" + (t.active ? " active" : "");
    cell.dataset.id = String(t.id);
    cell.title = `${t.title || t.url || ""}\n${STR.pinnedStripHint}`;
    const img = document.createElement("img");
    img.className = "pfav";
    if (t.favIconUrl) img.src = t.favIconUrl; else img.removeAttribute("src");
    img.draggable = false;
    cell.appendChild(img);
    // The "barcode" review (2026-12-16): the fake equalizer was drawn on EVERY
    // icon whatever the tab does — it read as a defect. Now a cell is just a
    // favicon; sound gets an honest mark: animated bars while audible, 🔇 when muted.
    if (t.audible) {
      const bar = document.createElement("span");
      bar.className = "pbars";
      for (let k = 0; k < 3; k++) { const b = document.createElement("i"); b.style.height = (3 + ((k * 3 + (t.id || 0)) % 4)) + "px"; bar.appendChild(b); }
      cell.appendChild(bar);
    } else if (t.muted) {
      const bar = document.createElement("span");
      bar.className = "pbars muted";
      bar.textContent = "🔇";
      cell.appendChild(bar);
    }
    frag.appendChild(cell);
  }
  strip.appendChild(frag);
}

// Right-click on a strip icon: the minimal honest menu (a pinned tab has no tree
// row, so everything it can do lives here).
function openPinnedContextMenu(id, x, y) {
  ctxEl.textContent = "";
  const items = [
    { label: STR.unpinTab, run: () => cmd({ m: "PinTab", tabId: id, pinned: false, windowId: state.windowId }) },
    { label: STR.reloadTab, run: () => cmd({ m: "ReloadTabs", tabIds: [id] }).catch(() => {}) },
    { label: STR.closeTab, danger: true, run: () => cmd({ m: "CloseTab", tabId: id }).catch(() => {}) },
    // FR-116: pinned tabs have no row, but the cut line still exists: everything
    // after the pinned tab in the native order closes (the strip mirrors the line).
    { label: STR.closeTabsBelow, danger: true, run: () => closeBelowStrip(id) },
  ];
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "item" + (it.danger ? " danger" : "");
    el.textContent = it.label;
    el.onclick = () => { if (TT_DEBUG) dbg("menu:", JSON.stringify(it.label)); closeContextMenu(); it.run(); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, innerHeight - r.height - 4) + "px";
}

function chip(txt) { const s = document.createElement("span"); s.textContent = txt; return s; }
function countTree(id) { return (state.childMap.get(id) || []).length; }
function unread(n, t) { return n.lastAccessed && t?.status === "complete" && !t.active && n.lastAccessed < (t.lastAccessed || 0); }

function ntTitle(s) {
  // FR-100 (2026-12-16): the row never parents to the selection — an honest,
  // stable title beats the old "inside the selected tab" hedging
  return state.settings?.newTabBg === true
    ? "New tab in the background (Alt+T)"
    : "New tab — opens the browser New Tab page (Alt+T)";
}

// ---------- settings ----------
function applySettings() {
  const s = state.settings;
  // FR-704: theme from settings; auto inherits the system one via prefers-color-scheme in CSS
  document.body.dataset.theme = s.theme || "auto";
  document.body.dataset.scheme = s.rowDensity || "full";
  document.body.dataset.anim = s.anim === false ? "off" : "on";
  // UX-rev 2026-12: the "＋" label is honest — in treatOpenedTabsAsChildren mode a new tab
  // from the button lands in the selected branch; the user must know this before clicking
  const nt = document.getElementById("newtab");
  if (nt) nt.title = ntTitle(s);
  $("#topbar").hidden = !state.filter;
  $("#filter").value = state.filter;
  // FR-202: the newtab row's existence is decided in renderInner (showNewTabButton);
  // applySettings runs before the first render, so it must not touch the element.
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
            .catch(() => showNotice("Re-link failed", false)); // success is visible in the tree itself
        };
        document.addEventListener("click", on, { once: true, capture: true });
      };
      li.append(a, b); ul.appendChild(li);
    }
    dlg.querySelector("#qr-close").onclick = () => dlg.remove();
    dlg.onclick = (e) => { if (e.target === dlg) dlg.remove(); };
  });
}
// FR-802 (user decision 2026-12-16): the notice is the ERROR surface only —
// routine actions never flash a bar (the old "Tab closed" banner flashed on every
// close and pushed the tree around). It also floats over the rows (#notice is
// position:absolute inside #tree), so even an error never shifts a tab.
function showNotice(text, withUndo, ms) {
  $("#notice-text").textContent = text;
  $("#notice-undo").hidden = !withUndo;
  noticeEl.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { noticeEl.hidden = true; }, ms ?? (withUndo ? 30000 : 8000));
}

// FR-802: Undo lives in the footer as a quiet pill — an affordance, not a banner.
const undoPill = $("#undo-pill");
let undoPillTimer = null;
function updateUndoPill() {
  cmd({ m: "GetUndoCount" }).then((n) => {
    undoPill.hidden = !(n > 0);
    undoPill.textContent = n > 1 ? `Undo close (${n})` : "Undo close";
  }).catch(() => { undoPill.hidden = true; });
}
function scheduleUndoPill() { // a burst of closes is one round-trip
  clearTimeout(undoPillTimer);
  undoPillTimer = setTimeout(updateUndoPill, 350);
}
undoPill.addEventListener("click", () => {
  cmd({ m: "UndoClose", count: 1 }).catch(() => {});
  scheduleUndoPill(); // the pill must disappear once the undo stack drains
});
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
  const dbgHit = e.target.closest(".close") ? "close" : e.target.closest(".twisty") ? "twisty"
    : e.target.closest(".pin") ? "pin" : "body";
  if (TT_DEBUG) dbg("click", dbgHit, "row=" + row.dataset.id,
    (e.ctrlKey ? "ctrl" : "") + (e.shiftKey ? "shift" : "") + (e.metaKey ? "meta" : ""), "dbl=" + !!clickTimer);
  if (Date.now() < clickBlockUntil) { if (TT_DEBUG) dbg("click suppressed: drag-block"); return; } // the click that ends a drag is not a click
  const id = Number(row.dataset.id);
  // NOTE e.target.closest, not e.target.classList: SVG children (<path> inside the
  // .close button) are event targets too and carry no class of the parent —
  // classList.contains missed every real click on the X icon (live bug, 2026-12-17).
  const twistyEl = e.target.closest ? e.target.closest(".twisty") : null;
  if (twistyEl && !twistyEl.classList.contains("blank")) {
    const n = state.nodeById.get(id);
    if (n.kind === "pinned-virtual") { // synthetic: collapse state lives in the panel
      if (state.pinnedCollapsed.has(n.pinnedOwner)) state.pinnedCollapsed.delete(n.pinnedOwner);
      else state.pinnedCollapsed.add(n.pinnedOwner);
      fullRender();
      return;
    }
    cmd({ m: "ToggleCollapse", tabId: id, collapsed: !n.collapsed }).catch(() => {});
    return;
  }
  if (e.target.closest && e.target.closest(".close")) { closeFromList(id); return; }
  if (e.target.closest && e.target.closest(".pin")) { // FR-108: native pin — the tab joins the strip
    cmd({ m: "PinTab", tabId: id, pinned: !tabOf(id)?.pinned, windowId: state.windowId }).catch(() => {});
    return;
  }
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
  if (TT_DEBUG) dbg("middle-click", "row=" + row.dataset.id);
  closeFromList(Number(row.dataset.id));
});
treeEl.addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".row");
  e.preventDefault();
  const id = row ? Number(row.dataset.id) : null;
  // FR-108: a synthetic "Tabs from X" row is not a tab and has no commands
  if (row && state.pinnedVirtual.has(id)) return;
  openContextMenu(id, e.clientX, e.clientY);
});

async function closeFromList(id) {
  // FR-108 (user 2026-12-23): the synthetic "Tabs from X" row — its × closes the
  // block of tabs opened from the pinned tab; the pinned tab itself stays (it is
  // the strip icon, not a row). Undo-able, count confirmed.
  const vnode = state.nodeById.get(id);
  if (vnode && vnode.kind === "pinned-virtual") { return closePinnedChildren(vnode); }
  // FR-118 wave 8 (user decision): the × semantics follow VISIBILITY.
  // Children expanded = the user sees the whole branch: × closes ONLY this row
  // (liberate — children re-parent to the grandparent, nothing hides), so
  // nobody risks destroying a tree by accident, tabs go one by one.
  // Children COLLAPSED = the X is closing a package the eye cannot audit:
  // that is a tree close — Firefox-style confirm with the exact blast radius,
  // and the twisty (Alt+Shift+T) is there to expand first.
  const node = state.nodeById.get(id);
  const kids = countDescendantTabs(id);
  if (TT_DEBUG) dbg("closeFromList", "id=" + id, "kids=" + kids, "collapsed=" + (node ? isCollapsed(node) : "?"));
  if (node && kids > 0 && isCollapsed(node)) {
    if (!window.confirm(`This tab is collapsed with ${kids} tab${kids === 1 ? "" : "s"} inside. Close them all?`)) { if (TT_DEBUG) dbg("closeFromList: declined"); return; }
    try { await cmd({ m: "CloseTree", tabId: id, mode: "cascade", confirmed: true }); updateUndoPill(); }
    catch { /* the tab is already dead */ }
    return;
  }
  try { await cmd({ m: "CloseTab", tabId: id }); updateUndoPill(); } // FR-802: silent close, Undo in the footer
  catch { /* the tab is already dead */ }
}

/** FR-108 (user 2026-12-23): the × on the "Tabs from X" row must behave EXACTLY
 * like on a normal tab: children EXPANDED = close only the row — no tab is
 * destroyed (the owner lives in the strip), its tabs are freed to the window
 * level; children COLLAPSED = an unauditable package: confirm, then close the
 * block. The pinned owner survives either way. */
async function closePinnedChildren(vnode) {
  const owner = vnode.pinnedOwner;
  const kids = (state.childMap.get(vnode.id) || [])
    .filter((k) => k !== owner && state.nodeById.get(k)?.kind === "tab");
  if (!kids.length) return; // an empty block cannot be closed from the tree
  if (!isCollapsed(vnode)) {
    // expanded: the wave-8 contract — silent close of THIS row only, children
    // re-parent up (their grandparent is the window level), nothing dies.
    // FR-108 (user 2026-12-23): the freed tabs take the BLOCK's slot in block
    // order — exactly what store.remove("reparent") does for a normal tab. A
    // bare MoveTab kept each tab's birth ordinal (its native strip index, often
    // huge for late-opened block kids) and they dumped at the END of the list.
    try {
      const roots = (state.childMap.get(null) || [])
        .filter((k) => !state.pinnedVirtual.has(k) && k !== owner && !kids.includes(k));
      const parked = new Set(state.pinnedBefore.get(owner) || []); // tabs the user kept above the block
      const ord = (k) => state.nodeById.get(k)?.ordinal ?? 0;
      const others = roots.filter((k) => !parked.has(k));
      const topOfPark = [...parked].filter((k) => roots.includes(k)).sort((a, b) => ord(a) - ord(b)).at(-1);
      const base = (others.length ? Math.min(...others.map(ord)) : 10) - kids.length - 1;
      let prev = topOfPark ?? null; // freed tabs take the block's slot: right after the parked row
      for (const k of kids) {
        // with a ref sibling the store splices in place and densely renumbers
        // all roots; with none (nothing above the block) the explicit ordinal is
        // the slot below every real root (the block sat at the very top before).
        if (prev != null) await cmd({ m: "MoveTab", tabId: k, parentId: null, refTabId: prev, before: false, windowId: state.windowId });
        else await cmd({ m: "MoveTab", tabId: k, parentId: null, ordinal: base, refTabId: null, windowId: state.windowId });
        prev = k;
      }
    } catch (err) { console.warn(err); }
    state.pinnedBefore.delete(owner); // the block is gone; its parking set goes with it
    // the native mirror debounces to one reorder per 60ms — a 1..N-move loop can
    // leave the strip behind the tree: force one mirror pass (existing command)
    try { await cmd({ m: "MirrorNow", windowId: state.windowId }); } catch { /* service restarting */ }
    return;
  }
  if (!window.confirm(STR.closePinnedChildrenCount(kids.length))) return;
  try {
    const r = await cmd({ m: "CloseDescendants", tabId: owner, confirmed: true });
    if (r?.needConfirm && !window.confirm(STR.closePinnedChildrenCount(r.impact))) return;
    updateUndoPill();
  } catch { /* already closed */ }
}

function toggleSelect(id) {
  // FR-108 (user 2026-12-23, "Move failed"): the synthetic 'Tabs from X' row is
  // a VIEW FICTION — no such tab exists in the store, so any batch carrying its
  // id dies with 'reparent rejected'. It never enters the selection.
  if (state.pinnedVirtual.has(id)) return;
  if (state.selection.has(id)) state.selection.delete(id); else state.selection.add(id);
  fullRender();
}
/**
 * FR-116 (user decision 2026-12-16, v3): "close tabs below" is a VISUAL CUT LINE.
 * Everything the eye sees strictly BELOW the anchor row closes — hierarchy does not
 * matter: the anchor's own children, foreign roots, another branch's subtree. The
 * anchor row survives (that is what "below" means, as in TST; closing the anchor is
 * a separate × click).
 * Mechanics: the rendered row list in visual order (after manual reorders that is
 * NOT the native strip order), cut under the anchor, and every below-row brings the
 * rows it HIDES under itself (collapsed branch / depth truncation live AT the branch
 * row). Duplicates are deduped with a Set — and that dedup is load-bearing: a chain
 * tree (each tab opened from the previous) visits descendants through every
 * ancestor, and chrome.tabs.remove throws on a repeated id, which used to kill the
 * whole command silently. Rows hidden by a filter are not on screen, so not "below".
 */
function idsBelow(id) {
  const rows = visibleRows().filter((r) => !state.filter || matchesFilter(r) || hasMatchingDescendant(r));
  const i = rows.findIndex((r) => String(r.id) === String(id));
  if (i < 0) return null;
  const tail = rows.slice(i + 1);
  const visibleTail = new Set(tail.map((r) => String(r.id)));
  const out = [], seen = new Set();
  const add = (rid) => {
    if (seen.has(rid)) return;
    seen.add(rid);
    if (state.pinnedVirtual.has(rid) || state.rowsSkip?.has(rid)) return;
    const n = state.nodeById.get(rid);
    if (n && n.kind === "tab") out.push(rid); // group rows are containers, not tabs
  };
  for (const r of tail) {
    add(r.id);
    const stack = [...(state.childMap.get(r.id) || [])]; // hidden descendants ride on their row
    while (stack.length) {
      const x = stack.pop();
      if (!visibleTail.has(String(x))) add(x);
      stack.push(...(state.childMap.get(x) || []));
    }
  }
  return out;
}
function rangeSelect(id) {
  // range over visible rows from the last selected/active one
  const rows = visibleRows().map((r) => r.id);
  const anchor = [...state.selection].pop() ?? rows.find((rid) => tabOf(rid)?.active);
  if (anchor == null) { toggleSelect(id); return; }
  const a = rows.indexOf(anchor), b = rows.indexOf(id);
  if (a < 0 || b < 0) { toggleSelect(id); return; }
  for (const rid of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) if (!state.pinnedVirtual.has(rid)) state.selection.add(rid);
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
        for (const r of visibleRows()) { if (state.pinnedVirtual.has(r.id)) continue; state.selection.has(r.id) ? state.selection.delete(r.id) : state.selection.add(r.id); }
        fullRender();
      } });
      items.push({ sep: true });
    }
    items.push({ label: STR.reloadTree, hint: STR.subtreeHint, run: () => cmd({ m: "ReloadTree", tabId: id }) });
    if (kids) items.push({ label: STR.sleepTree, hint: STR.subtreeHint, run: () => cmd({ m: "UnloadTree", tabId: id }) });
    else if (t?.discarded) items.push({ label: STR.wakeUpTree, hint: STR.subtreeHint, run: () => cmd({ m: "Activate", tabId: id, windowId: state.windowId }) });
    items.push({ label: t?.pinned ? STR.unpinTab : STR.pinTab, hint: STR.pinTabHint,
      run: () => cmd({ m: "PinTab", tabId: id, pinned: !t?.pinned, windowId: state.windowId }) });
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
    items.push({ label: STR.closeTabsBelow, danger: true, run: () => closeBelowWithConfirm(id) });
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
    items.push({ label: STR.undoClose, kbd: "Alt+Shift+Z", run: () => undoLast() }); // the real command (manifest)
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
    el.onclick = () => { if (TT_DEBUG) dbg("menu:", JSON.stringify(it.label)); closeContextMenu(); it.run().catch((e) => console.warn(e)); };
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
  if (!text) { console.log("copy-links: none in subtree"); return; } // FR-802: silence for routine results
  try { await navigator.clipboard.writeText(text); } catch { window.prompt("Copy links:", text); }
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
  await cmd({ m: "UndoClose", count: 1 });
  updateUndoPill(); // FR-802: the pill shows what remains (it also refreshes its label)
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
async function closeBelowStrip(id) {
  const t = tabOf(id); if (!t) return;
  const win = [...state.tabs.values()].filter((x) => x.windowId === (t.windowId ?? state.windowId)
    && x.index >= t.index && !x.pinned);
  const ids = win.map((x) => x.id).filter((x) => x !== id); // the pinned tab itself survives
  await closeBelowSend(id, ids);
}
async function closeBelowWithConfirm(id) {
  const ids = idsBelow(id);
  if (!ids || !ids.length) return; // nothing below the anchor on screen — stay silent
  await closeBelowSend(id, ids);
}
async function closeBelowSend(id, ids) {
  if (!ids || !ids.length) return;
  const r = await cmd({ m: "CloseBelow", tabId: id, ids });
  if (r && r.needConfirm && !window.confirm(`Close ${r.impact} tabs below? (pinned are kept)`)) return;
  await cmd({ m: "CloseBelow", tabId: id, ids, confirmed: true });
}
async function closeOthersWithConfirm(id) {
  const r = await cmd({ m: "CloseOthers", tabId: id });
  if (r && r.needConfirm && !window.confirm(`Close ${r.impact} other tabs? (pinned are kept)`)) return;
  await cmd({ m: "CloseOthers", tabId: id, confirmed: true });
}
async function closeTreeWithConfirm(id, count) {
  // FR-118 wave 8 (user: "silently closing a tree is surprising — Firefox asks"):
  // a subtree close with children is a different act from closing a plain tab, so
  // it ALWAYS asks, whatever the global bulk threshold says. The count and the
  // keep-children escape hatch are in the question itself.
  const kids = count - 1;
  if (kids > 0) {
    if (!window.confirm(`Close this tab and ${kids} tab${kids === 1 ? "" : "s"} opened from it?`)) return;
  } else {
    const thr = state.settings.closeConfirmThreshold ?? 15; // FR-118: 0 = never
    if (thr > 0 && count >= thr && !window.confirm(`Close ${count} tabs in this subtree?`)) return;
  }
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
  const real = node.parentId != null && state.pinnedVirtual.has(node.parentId) ? null : (node.parentId ?? null);
  // FR-108: children of a pinned tab liberate to the root level (their real parent
  // is the pinned icon — "after an icon" has no meaning in the row list)
  for (const k of kids) await cmd({ m: "MoveTab", tabId: k, parentId: real, windowId: state.windowId });
  await cmd({ m: "CloseTab", tabId: id }).catch(() => {}); // the group node is cleaned up on the SW side
}
function dedupeDialog() {
  cmd({ m: "Deduplicate", windowId: state.windowId }).then((groups) => {
    if (!groups?.length) return; // FR-802: nothing to report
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

// ---------- DnD (FR-104) ----------
// Two engines over one drop logic:
//  * pointer-based (mouse/touch) — the primary path. Independent of the HTML5 drag
//    machinery, which is unreliable in embedded surfaces (side panel) and cannot be
//    driven by automation at all;
//  * HTML5 drag events — kept for EXTERNAL gestures (dragging a link from a page,
//    G-07b) and as the fallback when a drag arrives from outside the panel.
// Both call dropZoneAt()/applyDrop(), so behaviour can never diverge between them.
let dragIds = null;
let html5Guard = 0;      // while set, HTML5 dragstart from our own rows is swallowed
let clickBlockUntil = 0; // a finished drag must not turn into "activate tab"
function suppressClick(ms = 400) { clickBlockUntil = Date.now() + ms; }

function rowFromPoint(x, y) {
  if (!document.elementFromPoint) return null; // jsdom: the test defines its own mapping
  const el = document.elementFromPoint(x, y);
  const row = el && el.closest ? el.closest(".row") : null;
  return row && treeEl.contains(row) ? row : null;
}
/** Where does a drop on `row` at clientY land? (same rule for both engines) */
function dropZoneAt(row, clientY) {
  const id = Number(row.dataset.id);
  const node = state.nodeById.get(id);
  if (!node) return null;
  const r = row.getBoundingClientRect();
  const rel = (clientY - r.top) / r.height;
  const hasKids = (state.childMap.get(id) || []).length > 0;
  // FR-108 (user 2026-12-23): "Tabs from X" is a droppable row like any other —
  // centre joins the block, edges put the tab at root level next to the block.
  if (node.kind === "group" || (rel > 0.25 && rel < 0.75) || (hasKids && node.collapsed)) return "into";
  return rel <= 0.25 ? "before" : "after";
}
function markZone(row, mode) {
  clearDropMarks();
  if (!row || !mode) return;
  row.classList.add(mode === "into" ? "drop-into" : mode === "before" ? "drop-line-before" : "drop-line-after");
  row.dataset.dropmode = mode;
}
/** Dropping below the last row = to the root level, at the end (TST's tail drop).
 * Returns the row to drop onto with mode "after", or null when the point is on a row. */
function tailTarget(clientY) {
  const r = treeEl.getBoundingClientRect();
  if (clientY < r.top || clientY > r.bottom) return null;
  const rows = treeEl.querySelectorAll(".row");
  const last = rows[rows.length - 1];
  if (last) {
    const lr = last.getBoundingClientRect();
    if (clientY <= lr.bottom) return null; // on/above the last row — a normal row drop
  }
  const roots = state.childMap.get(null) || [];
  return roots.length ? { id: roots[roots.length - 1], mode: "after" } : null;
}
function markTail(on) {
  treeEl.classList.toggle("drop-tail", !!on);
}
/** The single place where a drop mutates the tree. FR-104/107/108/110. */
async function applyDrop(ids, targetId, mode) {
  // FR-214 (user 2026-12-25): a snapshot that killed the synthetic block row (last
  // child dragged out) can beat the drop by one frame: the line is still on screen,
  // the node is gone, and the drop used to be SWALLOWED IN SILENCE — the literal
  // "sometimes nothing happens". The row id still carries its meaning: rebuild it.
  let tnode = state.nodeById.get(targetId);
  if (!tnode && targetId < 0 && state.tabs.get(-2000000 - targetId)) {
    tnode = { kind: "pinned-virtual", id: targetId, pinnedOwner: -2000000 - targetId };
  }
  if (!tnode) return;
  // FR-108 (user 2026-12-23): a batch id that stopped being a real tab mid-drag
  // (closed, moved, or a stale view-fiction id) is SKIPPED — it used to throw
  // mid-loop and paint "Move failed" over the moves that HAD succeeded.
  ids = ids.filter((x) => state.nodeById.get(x)?.kind === "tab");
  if (!ids.length) return;
  // a fresh drop re-decides the position: clear any earlier "above the block"
  // marks for these tabs (the before-block branch below re-adds it when due)
  for (const s of state.pinnedBefore.values()) for (const id of ids) s.delete(id);
  if (tnode.kind === "pinned-virtual") {
    // FR-108 (user 2026-12-23): the synthetic row used to reject EVERY drop.
    // Now all three zones mean something: centre = join the block (the real
    // parent is the pinned tab), edges = root level right before/after the
    // whole block. Its root neighbours are a view fiction, so the position
    // travels as an explicit ordinal (midpoint of the neighbouring view roots).
    const vkids = (state.childMap.get(targetId) || [])
      .filter((k) => k !== tnode.pinnedOwner && state.nodeById.get(k)?.kind === "tab");
    try {
      for (const id of ids) {
        // A LIVE block always has kids; no kids means the ghost of a snapshot race
        // (FR-214) — its "before" edge keeps its literal root meaning (park),
        // "after"/centre still join the owner (a ghost has no block tail to split).
        if (mode === "into" || (!vkids.length && mode === "after")) { // join the block
          await cmd({ m: "MoveTab", tabId: id, parentId: tnode.pinnedOwner, refTabId: null, windowId: state.windowId });
        } else if (mode === "after") { // land at the tail of the block
          await cmd({ m: "MoveTab", tabId: id, parentId: tnode.pinnedOwner, refTabId: vkids[vkids.length - 1], before: false, windowId: state.windowId });
        } else { // "before": root row directly above the block. The block's slot
          // is positional (rule in visibleRows), so the landing spot is a FACT we
          // record, not an ordinal race (ordinals proved unreliable near tab ids
          // of ~2.1e9 — user: the block jumped to the end of the list).
          // FR-214 (user 2026-12-25): the drop lands ON THE LINE THE USER AIMED AT.
          // If rows are already parked above the block, "before" means between the
          // last parked row and the block — the old min-10 formula stacked every
          // next drop ABOVE the parked ones: it vanished out of sight and read as
          // "nothing happened". refTabId splice (dense renumber, no ties) when a
          // parked row exists, an explicit ordinal only for the very first park.
          // Park only AFTER the move lands: a failed drop must not haunt the view.
          let parked = state.pinnedBefore.get(tnode.pinnedOwner);
          if (!parked) { parked = new Set(); state.pinnedBefore.set(tnode.pinnedOwner, parked); }
          // FR-214 honesty note: park SYNCHRONOUSLY — the snapshot repaint can beat
          // the awaited response (and does under load: flaked 2/3 on chromium-159),
          // and a row without its mark paints right UNDER the block, where the
          // block-first rule owns the top. A failed move un-parks below.
          parked.add(id);
          try {
            const roots = state.childMap.get(null) || [];
            const lastParked = [...parked].filter((k) => roots.includes(k) && k !== id).at(-1);
            if (lastParked != null) {
              await cmd({ m: "MoveTab", tabId: id, parentId: null, refTabId: lastParked, before: false, windowId: state.windowId });
            } else {
              const restOrd = roots.filter((k) => !state.pinnedVirtual.has(k) && k !== id)
                .map((k) => state.nodeById.get(k)?.ordinal ?? 0);
              await cmd({ m: "MoveTab", tabId: id, parentId: null,
                ordinal: (restOrd.length ? Math.min(...restOrd) : 10) - 10, refTabId: null, windowId: state.windowId });
            }
          } catch (e) { parked.delete(id); throw e; } // no ghost: a failed drop leaves no mark
        }
      }
    } catch (err) { console.warn(err); showNotice("Move failed", false); }
    return;
  }
  try {
    for (const id of ids) {
      if (mode === "into") {
        // FR-108 (FF model): dropping ONTO a pinned tab used to pin the dragged
        // tab — that target row no longer exists (pinned tabs are strip icons).
        if (state.settings.linkNativeGroups !== false) { // FR-110: drop onto a native group's tab → join it
          const gid = tabOf(targetId)?.nativeGroupId;
          if (gid && !(await cmd({ m: "SetNativeGroup", tabId: id, groupId: gid }).catch(() => null))) throw new Error("native group join failed");
        }
        await cmd({ m: "MoveTab", tabId: id, parentId: targetId, refTabId: null, windowId: state.windowId });
      } else {
        const sibParent = state.pinnedVirtual.has(tnode.parentId) ? null : (tnode.parentId ?? null); // FR-108: sibling of a pinned-tab child = root level
        await cmd({ m: "MoveTab", tabId: id, parentId: sibParent, refTabId: targetId, before: mode === "before", windowId: state.windowId });
      }
    }
  } catch (err) { console.warn(err); showNotice("Move failed", false); }
}

// ----- pointer engine -----
let ptrDrag = null;
treeEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.pointerType === "pen") return;
  const row = e.target.closest(".row");
  if (!row) return;
  ptrDrag = { ids: null, row, pid: e.pointerId, x: e.clientX, y: e.clientY,
              lastTarget: null, lastMode: null, armed: e.pointerType !== "touch" };
  if (!ptrDrag.armed) { // touch: a short hold distinguishes "move the list" from "move the tab"
    setTimeout(() => { if (ptrDrag && ptrDrag.row === row) ptrDrag.armed = true; }, 250);
  }
});
// FR-108: a pinned strip icon can also be dragged onto a tree row (re-parent).
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.pointerType === "pen" || ptrDrag) return;
  const cell = e.target.closest("#pinned-strip .pcell");
  if (!cell) return;
  ptrDrag = { ids: null, row: cell, pid: e.pointerId, x: e.clientX, y: e.clientY,
              lastTarget: null, lastMode: null, armed: true };
}, true);
document.addEventListener("pointermove", (e) => {
  if (!ptrDrag || e.pointerId !== ptrDrag.pid) return;
  const dx = e.clientX - ptrDrag.x, dy = e.clientY - ptrDrag.y;
  if (!ptrDrag.ids) {
    if (!ptrDrag.armed || Math.abs(dx) + Math.abs(dy) < 6) return;
    const id = Number(ptrDrag.row.dataset.id);
    ptrDrag.ids = ptrDrag.row.classList.contains("pcell") ? [id] // strip icon: always solo
      : state.selection.has(id) ? [...state.selection] : [id];
    ptrDrag.ids = ptrDrag.ids.filter((x) => !state.pinnedVirtual.has(x)); // FR-108: never the fake row
    html5Guard = Date.now() + 1000; // our own draggable=true rows would also fire dragstart
    ptrDrag.row.classList.add("dragging");
    document.body.classList.add("pointer-drag");
    indicator(`${ptrDrag.ids.length} tab${ptrDrag.ids.length > 1 ? "s" : ""}`, e.clientX, e.clientY);
  }
  e.preventDefault();
  const row = rowFromPoint(e.clientX, e.clientY);
  const targetId = row ? Number(row.dataset.id) : null;
  const tail = row || (targetId != null && ptrDrag.ids.includes(targetId)) ? null : tailTarget(e.clientY);
  markZone(row, row && targetId != null && !ptrDrag.ids.includes(targetId) ? dropZoneAt(row, e.clientY) : null);
  markTail(tail != null); // AFTER markZone: it clears all drop marks, including the tail
  if (tail) { ptrDrag.lastTarget = tail.id; ptrDrag.lastMode = tail.mode; }
  else { ptrDrag.lastTarget = row && targetId != null ? targetId : null; ptrDrag.lastMode = row ? dropZoneAt(row, e.clientY) : null; }
  if (tail) indicator("to root level", e.clientX, e.clientY);
  else if (ptrDrag.lastMode) indicator(ptrDrag.lastMode === "into" ? "child of" : `move ${ptrDrag.lastMode}`, e.clientX, e.clientY);
  autoScroll(e.clientY);
}, { passive: false });
function endPtrDrag(commit, e) {
  const d = ptrDrag;
  ptrDrag = null;
  document.body.classList.remove("pointer-drag");
  // FR-214 (user 2026-12-25): resolve the target at RELEASE, from the release point.
  // lastTarget came from the last pointermove — Chromium coalesces/drops final moves
  // and autoscroll slides rows under a stationary cursor, so the remembered zone
  // could name a row the pointer had already left: a drop onto the wrong row, or a
  // silent onto-oneself. Release back on the dragged row cancels; release in the
  // empty tail space still means "to root level, at the end".
  if (commit && d && d.ids && e) {
    const row = rowFromPoint(e.clientX, e.clientY);
    const tid = row ? Number(row.dataset.id) : null;
    if (row && tid != null && !d.ids.includes(tid)) {
      d.lastTarget = tid; d.lastMode = dropZoneAt(row, e.clientY);
    } else if (row && tid != null) {
      d.lastTarget = null; // released back on itself: cancel, never "move onto yourself"
    } else {
      const tail = tailTarget(e.clientY);
      if (tail) { d.lastTarget = tail.id; d.lastMode = tail.mode; }
    }
  }
  clearDrag(); // AFTER the target resolve (it kills the autoscroll loop, clears marks)
  if (d && commit && d.ids && d.lastTarget != null && d.lastMode) {
    suppressClick();
    applyDrop(d.ids, d.lastTarget, d.lastMode);
  }
}
document.addEventListener("pointerup", (e) => { if (ptrDrag && e.pointerId === ptrDrag.pid) endPtrDrag(true, e); });
document.addEventListener("pointercancel", () => { if (ptrDrag) endPtrDrag(false); });

// ----- keyboard moves (FR-104; works wherever the mouse does not) -----
async function moveRelative(id, delta) {
  const vis = visibleRows().map((r) => r.id);
  const i = vis.indexOf(id);
  const targetId = vis[i + delta];
  if (i < 0 || targetId == null) return;
  // FR-108: a child under the virtual row re-orders among the root level when no
  // real parent exists (the virtual parent is a view fiction)
  const rp = state.nodeById.get(id).parentId;
  const parentForCmd = state.pinnedVirtual.has(rp) ? null : (rp ?? null);
  await cmd({ m: "MoveTab", tabId: id, parentId: parentForCmd,
    refTabId: targetId, before: delta < 0, windowId: state.windowId }).catch(() => {});
}
/** FR-104: lift a tab out of its parent (it lands right after the old parent). */
async function moveOutOfSubtree(id) {
  const n = state.nodeById.get(id);
  const p = n?.parentId ?? null;
  if (p == null || state.pinnedVirtual.has(p)) return; // FR-108: a pinned tab's own parent is an icon — nothing to lift onto
  await cmd({ m: "MoveTab", tabId: id, parentId: state.nodeById.get(p)?.parentId ?? null,
    refTabId: p, before: false, windowId: state.windowId }).catch(() => {});
}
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
  const row = e.target.closest(".row");
  if (!row || Date.now() < html5Guard) { e.preventDefault(); return; } // pointer engine owns this gesture
  const id = Number(row.dataset.id);
  dragIds = (state.selection.has(id) ? [...state.selection] : [id]).filter((x) => !state.pinnedVirtual.has(x)); // FR-108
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
      markZone(row, "into");
      indicator("open link", e.clientX, e.clientY);
    }
    return;
  }
  e.preventDefault();
  if (!row) { clearDropMarks(); return; }
  const id = Number(row.dataset.id);
  if (dragIds.includes(id)) { clearDropMarks(); return; }
  markZone(row, dropZoneAt(row, e.clientY));
  autoScroll(e.clientY);
  indicator("move", e.clientX, e.clientY);
});
treeEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  const row = e.target.closest(".row");
  if (TT_DEBUG) dbg("drop", "onto=" + (row ? row.dataset.id : "tree"), "dragging=" + (dragIds ? [...dragIds].join(",") : "external-link"));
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
  // no suppressClick(): after a real HTML5 drag the browser fires no click
  if (!mode || targetId == null) return;
  await applyDrop(ids, targetId, mode);
});

let indEl = $("#dnd-indicator");
function indicator(text, x, y) { indEl.hidden = false; indEl.textContent = text;
  indEl.style.left = x + 12 + "px"; indEl.style.top = y + 12 + "px"; }
function clearDrag() { indEl.hidden = true; dragIds = null; clearDropMarks();
  // FR-214 (user 2026-12-25): end the edge-autoscroll WITH the gesture. The loop
  // stopped only on a native dragleave — but the pointer engine never fires HTML5
  // drag events, so a drag released inside the top/bottom edge band left a ZOMBIE
  // interval scrolling the list up forever: the "big list keeps snapping to the
  // top" bug; and a later drop then hit whatever row slid under the stationary
  // cursor instead of the target — the "drop sometimes does nothing" bug.
  scrollDir = 0; clearInterval(scrollTimer);
  for (const el of treeEl.querySelectorAll(".dragging")) el.classList.remove("dragging"); }
function clearDropMarks() {
  for (const el of treeEl.querySelectorAll(".drop-into,.drop-line-before,.drop-line-after"))
    el.classList.remove("drop-into", "drop-line-before", "drop-line-after");
  treeEl.classList.remove("drop-tail");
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
  if (e.key === "Escape" && !ctxEl.hidden) { closeContextMenu(); return; } // UX wave 6: Esc dismisses the menu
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
  // With Shift held the browser sends the UPPERCASE key ("P", "O") — normalize,
  // otherwise every Alt+Shift+… binding only works when the key arrives lowercase.
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  switch (k) {
    case "ArrowDown": e.preventDefault(); if (rows[Math.min(idx + 1, rows.length - 1)]) cmd({ m: "Activate", tabId: rows[Math.min(idx + 1, rows.length - 1)].id, windowId: state.windowId }); break;
    case "ArrowUp": e.preventDefault(); if (rows[Math.max(idx - 1, 0)]) cmd({ m: "Activate", tabId: rows[Math.max(idx - 1, 0)].id, windowId: state.windowId }); break;
    case "ArrowRight": if (curId != null) { const n = state.nodeById.get(curId); if (n?.collapsed) cmd({ m: "ToggleCollapse", tabId: curId, collapsed: false }); } break;
    case "ArrowLeft": if (curId != null) { const n = state.nodeById.get(curId); if (n && !n.collapsed && (state.childMap.get(curId) || []).length) cmd({ m: "ToggleCollapse", tabId: curId, collapsed: true }); else if (n?.parentId != null) cmd({ m: "Activate", tabId: n.parentId, windowId: state.windowId }); } break;
    case "Delete": case "Backspace": if (curId != null) { e.preventDefault();
      if (state.nodeById.get(curId)?.kind === "pinned-virtual") { closePinnedChildren(state.nodeById.get(curId)); break; } // FR-108
      if (e.shiftKey && state.settings.shiftDeleteClosesTree !== false) closeTreeWithConfirm(curId, countDescendantTabs(curId) + 1);
      else cmd({ m: "CloseTab", tabId: curId });
    } break;
    case " ": if (curId != null) { e.preventDefault(); toggleSelect(curId); } break;
    case "a": if (e.ctrlKey || e.metaKey) { e.preventDefault(); for (const r of rows) if (!state.pinnedVirtual.has(r.id)) state.selection.add(r.id); fullRender(); } break;
    case "b": if ((e.ctrlKey || e.metaKey) && curId != null) { // FR-301: new sibling
      e.preventDefault();
      const n = state.nodeById.get(curId);
      cmd({ m: "NewTab", parentId: n?.parentId ?? null, windowId: state.windowId });
    } break;
    case "t": if ((e.ctrlKey || e.metaKey) && !e.shiftKey) { // FR-301: new tab — window level, same as the browser command (FR-100)
      e.preventDefault(); cmd({ m: "NewTab", parentId: null, windowId: state.windowId, url: state.settings.newTabBg === true ? "about:blank" : undefined });
    } break;
    // FR-104: keyboard moves — Alt+I/O reorder within the level, Alt+O lifts out of the parent
    case "i": if (e.altKey && !e.ctrlKey && !e.metaKey && curId != null) { e.preventDefault(); moveRelative(curId, -1); } break;
    case "o": if (e.altKey && !e.ctrlKey && !e.metaKey && curId != null) {
      e.preventDefault();
      if (e.shiftKey) moveOutOfSubtree(curId); else moveRelative(curId, 1);
    } break;
    // FR-108: keyboard pin of the current row. Alt+Shift+P (not Alt+P: a bare Alt
    // is eaten by window managers / opens menus before the page ever sees it).
    // Pins ONE tab natively (Firefox model) — it moves to the strip, children go
    // under their synthetic parent.
    case "p": if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && curId != null) {
      e.preventDefault();
      cmd({ m: "PinTab", tabId: curId, pinned: !tabOf(curId)?.pinned, windowId: state.windowId });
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

// newtab row (FR-201, Firefox model: last row of the tree; FR-403: middle-click =
// URL from the clipboard; FR-202: long-press / right-click = action selector).
// Handlers live on the row itself: the row is recreated on every render.
function initNewTabRow(nb) {
  nb.addEventListener("auxclick", async (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    let text = "";
    try { text = (await navigator.clipboard.readText()).trim(); }
    catch { cmd({ m: "NewTab", parentId: null, windowId: state.windowId }); return; } // clipboard blocked -> just a new tab
    const url = text.match(/^https?:\/\/\S+/)?.[0];
    if (!url) { cmd({ m: "NewTab", parentId: null, windowId: state.windowId }); return; } // FR-802: no banner — fall back to a plain new tab
    cmd({ m: "NewTab", parentId: null, windowId: state.windowId, url }); // a clipboard URL is a destination, not a child
  });
  let pressTimer = null;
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
  nb.addEventListener("click", () => {
    if (window.__ttLongPress) { window.__ttLongPress = false; return; } // long-press already opened the menu
    // FR-100 (user decision 2026-12-16): the New tab row is a WINDOW action, never
    // a child of the selected tab — the tree attaches by real openerTabId (a child
    // is what Ctrl-click / middle-click on a link does in the browser).
    // Foreground: open the browser New Tab page — the cursor lands in the address
    // bar like in Firefox. Background: blank, nothing loads unseen.
    const bg = state.settings.newTabBg === true;
    cmd({ m: "NewTab", parentId: null, windowId: state.windowId, url: bg ? "about:blank" : undefined });
  });
}
function openMenuAt(items, x, y) {
  ctxEl.textContent = "";
  for (const it of items) {
    const el = document.createElement("div");
    el.className = "item" + (it.danger ? " danger" : "");
    el.textContent = it.label;
    if (it.hint) el.title = it.hint; // the item's hint goes to the tooltip, not into the menu row
    el.onclick = () => { if (TT_DEBUG) dbg("menu:", JSON.stringify(it.label)); closeContextMenu(); Promise.resolve(it.run()).catch((e) => console.warn(e)); };
    ctxEl.appendChild(el);
  }
  ctxEl.hidden = false;
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.min(x, innerWidth - r.width - 4) + "px";
  ctxEl.style.top = Math.min(y, innerHeight - r.height - 4) + "px";
}
$("#settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

// window switcher: Ctrl+Tab-like behavior stays with the browser; the panel tracks windows via the SW.
