# 06. Implementation plan (stages M0–M6)

Estimates are **estimates**, not measurements: "clean hours" for one person working
continuously, including debugging in Helium (which costs more than in Chrome: #386/#1199/#2863).
The v1 volume (M0–M4) ≈ **90–140 h**; M5–M6 (polish + parity) ≈ **+60–90 h**.

## M0 — Probes in the live environment (do not start coding without this) · 8–14 h

Goal: turn "from the docs + a binary grep" into **measured** facts about Helium 152.

A starting point is already in the repo: `probe/` (an MV3 extension: side panel + SW + all the
permissions we care about), `sink.py` (a sink on 127.0.0.1:8791), `scripts/cdp_eval.py`,
`scripts/make_crx.py` (packaging into `.crx`, the `Cr20` format).

What M0 groundwork already established (observations):
- the extension **loads** into Helium 152 via `--load-extension` (id
  `omeodpkkahdkjenaphkjnpkbboladghd`, an entry in `Default/Preferences`);
- CDP-attach to `chrome-extension://…/panel.html` **does not work** (the target is created,
  `Runtime.enable` stays silent), `--headless=new` does not start the extension;
- a `.crx` does not install from the CLI (the window appears, the panel does not).

Remaining M0 steps (needs 1 manual click in your GUI, ~2 min + 6–12 h of analysis):
1. Open the probe panel (or `chrome://extensions` → Inspect views → service worker)
   so that the SW comes up and posts `probe_results.json` to `sink.py`.
2. Record the **actual** surfaces: `sidePanel.*` (incl. `getLayout/close/onOpened`),
   `tabs.*` (`onHighlighted`, `createSplit`, `captureTab`, `hide`), `sessions.*`
   (is `setTabValue` present in the Helium patches?), the contextMenus context `tab` (does it
   really appear in the Helium tab menu), the presence of `chrome.braveContainers` (the Helium
   Containers API), the availability of `_favicon/`, `Tab.sessionId`, `Tab.lastAccessed`.
3. Shortcut check: 4×`suggested_key` + `all_commands` in Helium (the docs promise it,
   Helium may cut it).
4. Panel check: click on the icon → does it open? (repro #386 on 0.16.2.1),
   `sidePanel.open()` from the context menu, `getLayout().side` when the panel is moved,
   the `storage` quotas.
5. Take the panel header/padding measurements (for the design: FR-200 row height, C10).
6. Record whether `chrome.tabs.onHighlighted` actually fires in Helium.
7. **The layout for FR-213:** is changing `helium.browser.layout` available from the extension
   (we expect NO: `settingsPrivate` is a private API) → if not, FR-213 = instruction + Zen mode.

Artifacts: `probe/results.json`, `docs/M0-findings.md` (what of 03/04 is confirmed/refuted).
Metric: 100% of items 2–7 have a "yes/no/version" answer, nothing "probably".

## M1 — The tree core (no UI) · 20–30 h

- `core/` (model, flatten, invariants, `TreeStore.apply`, the journal) + unit tests;
- `sync/TabWatcher` + `TriggerClassifier` v1 (opener/panel/webNavigation) + `EchoSuppressor`;
- the close/move parent policies (5 modes) + successor focus (A17) + fix-up (A6);
- `persist/SnapshotStore` + `SessionRecovery` (sessionId + fingerprint fallback) (G-02).
- Acceptance (tests, without a browser + e2e on vanilla Chrome in CI):
  - 500 tabs, 6 levels: all invariants survive 10k random operations;
  - "close the parent" in all 5 modes → the expected tree and the expected tab order;
  - a browser restart → ≥95% of links restored over 200 tabs (a metric over a real run).

## M2 — The panel: rendering + basic interactions · 25–35 h

- `side_panel` + `PanelHub` (port, snapshot/delta), a virtual list, favicons,
  the pinned zone (A9), collapse/expand (A2), activation, multiselect (A10, G-09),
  the panel context menu v1 (B1: close tree/descendants/others, new child/sibling,
  reload/mute/unload, duplicate, reopen closed), the New Tab button as… (B4/D1),
  the keyboard (FR-209), filter/search (FR-203), a theme via `theme.getColor()` (FR-204),
  the panel position via `getLayout()` (C10), icon + badge (action).
- The NFR-01 perf benchmark (300 tabs, 2 windows) — we record the numbers in `docs/perf.md`.
- Acceptance: in Helium the panel is open, the tree lives while the panel is closed; 300 tabs
  paint in ≤300 ms; a shortcut opens the panel; a delta stream without full re-renders.

## M3 — Drag&drop, groups, "group tab" · 18–28 h

- DnD inside the panel: solo/whole tree, child/sibling, reorder (A3/A4-inside, G-07),
  dropping a link onto a tab (G-07b), drop-to-pin;
- "Move to New Window" (I8: `windows.create` + `tabs.move(tabIds)`);
- native groups (FR-600: color/title/collapsed, creation by drop, a group menu) + FR-601;
- `group-tab.html` (A7/G-13): title, auto-title, "close when childless", a mini-tree option;
- auto-grouping "and more" (A15/F1-partially, FR-115) with a time threshold;
- warnings (FR-114: close N, close with descendants, a list + a timeout).
- Acceptance: the TST scenarios "drag child out to sibling", "drag parent = tree",
  "drop a URL onto a tab" behave as in TST (compared against Firefox on the same gestures).

## M4 — Bookmarks, sessions, export, settings · 18–25 h

- `bookmarks`: "Bookmark this Tree/Tabs" + a name template (FR-500, E1);
  "Open All as a Tree" from a folder (FR-501/E2); "tabs from bookmarks" (D5);
- sessions: export/import/merge (FR-502), backup rotation via `alarms` (FR-503),
  "Reopen Closed Tab(s)" + restoring the set (FR-405/D8) with re-attachment by sessionId;
- share: Copy Links, **QR** (FR-505; our own QR generation, no CDN), "Open in new window";
  cross-device exchange — we do NOT do it (S-5);
- the settings page (FR-700) with all sections, settings export/import (FR-303),
  strings in `en` only (FR-704/S-2), first-run (FR-701) explaining G-04, Q-03 and with
  a "tabs only" screen (FR-213: the layout instruction + Zen mode);
- lazy permissions (`bookmarks`, `clipboardRead`, `<all_urls>` for the Ctrl-click heuristic) (H5/NFR-05).
- Acceptance: "Bookmark tree → Open All as a Tree" yields the same tree; export/import
  across 2 Helium profiles; 7 backups rotate; settings stay within the sync quotas.

## M5 — Parity polish (S priorities) · 25–40 h

- `contextMenus` context `tab` (FR-302) + a "rebuild submenu" policy (G-06);
- `commands`: 4 defaults + `all_commands` + an "assign them yourself" screen (FR-300/G-10);
- max level + "+N more" (FR-111), reverse tabs, indent/outdent (A11);
- deduplication "Close Duplicate Tabs" (FR-116/A14);
- `readingList` (FR-507), `chrome.search` (C3), `idle`, frozen/discarded indicators (C5);
- logs/debug screen (FR-211), animations/reduced-motion — one checkbox (FR-208/S-4);
  user stylesheet — we do NOT do it (S-3);
- long labels (FR-207), out-of-view notifier + scroll commands (FR-212/A13);
- "keep pending" (FR-401/D3) with a flash-effect measurement; `clipboard` middle-click (FR-403).

## M6 — Helium adaptation, performance, release · 15–25 h

- A matrix "Helium 152 / Helium 159 / Chrome stable": a feature-flag matrix (NFR-06);
  split view once it appears (155+); Helium Containers if the API exists (FR-404/G-12);
- a perf pass: 500 tabs, SW memory, "idle CPU < 1%" (NFR-02), absence of leaks (NFR-10);
- the install path: `make_crx.py` + an instruction (Q-01), a "load unpacked" instruction,
  a check of #386/#1199 on our build;
- documentation: an installation README, "how it differs from TST" (the table from 04, the
  user-facing version), Known issues;
- a licensing pass (Q-10): MPL status, ATTRIBUTION.

## Requirement traceability by stage (a completeness check)

The M-stages close the requirements as follows (there must be no empty rows; "—" = not in v1):

| Requirement | Stage | Requirement | Stage |
|---|---|---|---|
| FR-000 the panel (key) | M0+M2 | FR-400 "Open as…" | M1+M2 |
| FR-100 owner→child | M1 | FR-401 keep pending | M5 |
| FR-101 our own tree | M1 | FR-402 dblclick close | M5 |
| FR-102 collapse/expand | M1+M2 | FR-403 clipboard | M5 |
| FR-103 auto-expand | M2 | FR-404 containers 🔵 | M6 (if the API exists) |
| FR-104 DnD | M3 | FR-405 reopen closed | M4 |
| FR-105 close policies | M1 | FR-500 bookmark tree | M4 |
| FR-106 fix-up | M1 | FR-501 open all as tree | M4 |
| FR-107 multiselect | M2 | FR-502 session export | M4 |
| FR-108 pinned zone | M2 | FR-503 backups | M4 |
| FR-109 group tab | M3 | FR-504 send-to-device | — (G-11) |
| FR-110 native groups | M3 | FR-505 links/QR | M4 |
| FR-111 max depth | M5 | FR-506 session bookmark | M4 |
| FR-112 recovery | M1 | FR-507 readingList | M5 |
| FR-113 successor focus | M1 | FR-700 options | M4 |
| FR-114 warnings | M3 | FR-701 first-run | M4 |
| FR-115 auto-group | M3 | FR-702 storage/realtime | M1+M4 |
| FR-116 dedup | M5 | FR-703 presets | M5 |
| FR-117 sticky | — (G-14/S-4) | FR-704 strings en | M4 |
| FR-200 tab row | M2 | FR-300 shortcuts | M0+M5 |
| FR-201 panel menu | M2 | FR-301 shortcuts outside the panel | M5 |
| FR-202 new-tab button | M2 | FR-302 tab menu | M5 |
| FR-203 search | M2 | FR-303 settings export | M4 |
| FR-204 theme | M2 | FR-213 tabs-only | M4 (instruction) |
| FR-205 user CSS | — (S-3) | FR-210 sub-panel | — (H2) |
| FR-206 preview | — (G-15) | FR-211 logs | M5 |
| FR-207 long labels | M5 | FR-208 animations | M5 |
| FR-212 scroll | M5 | W-01…W-08 | — (deliberately) |
| NFR-01 panel perf | M2+M6 | NFR-08 state writing | M1 |
| NFR-02 idle CPU | M6 | NFR-09 shortcut path | M5 |
| NFR-03 atomicity | M1 | NFR-11 logs | M5 |
| NFR-04 no external deps | M0+M6 | NFR-12 references to G-xx | all |
| NFR-05 permissions | M4 | NFR-06 versions | M0+M6 |
| NFR-07 tests | M1…M6 | NFR-10 leaks | M6 |

A self-check of completeness: 69 TST features from 01 → 55 rows in the 04 matrix (some are
grouped pairwise: A5+A6, C6–C10, F1–F5, G2+G3) → each has a ✅/🟡/🟠/⛔/🔵 status;
77 requirements of 02 → all have a stage or an explicit "—"; 18 gaps G-xx → all are mentioned
in the architecture/plan; 11 questions of 07 → Q-01…Q-08 affect M0–M6 (Q-02 volume, Q-04/Q-05
design M2/M3, Q-07 M2, Q-08 M5, Q-09 M5, Q-11 M0).

## The order in which risk is killed

M0 (the unknown environment) → M1 (the most expensive architecture: tree+store) →
M2 (without the panel nothing is visible) → M3 (DnD = the main UX risk) → M4 (data) →
M5 (breadth) → M6 (environment/release).

## What we do right after your "go"

1. Move `*.md` into `docs/`, `git init`, an `src/` skeleton + `tsconfig` + `node:test` + CI
   (e2e on Chromium-in-Docker so as not to depend on manual Helium steps).
2. Bring the M0 scripts to full automation: `scripts/probe/run.sh` (a run with an isolated
   profile + collection) and a checklist of manual clicks (5 items).
3. M1: `core/` + tests (it is a pure function — it can be written without touching the browser).

## Explicit "we don't do" (so scope does not sprawl)

- MV2, a `debugger` host, CDP-dependent features (preview, "label"), `debugger` screenshots;
- "hide/show tabs" (no API), "sticky" (G-14), send-to-device (G-11 + S-5),
  containers/localization/user-CSS/perf options (S-1…S-4);
- sub-panel hosting of third-party extensions (H2), a TST-compatible API for add-ons (H1) — v2;
- telemetry (NFR-04);
- "auto-hide/auto-hide the tabbar" illusions (G-04).
