# 01. Tree Style Tab 4.5.1 feature inventory (the reference)

The source of truth is the unpacked XPI from the Firefox profile:
`~/.mozilla/firefox/x4mum5x9.default-esr/extensions/treestyletab@piro.sakura.ne.jp.xpi`
(unpacked into `/home/re9/.hermes/cache/scratch/tst/src`, 124 js files, 1.6 MB).
The `_locales/en/messages.json` localization = 854 entries; the manifest is MV2, `strict_min_version: 139`.

Settings page sections (from `options/options.html`): Appearance, Context Menu,
New Tab with Owner, New Tab, Tree Behavior, Drag and Drop, Advanced, Addons, Debug.

## A. Trees (the core)

| ID | Feature | Notes / where in the code |
|---|---|---|
| A1 | Auto-attaching new tabs as children of the owner | `background/handle-new-tabs.js`, opener detection |
| A2 | Collapse/expand: tree, recursively, all; auto-collapse of the others on focus; auto-collapse when a new tree appears | `sidebar/collapse-expand.js`, `config_auto` |
| A3 | Drag&drop inside the panel (into-child, next-sibling, reorder, "solo tab" vs "whole tree" when dragging a parent) | `sidebar/drag-and-drop.js`, `config_tab` |
| A4 | Dropping a parent **outside** the panel → detach into a new window — mutually exclusive with creating a link/bookmark (a Firefox limitation, bug 1453153) | `config_tab`, issue #2033 |
| A5 | Closing a parent: policies — close the whole tree / liberate the children / promote the first child / promote all / replace the parent with a "group tab" | `background/handle-removed-tabs.js`, `successor-tab.js`, `config_close/parent` |
| A6 | Moving a parent outside the panel (native tabbar, hotkeys, other extensions) — the same policies; "fix up tree" on external visibility changes | `handle-moved-tabs.js`, `config_move/fixup` |
| A7 | Group tabs: a virtual "parent = group" tandem with an auto-title "… and more", auto-collapse, auto-grouping by context (bookmarks, Firefox View, pinned, "many tabs at once"), default group state, "close when children ≤ N" | `background/tabs-group.js`, `resources/group-tab.html`, `config_group` |
| A8 | Maximum tree level (number of indent levels, "∞"), child insertion: end/start of tree/as fresh, position for Firefox View/pinned | `config_max/insert` |
| A9 | Pinned tabs as a separate zone at the top; "pinned as icon only" (faviconize); zone resize; drop-onto-pinned | `sidebar/pinned-tabs.js`, `config_faviconize` |
| A10 | Multiselect: Ctrl/Shift-click, select all (within a level), invert, "selection + an operation over the tree" (close/mute/bookmark/reload/send… for the selected set) | `handle-tab-multiselect.js`, all `context_*` |
| A11 | Indentation/shift of a childless tab; reverse tabs; move tab/tree up/down/start/end | `sidebar/indent.js`, `commands.js` |
| A12 | Recovery: restoring the tree structure after a browser restart from cache; optional cache persistence | `background/migration.js`, `config_try`, `tabs-store.js` (sessionId) |
| A13 | "Branch too long" notification: out-of-view tab notifier, "tabbar" scroll, `lastAccessed` highlighting | `sidebar/scroll.js`, `out-of-view-tab-notifier` |
| A14 | Deduplication: duplicate detection (url, delay), "Close Duplicate Tabs", abort duplication on timeout | `duplicated-tab-detection.js`, `config_delay` |
| A15 | Warnings: closing N tabs, closing with descendants, grouping confirmation, the list of affected tabs, auto-cancel via timeout | `warn_*`, `config_warn` |
| A16 | "Sticky" (pin-to-edges, sticking to the tabbar edges) — a Firefox-only UI term, do not confuse with pinned | `config_tree`, `context_toggle` |
| A17 | Successor focus: on closing the active tab — focus the parent/neighbour, "never control" and "next always" options | `successor-tab.js`, `config_successor` |

## B. Context menus and commands

