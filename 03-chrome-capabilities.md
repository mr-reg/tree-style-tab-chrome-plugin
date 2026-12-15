# 03. Chrome / Helium capabilities (what was studied and what confirms it)

Verification method (so as not to guess from a blog post):
1. Official Chrome reference docs (`developer.chrome.com/docs/extensions/reference/api/*`,
   downloaded as `.md.txt` — full text, API versions embedded in the text) → `research/api_*.md`.
2. Page dumps via w3m (`research/*.txt`).
3. **The real binary of the installed Helium** `/opt/helium/helium`
   (Helium 0.16.2.1, Chromium **152.0.7977.64**) — searching for IDL strings, since CDP-attach to
   an extension page does not work in Helium (see §probes).
4. Helium sources (github.com/imputnet/helium) — `patches/`, the release cycle.
5. Live Helium issues (#386, #2490, #1607, #2780, #2871).

**Target version: Helium 0.16.2.1 = Chromium 152.** Helium master is already merging
Chromium 159 (`chromium_version.txt: 159.0.8154.58`), releases come out often.
Meaning: everything Chrome 152 has is available now; 155+ — "in the next release".
The lower compatibility bound for the code: **Chromium 140** (old Helium 0.4.x), with
feature-detection.

## 3.1. `chrome.sidePanel` — our "home" (KEY)

Availability: Chrome 114+, MV3. The surface (checked against the docs, IDL strings are present in the
Helium binary: `sidePanel`×10, `getLayout`×6, `setPanelBehavior`×2, `openPanelOnActionClick`×2):

| API | Version | What it means for us |
|---|---|---|
| `manifest.side_panel.default_path` | 114+ | the panel lives always, not only on "our" sites |
| `setOptions({tabId?, path, enabled})` | 114+ | **global** (no tabId) = one instance per window; with tabId = tab-specific, and then the panel **is recreated** on tab change → for TreeTab global is mandatory |
| `getOptions` | 114+ | checking the current state |
| `open({windowId \| tabId})` | 116+ | opening **only on a user gesture** (click/shortcut/context menu). Auto-opening "at startup" is impossible |
| `close({windowId\|tabId})` | 141+ | programmatic closing — exists (important: the TST toggle F1) |
| `setPanelBehavior({openPanelOnActionClick})` | 114+ | clicking the icon = open/toggle the panel |
| `getLayout(): {side: "left"\|"right"}` | **140+** | we read which side the panel is on → needed for a mirrored theme (TST C10) |
| `onOpened` / `onClosed` | **141+ / 142+** | the moment of birth/death of the panel document; on `onClosed` state must be reset |

Properties of the model (important for the architecture):
- The panel is an **extension page**: full access to all `chrome.*` APIs (not a content script!).
- The panel's width and side are adjusted by the **user** in the browser UI; from the extension —
  only `getLayout` (read-only). Changing the width programmatically is **impossible**.
- The panel document lives **while the panel is open**; on close it unloads. All tree state
  must live in the **service worker**, the panel is a "thin client".
- `onClosed`/`onOpened` allow reconnecting the port correctly.

Helium specifics (from issues, status open as of 2026-12):
- #386 `[Bug] Side-Panel extensions not activating when clicked / using shortcuts` — in
  Helium 0.4.5 (Chromium 140) a side-panel extension (Treedent) did not activate on click/shortcut,
  workaround: right click → "Open panel". **So a fallback entry path into the panel is mandatory
  (context menu "Open panel", `sidePanel.open()` from the context menu, clicking the icon),
  and a test on Helium specifically is mandatory, not just on Chrome.**
- #2490 `[FR] better support for extension-owned vertical tabs` — asking to hide the **side panel
  header** and reduce paddings; the author is porting Sidebery. Status: open, not done.
  → The extension **cannot hide** the panel header (the `⋮`, the close button, the title); every tree
  row will take "our UI + chrome UI on top". This is a confirmed limitation, not a guess.
- #2780 `[FR] Option to open toolbar items in dropdown panels instead of the sidebar` — in
  Helium the regular items (bookmarks/history) open in the **sidebar**, same as ours.
- #1607 `[FR] Support rendering extension panel windows as tabs/sidebar tabs` — a popup
  (`windows.create({type:"panel"})`) in Helium = a separate window. Confirms FR-000:
  a separate window is a dead end, we don't use it.
- #2871 `[FR] add bookmark side panel keyboard shortcut` — a shortcut for opening panels
  is missing in Helium. → The shortcut is "our" responsibility: `_execute_action` +
  `setPanelBehavior{openPanelOnActionClick:true}` (the action shortcut = the default action = open the panel).

## 3.2. `chrome.tabs` — the material for the tree

Methods (Chrome 152): `captureVisibleTab, connect, create, detectLanguage, discard, duplicate,
get, getCurrent, getZoom, getZoomSettings, goBack, goForward, group, highlight, move, query,
reload, remove, sendMessage, setZoom, setZoomSettings, update` + **`createSplit`/`unsplit` (Chrome 155+)**.

Key facts:

| Fact | Version | Meaning |
|---|---|---|
| `Tab.openerTabId` | 46+ | "who opened it" — **exists**; but: "This property is only present if the **opener tab still exists**" → when the parent closes, the link is lost. Plus it is set only by a "native" opener, not an arbitrary one. → **you cannot build the tree on openerTabId alone** (04 G-01) |
| — fork deviation (measured, Helium 152) | | the browser's **own** new-tab action (Ctrl+T / toolbar "+") arrives in `onCreated` **with `openerTabId` = the active tab** (stock Chrome: no opener). Naively nesting on openerTabId makes every "＋" a child of the active tab — wrong. Discriminator: the tab's (pending)URL is the new-tab page (`chrome://newtab/`), see `isBrowserNewTab()` in `bg/treeService.js`; such tabs stay roots. A real target=_blank/window.open has no pendingUrl at creation and still nests (unit + live verified) |
| `create({openerTabId})` | 46+ | we can set the opener at creation; requirement: the same window |
| `update({openerTabId})` | exists | **you can re-assign the opener of an existing tab** (verified in the reference, `update()` → `openerTabId`; "opener tab must be in the same window") — useful for restore and drag-drop. But `tabs.query` **does not filter by openerTabId** (parameters: active, audible, autoDiscardable, currentWindow, discarded, frozen, groupId, highlighted, index, lastFocusedWindow, muted, pinned, splitViewId, status, title, url, windowId, windowType, bypassCache) → "all children of X" = a full sweep |
| `Tab.sessionId` | ~~exists~~ **NOT in Helium 152** | M0 measurement: the field is absent both on about:blank and on a real tab → matching after restart relies only on url/order (see 10 §2) |
| `Tab.lastAccessed` | 121+ | "last time active" — for sorting/highlighting (present in the Helium binary) |
| `Tab.discarded` / `autoDiscardable` | 54+ | "unload" (TST unload tree) = `discard()` |
| `Tab.frozen` | 132+ | "freezing" (Helium patches `infinite-tab-freezing`) — an indicator in the UI |
| `Tab.groupId`, `Tab.pinned`, `Tab.index`, `Tab.mutedInfo`, `Tab.favIconUrl`, `Tab.pendingUrl`, `Tab.splitViewId` (140+) | — | all needed for a row |
| `tabs.hide/show` | **absent** | Firefox-only (MDN `tabs.hide()`); missing from the Chrome API, the string `tabs.hide` = 0 in the Helium binary → 04 G-08 |
| `tabs.label` | absent (in 152) | absent |
| `tabs.captureTab` | absent in 152 (`captureTab`×0 in the binary; `captureVisibleTab` exists) | a tab preview (TST C4) is **unavailable in Helium 152**, since there is no capture of an inactive tab; in Chrome `captureTab` is an experimental devtools path. → C4 moves to "deferred" |
| `tabs.createSplit/unsplit`, `create({splitWithTabId})` | **155+** | split view = "a pair of tabs"; **absent** in Helium 152 (`createSplit`×0, `splitWithTabId`×0). Comes with Helium on 155+ → a feature with feature-detection |
| `tabs.group()/ungroup()`, `tabs.highlight()` | 88+ | multiselect via **native** means: `highlight({tabs:[indices]})` — the only way to highlight several tabs; works with **indices**, not ids |
| `tabs.move(tabIds[])` | — | bulk moving (dragging a whole tree) — exists |
| `tabs.query({})` | — | the full state of the windows |
| events | — | `onCreated/onRemoved/onUpdated/onActivated/onMoved/onAttached/onDetached/onReplaced/onZoomChange` + **`onHighlighted(highlightInfo:{tabIds[],windowId})`** — the multiselect event (a native "highlighted" = several selected tabs). `onSelectionChanged` (Firefox) is the deprecated name for "active"; Chrome does not have it |

## 3.3. `chrome.windows`

`create/get/getAll/getCurrent/getLastFocused/remove/update`. `WindowType`: `normal|popup|panel|app|devtools`.
- `type:"panel"` **does not hide the chrome** and is a popup window; in Helium — a separate window (#1607). Not used.
- `windows.create()` **does not accept `tabIds`** (verified via `.md.txt`: `tabIds` in windows — 0) →
  "move tree to new window" = `tabs.move(tabIds, {windowId: newWindowId})` after creating the window.
- `windows.create({setSelfAsOpener})` (64+) — only about `window.opener`, nothing to do with the tree.

## 3.4. `chrome.tabGroups`

`get, move, query, update, TAB_GROUP_ID_NONE`; `TabGroup{id,title,color,collapsed,windowId,shared(137+)}`,
the `onUpdated` event. In the Helium binary: `tabGroups`×6.
- `collapsed` — **a group property: the tabs are hidden**. That is the native "collapse" → FR-600 is implementable.
- `titleTemplate/newTabTitle` (a group auto-title in the Chrome UI) — **not in the reference API**
  (verified: 0 matches in `api_tabGroups.md`) → we implement "auto title" ourselves.
- `tabGroups.move(groupId,index)` — moving a group (for "move tree" when the tree = a group).
- `tabGroups.query({})` — a flat group query (windowId, groupId, title, collapsed);
  the `Color` enum = 9 colours (`grey,blue,red,yellow,green,pink,purple,cyan,orange`) — **matches
  the 9 TST colours** (gray/blue/cyan/green/orange/pink/purple/red/yellow) → the colour semantics
  port 1:1. In Helium only the group **footer editor** is disabled (the
  `disable-tab-group-editor-footer` patch), not the API.

## 3.5. `chrome.contextMenus` — the **browser tab** context menu

`ContextType`: `all,page,frame,selection,link,editable,image,video,audio,launcher,action,`**`tab`**
("Applies to the context menu of a tab in the tab strip").
- The "tab" context **exists in the Chrome API 44+** and in the Helium binary (`contextMenus`×9, `contextMenus.create`×3)
  → FR-302 ("Close Tree" in the native tab menu) **is implementable**.
- Limitation: in the tab menu you **cannot** show a dynamic submenu with a list of tabs
  (items are static at create time; `update()` exists, but rebuilding the submenu on every
  tab open is a race and a lag). → we do 5–8 fixed commands + an option
  "rebuild the submenu on click".
- The panel header/tabbar/browser buttons — context menus are unavailable to extensions.

## 3.6. `chrome.commands` — shortcuts

Hard limits (verified against `api_commands.md`):
- **no more than 4 `suggested_key`** per extension; the user binds the rest manually in
  `chrome://extensions/shortcuts`.
- Allowed keys: A–Z, 0–9, `Comma,Period,Home,End,PageUp,PageDown,Space,Insert,Delete`,
  arrows, media; modifiers `Ctrl,Alt,Shift,(MacCtrl,Option,Command,Search)`.
- **Ctrl or Alt is mandatory** in the combination. → **F1/F2 (the TST defaults) are impossible.**
  Our default: an `Alt+Shift+B`-style binding (the analogue of "toggle sidebar"), e.g. `Alt+Shift+T` (tree).
- `global: true` — works when the browser is not focused; incompatible with `suggested_key`
  in the same object (only 1 global, and it catches system key presses) — not used.
- `_execute_action` — reserved, triggers the action's default behaviour (ours = open the panel).
- **`all_commands`** (a special command) — delivers the press of *any* user
  shortcut to the SW via one listener → a workaround for the limit of 4: we declare 4 defaults,
  we catch user ones via `all_commands`. Verify at M0 (see 06).

## 3.7. `chrome.sessions` — "closed tabs" and devices

The Chrome surface (verified via `api_sessions.md`, the `### ` list):
`getDevices()`, `getRecentlyClosed()`, `restore()`, `onChanged`, `MAX_SESSION_RESULTS`.
- **`setTabValue/getTabValue/setWindowValue/getWindowValue` are ABSENT in Chrome**
  (in the Helium binary `setTabValue` = 0 matches). In Firefox TST keeps the tree
  serialization on them → **Chrome has no equivalent, we build our own store** (04 G-02, 05 §state).
- `getRecentlyClosed` + `restore(sessionId)` — "Reopen Closed Tab(s)" (FR-405) **exists**.
- `getDevices()` — devices **are visible**, but **you cannot send a tab to them** (no sending API;
  (the user's decision S-5: cross-device exchange is not needed at all — we don't use this path;
  `sessions` cannot write into someone else's session) → 04 G-11 (TST E3 is not reproducible).

## 3.8. `chrome.bookmarks`

`create,get,getChildren,getRecent,getSubTree,getTree,move,remove,removeTree,search,update`
+ events. → E1 "Bookmark this Tree", E2 "Open All as a Tree", FR-500/501 are **fully implementable**.
Limit: the icon/colour of a "container bookmark" is not reproducible (no containers in the Chrome sense,
but see §3.13 about Helium Containers).

## 3.9. `chrome.action`, `chrome.theme`, `chrome.storage`, `chrome.permissions`

- `action`: `setIcon/setTitle/setPopup/openPopup(127+)/setBadge*/getUserSettings/isEnabled(110+)/onUserSettingsChanged(130+)`.
  In the Helium binary: `openPopup`×2, `getUserSettings`×2, `onUserSettingsChanged`×2 → present.
  Badge = a tab counter / tree indicator.
- `theme` (Chrome 120+): `getColor()` → "Apply browser theme colors" (TST C1, FR-204) **exists**
  (TST used `theme.getTheme()`; Chrome has `theme.getColor()`; the string `theme` is in the binary).
- `storage`: `local` **10 MB** (QUOTA_BYTES 10485760), `sync` **100 KB / 512 keys / 8 KB per key**,
  `unlimitedStorage` lifts the local limit. → settings in `sync` (they fit with room to spare at 8 KB/key
  — we split them by sections), **tree/session state in `local`** (not in sync! the limit is 100 KB),
  session export — `chrome.downloads`/File System Access.
- `permissions.request()` (96+ Promise) from a user gesture — lazy permissions
  (`bookmarks`, `clipboardRead`, `<all_urls>`) like in TST.

## 3.10. Other APIs relevant to features

| API | Version | Benefit | Status in Helium 152 (binary grep) |
|---|---|---|---|
| `chrome.search` | exists | "Search this tab" (TST C3, context) | `search` in the API list |
| `chrome.readingList` | 120+ | a whole tree into "read later" in the native reading list | `readingList`×5 → **exists** |
| `chrome.alarms` | exists | rotation of automatic session backups (FR-503) | exists |
| `chrome.idle` | exists | "don't save empty sessions", "keep pending" | exists |
| `chrome.management` | exists | the extension list (like TST "Extensions which extend TST") | exists |
| `chrome.webNavigation` | exists | precise "who opened it" detection (main frame redirect), "tab from other app" | exists |
| `chrome.tabCapture` / `captureVisibleTab` | exists | only the active tab (preview) | `captureVisibleTab`×2 |
| `chrome.debugger` | exists (heavy) | the "engine" for captureTab/label | exists, **not used**: the DevTools protocol requires a "the extension is debugging your browser" banner, conflicts with the CWS policy and with #2863 (Helium crash with CDP) |
| `chrome.tabs.createSplit/unsplit` | 155+ | split view | **absent** in 152 (`createSplit`×0) |
| `chrome.tabStrip` | absent from the reference | — | no page in the docs → does not exist. The tabbar cannot be hidden |
| `chrome.dom`, `userScripts`, `offscreen` | exists | offscreen = a fallback state holder (SW-30s) | `offscreen`×? present in the docs; **offscreen cannot hold something "live" for long** — only DOM/audio/clipboard |
| `windows.create(type:"panel")` | exists | — | not used (a dead end, see 3.1) |

## 3.11. What Chrome does not have at all (and none is expected)

- `tabs.hide()/show()` (hiding tabs from the tabbar) — Firefox-only.
- `sidebar_action` (header position, "dialogs in sidebar", sidebar width detection,
  "sidebar position inverted" — in Chrome this is only `sidePanel.getLayout().side`).
- `contextualIdentities` (the Firefox Containers API) — not in the Chrome reference API.
- `menus.overrideContext` (TST used it to show its own menu instead of the native one).
- `browserSettings` (reading `browser.tabs.*` prefs, which TST used to "simulate
  native behaviors" and for the icon colour) — Chrome only has `chrome.settingsPrivate` for
  **our** prefs; `chrome.privacy` — only for "our" domain.
- `protocol_handlers` for the `ext+...:` scheme — Chrome extensions do have `protocol`
  registration, but only for custom schemes and with a dialog; "external command invocation" as in
  TST E4 — do it via `chrome.runtime.connectExternal` (see H1) or don't do it.
- "An API for other extensions" (H1) — Chrome has no analogue of TST messages, but there is
  `runtime.connectExternal/sendMessage(extensionId)` → technically possible, but requires an
  explicit `externally_connectable` allowlist in the manifest. Out of v1 scope.

## 3.12. Helium-specific (differences from Chrome) that affect the design

1. **Native vertical tabs** (patches `ui/layout/vertical.patch`, `horizontal-tabs.patch`,
   `tab-strip-controls.patch`): Helium **has** vertical tabs. So TreeTab partially
   duplicates a built-in feature — see 07 Q-03 (a decision is needed: coexistence/exclusion).
2. **Side panel webui patches** (`ui/side-panel.patch`, `side-panel-webui-general.patch`,
   `side-panel-webui-customize.patch`, `fix-customize-side-panel.patch`,
   `simplify-side-panel-position.patch`, `disable-side-panel-flyover.patch`) — Helium
   reworks the panel: a simplified side choice, flyover disabled. → Our panel
   **gets more space** than in vanilla Chrome; the side is switched in settings.
3. **Containers from Brave** (`patches/helium/core/containers/flag.patch`,
   `settings/containers-page.patch`, `ui/containers/{tab-indicator,profile-menu,context-menu,tab-menus}.patch`,
   plus `brave/containers/{core,pinned-tabs,sessions,command-line}.patch`): Helium
   **has containers in the UI** (its own cookies/site-data per tab, an indicator, a menu,
   "open link in container", temporary containers). In the 152 binary: `kContainers`×3.
   → **OUT OF v1 SCOPE (the user's decision, S-1)**: we do not support containers at all,
   neither in Firefox nor in Brave form. For the record of the measurement: of the 129 extension
   namespaces found in the 152 binary, `braveContainers` is **absent** (0 matches), i.e. even if we
   wanted to, there would be nothing to hook onto. See 04 §G-20.
4. Context menu patches: `mute-tab-context-menu`, `hibernate-tab-context-menu`,
   `copy-url-tab-context-menu`, `close-tabs-to-left` — part of the TST menu already exists natively in Helium.
5. `infinite-tab-freezing` — the `frozen` indicator matters (ours: a "gray icon" for frozen+discarded).
6. #2987 `[Bug] Extensions do not refresh on browser start`, #1199 `[Bug] Browser extensions
   don't load instantly on startup` → **at Helium startup the SW starts later than the tabs**:
   the tree must restore lazily and idempotently (see 05 §startup-recovery).
7. #2863 `[Bug] Reloading an MV2 extension crashes the whole browser when a CDP client is
   attached to its background page` → **no MV2, CDP-attach in tests — carefully**
   (an MV3 SW is safer).
8. #1737 `[Bug] Extension Policies Failing` → enterprise policies for installing extensions
   in Helium are unreliable → for installation on the pechka box we rely on "Load unpacked" / .crx.

## 3.13. The full Chrome API list (docs navigation, 83 entries)

So as not to "forget something exists", the full list from the reference docs navigation is
written out (83 names) and annotated: whether it is relevant to us.

`accessibilityFeatures, action, alarms, audio, bookmarks, browsingData, certificateProvider,
commands, contentSettings, contextMenus, cookies, debugger, declarativeContent,
declarativeNetRequest, desktopCapture, devtools.inspectedWindow, devtools.network,
devtools.panels, devtools.performance, devtools.recorder, dns, documentScan, dom, downloads,
enterprise.deviceAttributes, enterprise.hardwarePlatform, enterprise.login,
enterprise.networkingAttributes, enterprise.platformKeys, events, extension, extensionTypes,
fileBrowserHandler, fileSystemProvider, fontSettings, gcm, history, identity, idle, input.ime,
instanceID, loginState, management, mimeHandler, notifications, offscreen, omnibox,
pageCapture, permissions, platformKeys, power, printerProvider, printing, printingMetrics,
privacy, processes, proxy, publicSuffix, readingList, runtime, scripting, search, sessions,
sidePanel, storage, system.cpu, system.display, system.memory, system.storage, systemLog,
tabCapture, tabGroups, tabs, topSites, tts, ttsEngine, types, userScripts, vpnProvider,
webAuthenticationProxy, webNavigation, webRequest, windows`

**We use (core):** sidePanel, tabs, windows, tabGroups, sessions, contextMenus, commands,
bookmarks, storage, runtime, action, permissions, theme*, webNavigation, alarms.
(`i18n` is **not used** in v1: `en` only, S-2; `settingsPrivate` exists in Helium, but it is a
private API — see 04 §G-19.4.)
(*`theme` is not shown by this page's navigation in the list above — it does exist
in the reference API; `theme` = 120+ **in vanilla Chrome; in Helium 152 the API IS ABSENT** — M0 measurement: `undefined`
despite a declared permission, 0 `theme` namespace blobs in the binary (see 10 §2).

**We use (periphery):** search (FR-203), readingList (FR-507), idle, management
("which extensions are nearby"), downloads (session export), notifications (A15 warnings
outside the panel), scripting (for a lazy content-script heuristic for Ctrl-click), offscreen
(only if DOM parsing/clipboard is needed — not in v1).

**Deliberately NOT used and why:**
- `debugger` — the DevTools protocol: a "the extension is debugging your browser" banner, a conflict
  with the CWS policy + Helium #2863 (crash with CDP). That is exactly what could have given a preview (G-15)
  and a "label" — declined.
- `tabCapture/desktopCapture/pageCapture/audio` — media capture, nothing to do with the task.
- `webRequest/declarativeNetRequest/contentSettings/cookies/proxy/vpnProvider/dns/
  certificateProvider/platformKeys/enterprise.*` — the network/enterprise layer: extra
  permissions → suspicion at install time, NFR-05 (minimal permissions).
- `history` — TST's "tabs from bookmarks/lastAccessed" is covered without history; `Tab.lastAccessed`
  (121+) is enough. Plus history = a sensitive permission.
- `topSites` — not needed.
- `devtools.*` — a developer panel: no.
- `fileSystemProvider/mimeHandler/fileBrowserHandler/printing*/printerProvider/fontSettings/
  input.ime/gcm/instanceID/identity/loginState/systemLog/processes/system.*/dom/userScripts/
  tts/ttsEngine/types/extension/extensionTypes/accessibilityFeatures/documentScan/
  omnibox/privacy/power/publicSuffix` — off-task; `userScripts` (user scripts) is tempting for
  "TST user style + scripts", but user styles are **out of scope (S-3)** and are not planned for v2 either.
- `events` — deprecated (`chrome.events`), not used.
- `contentSettings` — a deprecated per-site settings API (deprecated in Chrome), not used.

**Niches where the Chrome API simply does not exist (and they are absent from the list above):**
hiding the tab strip; hiding/compressing the side panel header; "sticking" to the tabbar edges;
sending a tab to another device; hide/show tabs; previewing an inactive tab;
`contextualIdentities`; `menus.overrideContext`; reading `browser.tabs.*` prefs.
That is exactly the G-list in 04 — i.e. the gaps are confirmed by absence from the full list, not
by my ignorance.

## 3.14. Probes (what was actually verified, and what was not)


Already done:
- The probe extension (MV3, a manifest with all the permissions we care about, `side_panel.default_path`)
  **loaded successfully into Helium 152** via `--load-extension` (id
  `omeodpkkahdkjenaphkjnpkbboladghd`), wrote itself into the profile's `Default/Preferences`.
  Verified in a separate profile `/tmp/treetab-probe-profile`, the working instance untouched.
- A `.crx` was built (Chrome Self-Extension Format `Cr20`: pub key + RSA-SHA256(zips) + zip) —
  script `scripts/make_crx.py`. Installing a .crx from the CLI in Helium 152 **did not work**
  (the window opened, the panel did not appear, no POST arrived) — for M0 a click on
  "Install" in the UI or `--load-extension` is needed.
- IDL strings in the binary (see the tables above) — confirmation that the API exists in 152.

What failed (honestly, these are blockers for automated verification):
- **CDP-attach to `chrome-extension://…/panel.html` does not work**: the target is created
  (`/json/new` PUT), the socket opens, but `Runtime.enable` never answers (timeout).
  `--headless=new`: the extension does not start at all. `--load-extension` + GUI:
  the SW did not wake on `runtime.sendMessage` from the panel within 40 s.
- Therefore a **live API prober in Helium requires a manual step**: opening the panel
  (or `chrome://extensions` → "Inspect views: service worker"), i.e. a click in your
  GUI. That is a 2-minute M0 task with your participation, after which we get
  `probe/results.json` with the actual API surfaces. Without it some conclusions are
  "from the docs + IDL strings", which I mark below as **an estimate, not a measurement**.

Truthfulness of the claims: version strings come from the official docs (measured),
the binary `grep` is a direct observation, "not in Helium 152" for `createSplit`/`splitWithTabId`/
`setTabValue`/`tabs.hide`/`captureTab` is a direct observation (0 matches).
The "the extension loaded" conclusion is an observation (Preferences + the target list).
The conclusions about `commands`/`contextMenus`/`sidePanel` in the **Helium runtime** come from the
docs + IDL (not confirmed by execution) → they require an M0 probe.
