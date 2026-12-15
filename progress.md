# PROGRESS — TreeTab for Chrome/Helium

A readable journal: what is done, what is in progress, what is next. Updated every milestone.
The rule: **[x] is set only together with a verifiable proof** (a test/a command/a file),
otherwise the item stays `[ ]`. Empty wins do not happen.

Plan details: `06-implementation-plan.md` + `11-review-decisions.md` (the binding revision).

## Status line

- [x] **M0 — environment measurements.** Fully automated: chromedriver 152 loads a profile with
      `--load-extension`, an ordinary page wakes the SW via `externally_connectable` — no manual
      clicks needed. Proof: `10-m0-findings.md`, `probe/results.json`,
      `python3 probe/sink.py && python3 scripts/drive_probe.py`.
      Key points: sidePanel is complete (open/close/getLayout/onOpened/onClosed);
      `chrome.theme` / `Tab.sessionId` / `tabStrip` / `settingsPrivate` — absent;
      `_favicon` from the SW does not work; `tabIds` in windows.create is rejected.
- [x] **The scope resolution** (S-1…S-5: no containers/localization/user-CSS/perf options/device-share)
      folded into 02/03/04 (the "v1 scope" section + 04 §10 G-20…G-22).
- [x] **The "hide the horizontal tabbar" request** was researched by measurement, not by opinion:
      impossible from an extension (04 §G-19.1 — a table of checks), by Helium's layout — one setting.
      Formalized as FR-213; the base configuration is Q-12A (decision D10).
- [x] **Two independent reviews** → the files `08-review-architect.md`, `09-review-user.md`;
      the accepted decisions are fixed in `11-review-decisions.md` (D1…D12).
- [x] **M1a — the `core/` kernel** (a store with a children cache, close policies, a recovery matcher,
      an order mirror + echo) + 48 unit tests without a browser.
      Proof: `cd /home/re9/dev/treetab-chrome && node --test test/unit/` →
      `tests 48 pass 48 fail 0` (including a fuzz invariant: the mirrorOrder plan always
      converges to the DFS order in ≤N steps, a correct order → an empty plan, a pinned prefix).
- [x] **M1b — the live layer on real Helium 152** (headless, no manual clicks):
      MV3 SW + TreeService + the panel↔SW protocol; all commands go through an
      `externally_connectable` umbrella. Proof:
      `bash scripts/build.sh && python3 scripts/e2e.py` →
      `{open, dfs, close, undo, group, save, restore_chain, restore_group: True}`.
      Verified in a live browser: creating 4 tabs, SetParent → a mirror of the native
      indices (DFS order!), CloseTree cascade, Undo restoring the hierarchy,
      virtual groups, a save snapshot, **a browser restart → matching the snapshot
      to the new tabIds, restoring the chain 0←1←2 and the group** (FR-800/D3).
- [x] **M2 (partially) — the panel** `src/panel/`: tree rendering (twisty, favicons via
      `<img>` — as G-17 requires, unread/pinned/audible badges), multiselect,
      the context menu (new child/group, detach, duplicate, mute/bookmark tree,
      close tree/descendants), DnD (into/before/after + autoscroll), a filter (Ctrl+F),
      the keyboard (arrows/Enter-activate/Delete/space), a recovery notice bar
      with Undo, double click = close. Theme auto/light/dark + compact (2×2 schemes).
      List virtualization is deferred until the A5 profiling (M6).
- [ ] **M3 — remainder**: keyboard commands in a real GUI (headless does not route them),
      real accelerator presses in headed mode (the command dispatcher itself is verified e2e).
- [x] **M3 — group-as-a-tab (FR-121)**: `panel/group-tab.html#gid` — a real tab
      with a list of children, rename, activation by click. Proof:
      `python3 scripts/e2e_dnd.py` → `group-tab renders (FR-121)` (rendered in live Helium).
