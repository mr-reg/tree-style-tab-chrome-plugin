# 05. Architecture

## 5.0. Invariants (what must not be violated by any implementation)

1. **The source of truth is our tree in the SW store**, not `openerTabId` (G-01).
   The native `openerTabId` we **set** (`tabs.create` + `tabs.update`, the same window)
   as a projection of the tree: it is free, needed for restore/compatibility with native
   behaviour, but unusable as the tree (it disappears together with the parent).
2. **The panel is a thin client**: render + input; no business logic in the panel (G-03).
3. **Every mutation goes through a single `TreeStore.apply(op)`** with a journal (NFR-03);
   direct `chrome.tabs.*` calls from the UI are forbidden (except read-only).
4. **Echo suppression is mandatory** for `onMoved/onActivated/onHighlighted/onUpdated`:
   every transaction is tagged `origin="self:<txnId>"`, incoming echo events are dropped
   by a "suppression window" (50–300 ms, adaptive).
5. **Only one global panel instance** (`setOptions` without `tabId`) — otherwise it is
   recreated on tab change (FR-101).
6. **MV3-consciousness**: no "keepalive" hacks; everything that survives the SW's death
   lives in `chrome.storage` (G-02/G-03).
7. **Feature-detection instead of version checks**: `typeof chrome.tabs.createSplit === "function"`,
   the presence of `chrome.braveContainers`, etc. (Helium 152 vs 159 vs Chrome).
8. **Licensing cleanliness**: TST is MPL-2.0. Porting TST *code/localization strings* makes our
   files MPL-derivative. Decision: **clean-room** — the logic and strings are written from scratch,
   the ideas/feature structure come from the research (see 07 Q-10).

## 5.1. Components and boundaries

```
┌────────────────────────── Helium (Chromium 152+) ──────────────────────────┐
│                                                                            │
│  Service Worker (MV3, "brain")                                             │
│  ├─ core/    TreeStore, TreeModel, TreeOps, TransactionLog, PolicyEngine   │
│  ├─ sync/    TabWatcher (tabs/windows/tabGroups events), EchoSuppressor,  │
│  │           TriggerClassifier (who opened it: link/middle/ctrl/bookmark/app) │
│  ├─ persist/ SnapshotStore (storage.local), SettingsStore (storage.sync),  │
│  │           SessionRecovery (sessionId ↔ tabId), BackupRotator (alarms)   │
│  ├─ api/     CommandRouter (panel→SW), ContextMenus, Commands, ActionBadge│
│  ├─ feat/    GroupTabHost, NativeGroups, BookmarksTree, ShareLinks,       │
│  │           TabsOnlyMode(FR-213), DedupeTabs, SessionIO                    │
│  │           ContainerProvider(none|helium), SearchEngine(chrome.search)   │
│  └─ panel/   PanelHub (a port channel to the panel, events→panel)          │
│           ▲                       │                                        │
│           │ chrome.* events        │ runtime.Port "treetab.panel"          │
│  ┌────────┴────────┐   ┌───────────▼────────────────────────────────────┐  │
│  │ chrome.tabs/…   │   │ Side Panel (panel.html) — "view"               │  │
│  │ windows/… API   │   │  TreeView(virtualized) │ Filter │ DnD │ Menus   │  │
│  └─────────────────┘   │ BulkBar │ Settings(inline) │ str(en) │ a11y   │  │
│                        └────────────────────────────────────────────────┘  │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Options page (settings, export/import) · group-tab.html (tab=group)   │  │
│  │ newtab-action.html (popup of the new tab button) · logs.html (debug)   │  │
│  └──────────────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────┘
```

`group-tab.html` — an extension page in the role of a **parent tab** (TST A7):
when opening `tabs.create({url: runtime.getURL("group-tab.html#<nodeId>")})` the tab
shows the group title; its "children" live in our tree; clicking the row in the panel
moves focus to that tab. The `renderTreeInGroupTab` option (I7) draws a mini-tree.

## 5.2. The data model

```ts
type NodeId = number;                 // stable id = tabId (tabs) | NEGATIVE (virtual group-tabs)
interface Node {
  id: NodeId;
  parentId: NodeId | null;            // null = root (the pinned zone — a separate flag)
  kind: "tab" | "group";              // group = a real tab with group-tab.html (G-13)
  collapsed?: boolean;                // the collapsed state of the branch
  lockedCollapsed?: boolean;          // I10 lock-collapsed
  groupMeta?: { title?: string; autoTitle?: string; color?: GroupColor;
                nativeGroupId?: number; closeWhenChildless: boolean };
  createdAt: number; lastActiveAt: number;
  fingerprint: string;                // normalized URL for dedupe/recovery (A14/G-02)
  sessionKey?: string;                // Tab.sessionId (for restoration, G-02)
  containerId?: string;               // 🔵Helium Containers (G-12), undefined in Chrome
}
interface WindowTree { windowId: number; roots: NodeId[]; order: Map<NodeId, number>; }
interface TreeState {
  version: 1;
  byWindow: Map<number, WindowTree>;
  nodes: Map<NodeId, Node>;
  updatedAt: number;
}
```