| ID | Feature |
|---|---|
| B1 | A full context menu on a tree item: Close (tab/tabs/tree/descendants/others/except tree/below/above/duplicates/multiple), New Tab (child/sibling/independent/next-sibling/top/end), Duplicate, Reload tree/descendants, Mute tree/descendants, Unload (discard) tree/descendants, Play (unmute), Pin, Move (start/end/tree), Select All, Bookmark tree/tabs, Copy Links, New Group / Add to Group, Add to New Container Tab, Send to Device(s), Share → QR, Manage Devices, Create QR, Reopen Closed (undo), Unpin, Dropped-tab "Load into tab / new child", "How to open this?" + "do same hereafter" |
| B2 | Group (tab-group) context menu: rename, color, ungroup, new tab in group, move group to window, save-and-close group, delete |
| B3 | Mirroring the commands into the **native** browser tab context menu ("Show commands for tree of tabs in tab context menu globally") + "Additional Tab/Bookmarks Context Menu Items: top level / submenu, middle-click action" |
| B4 | New Tab button: click → "as…" setting, long-press / hover → an action selector (child/sibling/independent) and a container selector |
| B5 | ~50 commands with configurable shortcuts: `F1` toggle sidebar, `F2` subpanel, reload/unload/close/mute tree+descendants, closeOthers, toggleSticky, collapse/expand (tree/recursively/all), bookmarkTree, new{Independent,Child,ChildTop,ChildEnd,Sibling,NextSibling,Container}Tab, tab/tree Move{Up,Down,Start,End}, focus{Previous,Next,Parent,ParentOrCollapse,FirstChild,FirstChildOrExpand,LastChild,PreviousSibling,NextSibling}(±Silently), simulate Up/Down/Left/Right on tree, tabbar{Up,Down,PageUp,PageDown,Home,End}, increase/decrease/switch subpanel |
| B6 | A "Highlighting tabs… %" screen during bulk operations; a "blocking screen" for the duration of transactions |

## C. The viewer / UI

| ID | Feature |
|---|---|
| C1 | Themes: Proton / Photon / Nova / Sidebar / Plain / High Contrast / No Decoration; "Apply colors of the browser theme" (via the `theme` API, `--theme-colors-*` CSS variables with transparency suffixes) |
| C2 | User Style Sheet: arbitrary CSS rules + "save/load from file", a size warning |
| C3 | Tab search/filter ("search tool") + a `search` API for "search this tab" |
| C4 | Tab preview on hover: a tab screenshot (`tabs.captureTab`) instead of a legacy tooltip; preview offset; showing hidden children in the tooltip; "show dialogs in the sidebar" |
| C5 | Indicators: sound/mute, sharing (camera/mic/screen), loading (throbber), unread/hidden, "pinned", container icon; favicon pool (dedup, memory saving) |
| C6 | Animations, "enable animation regardless of platform reduce-animations", long-label modes (crop ".." / fade out) |
| C7 | Accessibility: static ARIA labels (an option for speech recognition), keyboard navigation (simulate Up/Down/Left/Right) |
| C8 | Sub-panel: a bottom sub-section in the sidebar, switched/resized by commands, extensible by other extensions (bookmarks-subpanel add-ons) |
| C9 | Logs screen (`resources/logs.html`), debug mode, detailed logging, "Show Logs" |
| C10 | "Auto-detect sidebar position (Regular/Inverted)" + appearance change, "suppress visual gap" for temporary toolbars/fullscreen |

## D. Tabs: creation and related behaviours

| ID | Feature |
|---|---|
| D1 | "Open as…" policies for 7 triggers: tab from a tab, Ctrl/⌘-click, middle-click, duplication, the "New Tab" command, new tab from a bookmark/folder, "and more" — variants: last child / first child / next sibling / sibling / independent / "no control" / "child next to recently opened" |
| D2 | "Inherit container" for new tabs per trigger (independent / child-of-parent), container choice for each new tab |
| D3 | Pending/keep-unloaded: keep tabs unloaded until activation; "keep tabs pending when focus bounces" |
| D4 | "Open new tab with clipboard URL" on middle-click (requires `clipboardRead`), middle-click on New Tab = search |
| D5 | Detecting tabs from bookmarks (by title), auto-grouping, "treat all new tabs as from one bookmark folder if over N% have bookmark", folders from a multiple drop |
| D6 | Auto-group "Tabs from …" (Firefox View, pinned tab) + insertion at a configurable position |
| D7 | "Tabs opened from other applications / same website from location bar" policies |
| D8 | Restoring closed tabs: "Reopen Closed Tab(s)" + "restore the set of tabs most recently closed when one of them is restored" (undo of a whole batch) |

## E. Bookmarks / sessions / sharing

| ID | Feature |
|---|---|
| E1 | "Bookmark this Tree/Tabs…" with a folder picker, a name from a template with placeholders (`%TITLE% %URL% %YEAR% %MONTH% %DATE% %HOURS% %MINUTES% %SECONDS% %MILLISECONDS% %GROUP% %ANY(a,b)`), container preservation ("Container Bookmarks") |
| E2 | "Open All as a Tree" from bookmarks (incl. "including subfolders") — a bookmark folder → a tree |
| E3 | Share: Copy Links (tree/descendants/selected), **Create QR Code** (save/copy), "Send to Device(s) / Send this Tree to Device" via **Firefox Sync**, device list, auto-expiry of unused ones, device name, "matching rule for unsendable URL" (`services.sync.engine.tabs.filteredUrls`), "Failed to send…", "Tabs from <device>" notifications |
| E4 | The `ext+treestyletab:` protocol handler (external command invocation, integration with helper extensions) |

