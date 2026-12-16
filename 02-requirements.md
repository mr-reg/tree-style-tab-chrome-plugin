# 02. Requirements (TreeTab for Chrome/Helium)

Wording: **FR** — functional, **NFR** — non-functional.
Priorities (MoSCoW): `M` must, `S` should, `C` could, `W` won't (deliberately not done).
Every item references a TST feature ID from `01-tst-features.md`.

## 0. A system filter requirement (key, from the user)## 0'. v1 scope (the user's decision, 2026-12-13) — acts as a filter over the whole document

**Excluded from v1 in full** (not "later", but "we don't do it", see 07 Q-12):

| Removed | What it takes out of the requirements |
|---|---|
| S-1 Containers | F1–F5 (01), FR-404, W-01: no contextual identities, no Brave/Helium containers, no "inherit container", no container manager |
| S-2 Localization other than en | FR-704 → `en` only; no `_locales/ru`; UI strings hardcoded in `en` + one `strings.ts` module (so that localization stays possible but not required) |
| S-3 Custom styles | FR-205 (User Style Sheet) → W; only the theme choice (FR-204) and CSS tokens inside the extension remain |
| S-4 Special performance/rendering modes | I4 (pre-render "number of pages", favicon sharing, cache optimizations, accelerate options), I7 ("shift tabs aside", "show hidden tabs hidden by other extensions"), I6 exotic cases, W-05 sticky: **we** set performance via fixed sensible values (constants in `config/perf.ts`), we do not hand them to the user |
| S-5 Cross-device tab sharing | E3-send, FR-504, W-02: no `sessions.getDevices`, QR "send to device" remains only as "Copy Links / link QR code" (FR-505), no exchange between devices |

Sections left unchanged are considered in force. All items marked `S-x`
have a "— (S-x)" stage in the plan's traceability.

**A new user requirement instead of the W-03 S-item (see §8 below): try to give
the ability to hide the horizontal tabbar** → FR-213 (see §2) and 04 §G-19 with the verdict
"no API for extensions; there are 2 workarounds, neither of them an extension".

**FR-000 (M).** The extension must live **in the browser's regular side panel**
(`chrome.sidePanel`): one instance per window, surviving navigations and tab
switches, shown/hidden by the user through the browser's regular means.
Forbidden as the main window: a separate popup window, `windows.create(type:"panel")`,
an injected iframe/overlay in the page content, "embedded html" in web content.

FR-000 acceptance:
- The panel opens by clicking the icon (`setPanelBehavior{openPanelOnActionClick}`) and by the
  shortcut; width and side (left/right) are set by the user in the browser UI, not in the extension.
- The panel is not recreated when the tab changes (a global panel, not tab-specific) — see FR-101.
- The tree stays fully functional with the sidebar closed (the engine lives in the service worker),
  since the sidebar document lives only while the panel is open (see 03 §sidePanel, 05 §runtime).