Integrity rules (checked by asserts in dev mode + by tests):
-acyclicity (no cycles), all `parentId`s exist, `roots` = "not children",
`order` agrees with `tab.index` (a divergence → "fix-up" A6),
every live `tabId` is present in the model within ≤ 1 event loop cycle.

## 5.3. The operation journal (the single point of mutation)

```ts
type Op =
 | { t:"link",   tabId:number, parent:number|null, index?:number, why:"opener"|"middle"|"ctrl"|"bookmark"|"panel"|"app"|"drop" }
 | { t:"unlink", tabId:number, mode:"liberate"|"promote-first"|"promote-all" }
 | { t:"closeTree", ids:number[] } | { t:"collapse", id:number, value:boolean, recursive?:boolean }
 | { t:"move",   ids:number[], parent:number|null, index:number }
 | { t:"replaceWithGroupTab", parentId:number, snapshotId:string }
 | { t:"reparentForRestore", map:Record<NodeId,NodeId> }
 | { t:"fixup",  added:number[], removed:number[], moved:number[] };
```

`TreeStore.apply(op)`:
1. pure validation → `TransactionLog.push({txnId, op, ts})`;
2. mutation of the in-memory model;
3. scheduling of **side effects** into a `chrome.tabs.*` queue (batched `tabs.move([])`,
   `tabs.remove([])`, `tabs.group`, `tabGroups.update`, `tabs.highlight`);
4. a debounced snapshot into `SnapshotStore` (≤2 s);
5. broadcasting a `delta` to the panel (only the touched nodes, not the whole tree).

Effects execute with `echo.register(txnId)`: expected echo events are marked
"ours" and do not spawn new operations (protection against "drain the swamp").
On a failure (exception, SW death) the journal allows **redoing** the idempotent steps.

## 5.4. TriggerClassifier: "by what was the tab opened" (D1, the thinnest layer)

Chrome does not tell you *how* a tab was opened. Classification (in priority order):

| Signal | Source | Accuracy |
|---|---|---|
| opened from the panel (our button/command) | our `tabs.create` call with a tag → "panel" | 100% |
| `createProperties.openerTabId`/native opener | `tabs.onCreated{tab.openerTabId}` | high |
| target=_blank / window.open without an opener | `webNavigation.getAllFrames(sourceTabId)` in `onCreated`/`onCompleted` | high (requires `webNavigation` + host permissions for non-our pages) |
| a link click with Ctrl/Cmd | a content script (only with optional `<all_urls>`, by consent) | medium |
| middle-click / Ctrl-click **inside the panel** | our DOM events | 100% |
| "many tabs at once" (from bookmarks/sessions/Firefox-View analogues) | a time window (ms debounce) + `bookmarks` (title) | medium |
| "from the address bar / from another application" | no opener + `url` is not ours | low (in TST it is also a heuristic) |