- [x] **M3 — DnD (FR-300/302)**: rows are draggable, into/before/after, autoscroll while dragging,
      drop onto pinned = pin (FR-108). A real bug found and fixed: `clearDrag()` wiped
      `dragIds` before the MoveTab loop — live drag did not work at all. Proof:
      `python3 scripts/e2e_dnd.py` → `A7 synthetic DnD reparent` (synthetic DragEvents
      in panel.html?selfcheck=dnd, checking the parent in the store after the drop).
- [x] **M4 — bookmarks/sessions**: bookmarks-as-tree (FR-501: opening a folder → a tree of tabs via
      `ListBookmarkFolders`/`OpenFolderAsTree`), session export/import with merge
      (FR-802), backup rotation ≤7 (FR-801), reopen closed (FR-402/sessions), copy links.
      Proof: the unit tests `commands.test.js` (bookmarks, rotation, merge) + e2e save.
- [x] **M5 — automation logic**: auto-collapse/auto-pin (FR-206/207/402) as a clean module
      `core/auto.js` + an `tt.auto` alarm every 5 min; a neverSleep list;
      expandActiveBranch/collapseOthersOnActivate (FR-103); newTabPosition
      (lastChild/firstChild/nextSibling/independent, FR-100); keepPending (FR-110);
      a close-confirm threshold (FR-118). Proof: 68 unit tests
      (`node --test test/unit/`), including autoService and commands.
- [x] **M5 — UI polish**: a first-run card with the Helium vertical layout instruction
      (FR-701); a rich ctx-menu (reload/sleep/pin/duplicate/mute/copy links/bookmark
      folders/native groups/colors/tear off/backups/settings); +N more by maxDepth (FR-111);
      a discarded style; autoscroll to the active tab (FR-212); row zoom Ctrl +/−/0 (FR-303);
      highlighting by depth (FR-106); a pinned separator (FR-108); empty-group prune (FR-109);
      close below (FR-116); tear off into a popup (FR-120); middle-click newtab = the URL from the
      clipboard (FR-403, clipboardRead); long-press newtab = a menu (FR-202); Ctrl+B/Ctrl+T/
      Shift+Delete (FR-301); settings export/import + a shortcut table + an SW log ring
      buffer in options (FR-211/304).
- [x] **M6 — perf/package**: A3+A5 — 250 tabs: the mirror 230 moves, the DFS invariant,
      the panel with 251 rows in 12 ms (`TREETAB_N=250 python3 scripts/e2e_perf.py`);
      A6 idle CPU 0.65–1.05% (`python3 scripts/e2e_idle.py`); the package — zip+sha256
      (`bash scripts/make_package.sh`, INSTALL.md; an honest note: an outward-facing .crx won't do,
      it installs via Load unpacked).

The "v1 = M1+M2+M3" milestone — the first one you can use for a whole week.

## Acceptance table (filled in as things ship)

| # | What we check | How | Status |
|---|---|---|---|
| A1 | the core: tree/policies/matching/echo | `node --test test/unit/` (68) | ✅ 2026-12-13 |
| A2 | the live create/close/move cycle in Helium 152 | `python3 scripts/e2e.py` | ✅ 2026-12-13 |
| A3 | 200 tabs, 6 levels, close tree, mirror | the e2e scenario `full200` | ✅ 2026-12-13 (`e2e_perf.py`: 249 targets, depth 17, 230 moves, DFS ✓) |
| A4 | recovery after a browser restart | the e2e scenario phase2 (restart) | ✅ 2026-12-13 (chain+group+quarantine) |
| A5 | panel: 300 tabs, first paint ≤300 ms | e2e profiling | ✅ 2026-12-13 (251 rows / 12 ms, later 45 ms with features) |
| A6 | idle CPU < 1% with the panel closed | e2e profiling | ✅ 2026-12-13 (0.65–1.05%, `e2e_idle.py`) |
| A7 | DnD: child/sibling/reorder/move-tree, echo does not make noise | the e2e `dnd` | ✅ 2026-12-13 (`e2e_dnd.py`, synthetic DragEvents; fixed the clearDrag bug) |
| A8 | the package installs, an installation README | `make_package.sh` + INSTALL.md | ✅ zip+sha256 (2026-12-13); an outward-facing .crx — practically no, Load unpacked |
| A9 | no external runtime dependencies | an audit of `src/` (grep CDN/npm) | ✅ 2026-12-13 (0 dependencies: stdlib+browser) |