> **Scope note (2026-12-13):** the blocks **F** (containers), **C2** (user style sheet),
> **I4/I7** (performance/rendering modes), **E3-send** (cross-device sharing)
> and **I5** (11 locales) are **out of scope for v1** per the user's decision (02 §0'). They are
> described below as part of the TST reference so that the inventory is complete; implementation
> is not planned.

## F. Containers (Firefox Containers)

| ID | Feature |
|---|---|
| F1 | Container icon/colour on the tab, styled via `contextual-identities` |
| F2 | Container selector (on New Tab, in the context menu "Open in New Container Tab", "New Container Tab") |
| F3 | A built-in container manager: create/rename/icon/colour, deletion with a warning about N closed tabs (`resources/manage-containers.html`) |
| F4 | Container inheritance along the tree (D2), "reopen tab with inherited container even for URLs the extension can't open" |
| F5 | Cooperation with the Container Bookmarks extension (redirect key) |

## G. Groups

| ID | Feature |
|---|---|
| G1 | Native Firefox groups: "Activate native tab groups management", creating a group when dropping into a tab's head area, "when tree under collapsed native group is expanded — expand group", drag-tab-to-group |
| G2 | Our own "group tab" implementation (A7) — not a native group, but a parent tab |
| G3 | "Create New Tab Group instead of attaching by Shift-drag" |
| G4 | Tab group context menu (B2), "Show context menu for tab groups: in content area / in sidebar" |

## H. Extensibility / integration

| ID | Feature |
|---|---|
| H1 | **An API for other extensions**: `tab-mousedown` messages, `tab`/`group` types, the `treestyletab.api` frontend in the sidebar, "Enable API for other addons", a foreign extension asking for extra permissions ("The extension X is requesting…"), "Allowed Special Operations", "Notify Messages from Private Windows", the list of helper extensions (Multiple Tab Handler, TST Indent Line, TST Auto Group Tabs, TST Bookmarks Subpanel, etc.) |
| H2 | Sub-panel API (C8) — third-party extensions render into the bottom part of the TST panel |
| H3 | Wiki snippets of custom styles, a userChrome.css guide (outside the extension's code) |
| H4 | Telemetry: `common/MetricsData.js` |
| H5 | Permissions on demand: `<all_urls>`, `bookmarks`, `browserSettings`, `clipboardRead`; a "Run script on web contents" screen and a list of what does not work without them |

## I. Misc / platform

| ID | Feature |
|---|---|
| I1 | "Activate Linux/macOS/Windows specific behaviors" |
| I2 | "Accelerator key" config (Ctrl/⌘/Alt) matching `ui.key.accelKey` |
| I3 | Compensating Firefox bugs (simulate SVG icons, Bug 1388193/1421329, fadeOut unloaded/pending tabs, `browser.tabs.selectOwnerOnClose`, `loadInBackground`, `closeTabByDblclick` (double-click = close), `searchclipboardfor.middleclick`, `privacy.resistFingerprinting` workarounds) |
| I4 | Performance options: pre-render "number of pages" (-1 = all), favicon sharing, "optimize tree restoration with cache", "accelerate operations around newly opened tabs", "abort tab duplication after N ms" |
| I5 | 11 locales (de/en/fr/ja/ko/nl/ru/sk/uk/zh_CN/zh_TW) |
| I6 | Double click on a tab: close / collapse-expand / sticky / nothing |
| I7 | "Shift tabs aside … px when sidebar header height undetectable", "shift tabs near scrollbar", "show hidden tabs hidden by other extensions", "render tree in group tabs" |
| I8 | Window management: "Move to New Window" (tab/tree/group), "Open options page in more wide space" |
| I9 | Startup page (`resources/startup.html`), notice screens about changes and about missing permissions |
| I10 | "Toggle tree collapsed (recursively)" lock behaviour (an ex-feature of 3.3.x, moved into a helper add-on) |

## Key observations that affect the port

1. TST is a **tabbar replacement**, not a panel with tabs: it lives in the sidebar
   (`sidebar_action`), considers itself "permanently-shown UI", and admits itself that
   the top tabbar and the sidebar title are things it **cannot** control (I3, userChrome.css).
2. A huge share of the functionality is **policies** (dozens of enum options), not "features".
   The port requires not just reproducing the behaviours but preserving the semantics of the options.
3. A significant part of the code is work around **Firefox limitations** (bugs, `about:config` pairs,
   `sessionId`-sessionStorage). When moved to Chrome these workarounds do not carry over,
   they are replaced by native APIs (or disappear).
4. `sessions.setTabValue/getTabValue` + `sessionId` are the load-bearing structure of A12 (tree
   recovery). Chrome has **no** equivalent → an architectural decision is mandatory (see 04/05).
5. `contextualIdentities` (F) — does not exist in Chrome/Chromium at all; it is the largest
   "non-portable" block.
