# Changelog

All notable changes to TreeTab are documented here.
Versions follow SemVer; the build in `dist/` carries the same version as
`dist-src/manifest.json` (guarded by `test/unit/versioning.test.js`).

## [0.3.3] — 2026-12-26

- Packaging: dropped the folder-zip release artifact (`make_package.sh`) — the
  flat Chrome Web Store zip (`make_store_zip.sh`) doubles as the Load-unpacked
  download, so GitHub Releases now carry exactly one zip. Store auto-publish
  stays OFF by decision; releasing means the tag + a manual dashboard upload.
- Drag-and-drop engine (FR-214), two user-reported bugs fixed at the root:
  - the edge auto-scroll now dies WITH the gesture — releasing inside the top or
    bottom edge band no longer leaves a zombie scroll loop that drags a long list
    back to the top forever (the "panel keeps snapping to the top" report), and
    rows can no longer slide out from under a stationary cursor mid-drop;
  - the drop target is resolved at the RELEASE point, not from the last pointer
    move Chromium happened to deliver — a swallowed final move can no longer drop
    a tab onto the wrong row; releasing a tab onto itself cancels silently;
  - a second tab dragged "before the Tabs-from-X block" now lands exactly on the
    shown line (directly above the block, no ordinal tie with the parked row),
    parked rows keep their promised top place even after the block disappears
    with its last child, and a drop aimed at the block line can never be
    swallowed by the one-frame snapshot race that used to delete the row first
    ("sometimes nothing happens" — fixed with a real-Chromium regression suite).

## [0.3.2] — 2026-12-23

- The "Tabs from X" row (children of a pinned tab) is no longer a dead end: it is
  born FIRST in the list by a positional rule (no ordinal tricks — live Chromium
  tab ids reach ~2.1e9 and beat any numeric anchor); its × follows the same rule
  as a normal tab — expanded: closes only the row and its tabs take the BLOCK's
  slot at the top of the list, in order, nothing dies; collapsed: confirms, then
  closes the block; centre drop joins the block, edge drops place a tab at window
  level right before/after it.
- The drop line now starts at the target row's own indent: it shows the LEVEL the
  tab will land on instead of always looking like "will become a child".
- Dev-only interaction tracing in the browser console (`[treetab:dbg]`: row clicks,
  menu picks, every bridge command, service lifecycle events). Compiled OUT of
  release builds (build.sh hard-sets TT_DEBUG=false; make_store_zip.sh refuses a
  dev dist). `bash scripts/build.sh --dev` keeps it for local debugging.
- Closing a parent tab (X button, Ctrl+W, native strip) with EXPANDED children
  re-parents them to the closing tab's own parent at the parent's own spot (the
  children splice in as one ordered block, dense-renumbered; an earlier raw
  "ordinal heritage" could tie with a sibling's ordinal after an FR-100 reindex
  and interleave the block — user report 2026-12-23). Previously they were freed
  to the window root and scattered across the top level. The explicit "Close
  tabs opened from this one" still frees children deliberately.

- Fixed the panel "always scrolling to the bottom" on long lists: the
  auto-scroll-to-active rule (FR-212) fired on every repaint, so any unrelated
  update (a tab move, a favicon, a title) dragged the viewport to the active
  row — which is usually near the bottom. It now follows the active tab only
  when the activation actually changed (Ctrl+Tab / click), never on a repaint.
- Closing a subtree got Firefox-style safety, refined by the user: the × follows
  VISIBILITY. With children expanded (visible) × closes only its own tab — the
  children survive and re-parent to the grandparent, so cleaning a branch tab by
  tab is never a risk. With children COLLAPSED the × closes a package the eye
  cannot audit: it asks "This tab is collapsed with N tabs inside. Close them
  all?" and only then destroys the tree. "Close subtree" from the menu (any
  state) always asks with the exact count. Declining always closes nothing.

## [0.3.1] — 2026-12-17

- Fixed the close button being completely dead on a real click: the row handler
  read `e.target.classList` while a real pointer lands on the `<path>` inside the
  SVG icon, so the close never fired (programmatic `.click()` tests could not see
  it — the test now dispatches a real mouse event and proves the TAB dies via
  `chrome.tabs.query`, not just a row repaint).