The classifier returns `(parentCandidate, triggerKind, confidence)`;
`PolicyEngine` decides per the "Open as…" setting (D1) with the rule:
`confidence < 0.6 && policy=="independent"` → an independent root (we don't guess).

## 5.5. Persistence and recovery (G-02)

- `SettingsStore` — `chrome.storage.sync`, split into keys ≤ 8 KB (`settings.tree`,
  `settings.appearance`, `settings.dnd`, `settings.policies.*`); the limit is 512 keys.
- `SnapshotStore` — `chrome.storage.local` (10 MB; above 4 MB we ask for `unlimitedStorage`):
  `tree.v1` = a serialized `TreeState` + `tabFingerprints`.
- `BackupRotator` — `chrome.alarms` (period ≥ 30 min) → `backup.<ISO>` in local (7 of them,
  rotation) + an export to a file (`chrome.downloads` / File System Access).
- **Startup/Recovery** (`runtime.onStartup` | `onInstalled`):
  1. `tabs.query({})` (all windows) + `tabGroups.query({})`;
  2. matching by `Tab.sessionId` (the primary key, survives a restart);
  3. fallback matching: `fingerprint` + `lastAccessed` + `index` (greedy, forbidding
     "one snapshot node → two tabs");
  4. unmatched tabs → roots, in their original order (A6 fix-up);
  5. "Try to recover tree structure" (TST config_try) — a separate command that shows
     "restored N" / "nothing found".
- **Reopen Closed (D8):** `sessions.getRecentlyClosed` → `restore()` → new `tabId`s →
  `reparentForRestore` by `sessionKey` from the snapshot.

## 5.6. The panel (view)

- **A virtualized flat list** of rows: `rows = flatten(visible)`; rendering a window
  `[i-8, i+40]` with a fixed row height (24 px, compact mode 20 px);
  indent = `min(depth, maxLevel) * indent` (A8); "+N more" for collapsed ones.
- **Resynchronization via deltas**: the SW sends `{type:"delta", ops:[...]}`; the panel applies
  them incrementally; on a gap/port disconnect — `fullSnapshot` + "Highlighting tabs… %" (B6).
- **Keyboard (FR-209, the replacement for G-10):** `role="treegrid"`, Up/Down = the next visible,
  Left = collapse/focus parent, Right = expand/focus first child, Enter = activate,
  Space = toggle select, Ctrl+A = select-all-within-a-level, Ctrl+I = invert, Delete = close,
  F2 = rename group, `/` = filter. That is the native replacement for TST's "simulate Up/Down/Left/Right".
- **DnD:** our own drag image (not a native tab drag, G-07): inside the panel — full;
  "beyond the bounds" — we show a hint button "Move to New Window" (not a mouse gesture).
- **Multiselect (G-09):** a local `Set`; syncing outwards via `tabs.highlight`
  (index mapping), receiving via `tabs.onHighlighted` with echo-suppression.
- **Performance (NFR-01, G-17):** favicons via `_favicon/?pageUrl=…&size=16`
  (verify at M0), a cache + `Map` dedup; batching in `rAF`; no synchronous `chrome.tabs.get`
  in the render loop (only a snapshot from the SW).
- **Theme (C1):** `chrome.theme.getColor()` → CSS custom properties
  (`--bg,--text,--accent,--group-*`), 2 built-in themes (Proton-like + High Contrast),
   automatic colours from `chrome.theme`. **User CSS is out of scope (S-3)**: we do not
   accept user CSS, theme tokens are the only way to restyle the UI.
- **Position (C10/G-16):** `sidePanel.getLayout()` (140+) → the `.side-left/.side-right` class.

## 5.7. The panel ↔ SW protocol (single, typed)

```ts
// panel → SW ( commands )
{ c:"ready", panelId } | { c:"activate", tabId } | { c:"create", as:"child"|"sibling"|"independent",
   at:"top"|"end"|"recent", url?, container?, active:boolean }
| { c:"close", ids:number[], scope:"tab"|"tree"|"descendants"|"others" }
| { c:"collapse", ids:number[], recursive:boolean } | { c:"mute"|"unload"|"reload", ids:number[] }
| { c:"move", ids:number[], target:{parent:number|null, index:number} }
| { c:"select", ids:number[] } | { c:"groupTab", op:"create"|"rename"|"color"|"ungroup"|"close" }
| { c:"nativeGroup", op:"create"|"update"|"collapse", groupId, ... }
| { c:"bookmark", ids:number[], folder:string, nameTemplate:string }
| { c:"export", kind:"json"|"links"|"qr", ids:number[] } | { c:"restoreClosed", n:number }
| { c:"settings", patch:{...} } | { c:"command", name:string, ctx:{tabId,ids} }
| { c:"query", kind:"snapshot"|"logs"|"devices" }
// SW → panel ( events )
{ e:"snapshot", state:TreeState, caps:Capabilities }
| { e:"delta", ops:[...] } | { e:"selection", ids:number[] } | { e:"active", tabId }
| { e:"toast", level, text, actions?:[...] } | { e:"confirm", id, text, list?:string[], timeoutMs }
| { e:"progress", stage:"tabs"|"groups"|"bookmarks", done, total }   // B6
| { e:"caps", caps } | { e:"panelLayout", side:"left"|"right" }
```

`Capabilities` is computed **at SW startup by feature-detection** and determines which features
are enabled (splitView, containers, captureTab, `theme`, `onHighlighted`). The panel does not guess.

## 5.8. Consistency with the outside world (TST A6 "fix up tree")

| External event | Reaction |
|---|---|
| `tabs.onCreated` | TriggerClassifier → `link` (or a root) |
| `tabs.onRemoved` | PolicyEngine "closed parent" (5 policies) → `unlink`/`closeTree`/`replaceWithGroupTab`; successor focus (A17) |
| `tabs.onMoved` | reconciling `order`; if the parent moved away — children follow per policy (G-04: tabs in the tabbar = the real order) |
| `tabs.onAttached/onDetached` | moving a subtree between `byWindow`s; "tree crossing windows" is forbidden (a policy) |
| `tabs.onUpdated (pinned)` | moving into the pinned zone (A9) |
| `tabs.onUpdated (groupId/discarded/frozen/mutedInfo/pendingUrl/favIconUrl)` | C5 indicators, native groups G1 |
| `tabGroups.onUpdated (collapsed)` | collapse ↔ tree sync (FR-601) |
| `tabs.onHighlighted` | selection (G-09) |
| `windows.onRemoved` | cleaning `byWindow` + snapshot |
| `webNavigation.onCompleted (frame with source)` | refining the parent (low confidence → we only append, never rebuild) |
| a competing extension (uBlock etc. don't touch tabs; a foreign tab-manager) | a `fixupMode: "auto" \| "keepHidden"` option (config_fixup) |

## 5.9. Dangerous places (designed in advance)

1. **The "closed the parent → Chrome closed the children itself" race** (with
   `tabs.remove([parent, ...kids])` Chrome closes in a batch; our "promote first child"
   policies conflict with the automatic order).
   Decision: **forbid parallel mutations** — a `Mutex` per window transaction,
   a batched `remove` with an explicit list; before closing, "promote" = first `tabs.move`
   the children, then `tabs.remove` the parent.
2. **A `tabs.highlight` storm** (G-09) → a queue + a 30 ms debounce + echo-suppression.
3. **SW death mid-transaction** → the journal + idempotent effects + `onStartup` resume.
4. **300 tabs + a slow Helium start** (#1199) → the panel shows a "skeleton" and
   finishes drawing as snapshot parts arrive; no blocking `await` at startup.
5. **The panel is closed while tabs change** → the delta journal accumulates in a ring buffer
   (the last 2000 ops) + snapshot compaction; on opening the panel — `fullSnapshot`.
6. **`_favicon` unavailable/requires permissions** (an M0 check) → fallback: `chrome.tabs`
   without favIconUrl + a placeholder icon (we don't ask for `<all_urls>` for the sake of icons).
7. **Helium #386** (the panel does not open) → the panel has an "open" button, the action has
   `openPanelOnActionClick`, and the context menu has "Open TreeTab panel".
8. **Split view (155+)**: a tab in a split has special geometry (`splitViewId`);
   while it is absent (Helium 152); once it appears: show it as a "par" in the row and
   do not complicate the tree.

## 5.10. Testability (NFR-07)

- `core/` is **pure** (no `chrome.*`): a `TabGateway` is injected (an interface of 6 methods:
  `create/move/remove/update/query/groups`). → unit tests on `node:test`: policies,
  flatten, fix-up, recovery by sessionId, classifier heuristics.
- `sync/` — tests over an "event tape" fixture: a tape of Chrome events → the expected deltas.
- e2e — `chrome --load-extension` + CDP; **important**: in Helium CDP-attach to an
  extension page does not work (03 §3.13) → e2e runs on **vanilla Chrome/Chromium**
  (CI), and **Helium** is checked with a manual checklist + the extension's log (the SW writes
  into `logs.html` + a POST trace into a local sink in dev mode).
- metrics: a perf benchmark "300 tabs, 5 levels" (a tab generator) — we record
  the first paint, the time of "close parent", of "collapse all".

## 5.11. Repository layout

```
treetab-chrome/
  docs/            (= these 0X-*.md, we will move them when code starts)
  src/
    manifest.json  (MV3)
    core/          tree-model.ts tree-store.ts tree-ops.ts policies.ts
                   flatten.ts invariants.ts transaction-log.ts
    sync/          tab-watcher.ts trigger-classifier.ts echo-suppressor.ts gateway.ts
    persist/       snapshot.ts settings.ts recovery.ts backups.ts export-import.ts
    feat/          group-tab.ts native-groups.ts bookmarks-tree.ts share.ts
                   container-provider/{none,helium}.ts search.ts
    api/           commands.ts context-menus.ts action.ts panel-hub.ts options-hub.ts
    panel/         panel.html panel.css view/{list,row,dnd,menus,filter,bulk}.ts
                   a11y.ts strings.ts theme.ts perf-cfg.ts
    pages/         options.html group-tab.html logs.html first-run.html
    strings/       en.ts   (the only language in v1 — S-2)
  test/            unit/ fixtures/ e2e/ perf/
  scripts/         make_crx.py  probe/  gen_tabs.py
```

`scripts/probe/` already sits in the repo as `probe/` (an environment check) — it will come in
handy at M0.