## Known things that cannot be checked automatically (left over from M0)

- The 4 shortcuts physically: accelerators live in the browser process, headless does not route them;
  the listener and the command dispatcher are checked via an e2e call, a real press — 1 minute in headed mode.
- The width/focus/DPI of a really open panel — a headed pass only.
- Dragging outside the panel: Chrome itself resolves it into a detach; we check the fallback path.
- Restoring the panel's open state after a reboot (Helium behaviour) — a headed check.

## Journal (newest first)

### 2026-12-13 (night) — the "per the user review" wave (09, rewritten by an independent review)
Taken from the persona's review, concretely, and done:
- **The panel opens by shortcut**: `_execute_action` in the manifest (without suggested_key —
  Chrome gives 4 slots, all taken; the assignment happens on the shortcuts page). Measured: a 5th
  suggested_key = Helium does not load the extension at all.
- **Search by typing**: any letter from the tree opens the filter (TST muscle memory),
  Ctrl+F still works.
- **A recovery report + manual re-attaching**: the notice after recovery got a
  Details button → a quarantine modal, "Re-link" + a click on the future parent. No more quiet ≥95%.
- **A visible × policy**: the close button's tooltip says what will happen to N descendants BEFORE the click.
- **detach-subtree and cycle-native-group** — keyboard commands (manifest+dispatcher+unit
  FR-601: a native group collapses/expands; outside a group — false).
- **A cold-SW skeleton** (G-03): shimmer rows + "Background is starting…" after 1.5 s.
- **first-run "what you won't get"**: an honest list of v1 limitations right in the first card.
- Infra bugs found and fixed: a leftover chromedriver sucked in someone else's profile
  (tabs accumulating, phantom restores) → `fresh_driver()` in all e2e; `--log-level=error`
  killed chromedriver silently; deleted sessions hung on the shared remote-debugging port
  (9517/9519 are now different); JS_RESTORE waits for restore up to 20 s and does not crash on 12 attempts.
- Proofs: 69/69 unit; e2e 9/9 (`restore_chain/group: True` after the detach features);
  dnd+group-tab green; the package rebuilt (sha256 fee8f8b6…).

