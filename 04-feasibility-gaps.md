# 04. Feasibility matrix: TST feature → Chrome means → loss

Notation: **✅** = reproducible 1:1; **🟡** = reproducible with degradation (described);
**🟠** = partially/hacky; **⛔** = technically impossible in Chrome; **🔵Helium** = possible
only in Helium (not in vanilla Chrome).

Every gap is assigned an ID `G-xx` — the code references them (see NFR-12) and so does the architecture.

## 4.1. Key gaps (the ones that determine the architecture)

### G-01. `openerTabId` is unreliable as the only tree → **our own tree**

Chrome gives `Tab.openerTabId`, and — an important correction to the intuitive "Chrome has no
control over the parent" — **`tabs.update(tabId, {openerTabId})` exists** (verified in the official
reference, the `update()` section → `openerTabId number optional`; with the restriction "the opener
in the same window"), i.e. you **can** "assign a parent" to an existing tab. That is useful:
re-assignment after restore, drag-drop → a native link, "reopen closed set".

But building the tree on openerTabId **alone** is impossible:
- the property exists **while the opener is alive** (the docs' wording: "only present if the opener tab
  still exists") → closed the parent — the link is gone, and that very case is the most important
  one for TST (close-tree policies);
- the field is readable on all tabs, but set only where the browser itself decided to count an opener;
- `tabs.query` **cannot filter by openerTabId** (query parameters: active, audible,
  autoDiscardable, currentWindow, discarded, frozen, groupId, highlighted, index,
  lastFocusedWindow, muted, pinned, splitViewId, status, title, url, windowId, windowType,
  bypassCache) → "find all children of X" requires a full `query({})` + a sweep (N times for N tabs,
  tolerable, but it is not an index);
- there is no "opener changed" event.

**Verdict:** `openerTabId` is the *projection* of our tree outwards (useful for compatibility with
native behaviour and for restore); the source of truth is our store.

**Decision:** our own tree in the extension store: `parent[tabId] = tabId|groupTabId`;
in parallel we **write the native openerTabId** (create + update) as a projection, and we
read `openerTabId`/`webNavigation` (the source tab in `onCreated`/`onCompleted`) as an
*heuristic* for auto-attaching; **the source of truth is our store**. Follow-on: the tree must be
repaired on external operations (`tabs.onMoved/onAttached/onDetached/onRemoved`) — that is exactly
TST A6 "fix up tree".
**Loss:** none.** Cost: +store complexity, +transactionality (NFR-03).

### G-02. No `sessions.setTabValue/getTabValue` → **our own persistence layer**

TST serializes the tree state into the tab's "session store" via `sessions.setTabValue`
(confirmed by code: `common/TreeItem.js`, `background/tree-structure.js`) and gets a
`sessionId` for tabs that survived a restart. Chrome does **not** have these methods (in the
Helium 152 binary: `setTabValue` — 0 matches).

**⚠ M0 MEASUREMENT (10 §2):** `Tab.sessionId` in Helium 152 is **also absent** (neither on
about:blank nor on a real tab). The scheme below is corrected: matching happens by url+order+lastAccessed.

**Decision:** `chrome.storage.local` with a snapshot `{tabs: [{url, indexHint, lastAccessed, title, parentId, collapsed, groupTab, ...}], byLastUsed}` +
`chrome.runtime.onStartup/onInstalled` + restoration via "soft" matching (see 11-D3). Scheme:
1. on every change — a debounced snapshot into `storage.local` (key `tree.v1`, 10 MB quota);
2. at startup: `tabs.query({})` → Hungarian matching over (url, index, lastAccessed): a unique
   url matches immediately, the ambiguous ones by nearest index, the remainder goes into a flat
   "partially restored" list; if `sessionId` ever appears it becomes the priority
   key (feature-detect);
3. "Reopen Closed" (`sessions.restore`) yields **new tabIds** → after restore we re-attach
   using the same matching against the snapshot.
**Loss:** restoration accuracy with 300+ tabs carrying identical URLs (a heuristic),
and when restoring from "recently closed" (Chrome does not save parent links).
**Risk:** #1199/#2987 (extensions start late) → the tree must restore
"in pieces", not atomically-blocking.

### G-03. The panel unloads when closed → **the engine in the SW, the panel = a thin client**

The `sidePanel` document lives only while the panel is open. TST in the Firefox sidebar is also
a doc-in-sidebar, but it has a background page with the full tree, so it ports
"as is": **the whole model layer (tree, policies, transactions) lives in the service worker**;
the panel sends commands and renders events.
**Problem:** the MV3 SW is killed (~30 s without events). Workaround (no "keepalive hacks"):
- state lives only in the store + an in-memory cache with a "cold start" in O(N) (N = tabs);
- a `chrome.runtime.Port` from the panel "wakes" the SW on every message (the regular path),
  **port = a channel, not a heartbeat**; no `chrome.alarms.every(30s)` "to stay alive" (NFR-02).
**Loss:** no functional loss; there is a "cold" panel response latency of ≤ ~50 ms.

### G-04. The native tabbar / panel header cannot be hidden → **double navigation**

In TST the sidebar replaces the tabbar (the user hides the tabbar via userChrome.css).
Chrome/Chromium has **no API** to hide the tab strip (no `tabStrip` API; no such page in the docs),
no CSS hooks (Chromium has no `userChrome.css`), and the side panel header is not hideable
(Helium issue #2490 — an open request exactly about this).

**Consequences (accept, do not fix):**
- tabs are visible **both** in the tabbar **and** in the tree → position synchronization is mandatory
  (reordering in the panel = `tabs.move`, otherwise the UI lies);
- the panel header eats ~24–40 px of height + paddings (Helium #2490) → the design is denser than TST;
- "permanently shown UI" is unreachable: the user opens the panel.
**Mitigation:** `sidePanel.setPanelBehavior{openPanelOnActionClick:true}` + a shortcut;
in Helium — account for #386 (fallback opening paths). Helium 152 simplifies the panel position
(the `simplify-side-panel-position` patch), the paddings are smaller than in Chrome.

### G-05. `sidePanel.open()` only from a user gesture → **no auto-opening**

TST can "open the sidebar with F1" and live permanently. In Chrome `sidePanel.open()`
requires a gesture (116+). The regular equivalent of "F1":
`commands._execute_action` + `openPanelOnActionClick` (the action shortcut = open the panel).
**Loss:** you cannot programmatically open the panel "when a new tree appeared" (TST likes
auto-expansion); one has to settle for a badge/notification.

### G-06. No `menus.overrideContext` and no dynamic submenu in the tab context

TST B3 "show the tree commands in the native tab menu" is implementable (contextMenus `tab`,
see 3.5), **but**: a "pick the tree/tabs" submenu is not rebuilt dynamically when the menu opens
→ we fix 5–8 commands (Close Tree, Collapse, Expand, New Child,
Select All in Tree, Unload Tree, Mute Tree) + an option "Rebuild submenu"/`contextMenus.update()`
on `tabs.onActivated`. **Loss:** no TST menu in the panel **header**/in the window menu.

### G-07. Drag&drop: inside the panel — yes; outwards (detach) — barely

Inside the panel — plain HTML5 DnD + `tabs.move()` → **✅ fully** (including "solo tab vs
whole tree" as TST configures it).
Dropping **outside** the panel in Chromium: the browser offers no target for "drop tab into window
chrome", and the TST feature A4 (drop out → detach into a new window) relies on Firefox's drag-out
mechanics. Implementable only via a **button/menu item** "Move to New Window"
(`windows.create()` + `tabs.move(tabIds,{windowId})`).
**Loss:** physical mouse drag-out; dropping onto bookmarks/tabbar (in TST — "create link/bookmark").
**G-07b:** dropping a **link/URL onto a tab** (TST config_drop: "load to tab / open new child") —
inside the panel **✅** (dataTransfer), outside the panel — no.

### G-08. No `tabs.hide()/show()` → no "hidden tabs"

A Firefox feature (MDN `tabs.hide()`), absent in Chrome (0 in the Helium binary).
Consequence: the TST option "Show hidden tabs which are hidden by other extensions"
and the "switching groups via hiding" scenarios are not implementable.
**Replacement:** native `tabGroups.collapsed` (the group's tabs are hidden) — covers 80% of scenarios.
**Loss:** "invisible but alive" tabs outside groups; integration with group-switcher extensions.

### G-09. Multiselect: `tabs.highlight()` **and** `tabs.onHighlighted` exist → two-way synchronization

`tabs.highlight({tabs:[indices]})` (highlighting several) + **`tabs.onHighlighted({tabIds, windowId})`**
(the event of a changed selection set). That is better than I expected: the native multiselect
is **observable**. Limitations:
- `highlight()` takes **indices**, not ids → every call needs index mapping
  (cheap: the index = the position in the window, known from `tabs.query`/our model);
- in Chromium "highlighted" = "selected in the tabbar", it has no "selection without an active tab"
  in the familiar TreeTab sense (in Helium's vertical/horizontal layouts its
  semantics have to be verified);
- mass programmatic `highlight()` produce an event storm (each one → a panel redraw) →
  debounce + "suppression" of the back echo (the echo-suppression pattern, mandatory in
  `onMoved/onActivated` too, see 05 §consistency).
**Loss:** "Ctrl-click on a tab in the tabbar adds it to the tree selection" — implementable via
onHighlighted, but depends on whether the Chrome/Helium UI offers Ctrl-click multiselect
(in vanilla Chrome — yes, via drag-rubber-band/Ctrl-click). Requires verification in M2.
**Architectural decision:** our `Set<tabId>` is the source of truth for *our* bulk operations;
`highlight`/`onHighlighted` = a synchronized projection layer.

### G-10. Shortcuts: 4 suggested_key, Ctrl/Alt mandatory, no F1

See 3.6. **Loss:** ~50 TST commands with default keys (F1, F2, Alt+Up/Down,
Alt+Shift+←→) **are impossible as defaults** — only one per command, only Ctrl/Alt+…
**Mitigation:** `all_commands` (one listener catches everything the user assigned) +
the keyboard **inside the panel** (the full set of arrows/Enter/Esc — that is our "simulate
Up/Down/Left/Right" TST, FR-209) + a content-script intermediary for "browser without panel focus"
(requires `<all_urls>`: off by default, an option).

### G-11. No sending tabs between devices (Firefox Sync)

`sessions.getDevices()` reads devices; you cannot **write** a tab into someone else's session.
**Replacement (ours):** (1) exporting the tree to a QR (`readingList`? no — our own QR), (2) "Copy links",
(3) "Open in new window", (4) a shared file export via File System Access/`downloads`.
**Loss:** TST E3 in full (send to device / devices list / expire devices / filteredUrls).
**Potential 🔵Helium:** Helium has its own sync provider (issue #3134 "private sync coordinator")
— if an extension API appears, we add it later.

### G-12. Containers: Firefox `contextualIdentities` — not in Chrome; **present in Helium (a Brave port)**

- Vanilla Chrome: ⛔ (F1–F5 not implementable; F1 "container icon/colour" has nothing to read it from).
- Helium: 🟠🔵 containers **in the UI** (patches `containers/*`, settings, "open link in container",
  an indicator on the tab; `kContainers`×3 in the 152 binary). **Unknown whether an
  extension-facing `brave.containers`/analogue exists** — Brave has the API (`braveContainers`);
  in Helium one has to look in the binary/IDL. **Verify at M0** (probe: `!!chrome.braveContainers`,
  per-container fields of `chrome.tabs`).
- **Design decision:** a `ContainerProvider` layer with `none` (vanilla Chrome) and
  `helium-native` implementations (if M0 finds an extension-accessible containers API; in the 152
  binary the string `braveContainers` appears 0 times, so either there is no API or it is named
  differently → a measurement at M0 is mandatory). The F block turns on only if a provider is found
  (see 07 Q-06).

### G-13. The TST "group tab" (parent tab = group) vs native Chromium groups

TST A7/G2 — its own "group tab": a **real tab**, opened on `resources/group-tab.html`
(a page in the extension package) with the title "… and more".
In Chrome we **can** do the same: `tabs.create({url: chrome.runtime.getURL("group-tab.html")})`
→ a tab with our page = a parent tab. **✅**
The problem: such a tab has its own document (a light one), `tabs.reload` "reloads" it (TST
fixed that via `config_render` "render tree in group tabs"); and it lands in the native tabbar
as an ordinary tab (G-04).
Native Chromium groups (FR-600) — **✅** (3.4), but 1 group ≠ an arbitrary tree:
`groupId` is flat. **Loss:** "nested groups" (in TST a group-tab can sit inside a tree —
ours will be via our tree, not via native groups).

### G-14. "Sticky" / attach to tab bar edges → ⛔

Firefox-specific (sticking to the start/end of the tabbar + the container menu). Chrome has neither
an analogue nor "edges" as an entity (see G-04) → **W** (FR-117).

### G-15. Tab preview on hover (C4) — no capture of an inactive tab

Helium 152 has **no** `tabs.captureTab` (grep 0); only `captureVisibleTab` (the active one).
`chrome.debugger` (CDP `Page.captureScreenshot`) technically could, but: a
"the extension is debugging your browser" banner, + #2863 (Helium crash with CDP). → **defer**;
fallback — favicon + tooltip, an option `preview: off`.

### G-16. `sidebar_action` specifics of TST (C10, I7) → almost all of it is not needed

"Detect sidebar position" → `sidePanel.getLayout().side` (140+) **✅** (present in Helium 152);
"dialogs in sidebar" → we show our own dialogs in the panel **✅**; "shift tabs when sidebar
header height undetectable" — irrelevant (no Firefox sidebar header), except the panel header
(a fixed height, measurable as a CSS constant); the "privacy.resistFingerprinting" hacks —
not carried over.

### G-17. Performance at 300+ tabs (TST I4)

TST's Firefox optimizations (`<all_urls>` laziness, favicon pool, pre-render "pages")
are partly inapplicable. Ours: a virtual list (a ±40-row window), favicons via
`chrome.runtime.getURL("_favicon/?pageUrl=…&size=16")` — the endpoint exists in Chromium
(the string `_favicon` in the Helium 152 binary: 7 matches), but its behaviour (200/404, whether
host permissions are needed) **is measured at M0** (the probe already checks 2 URLs × 2 sizes);
favicon dedup in a `Map`, `requestAnimationFrame` batching of updates. **Metric NFR-01.**

### G-18. Localization / icons / i18n

TST's `_locales` 11 languages → we port ru+en (FR-704). Icons: SVG is supported in MV3
(Chrome 95+ for action icons? — **verify at M0**; if not — PNG 16/24/32/48).
TST I3 "simulate SVG icons via about:config" — not carried over (no Chromium bugs of the sort).

## 4.2. The full matrix (by ID from 01)

| TST | Feature | Chrome means | Status |
|---|---|---|---|
| A1 | owner→child | `tabs.onCreated` + `openerTabId`/`webNavigation` + our store (G-01) | ✅ |
| A2 | collapse/expand | our store + UI; panel events | ✅ |
| A3 | drag&drop inside | HTML5 DnD + `tabs.move` | ✅ |
| A4 | drop-out = detach | a "Move to New Window" button | 🟠 G-07 |
| A5/A6 | close/move parent policies | `tabs.onRemoved/onMoved/onAttached` + storage transactions | ✅ |
| A7 | group tab | `tabs.create(runtime.getURL('group-tab.html'))` | ✅ G-13 |
| A8 | max level, insertion positions | our store | ✅ |
| A9 | pinned zone | `Tab.pinned` | ✅ |
| A10 | multiselect | our `Set` + `tabs.highlight` + `tabs.onHighlighted` | 🟡 G-09 (two-way sync, the "highlighted" semantics depend on the layout) |
| A11 | indent/outdent, reverse | `tabs.move` | ✅ |
| A12 | tree recovery | storage + `Tab.sessionId` | 🟡 G-02 |
| A13 | out-of-view notifier, scroll | panel DOM | ✅ |
| A14 | duplicates | `tabs.query` + URL normalization | ✅ |
| A15 | warnings | panel modals | ✅ |
| A16 | sticky | — | ⛔ G-14 |
| A17 | successor focus | `tabs.update({active})` in `onRemoved` | ✅ (races — G-03) |
| B1 | panel context menu | our UI in the panel | ✅ |
| B2 | group menu | our UI + `tabGroups` | ✅ |
| B3 | menu in the tabbar | `contextMenus` context `tab` | 🟡 G-06 |
| B4 | New Tab button as…/long-press | the panel | ✅ |
| B5 | ~50 shortcuts | 4 suggested + `all_commands` + panel keys | 🟡 G-10 |
| B6 | progress "Highlighting tabs…" | the panel | ✅ |
| C1 | themes + browser theme | `theme.getColor()` (120+) | ✅ |
| C2 | user stylesheet | textarea + save/load | ✅ |
| C3 | tab search + "search this tab" | the panel + `chrome.search` | ✅ |
| C4 | tab preview | — (no captureTab) | ⛔→option G-15 |
| C5 | indicators (mute/discarded/frozen/sharing) | `mutedInfo`, `discarded`, `frozen` — present; **sharing (camera/mic/screen): absent from the extension API** (an internal `SharingInfo` is in the binary, not exposed) | 🟡 |
| C6/C7/C8/C9/C10 | long labels, a11y, sub-panel, logs, sidebar position | the panel / `getLayout` | ✅, C8 W(v1) |
| D1 | "Open as…" 7 triggers | `tabs.create` + heuristics (middle/Ctrl — only in the panel!) | 🟡: Ctrl/⌘-click **in page content** is not intercepted without an `<all_urls>` content script → some triggers are available only for tabs opened from our panel/from tabs |
| D2 | inherit container | G-12 | 🔵Helium |
| D3 | keep pending | `tabs.create(active:false)` + `tabs.discard()` immediately | ✅ (flash effect: the tab flickers loading → measurement in M2) |
| D4 | clipboard middle-click | `clipboardRead` + `navigator.clipboard` in the panel | ✅ (by consent) |
| D5 | tabs from bookmarks | `bookmarks.get()` + a title heuristic | ✅ |
| D6 | auto-group "Tabs from…" | time heuristics (a `Date.now()` window) | ✅ |
| D7 | from other apps / location bar | `webNavigation` + `tabs.onCreated` (no opener) | 🟡 (cannot reliably tell "from location bar") |
| D8 | reopen closed (+set) | `sessions.getRecentlyClosed/restore` | ✅ (restore will not return the tree → G-02) |
| E1 | bookmark tree | `bookmarks.create` | ✅ |
| E2 | open all as tree | `bookmarks.getSubTree` + `tabs.create(openerTabId)` | ✅ |
| E3 | send to device (Firefox Sync) | — | ⛔ G-11 |
| E4 | protocol handler | `runtime.onMessageExternal` + our UI | 🟠 |
| F1–F5 | containers | G-12 | 🔵Helium/⛔ |
| G1 | native tab groups | `tabGroups` (color/title/collapsed) | ✅ |
| G2/G3 | group tab / shift-drag group | G-13 + `tabs.group` | ✅ |
| G4 | group context menu | the panel | ✅ |
| H1 | an API for other extensions | `runtime.onMessageExternal` + `externally_connectable` | 🟠 W(v1) |
| H2 | sub-panel hosting | — | ⛔ (v1) |
| H3 | wiki snippets | documentation | ✅ |
| H4 | telemetry | **not ported** (NFR-04) | W |
| H5 | permissions on demand | `permissions.request()` | ✅ |
| I1 | OS-specific behaviors | `runtime.getPlatformInfo()` | ✅ (linux/mac/win branches) |
| I2 | accelerator key | our config (`navigator.platform`) | ✅ |
| I3 | about:config simulations | Chrome's native behaviour | W (not needed) |
| I4 | perf options | virtualization etc. | ✅ (a different implementation) |
| I5 | 11 locales | ru+en v1 | 🟡 |
| I6 | dblclick close | panel config | ✅ |
| I7 | shift-tabs / hidden tabs | G-08 | 🟡/⛔ |
| I8 | move to new window | `windows.create` + `tabs.move` | ✅ (G-07: without drag) |
| I9 | startup page / notices | a first-run page | ✅ |
| I10 | lock tree collapsed | our flag | ✅ |

## 4.3. Verdict

1. **The core (A1–A13, A17, B1–B4, B6, C1–C3, C5–C10, D1(partially), D3, D5, D8, E1, E2,
   E5, G1–G4, everyday I-features) is implementable.** That is ~90% of what people "use TST for daily".
2. **Not reproducible in principle (Chrome architecture):** sticky (A16), send-to-device (E3),
   hide/show tabs (G-08), hiding the tabbar/header (G-04), previewing an inactive tab (G-15),
   Firefox containers (F), menus.overrideContext, sidebar specifics (C10/I7 in their Firefox form).
3. **Critical for UX and requiring a deliberate user decision:** G-04 (double navigation:
   tabs in the tabbar + in the tree) and Q-03 (Helium's native vertical tabs = a competitor).
4. **Architecturally expensive:** G-01/G-02 (our own tree + our own persistence), G-03 (the engine in the SW),
   G-09 (multiselect), D1 (trigger heuristics).
5. **Helium bonuses:** containers (F partially), a compact panel, flyover disabled,
   native mute/hibernate/close-to-left in the tab menu (less to duplicate).
6. **Risk list:** #386 (the panel does not open on click), #1199/#2987 (slow start),
   #2863 (MV2+CDP), #2490 (the panel header). All of them are in the plan with checks (06 §M0).

## 9. G-19. Hiding the horizontal tabbar (a separate study per the user's request)

**Question:** can an extension hide the native horizontal tabbar so that only
our vertical list remains?

### 9.1. A direct API — no (verified empirically, not "by feel")

| What I checked | How | Result |
|---|---|---|
| `chrome.windows.update({tabStripVisible})` | the official `windows` reference downloaded, `grep -i tabStrip` | **0 matches** (the docs' API has no such parameter) |
| namespace `tabStrip` / API `tab_strip` | `strings` over `/opt/helium/helium`: `{"namespace":"…` → 143 blobs, 129 unique names verified; plus `grep -i tabStrip` | **neither** `tabStrip` **nor** `tab_strip` (only `tabStripIndex/Position/RightAlign` — appearance settings strings, not an API) |
| `windows.json` from chromium/src `chrome/common/extensions/api/` | downloaded from googlesource main, 18268 bytes | `tabStrip: 0` |
| the API file listing `chrome/common/extensions/api/` | googlesource listing, 113 files | no `tab_strip.*` files |
| `developer.chrome.com/docs/extensions/reference/api/tabStrip` | HTTP | **404** |
| `TabStripVisible` (1 match in the binary) | a byte dump around it | it is a **metric/UMA name**, next to `InfoBarVisible`, `SetNativeToolbar…Visible` — not an extension API |

Conclusion: in Chromium 152 (Helium 0.16.2.1) and in current main, extensions have **no way**
to hide/show the tabbar or the window header. `windows.create` only understands
`type`/`state`/`left/top/width/height/focused`, `frame` is absent from `CreateType`/`UpdateType`. Full stop.

### 9.2. What the browser actually offers (these are not extension capabilities, but settings an extension can only point at)

| Path | What it gives | Price | Available from the extension |
|---|---|---|---|
| **Helium → Settings → Appearance → Browser layout → Vertical tabs** (pref `helium.browser.layout` = `HeliumLayoutType::kVertical`) | the horizontal tabbar **disappears completely**, tabs move into a vertical panel on the left or right (`helium.browser.vertical_right_aligned`). That is exactly the UX TST provides in Firefox | two tab lists (the native vertical + ours) → see Q-03; our extension becomes "the second column" | no; an instruction only (or see 9.4) |
| ↳ **collapse the native vertical strip** (`helium.browser.show_vertical_tabs_collapse_button`, pref `vertical_tabs.collapsed_state`, width `vertical_tabs.uncollapsed_width`) | the native list can be **collapsed to icons/zero** and expanded on hover → our extension becomes the main list, the native one stays as emergency access | the collapse button must be enabled; the state is remembered per profile | no (the same restriction) |
| **Helium Zen Mode** (`helium.browser.zen_mode`) | the top chrome strip hides and slides out on hover; pin — `Ctrl+Shift+L` (`IDC_TOGGLE_ZEN_MODE_TOP_CHROME_PIN`) | the strip comes back on hover; zen mode needs the vertical mode for tabs to be visible | no; the shortcut is assigned by the browser |
| **an `--app` window** (`windows.create({type:'popup'})`) | a window with no tabbar | tabs are lost, extensions work limitedly in the window, a new `windows.create` does not accept `frame:'none'` | a partial replacement is not needed (forbidden by FR-000 as the main UI) |
| Kiosk / `--kiosk` | no chrome | not ok | no |

### 9.3. What we definitely won't achieve (fixed as W so we don't come back to it)

- hiding the **header of the side panel itself** (its title/close button) — Helium has an open
  issue #2490 about shrinking/removing the panel chrome; unavailable from an extension;
- removing the "native tabbar" in a Chromium build without the vertical mode;
- making the panel **wider** or making it stick to the edge (G-14).

### 9.4. The only legitimate "almost-automatic" path (M0 check, priority C)

1. `chrome.settingsPrivate` — **present in Helium** (the `settingsPrivate` namespace was found in
   the IDL), but it is a **private API**: available only to extensions with flags
   (`--enable-extensions` + an `id` from a whitelist / dev extensions) → **unusable** for a normal
   install. M0 check: whether `chrome.settingsPrivate` exists on the `chrome` object for an unpacked
   extension without special flags (we expect `undefined`).
   Were it available, the task would reduce to
   `settingsPrivate.setPref('helium.browser.layout', …)`.
2. Custom Helium accelerators (`helium.browser.custom_accelerators`) — the user assigns
   the layout switch to a key **once**; the extension provides a `helium://settings` link
   and a hint. That is not automation, but it is one click for life.

### 9.5. Verdict

The technical ability to **hide the horizontal tabbar does exist — via browser means**
(Helium: vertical layout + Zen mode). The ability to **do it from an extension is absent**
and will not appear without a browser patch. Therefore:
- our extension must "live well" in both layouts (native vertical tabs
  on/off) — see Q-03 and FR-213;
- in onboarding (FR-701) and in options (FR-700) we make a "tabs only" screen with an
  instruction and a link to the settings (M);
- automatic switching — only if M0 shows an available legitimate API (C).

## 10. G-20…G-22. Deliberately excluded from v1 by the user (not "later", but "out of scope")

So that these lines don't look like "we forgot": they were removed by the decision of 2026-12-13 (02 §0').

| ID | Area | What we lose | What it would be if we brought it back |
|---|---|---|---|
| G-20 (S-1) | Containers | F1–F5: container icon/colour, selector, manager, inheritance along the tree, Container Bookmarks | Firefox: `contextualIdentities` (not in Chromium). Helium has a ported container UI from Brave, but **the extension API `braveContainers` is absent from the 152 binary (0 string matches)** → even if we wanted to, there would be nothing to hook onto, plus an off-spec divergence from the Chrome Web Store |
| G-21 (S-2) | Localization | TST's 11 locales, `_locales/*`, `chrome.i18n` | `_locales/en/messages.json` + `chrome.i18n` — trivial, but it bloats v1 and the tests; we keep one strings module so that bringing it back is mechanical |
| G-22 (S-3, S-4, S-5) | User CSS, performance/rendering modes, cross-device sharing | C2 (user stylesheet + save/load), I4 (pre-render pages, favicon sharing, cache/accelerate toggles), I6/I7 exotic cases, E3-send / `sessions.getDevices` | user CSS: `chrome.runtime.getURL` + a `<style>` with a sanitiser; perf modes: ours are the `config/perf.ts` constants; device-share: Chrome has no sending API at all (G-11), so it is also unavailable |

For all three: **no code, no stubs in the UI, no "coming soon"**. The only place
they are mentioned is this file and `CHANGELOG`/`docs/SCOPE.md` in the repository.
