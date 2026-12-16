# Changelog

All notable changes to TreeTab are documented here.
Versions follow SemVer; the build in `dist/` carries the same version as
`dist-src/manifest.json` (guarded by `test/unit/versioning.test.js`).

## [0.1.0] — 2026-12-16

First public build — daily-driver quality on Helium 152 (Chromium 152),
verified against the Docker matrix (helium-152 + chromium-159 compat branch).

### Tree
- Vertical tree of tabs: every tab hangs under the tab that opened it; the
  opener link survives browser restarts and session restores (FR-100..FR-103).
- The native tab strip mirrors the tree order (DFS), so Ctrl+Tab and OS-level
  switching follow the tree (FR-101).
- Collapse/expand a subtree (`Alt+Shift+T`), collapse all; the active tab's
  branch is revealed automatically (FR-106, FR-115).
- Drag & drop re-parenting and re-ordering with subtree drag, multiple
  selection (Ctrl/Shift click) and group drag (FR-104, FR-107); dropping into
  the empty zone under the tree moves a root tab to the end (FR-102).
- Keyboard-only reordering: `Alt+I`/`Alt+O` move within the level,
  `Alt+Shift+O` lifts a tab out of its parent (FR-102).
- A browser-level new tab (Ctrl+T, toolbar “+”) is always a tree root (FR-103).

### Pinning (Firefox model)
- One click pins a single tab natively: it leaves the tree and joins the icon
  strip above it — click switches, middle-click closes, right-click offers
  Unpin / Reload / Close; `Alt+Shift+P` in the panel (FR-108).
- Tabs opened from a pinned tab regroup under a synthetic “Tabs from X” row;
  the pinned tab itself stays an orphan and its real tree position is
  preserved for unpinning (FR-108).

### Close semantics
- “Close tabs opened from this one”, close with subtree, close other
  descendants; `Alt+Shift+Z` / Session > Reopen restores a closed tab under
  its original parent, up to 25 steps (FR-110, FR-115).
- Native groups: join by dropping onto a member (FR-110), cycle/expand from
  the command, per-group collapse.

### Panel & UX
- Side panel (`Alt+Shift+S`) with light/dark/auto themes, follows the browser
  theme; tabs search, favicons, audio indicator, selection, middle-click close.
- Context menu on rows, tree blanks and strip icons; notice bar with actions;
  welcome screen on first run (FR-701).
- Group tabs: open a whole collapsed subtree as one tab and restore it (FR-114).

### Settings
- Options page with live theme, per-section guards, “Restore defaults…”,
  keyboard-shortcut editor shortcut, session export/import (merge or replace)
  and background-log viewer (FR-700, FR-702, FR-703).

### Robustness
- Crash-proof background: cold-start recovery of the opener map, orphan
  pruning, periodic maintenance, disk-backed event log (FR-209, FR-601).
- All destructive actions are undoable via the notice bar.

### Known limitations
- Shortcuts: the browser owns key assignments; Helium refuses more than four
  `suggested_key` entries, so `pin-tab` ships unbound (assign it on the
  shortcuts page if wanted).
- The panel follows the active window; per-window tree state is shared (by design).
- Windows/macOS not tested (Linux is the reference platform).
