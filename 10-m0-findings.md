# 10. M0 — measurements in live Helium (Chromium 152.0.7977.64, 2026-12-13)

Everything below is **measured automatically**: `probe/` is loaded by chromedriver 152 into an
isolated profile, the service worker is woken by a regular page via `externally_connectable`
(no manual clicks needed; script: `python3 probe/sink.py` + `python3 scripts/drive_probe.py`).
Raw results: `probe/results.json` (keys `sw:boot`, `sw:installed`, `sw:external`).

Victory over the M0 blocker (Q-11 closed): no CDP to extension pages is needed —
a page at `http://127.0.0.1:8791/trigger` sends `chrome.runtime.sendMessage(extId, …)`,
which wakes the SW; the probe result is posted back to the sink; progress is visible in `document.title`.

## 1. Confirmed ✅ (what we can build on)

| Fact | Value |
|---|---|
| `sidePanel`: getLayout / close / open / setOptions / onOpened / onClosed | **all present**; `getLayout()` = `{side:"right"}` |
| `tabs` events | onCreated, onRemoved, onUpdated, onActivated, onMoved, onAttached, onDetached, onReplaced, **onHighlighted**, onZoomChange |
| `contextMenus` `contexts:["tab"]` | **accepted** (FR-302 is doable) |
| `tabs.update({openerTabId})` | **accepted** — re-parenting works (G-01 refined) |
| `tabs.create({openerTabId})` | works |
| `sessions.getRecentlyClosed` | works (returned 3 entries) |
| `tabGroups` | get/move/query/update + onCreated/onUpdated/onMoved/onRemoved |
| `windows.create({type:"panel"})` | "works", but the type mutates into **popup** (G-07 confirmed) |
| `windows.create({tabIds})` | **reject** (Unexpected property) — a window with selected tabs is impossible |
| `windows` props | alwaysOnTop, focused, height, id, incognito, left, state, tabs, top, type, width — **neither frame nor tabStrip** |
| `tabs.query({})` over 6 tabs | 0.7 ms — a full sweep is cheap, "children of X" via a sweep is acceptable |
| storage quotas | local 10 MiB, sync 100 KiB (item 8 KiB, 512 items) → **settings in sync, tree in local** |
| `command onCommand` listener, `readingList`, `search`, `offscreen`, `scripting`, `system.*`, `history`, `tabCapture` | present in the MV3 chrome object |

## 2. Refuted / not as stated in 03 (corrections folded into the 11-decisions)

| Claim in 03/04 | Fact (measurement) |
|---|---|
| **`chrome.theme` = 120+ ("follow the browser theme", FR-204)** | **NOT in Helium 152**: `undefined` even with the `theme` permission declared; 0 blobs `{"namespace":"theme"}` in the binary (checked across all 129 namespaces). → automatic browser-theme colours are unreachable; we stay with 2 built-in themes + `prefers-color-scheme` |
| "`favIconUrl` is present on tabs" | a real loaded page (example.com, status=complete) has **no** such field (is `tabs`+host needed? no: the field appears only with Firefox's `favicon` permission; in Chrome a tab never gives it up) → icons only via `_favicon/` or a `pageUrl` heuristic |
| `_favicon/?pageUrl=…` works (G-17) | **fetch() fails** (`ERR Failed to fetch`) from the SW even with `<all_urls>` in host_permissions. → icons: load them as `<img>` in the panel DOM (no fetch from the SW), or `chrome-extension://…/_favicon/` from the panel page context; must be verified in M2 with a dedicated test |
| `Tab.sessionId` for matching after restart (G-02) | **no `sessionId` field on tabs in 152** (neither on about:blank nor on a real page) → matching after restart relies only on (windowId heuristic, index, url, lastAccessed). This rolls back part of the tree-restoration plan: we need a stable key (url + order + lastAccessed) and an "unsure" state |
| `Tab.lastAccessed` | present (number) ✅ but the field is also there for about:blank — usable |
| `splitWithTabId` "will 152 accept it?" | reject Unexpected property (as expected) |
| `tabs.createSplit/unsplit/captureTab/hide/show/label/mute` | **absent** (clarification: no `mute` — only `update({muted})`) |
| `settingsPrivate` (route to auto-switching the layout, FR-213(c)) | **undefined** for a regular extension — as expected; switching the tabbar from the plugin is definitively impossible |
| Helium Containers API (G-12/G-20) | `braveContainers` undefined — "nothing to play with", closed definitively |
| `tabStrip` API | undefined — G-19 confirmed by direct measurement |
| `sessions.getDevices()` | returned `[]` (no account), the API exists; not used (S-5) |

## 3. What M0 has not closed yet

1. **`commands` firing (suggested_key)** — the listener is registered, but in
   headless-new accelerators are not routed (WebDriver `actions` send keys to the
   renderer, while hotkeys live in the browser process). Needs 4 key presses in
   headed mode (`python3 scripts/drive_probe.py --seconds 20 --headed`, then Alt+Shift+J/K/L/M,
   watch `curl 127.0.0.1:8791/status` → `sw:command:*`). Low risk, the check takes 1 minute.
2. **`_favicon/` from the panel DOM** (item above) — moves to the very start of M2 as its first test.
3. **The real panel as a panel** (not as a tab): checking width/focus/DPI — also a
   headed check; in headless the panel cannot be opened (`sidePanel.open` requires a gesture).
4. `Tab.frozen` — the field exists (boolean) ✅ but the behaviour of the Helium patch
   infinite-tab-freezing was not tested.

## 4. Impact on the architecture (details in 11-review-decisions.md)

- **FR-204 degrades**: no "browser theme colours" in Helium — our own theme, 2 of them
  + `prefers-color-scheme`. In regular Chrome `theme` does exist — but we keep a single code path.
- **G-02 (recovery) got worse**: without `sessionId` matching works only by url/order; we need
  to design a "soft" restoration (a partial tree is better than an invented one).
- Icons: decide in M2 by measuring `_favicon` from the DOM (`<img>`), fallback — letter tiles.
- Everything else in the core (tree, panel, menu, groups) is confirmed, the M1–M4 plan stands.
