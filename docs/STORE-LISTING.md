# Chrome Web Store listing (copy-paste kit)

One-time manual step (the API cannot create items):
https://chrome.google.com/webstore/devconsole -> Add new item -> upload
`treetab-store-<version>.zip` -> fill the tabs below -> Submit for review.
Every LATER release goes out automatically via the `release.yml` workflow
(add the secrets there once; set repo variable `PUBLISH_CWS=true`).

## Name (max 75)

TreeTab — Tree Style Tabs in the side panel

## Short description (max 132)

A vertical tree of your tabs in the native side panel: see which tab was opened from which, close whole branches, never lose context.

## Description (max 16000)

TreeTab puts a tree of your open tabs into Chrome's native side panel.
Every tab opened from another (a link click, "open in new tab") becomes its
child, so you finally see which tab came from where — and can act on a whole
branch at once.

What you get:

- A vertical tree in the side panel with guide lines and twisties; the active
  tab is highlighted, unread tabs (finished loading in background) stand out.
- Hierarchy actions per branch: close subtree, close other tabs (keep this
  branch), reload / mute / duplicate / unload a subtree, bookmark a subtree
  as a folder.
- "Close tabs below" — a cut line: closes everything you see below the row,
  no matter the nesting. Exactly what you see is what closes.
- Drag and drop: reorder tabs, reparent them (drag onto a row = child, drag
  to the edge = sibling), move out of a parent. Keyboard moves too (Alt+I/O).
- Pinned tabs live in a compact icon strip (Firefox-style); their children
  group under a "Tabs from ..." row so nothing dangles.
- Collapse/expand (click the guide line, Alt+Shift+T), collapse others,
  filter ("type = filter" like TST, Ctrl+F to focus).
- Undo close (footer pill, Alt+Shift+Z) restores a closed subtree in place
  and in order.
- Scroll-stable closes: the list never jumps under your cursor.
- Native tab groups are respected (name, color, collapse) and TreeTab can
  group/ungroup branches into them.
- Stable ordering: closing a parent does NOT shuffle your tabs, no reordering
  of the native strip, per-window layout memory.

Privacy: TreeTab has no server and no analytics. The tree lives in memory and
your local storage, and disappears with the browser. Nothing leaves your
machine.

Works in Chromium-based browsers with a side panel (Chrome, Helium; 116+).

## Permission justifications (the dashboard asks per permission)

- tabs — the whole product: titles, favicons, tree parent/child via opener,
  activation state, muting, discarding. Read-only metadata of your own tabs.
- tabGroups — mirror and manage native Chrome tab groups.
- sidePanel — the panel itself (the UI surface).
- storage — user settings and the tree layout (per window).
- bookmarks — "Bookmark subtree as folder".
- contextMenus — the "TreeTab" entry to open the panel from a right click.
- clipboardRead — one feature: middle-clicking the "New tab" row opens the
  URL from your clipboard. Nothing is read at any other time.
- (no host permissions at all — the extension cannot read or change pages)

## Privacy tab

- Single purpose: organize open tabs as a tree in the side panel.
- Does not collect, sell, or share any user data (no network code at all).

## Screenshots (you take these; 1280x800 or 640x400 PNG/JPG)

Suggested shots:
1. Panel open over a browsed window, a two-level branch expanded, active row
   highlighted.
2. Context menu open on a row (Close subtree / Close tabs below visible).
3. Pinned icon strip + the "Tabs from ..." synthetic row.
4. Filter box typing a query with non-matching rows dimmed.

## After the first manual publish

Set repo secrets: CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN,
CWS_PUBLISHER_ID, CWS_EXT_ID; repo variable PUBLISH_CWS=true. Then
`git tag v0.3.1 && git push --tags` is the whole release.
