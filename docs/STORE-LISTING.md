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

Store dashboard strips HTML, so the listing is plain text with section headers
instead of tags. 2721 chars, verified. Copy verbatim:

    TreeTab puts your open tabs into Chrome's native side panel as a tree. Every tab you open from another tab — a link click, middle-click, "open in new tab" — becomes its child, with guide lines showing exactly what came from what.

    WHY A TREE?
    A tree of tabs behaves like visual browsing history. Open ten search results and each one lands under the search page; dig through articles, comments and profiles many levels deep and the trail never gets lost. Want to get back to where a thread started? Click the root. And when a topic is finished, close its branch — everything under it goes at once, nothing else is touched.

    WHAT YOU GET
    - A vertical tree in the side panel: twisties, guide lines, active-tab highlight, unread (loaded-in-background) markers.
    - Branch actions in the row menu: close subtree, close tabs below (a visual cut line — everything you see under the row closes, whatever the nesting), close other tabs, reload / mute / duplicate / unload a subtree, bookmark a subtree as a folder.
    - Real drag and drop: reorder, reparent (drop on a row = child, drop on an edge = sibling), tear a branch out to its own window (keyboard too: Alt+I / Alt+O move a tab in the tree).
    - Undo close (Alt+Shift+Z) restores a closed subtree in its original place and order.
    - Pinned tabs live in a compact icon strip; their children group under a "Tabs from ..." row so nothing dangles.
    - Collapse / expand with one click on a guide line or Alt+Shift+T; "collapse others" focuses the branch you work in.
    - Filter box (Ctrl+F): type to dim everything that does not match; "url:", "title:" and other prefixes filter per field.
    - Native Chrome tab groups are respected (name, color, collapse), and any branch can be turned into a group.
    - Scroll-stable by design: closing rows never slides the list under your cursor, at any scroll position.
    - Stable ordering: closing a parent never shuffles the rest; per-window layout is remembered.

    KEYBOARD
    Alt+Shift+S open/close the panel - Alt+T new child tab - Alt+Shift+T collapse/expand - Alt+Shift+Z undo close - Ctrl+F filter. All shortcuts reassignable on the Chrome shortcut page.

    PRIVACY
    TreeTab has no server, no analytics, no network code at all. The tree lives in memory and your local extension storage and disappears with the browser. Nothing you do ever leaves your machine.

    NOTES
    - Requires Chrome 116+ (native side panel). Works in Chromium browsers that have one (tested in Chrome and Helium).
    - Inspired by the beloved Tree Style Tab for Firefox; this is an independent project for Chrome's side panel, not a port.

    Questions, bugs, ideas: the issue tracker linked from the extension's homepage. If TreeTab tamed your tab chaos, a short review helps others find it.

Deliberate choices: the "visual browsing history" scenario and the explicit
"inspired by Tree Style Tab, not a port" line (SEO on "tree style tabs chrome",
and it defuses copy-complaints); "no network code at all" is a verified fact —
`grep -rnE "fetch\(|XMLHttpRequest|WebSocket|sendBeacon" src/` shows only the
local `fetch(chrome.runtime.getURL("CHANGELOG.md"))`. No URL in the description
(the repo goes in the Website field; dashboards hate external links).

## Permission justifications (dashboard form, 135-char fields)

Each field answers: which feature needs it, which data it touches, that the
data stays on-device. Paste as-is (all <= 135 chars, verified).

- tabs (133): Draws the tab tree: titles, favicons and opener links of the
  user's own tabs become rows. No page content, nothing leaves the device.
- tabGroups (113): Mirrors Chrome's native tab groups (name, color, collapsed)
  as tree labels. Used only to label rows; stays local.
- sidePanel (117): The side panel is the extension's entire UI; this permission
  shows and hides it from the toolbar button and shortcut.
- storage (109): Saves user settings and the per-window tree layout locally so
  the panel restores the same view after restart.
- bookmarks (100): One feature: 'Bookmark subtree as folder' writes a bookmark
  folder for the selected branch, locally.
- contextMenus (93): Adds one right-click entry that opens the side panel, for
  users who reach features via menus.
- alarms (127): One local 5-minute timer runs optional auto-collapse/auto-pin
  of stale tabs (user-switchable). It never makes network requests.
- clipboardRead (101): One feature: middle-clicking the 'New tab' row opens the
  URL on the clipboard. Nothing else reads it.
- Data policy / overall justification (133): All data is processed on-device
  for the features above. We collect, sell, or share nothing; the extension has
  no network code at all.
- (no host permissions at all — the extension cannot read or change pages)

## Privacy tab

- Single purpose (124): Organize open tabs as a tree in Chrome's side panel:
  see which tab was opened from which, and manage whole branches at once.
- Data types collected (now or in the future): NONE — check nothing. All tab
  metadata is processed on-device; the extension contains no network code
  (verified: only fetch() is the local CHANGELOG.md via runtime.getURL).
- Confirmations ("I confirm..."): check ALL boxes (no selling/sharing, purpose
  limitation, no credit scoring, no ad networks) — all true.
- Publisher contact email must be verified once: Dev Console -> gear icon ->
  Settings -> Developer profile -> Verify (email from the Chrome Web Store).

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
