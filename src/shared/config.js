// shared/config.js — default settings + serialization (FR-702 storage.sync).
// English only (S-2): strings live in strings/en.ts, no chrome.i18n.

export const SETTINGS_VERSION = 1;

// rev 2026-12: removed dead keys (read by zero code): warnOnCloseTree,
// tabTooltipEnabled, closeTabsToRightButton, branchCollapseSubtree, showGroupIcons,
// tabColorFilter, skipCollapsedInSwitcher, virtualScroll, dedupeMiddleClick.
export const DEFAULTS = {
  version: SETTINGS_VERSION,
  // general
  pinnedStyle: "full",           // FR-108: full | icons ("icon only")
  showNewTabButton: true,        // FR-106
  autoAttachExpand: true,        // FR-117
  closeTabOnDoubleClick: true,   // FR-109
  // close policy (FR-116)
  treatOpenedTabsAsChildren: true, // FR-119 (best-effort, G-01)
  successorMode: "parent",         // FR-114: parent|next|prev|none
  newTabBg: false,                 // open new tabs in the background
  groupifyThreshold: 2,            // FR-116 groupify: minimum number of children
  closeConfirmThreshold: 15,       // FR-118: confirm when closing N+ tabs (0 = off)
  // branching (FR-200)
  // appearance (FR-201/203)
  qrEnabled: true,                 // FR-505: QR companion to "Copy links"
  theme: "auto",                 // auto|light|dark (FR-205 in V1: manual choice, G-13)
  rowDensity: "full",            // full|compact (FR-201; rev UX: was colorScheme — the name lied)
  showFavicons: true,
  // auto-collapse (FR-206/207)
  autoCollapse: { enabled: false, timeoutMin: 30, excludePinned: true, excludeAudible: true, excludeUnread: false },
  // filters (FR-208/209)
  // performance (FR-403)
  // auto-pin (FR-402, M5)
  autoPin: { enabled: false, timeoutMin: 0, exclude: [] },
  // recovery (FR-800)
  recoveryNotify: true,
  // new-tab policy (FR-100/400)
  newTabPosition: "lastChild",   // lastChild|firstChild|nextSibling|independent
  keepPending: false,            // FR-401: create unloadable tabs and sleep them on activation
  autoScrollToActive: true,      // UX-rev 2026-12: was eternally undefined !== false (always in)
  dropToPin: true,               //   these are real settings with UI now
  shiftDeleteClosesTree: true,   //
  expandActiveBranch: true,      // FR-103: auto-expand the branch of the active tab
  collapseOthersOnActivate: false, // FR-103: + auto-collapse the rest
  maxDepth: 0,                   // FR-111: 0 = no limit; N = show "+K" below depth N
  linkNativeGroups: true,        // FR-601: show native groups in the panel
  anim: true,                    // FR-208: animations (prefers-reduced-motion overrides)
  // sessions (FR-503)
  sessionBackup: true,           // snapshot rotation (7 copies)
  // deduplication (FR-500)
  // FR-207: ids of tabs excluded from auto-sleep
  neverSleep: [],
};

/** Deep-merges a partial over the defaults (settings objects are one level deep). */
export function mergeSettings(stored) {
  const out = structuredClone(DEFAULTS);
  if (!stored || typeof stored !== "object") return out;
  // UX-rev 2026-12: migration — colorScheme was a misleading name for row density
  if ("colorScheme" in stored && !("rowDensity" in stored)) stored = { ...stored, rowDensity: stored.colorScheme };
  for (const [k, v] of Object.entries(stored)) {
    if (!(k in DEFAULTS)) continue;
    if (v && typeof v === "object" && !Array.isArray(v) && typeof DEFAULTS[k] === "object" && DEFAULTS[k] !== null && !Array.isArray(DEFAULTS[k]))
      out[k] = { ...DEFAULTS[k], ...v };
    else out[k] = v;
  }
  return out;
}