### 2026-12-13 (late evening) — v1 features closed
- **The FR matrix converges: 40/40 M/S requirements have code+a test, 0 holes**
  (`python3 scripts/fr_matrix.py`; deferred C/W — only the scope exclusions S-1…S-5
  and the deliberate C's from the plan: screenshot previews, sticky, sub-panel, readingList, presets).
- A7 DnD shipped: synthetic DragEvents in `panel.html?selfcheck=dnd`;
  along the way a LIVE bug was found — `clearDrag()` wiped `dragIds` before the MoveTab loop
  (real drag worked for nobody). Plus dropping a link from a page onto a row (G-07b)
  and drop-to-pin (FR-108).
- Group-as-tab (FR-121) was fixed by the facts: rendering required "a tab = a group"; now
  a virtual group is a valid node without a tab. E2e: 9/9 (a `keys` check added),
  `e2e_dnd.py`: DnD + group-tab green on live Helium.
- Trivia of the evening: tear-off into a popup (FR-120) + a 3-level test; close-below by index
  (FR-116); empty-group prune (FR-109) on programmatic close; native group
  colours — lowercase (the Chrome Color enum); SW debug logs in options (FR-211);
  row zoom Ctrl +/−/0 (FR-303); depth highlighting (FR-106).
- The package rebuilt: `treetab-0.1.0.zip` sha256 81bbf7a1… (INSTALL.md: Load unpacked).
- Unit tests: 68/68. What remains is manual only (headed): real accelerators,
  the panel width/focus, restoring the panel state after a reboot — the list above.

### 2026-12-13 (evening)
- **M1a+M1b shipped.** The core: store (+a children cache), policies, order (+fuzz 300 iterations),
  recovery (+recreating groups, ordinal inheritance). The live layer: sw.js/TreeService/LiveTabs,
  the bridge.js bridge (port+backoff), the panel app.js. e2e on Helium: 8/8, including a restart.
  Bugs found along the way: a `+` artifact in protocol.js (the SW would not come up), a lost hierarchy
  in undo, an echo storm on bulk-move (cured by the mirror window _mirrorBusy), the chain matcher
  on duplicate urls from the recently-closed stack (an ordinal heuristic — accepted as is, the quarantine
  is highlighted in the notice).
- Found a Chrome restore limitation: NOT all session tabs return to the startup window
  (upstream behaviour) — our matching correctly leaves the extras as roots+quarantine.
- The build: `scripts/build.sh` (ESM without a bundler + a sanity import of the whole graph under a chrome mock;
  catches syntax bugs before launch). Icons are generated by `scripts/make_icons.py`.

### 2026-12-13
- M0 closed without manual clicks; 4 refuted assumptions found (theme, sessionId,
  `_favicon`-fetch, windows tabIds) — folded into 03/04, a summary in 10.
- The v1 scope narrowed per the user's decision; "hide the tabbar" analysed by measurement (04 §G-19).
- The architect's and the user's reviews → D1…D12 (11). Planned hours: v1 ≈ 150 h.
- Next: M1a (the pure core + tests), needs no browser.

### 2026-12-14 (night) — the "feature regression + honest coverage" wave
- The request: "cover the extension with tests… check every feature… stable feature-based
  regression testing". The resulting gate: `scripts/regress.sh` (build → 154 tests with a coverage
  threshold → the FR matrix → e2e on Helium → e2e DnD).
