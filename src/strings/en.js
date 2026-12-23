// strings/en.js — FR-704: UI strings, English only (S-2). One table, no i18n.
export const STR = {
  newTab: "New Tab",
  newGroup: "New group",
  ungroup: "Ungroup",
  renameGroup: "Rename group",
  closeTree: "Close subtree",
  subtreeHint: "Subtree = this tab and every tab opened from it.",
  closeTreeCount: (n) => `Close subtree (${n} tabs)`,
  closeDescendants: "Close tabs opened from this one",
  heliumLayout: "Panel position (left or right)…",
  heliumLayoutHint: "Move the side panel to the left side: Helium settings → Appearance → “Side panel position”.",
  closeOthers: "Close other tabs (keep this branch)",
  collapseAll: "Collapse all",
  expandAll: "Expand all",
  detach: "Detach to window",
  duplicate: "Duplicate",
  muteTree: "Mute subtree",
  unmuteTree: "Unmute subtree",
  bookmarkTree: "Bookmark subtree",
  reloadTree: "Reload subtree",
  wakeUpTree: "Wake up subtree",
  sleepTree: "Sleep subtree",
  undoClose: "Undo recently closed tabs",
  reopenClosed: "Reopen closed tab",
  dedupeTabs: "Close duplicate tabs…",
  selectNone: "Select none",
  invertSelection: "Invert selection",
  // recovery notifications (FR-800)
  recoveryPartial: (ok, lost) =>
    lost
      ? `TreeTab restored ${ok} tabs from last session. ${lost} were placed at the top level: their parent tab was closed.`
      : `TreeTab restored ${ok} tabs from last session.`,
  // group
  groupDefaultTitle: "Group",
  // empty state / errors
  // settings panel
  // tabs-only mode
  // filters
  noMatches: "No tabs match the filter",
  // deduplication
  // advanced menu
  copyLinks: "Copy links of subtree",
  openFolderAsTree: "Open bookmark folder as tree…",
  bookmarkTreeFolders: "Save subtree as bookmark folders",
  sessionBackups: "Session backups…",
  settingsAndKeys: "Settings & shortcuts",
  tearOffGroup: "Tear off to popup window",
  pinTab: "Pin tab",
  unpinTab: "Unpin tab",
  pinTabHint: "Pins the tab in the browser (Firefox-style): it leaves the tree and joins the pinned strip on top.",
  pinnedChildren: (title) => `Tabs from ${title || "pinned tab"}`,
  pinnedChildrenHint: "Tabs opened from a pinned tab live here (a pinned tab itself lives in the icon strip).",
  closePinnedChildren: "Close this row — tabs from this pinned tab move to the window level (a collapsed row asks first)",
  closePinnedChildrenCount: (n) => `Close ${n} tab${n === 1 ? "" : "s"} opened from this pinned tab? The pinned tab itself stays.`,
  pinnedStripLabel: "Pinned tabs",
  pinnedStripHint: "Click to switch · middle-click to close · right-click for more · drag onto a row to re-parent",
  reloadTab: "Reload tab",
  closeTab: "Close tab",
  nativeGroupIn: "Move to native group…",
  nativeGroupOut: "Remove from native group",
  moreCount: (n) => `+${n} more`,
  closeTabsBelow: "Close tabs below",
};