- Fixed the closing-scroll regression ("tabs twitch") at its root: Chromium
  clamps `scrollTop` synchronously the moment the render wipes the list, so the
  old "fix it in the next frame" repair was always one frame late (clamp, then
  brake = the visible jerk). The bottom gap is now padded BEFORE the repaint and
  trimmed only after the new rows exist, which makes an illegal scroll position
  impossible by construction — a close now produces zero scroll events, proven
  by a live test at both ends of the list. The auto-scroll-to-active hold also
  re-stamps on every declined pull, so a late survivor-activation diff can no
  longer yank the viewport after the window expired.
- Release automation: GitHub Actions `release.yml` (tag v* -> gates -> GitHub
  Release with both zips -> Chrome Web Store upload+publish once secrets are
  set), `scripts/cws_publish.sh`, `scripts/make_store_zip.sh`; the build now
  strips developer hooks by default (`--dev` keeps them).

## [0.3.0] — 2026-12-16

Two waves from daily driving (docs/UX-REVIEW.md waves 5-6):

- "Close tabs below" is a visual cut line: it closes EVERYTHING you can see
  below the anchor row — its whole subtree, another branch's subtree, foreign
  roots — hierarchy does not matter (user: "below means everything on screen,
  forget the hierarchy"). Chains of tabs no longer break the command (duplicate
  ids in one remove call killed it silently), the anchor itself survives, and
  after manual reorders (drag, Alt+I/O) the cut follows the screen, not the
  hidden tab-strip order. Pinned tabs and the extension's own tab are never
  swept; the close-threshold confirm now applies to this command too.
- Row buttons: the per-row pin icon is gone (a once-a-week control does not
  earn an icon — pin lives in the context menu, the strip, and Alt+Shift+P).
  The close button is now a real X icon, always visible and larger, and rows
  keep a right-hand gutter so the scrollbar never lands on top of it (user:
  "when the scrollbar appears, hitting the close button is impossible").
- The pinned-tab strip menu gained "Close tabs below" (the cut line no longer
  has a hole where pinned tabs live), and Escape closes any context menu.
- The panel owns scroll anchoring on close: closing a row never slides the list
  under the pointer (rows above keep their pixels, the row below lands exactly
  under the cursor); at the bottom of a scrolled list a temporary invisible
  spacer holds the viewport instead of letting it jump, and it releases on the
  first scroll.
- The notice is the error surface only: routine actions (close, copy, dedup)
  are silent, Undo lives in the footer pill, and the notice floats over the
  tree without moving a single row.

## [0.2.0] — 2026-12-16

Usability wave from real daily use.

- New Tab is now the LAST ROW of the tree (Firefox model), not a bottom bar
  button; middle-click on it still opens the clipboard URL, long-press /
  right-click — the action picker. A new tab opens on the browser's New Tab
  page with the cursor in the address bar (background tabs stay blank).
- The New tab row never parents to the selected tab (user decision): it is a
  window action and opens at tree level; the tree attaches tabs by real
  opener info (links, Ctrl-click), and the row menu still has an explicit
  "New child of active". Alt+T matches the browser command and also opens a
  root tab (it used to steal the selection's parent).
- Fixed the "tree freezes" bug on Chromium 145: since Chrome 114 an OPEN port
  does not keep the MV3 background alive — only traffic through it does. The
  idle worker died after ~30 s and the panel's port was never re-registered
  (reopening the side panel helped), so live updates stopped. The panel now
  keeps a Ping flowing while visible and re-announces itself on every
  reconnect; a zombie connection reloads the panel by itself.
- Click a row = switch to the tab NOW (was: a 180 ms "maybe double-click"
  wait that felt like dead clicks). "Double-click closes" remains an opt-in
  setting — and the default is now off, matching the spec.
- No tab can hide in the tree, by construction: a depth limit always expands
  the branch containing the active tab; a filter with zero matches shows the
  whole tree under a "No match — showing all tabs" notice; a tab with no tree
  node (after a crash restore) renders as an orphan row instead of vanishing.
- Pinned-strip icons are clean favicons. The old fake equalizer was painted on
  EVERY icon whatever the tab did — it read as a barcode defect. Honest marks
  now: animated bars only while the tab is audible, 🔇 only when muted.
- Resilience: if the panel's connection to the background dies (a stale second
  copy of the extension, a killed service worker), the panel says so and
  reconnects by itself instead of silently showing dead rows.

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