## 1. Tree

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-100 | New tabs opened from the active one become children of the owner (owner-based), with an insertion-position setting: last child / first child / next-to-recent / end | M | A1, A8, D1 |
| FR-101 | The hierarchy is stored in our own tree (parent per tab), **not** only in `openerTabId` (see 04 §G-01: `openerTabId` is lost when the parent closes) | M | A1, A12 |
| FR-102 | Collapse/expand: tree, recursively, all; hotkeys and clicks on the arrow | M | A2 |
| FR-103 | On tab activation: auto-expand its branch + auto-collapse the rest (switchable off) | S | A2, config_auto |
| FR-104 | Drag&drop inside the panel: moving solo / the whole tree, into-child / next-sibling / to the target's level, drop below the list = to the root end, reorder; drop zone indicators. Engine: pointer events (works in the side panel), keyboard moves Alt+I/O, Alt+Shift+O = out of the parent | M | A3 |
| FR-105 | Closing a parent: 5 policies (close tree / liberate / promote first / promote all / replace-with-group-tab), separately for "closed from the panel" and "closed from outside (native tabbar, Ctrl-W, other extensions)" | M | A5, A6 |
| FR-106 | Moving a parent from outside → preserving/repairing the tree ("fix up tree" per a switchable policy) | S | A6, config_fixup |
| FR-107 | Multiselect: Ctrl/Shift-click, select-all within a level, invert; bulk operations (close/mute/reload/unload/move/bookmark) over the selected set | M | A10 |
| FR-108 | Firefox-model pinning: a pinned tab leaves the tree and becomes an icon in the top strip (click=switch, middle-click=close, right-click=unpin); its children regroup under a synthetic "Tabs from X" row; pin from the row button and Alt+Shift+P. (The old subtree-pin zone was rejected by the user as unrecognisable.) | M | A9, I7 |
| FR-109 | Group tab: a parent tab acting as a group with a title, auto-title, collapse, closing when children run out, "close when ≤N children" | S | A7 |
| FR-110 | Integration with native Chromium groups: colour/title/collapsed, "drop onto head area → create group", collapsed-state synchronization | S | G1, G3 |
| FR-111 | Maximum depth (number of indent levels / ∞) with a visual "+N more" | C | A8 |
| FR-112 | Restoring the tree structure after a browser restart (without Firefox's `sessions.setTabValue`) | M | A12 |
| FR-113 | Successor focus on close: parent/next/prev/none | M | A17 |
| FR-114 | A warning when closing N+ tabs (a list, timeout-cancel), confirmation for a mass drop/grouping | S | A15 |
| FR-115 | Auto-grouping "and more" (many tabs at once / from one pinned / from a bookmark folder), "do not group if < N ms" | C | A7, D5, D6 |
| FR-116 | Deduplication: "Close Duplicate Tabs", duplicate detection with a configurable delay | C | A14 |
| FR-117 | Attaching to the tabbar edges (sticky) | W | A16 (Chrome has no "tabbar" to stick to; see 04 §G-14; additionally excluded by S-4) |

## 2. Panel UI

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-200 | Tab row: favicon, title, indicators (loading, muted, discarded/gray, pinned, group-color, child-count/collapse-arrow), configurable click/middle click/double click | M | C5, I6 |
| FR-201 | A context menu in the panel: at minimum B1 (close tree/descendants/others, new child/sibling/independent, duplicate, reload tree/descendants, mute tree/descendants, unload tree/descendants, move start/end, select all, bookmark tree, copy links, reopen closed, send to window) | M | B1 |
| FR-202 | New Tab button: click = "as…" from settings; long-press/hover = an action selector | S | B4, D1 |
| FR-203 | Fast search/filter across tabs (title+url, fuzzy, highlighting, Enter=activate, Esc=clear) | M | C3 |
| FR-204 | Themes: 2+ (Proton-like and High Contrast), following the browser theme via `chrome.theme` (CSS variables) | S | C1 |
| FR-205 | ~~User Style Sheet~~ — **excluded (S-3)**. Instead: 2 internal themes + automatic browser-theme colours (FR-204) | W | C2 |
| FR-206 | Tab preview on hover (a tab screenshot via `tabs.captureTab`) | C | C4 |
| FR-207 | Long titles: crop ".." / fade | C | C6 |
| FR-208 | Animations switchable off; respect prefers-reduced-motion. **One checkbox**, not a set of rendering modes (S-4) | C | C6 |
| FR-209 | Accessibility: ARIA treegrid/roles, Up/Down/Left/Right arrow navigation | M | C7 |
| FR-210 | A bottom sub-section (sub-panel) for third-party extensions | W (v1) | C8, H2 |
| FR-211 | A logs screen / debug mode | C | C9 |
| FR-212 | Scrolling: autoscroll to the active tab, an "out of view" indicator, page/line scroll by command | S | A13, B5 |
| FR-213 | **Hiding the horizontal tabbar** (a user request). From inside the extension this is **directly impossible** (04 §G-19.1 — extensions have no native API), so the extension must: (a) have a "tabs-only mode" section with an exact step-by-step instruction for Helium (`⋮ → Settings → Appearance → Browser layout → Vertical tabs`) and for Chromium; (b) include Zen Mode as a partial compromise (04 §G-19.2) with a hint about `Ctrl+Shift+L`; (c) **try** to do the switching automatically — the only routes: `settingsPrivate` (available **only** to dev extensions) or a custom browser shortcut assigned by the user once in `helium://settings`/`chrome://settings` → verified at M0, otherwise we don't do (c). Mandatory: M for (a)+(b), C for (c) | M/C | A16, Q-03, 04 §G-19 |

## 3. Commands and shortcuts

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-300 | Shortcuts via `chrome.commands`: toggle panel (the F1 equivalent in TST), collapse/expand all, focus next/prev/parent/first-child, move tab/tree, close tree/descendants, new child/sibling tab. **No more than 4 suggested_key** + the rest the user binds in `chrome://extensions/shortcuts` (see 03 §commands) | M | B5 |
| FR-301 | All commands work while focus is in the panel; the key ones (toggle panel, focus*) — while focus is in the content (needs a content script / `_execute_action`, see 04 §G-10) | M | B5 |
| FR-302 | Commands available from the native tab context menu (`contextMenus` context `tab`): "Close Tree", "Collapse Tree", "New Child Tab", "Select All in Tree" | S | B3 |
| FR-303 | Export/import of all settings (json) + "reset all shortcuts" | S | options |

## 4. Tab creation and policies

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-400 | "Open as…" policies for: tab from a tab; Ctrl/⌘-click (detected only within the panel); middle-click (the panel); duplicate; New Tab (panel/browser); from bookmarks | M | D1 |
| FR-401 | "Keep tabs pending until active" (via `tabs.discard` right after create) | S | D3 |
| FR-402 | Double-click on a tab = close (imitating `browser.tabs.closeTabByDblclick`) | C | I3 |
| FR-403 | Middle-click on New Tab = open the URL from the clipboard (needs `clipboardRead`, only on a user request) | C | D4 |
| ~~FR-404~~ | ~~Inheriting the parent's "profile"/container~~ — **excluded (S-1)** | W | D2, F4 |
| FR-405 | "Reopen Closed Tab(s)" via `sessions.getRecentlyClosed/restore` + restoring the whole set (undo of a batch) | S | D8 |

## 5. Bookmarks, sessions, sharing

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-500 | "Bookmark this Tree/Tabs…": folder choice, a name template with placeholders | M | E1 |
| FR-501 | "Open All as a Tree" from a bookmark folder (including subfolders, restoring the hierarchy) | S | E2 |
| FR-502 | Session export/import (json: tree + url + pinned + group + collapsed), merging on import | M | (TST: via bookmarks; in Chrome we use our own format) |
| FR-503 | Rotation of automatic session backups in `chrome.storage.local` (at least 7 snapshots) | S | (TST: autosave; "Tree Tabs Refreshed" does rotation) |
| ~~FR-504~~ | ~~Send Tab/Tree to Device~~ — **excluded (S-5)**; "Open in New Window" remains (FR-101/I8) | W | E3, 04 §G-11 |
| FR-505 | Share: Copy Links (tree/descendants/selection), Create QR Code | S | E3, B1 |
| FR-506 | Saving/closing a tree as a "session bookmark" (folder + bookmarks) and restoring it | S | E1, E2 |
| FR-507 | `chrome.readingList` as storage for a tree's "read later" | W (v1) | (no equivalent in TST, the API exists in Chrome) |

## 6. Groups

| ID | Requirement | Priority | Source |
|---|---|---|---|
| FR-600 | Support for native Chromium groups in the panel: colour, title, collapse; creating a group by drop; a group context menu (rename/color/ungroup) | S | G1, B2 |
| FR-601 | "Collapse tree → collapse native group" and back (an on/off option) | C | config_expand |

## 7. Settings and first run

| ID | Requirement | Priority |
|---|---|---|
| FR-700 | An options page with TST-order sections: Appearance / Context Menu / New Tab with Owner / New Tab / Tree Behavior / Drag and Drop / Advanced / Debug | M |
| FR-701 | First run: a welcome screen + an "open the panel" button + an explanation that Helium's native vertical tabs are worth turning off (see Q-03) | M |
| FR-702 | All settings in `chrome.storage.sync` where they fit (limits!), otherwise `local`; real-time synchronization between windows | S |
| FR-703 | Behaviour presets (TST "Consistent" / "Native tab bar solo-op"), "unlock expert options" | C |
| FR-704 | Localization: **`en` only** (S-2). Strings in one `strings.ts` module, no `_locales/ru`; an i18n mechanism is not mandatory | M |
| FR-705 | Versioning: one version in `dist-src/manifest.json`; `CHANGELOG.md` ships in the package; options About section shows the version and opens the changelog; a release is a git tag `v<version>` synced with the manifest (unit gate) | S |

## 8. Not reproducible (deliberately out of scope, see 04)

- W-01 Containers — **excluded by the user (S-1)**, regardless of an analogue in
  Chromium/Brave/Helium (F1–F5). No containers in either the UI or the API.
- W-02 Sending tabs between devices — **excluded by the user (S-5)** (E3, FR-504).
- W-03 Hiding the **header/title** of the side panel itself from the extension — impossible (see 04 §G-19.3,
  Helium #2490). The separate requirement about hiding the **horizontal tabbar** is FR-213 below.
- W-04 Hide/show tabs (Firefox's `tabs.hide/show`; Chrome has none) (04 §G-08).
- W-05 "Attach to edge / sticky" (A16).
- W-06 `sidebar_action` specifics: "detect sidebar position", "dialogs in sidebar", sidebar header height (C10, I7).
- W-07 An API for third-party extensions + sub-panel hosting (H1, H2) — deferred (FR-210 W).
- W-08 The `ext+treestyletab:` protocol handler (E4) — Chrome handles extension protocol handlers differently; not in v1.

## 9. NFR

| ID | Requirement | Metric |
|---|---|---|
| NFR-01 | Panel: 300 tabs (values like pre-render/virtualization are set as code constants, not options: S-4) → first paint ≤ 300 ms, scrolling without dropped frames; row virtualization is mandatory | measurements in Helium, profile |
| NFR-02 | The engine working with the panel closed must not load the CPU: idle CPU < 1% (over 300 tabs), SW memory < 40 MB | perf test |
| NFR-03 | All tree changes are atomic: on a failure (the SW killed mid-operation) the tree does not tear; a transaction journal + idempotent operations | tests |
| NFR-04 | No external runtime dependencies (CDN); everything local in the package; no telemetry (MetricsData is not ported) | package audit |
| NFR-05 | Permissions — minimal; everything requiring `<all_urls>`/`clipboardRead`/`bookmarks` is requested lazily and explained (like TST's "Some extra permissions are required…") | manifest audit |
| NFR-06 | Compatibility: Chromium ≥ 140 (Helium 0.4.x); 141+/155+ features — with feature-detection and degradation | CI matrix |
| NFR-07 | Testability: the core (tree, policies, transactions) — pure functions, unit tests without a browser; e2e — Chrome DevTools Protocol + `--load-extension` | core coverage ≥ 70% |
| NFR-08 | No blocking synchronous disk operations; state writes — debounce ≤ 2 s, atomic write | code review |
| NFR-09 | The shortcut path latency (keypress → panel reaction) ≤ 100 ms | measurements |
| NFR-10 | No leaks: 1000 create/close operations must not grow SW memory monotonically (GC-friendly, no listener leaks) | test |
| NFR-11 | Logs: a ring buffer in memory + a "Show Logs" screen; nothing is written to the console in production without debug mode | FR-211 |
| NFR-12 | Code without "workarounds for the sake of workarounds": every Chrome limitation workaround is documented with a comment referencing a section of 04 (G-xx) | code review |

## 10. v1 readiness criterion (Definition of Done)

1. FR-000 + FR-100..113 + FR-200/201/203/209 + FR-300/301 + FR-400 + FR-500/502 + FR-700/701 — work in Helium on Linux.
2. 200 tabs in 2 windows, 5 tree levels: all operations (close parent, move tree, drop, collapse)
   are correct, the tree is restored after a full Helium restart (FR-112).
3. The panel opens and closes, width/side come from the browser UI; nothing "runs off" into a separate window.
4. No manual shortcut edits in `chrome://extensions/shortcuts` beyond the 4 key ones.
5. The package installs in Helium **without Developer Mode** (see 07 Q-01) — if that is impossible, the DoD
   is revised and that is recorded as a known limitation.