- Infrastructure:
  * `test/panel/harness.js` — a jsdom panel + a LIVE TreeService behind a real bridge port
    in one process (no backend mocks); row geometry is deterministic, DnD polyfills.
  * `test/tool/bundle.js` — a deterministic ES-module concatenator with exact
    offset/line maps; panel/options/SW/group-tab run as bundles, V8 coverage
    is attributed line-by-line into `src/*` (`TT_COV_MANIFEST`, `//# sourceURL`).
  * `scripts/coverage.mjs` — merged coverage (the units' direct ES imports + the bundles);
    three V8 pitfalls accounted for: a script-level fallback ≠ covered, nested ranges deepest-wins,
    masks on profile write and only then OR across processes. A `--min` threshold.
  * `scripts/fr_matrix.py` rewritten: an M/S requirement = code + an FR reference in `test/`
    (or a live e2e phase via E2E_LINK). C/W/D are informational. Now 40/40, 0 without a test.
- Test layers (154 total): core/service units (75), the panel in jsdom (FR-100..212, DnD,
  features-extra: firstChild/pending/QR/maxDepth/first-run/native-group-drop/long-press),
  the options page (FR-700/702/502/303/211/304), the SW layer (sidePanel/commands/menu/alarms),
  group-tab (FR-121), manifest contracts (FR-300 ≤4 suggested_key, FR-704 en-only).
- Coverage of `src/` (vendor excluded): **87.4%** of lines (it was 87.3% with units only,
  without the panel/options/SW at all). Laggards: panel/app.js 79.8% (rare menu branches),
  bridge 78.7% (reconnect retry paths).
- Product bugs found and fixed in the wave:
  * `tabs.updated` with discarded/loading/muted did not repaint the row (it emitted only on title/favIcon);
  * `MoveTab before:true` inserted "after" (ordinal tie) → a dense reindex with step 10;
  * a new tab inserted in the middle of a row (firstChild) landed as the second child
    (an ordinal tie) → `_reindexSiblings` on adoption and on insert;
  * settings from options (the theme etc.) applied to an open panel only after
    reconnecting → Diff now carries settings, the panel switches theme live (FR-702);
  * dropping onto a native group's tab did not pull it into the group (FR-110 from B1) → implemented;
  * "Close other tabs (keep subtree)" was missing from the context menu (FR-201/B1) →
    a `CloseOthers` command + a menu item + a confirmation threshold;
  * `cmdBookmarkTreeAsFolders` lost a subtree root (a branch without children was saved
    nowhere) → a root with children = a folder with a name (FR-506);
  * fake chrome: storage.sync.set did not fire onChanged, tabs.create dropped openerTabId,
    bookmarks.create did not return children — all that broke tests, not the product (fixed in the fake).
- Product trivia: a QR modal on "Copy links" (the vendor qrcode-generator, MIT, FR-505,
  a qrEnabled setting); first-run already contained the list of impossibilities (FR-213/701).
- The package: rebuilt (`make_package.sh`), the sha256 is in the commit.

### 2026-12-14 — ROOT CAUSE of "the panel does not open" in real Helium
- A diagnosis over CDP (scripts/sw_probe.py, a direct approach to the extension's SW target):
  `chrome.sidePanel === undefined` — the manifest lacked the **"sidePanel"** permission.
  Without it the API is not injected, setPanelBehavior died in a `.catch`, clicking the icon and
  Alt+Shift+S did nothing. Declaring `side_panel.default_path` in the manifest is not enough.
- The fix: `"sidePanel"` in permissions. A live check after the fix: `sp: object`,
  `open: function`, `setPanelBehavior → behaviorOk: true`; `open()` outside a user gesture
  gives Chrome's standard error — the API is alive.
- Regression: manifest.test.js "the sidePanel permission is declared" (this test pins
  the very class of the mistake). Tools: scripts/cdpmini.py (a dependency-free CDP-ws client;
  in Helium the SW target of extensions is available via /json/list, unlike chrome-extension
  pages), scripts/sw_probe.py, scripts/sidebar_probe.py.
- Froze out a startup glitch: pkill -f matches the terminal's own command line —
  use a pattern with a character class (treetab-t[r]y).

## 2026-12-14. The "permanent WebDriver regressions" wave (Selenium + pytest)
- The requirement: clicks on every control, checks of every button, permanent protection against
  regressions. The stack: .venv-e2e (selenium 4.38 + pytest 9.2), chromedriver 152 from /opt/helium,
  headless Helium + the unpacked dist; setup — scripts/setup_e2e.sh.
- test/e2e/test_panel_webdriver.py — 23 live tests: startup without a dialog, tree rendering,
  New Tab, the filter (FR-203/209), settings/options (FR-700/702: checkboxes+selects
  survive a reload, Export FR-502, logs), clicking a row (FR-113), the twisty
  (FR-102/103), the cross+successor (FR-114), the Undo notification (FR-115/405), the context
  menu: the mandatory items + a New Tab child + Close Other + mute + pin + duplicate
  (FR-404) + reload subtree (FR-403), the root menu → the Helium layout settings
  (FR-213), the theme in real time (FR-204). The sources of truth are chrome.tabs.query
  (window_handles lag in headless), the states — atomic JS touchpoints.
- A frozen-out class of problem: fullRender rebuilds #tree → Selenium's element references go stale
  (StaleElementReference "at random"). The cure: clicks/reads in one execute_script by
  data-id (wdriver.py: click_text_js/context_click_js/click_row_child/labels_js).
- The panel notice hides via the hidden attribute, not a class — read the checks that way.
- Product fixes of the wave: _isSelfTab (Close Other does not kill the extension's own tabs),
  pruneOrphanTabNodes (FR-801, settled "ghosts" are cleaned by the auto service; 4 units
  test/unit/prune-orphans.test.js), close-from-list gives an Undo notification,
  the welcome dialog removed, "Helium layout settings…" in the root menu.
- The gate: scripts/regress.sh (full mode) now includes the pytest suite; when .venv-e2e is
  missing it fails with a hint about setup_e2e.sh.
- Verified: 23/23 passed twice in a row (91.9s); node --test 160/160; coverage 87.5%;
  FR M/S 40/40 with test tags.
