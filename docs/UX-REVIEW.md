# TreeTab UI/UX review (emulated users, 2026-12-15)

Three independent personas looked at the live interface (the panel = the panel.html tab,
a dist/ build identical to the side panel's) and the settings page. Below are their
verdicts and what came out of them as shipped work. Shipped items are closed by tests
(unit + WebDriver).

## Personas

1. **Marina, office manager, 40+ tabs, newcomer** — "why would I need this" in 60 seconds.
   Verdict: worthwhile=yes, but 8 phrasings are vague (upv25).
2. **Power user** — an audit of every settings control against the real code.
   Found 1 dead toggle (a real bug) and label-vs-behaviour mismatches.
3. **Olga, Tree Style Tab veteran** — scenarios "move the panel to the left",
   "close a group of finished tabs", understanding within 30 seconds.

## Shipped (with tests)

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 | Recovery text "…could not be matched and were left at window level" — too technical | `STR.recoveryPartial`: "…placed at the top level: their parent tab was closed"; at 0 losses it doesn't lie; the duplicate text in `sw.js` was moved onto STR (it was a duplicate that could desync) | `test/unit/strings-clean.test.js` |
| 2 | The extension description referenced TST, which a newcomer has never heard of | manifest description: "Bring order to your tabs: a vertical list in the side panel where you can see which tab was opened from which." | `strings-clean.test.js` |
| 3 | "Last child / First child / Next sibling / Independent" — tree jargon | "Inside the group, at the end / Inside the group, at the top / Next to the parent / Anywhere (not grouped)" | `strings-clean.test.js` |
| 4 | "Keep daily session backups (7)" — what is this (7)? | "(7 days)" + hint "whole tab tree, once per day, newest 7 kept" | `strings-clean.test.js` |
| 5 | "Exclude audible" was lying: the rule is `t.audible && !t.muted` | label "Exclude audible (muted tabs still collapse)"; next to it, the implemented-but-hidden `autoCollapse.excludeUnread` was exposed ("Exclude never-opened (unread) tabs") | key checks in `strings-clean.test.js` |
| 6 | **Dead QR toggle**: `settings.qrEnabled` read the named-global `window.settings` (precisely the `#settings` button from panel.html!) — the "Show QR…" checkbox had never worked | `state.settings.qrEnabled` (app.js:519) | `strings-clean.test.js` (a regex bans the trap) |
| 7 | "Side panel position…": the instruction hint (`it.hint`) rendered only in `openMenuAt`, `openContextMenu` swallowed it — the user never learned about Helium settings → Appearance | the hint renders into the item's `title` (both menus) | `features-extra.test.js` (the item is alive and opens appearance) |
| 8 | The "Move panel to the left side…" item was longer than the command | "Panel position (left or right)…"; the hint explicitly mentions the left side | `strings-clean.test.js`, `test_panel_webdriver.py::test_root_context_menu_has_layout_settings_and_opens_it` |
| 9 | Filter with no matches = a dead empty panel | empty state "No tabs match the filter" (`#empty-hint`) | `test_panel_webdriver.py::test_filter_no_matches_hint` |
| 10 | **Enter in the filter activated the first VISIBLE row** — ancestors are not hidden by the filter, so the first row was often the panel's own tab (the clickable "TreeTab") | Enter matches the first MATCH (title/url), then Activate | `test_panel_controls_third.py::test_ctrl_f_opens_filter_and_enter_focuses_back` |
| 11 | After Enter/Ctrl+F the keyboard stayed in the filter | focus returns to the tree (`treeEl.focus()`) | same test |
| 12 | FR labels in the UI | confirmed: 0 occurrences of "FR-" in rendered text (code comments only, needed by fr_matrix) — the regression test forbids FR-xx in strings/HTML | `strings-clean.test.js` |
| 13 | Dead configuration keys (9 of them: warnOnCloseTree, virtualScroll, tabColorFilter, dedupeMiddleClick…) — "the settings export lies" | removed from DEFAULTS; audit: UI controls (27) ↔ DEFAULTS (26) reconcile (version is internal; groupifyThreshold — menu-policy path only; auto* — nested, present in the UI) | `options-features.test.js` (defaults merge), units |

## Not adopted (deliberately, with a reason)

- **Moving the panel to the left from the extension.** Helium 152 has no setter API
  (`chrome.sidePanel.getLayout()` → `{side:"right"}`, `setPanelConfig` is not in the
  expose; the `side_panel.alignment_overrides` flag exists in the binary but is not
  exposable). Maximum done: menu item + tooltip instruction (chrome://settings/appearance).
- **Text labels next to ＋/⌕/⚙** — closed in the second wave (see below, item 24).
- **A visible "N selected — Close" row** for closing with the mouse in bulk.
  Ctrl/Shift-click is now covered by tests and works; a separate bar is a v1.1
  candidate (too little room in the footer).
- **Welcome overlay** — removed at the user's direct refusal ("remove this dialog
  entirely"). Onboarding lives in the context menu and in settings.
- "Last child" and group policy: groupifyThreshold stayed a config key (the menu path
  sets the mode), no separate control was added — "no control, no key" was honoured for
  the 9 dead keys; this one is live (policies.js:56).

## Usability metrics (subjective, per persona)

- "What is it for" clear within 30 s: after the fixes, 2/3 personas (the newcomer — from
  the description and the empty state; the power user — yes).
- Every label "where it belongs": none of the found label/behaviour mismatches remain
  (11 items; 2 left as v1.1 candidates).

## Second review wave (2026-12-15, three new personas: Marina/Denis/Olga)

Fresh reviews against the code; everything was confirmed with grep/runs before being
changed. Shipped:

| # | Finding | Fix | Test |
|---|---|---|---|
| 14 | **timeoutMin=0 trap**: empty field/0 → `cutoff=now` → the alarm collapsed every branch | guard `!(timeoutMin>0) → []` in `autoCollapseCandidates` + clamping of numeric fields in options.js (control min) | `test/unit/auto.test.js` |
| 15 | The row-density option lived under the key `colorScheme` (the export lied) | renamed to `rowDensity`, old value migrated in `mergeSettings` | `options-features.test.js` |
| 16 | `keepPending` had no effect on the main scenario (about:blank tabs) | dropped `&& url` — all new background tabs get discarded | existing FR-401 |
| 17 | Three always-on behaviours with no switch (`autoScrollToActive`, `dropToPin`, `shiftDeleteClosesTree` were read as `undefined !== false`) | added to DEFAULTS + checkboxes in Appearance | options key tests |
| 18 | A working `autoPin.exclude` had no UI | field "Never auto-pin tabs whose URL contains…" (csv) | manual wiring in options.js |
| 19 | Defaults undiscoverable: not a single "(default …)", no reset | the default in every hint + "Restore defaults…" | strings-clean audit |
| 20 | "chrome.commands has no API…" — an internal API name in the UI; raw manifest descriptions in the table | human-readable text; a `CMD_NAMES` dictionary for the shortcuts table | — |
| 21 | "Close children" — jargon | "Close tabs opened from this one" | e2e/panel tests updated |
| 22 | The jargon "subtree" in 10+ items: risk of reading it as "close half the window" | term kept (as legitimate as "sub-tree"), but every such item now has the tooltip "Subtree = this tab and every tab opened from it." | e2e patterns untouched |
| 23 | "Deduplicate tabs…" | "Close duplicate tabs…" | e2e pattern compatible with both |
| 24 | Bare glyphs ＋/⌕/⚙ (Olga: "the filter is never found") | visible labels New/Filter/Settings (hidden at width ≤240px); the "＋" title honestly says "inside selected" | e2e id selectors still alive |
| 25 | The row's "×" is visible only on hover | opacity .28 always, 1 on hover | — |
| 26 | Recovery notice: 8 s is too little, "Details" without an object | recovery banner 20 s; button "Show N unplaced tabs" | ui-features.test.js |
| 27 | A disabled section master left its child fields clickable | `disabled-sec` (pointer-events:none) + tabIndex=-1 | — |
| 28 | 36 dead strings in en.js ("false UI promises") + 3 orphaned | removed; CI audit "every STR key has an owner" | `strings-clean.test.js` audit |
| 29 | Expand/collapse checkboxes sit side by side but the dependency was not described | hint on "Collapse other branches" about the "active tab hidden" trap | — |
| 30 | The "big subtrees" confirmation threshold lied about its scope (also Close others/below) | label "Ask before closing N or more tabs" + the enumeration | — |

Also fixed the order-dependent flaky `test_theme_applies_live_to_panel` (a neighbouring
test leaves theme=dark; selecting the same value does not fire change) — the test now
picks a value different from the saved one.
Matrix: 47/47 × 2 (helium-152, chromium-159), src/ coverage 87.9%.

Selenium coverage for wave 2 (test_panel_controls_third.py, live clicks in the
Docker matrix): footer button labels; "Close tabs opened from this one"
(parent dead/child alive) on a real opener chain; "Close duplicate
tabs…" in the root menu; persist+reset of the new options (3 checkboxes, csv-exclude
through the section master, clamping of an empty number, Restore defaults). The rest
deliberately stayed on unit tests (pure functions/traps: the timeoutMin guard,
the rowDensity migration, dead strings — the UI layer here is only a passthrough).

Rejected: renaming "subtree" wholesale (it would cost more menu room than it buys; the
tooltip closes the risk), merging Undo/Reopen (different sources — our own undo stack vs
the sessions API; renamed separately), collapsing the two FR-103 checkboxes into one
select (behaviour preserved, dependency described in the hint).

## Wave 3 (2026-12-15): pinning & tree dragging (user report)

User report: "there is no tab pinning at all like Firefox had" and "I cannot drag
trees". Validated against the code: the pin existed only as a context-menu item; row
DnD was HTML5-based (`draggable=true`), and in the side panel Chromium's native drag
machinery swallows the pointer stream — drags start on the desktop but produce no
usable drop. Rejected the "it is Chromium, nothing we can do" reading: a
pointer-events engine works everywhere.

| # | Finding (persona) | Change | Test |
|---|---|---|---|
| 31 | Drag does nothing in the side panel (Denis's DOM check: rows never got `.dragging`) | row movement moved to pointer events (press -> 6px -> move -> release); HTML5 handlers kept only for external drags (link -> row, G-07b); one shared zone/drop logic for both engines | 7 new jsdom tests + 3 live matrix tests (trusted CDP mouse) |
| 32 | `draggable=true` actively broke pointer dragging (native drag ate `pointerup`) | removed `draggable` from rows (they remain drop targets) | live drag test flips from NOTHING CHANGED to child-of-target |
| 33 | Edge-drop of a child onto another level did nothing ("reparent rejected" swallowed) | `cmdMoveTab` now honours an explicit `parentId:null` together with `refTabId` — "move out of the parent" works from the panel and from selfcheck alike | unit + jsdom + live liberation test |
| 34 | Pin hidden in the context menu (Marina: menu hunting; "Pin subtree" wording risks the close-half reading) | a pin button on every row (hover/on), `Alt+Shift+P`; drop-onto-pinned still pins the dragged tab (FR-108 unchanged) | jsdom + 2 live matrix tests |
| 35 | Nowhere to drag a tab to make it a root again (Olga: "into a parent — yes; back out — no") | a drop below the last row (empty tree space) moves to the root level at the end, with its own highlight | jsdom tail test |
| 36 | No keyboard moves at all (Denis) | `Alt+I`/`Alt+O` reorder within the level, `Alt+Shift+O` lift out of the parent; keys are case-normalized (Shift sends uppercase — found live, jsdom could not see it) | jsdom tests send the real uppercase keys |
| 37 | A dead grey-blue rectangle with an × sits at the top of the panel; clicking does nothing (Olga: "is it broken? should I press it?") | root cause: `#notice { display:flex }` is an author rule and beats the browser's `[hidden]{display:none}` (UA rules are lower priority) — the notice bar rendered empty but visible forever, and its × "click" only set an attribute CSS ignored. Global `[hidden]{display:none !important}` guard in panel/group-tab/options CSS | e2e boot check: computed display of #notice/#topbar must be `none`; unit gate parses shipped CSS and fails on an unguarded display rule |
Rejected: expand-on-hover while dragging a collapsed node (the drop marker already
names the target; an expand timer would fire against the user's intent half the time).
Reverted mid-wave: `Alt+P` — a bare Alt is eaten by window managers before the page
sees it; the binding is `Alt+Shift+P`.

## Wave 4 — pinning redone the Firefox way (user request)

The user's verdict on the previous design was blunt: "this whole tree-pinning
mechanism — throw it out; tab pinning like in Firefox — missing". He is right, and the
review agrees: subtree-pinning was a power tool nobody could name — it pinned the
tab AND its descendants, which reads as a bug, not a feature. Firefox's model is:
pin any tab with one click → it leaves the tab list and becomes an icon in the top
strip. What was rebuilt:

| # | Finding | Change | Test |
|---|---------|--------|------|
| 38 | Subtree-pinning rejected by the user as unrecognisable; pinning one tab must be one click | `PinTree` (subtree) removed; one tab = one native pin; the row's 📌 and Alt+Shift+P do exactly that | jsdom + live matrix |
| 39 | Pinned tabs should be icons, not rows (Firefox model) | a new icon strip above the tree: favicon + audio equalizer; click = switch, middle-click = close, right-click = Unpin/Reload/Close; it renders only while something is pinned | jsdom strip test + live matrix (strip appears, row disappears, unpin returns it) |
| 40 | Tabs opened from a pinned tab would dangle without a parent (Firefox solves this with a virtual parent; user chose the simpler constant variant) | always one synthetic «Tabs from X» row heading the tree, the whole pinned-tab progeny lives under it; the pinned tab itself stays an orphan — its icon is its row; the real background tree is untouched, the regrouping is view-side | jsdom (synthetic row, real parent preserved) + live matrix (window.open from the pinned tab lands under the synthetic row, store parent stays = pinned tab) |
| 41 | Display reparenting must never leak into commands | MoveTab from keyboard/drop under a virtual row sends the REAL parent (root level); Alt+Shift+O on such a child is a no-op; the synthetic row has no context menu and no close button | jsdom keyboard-move test (parentId === null in the request) |
| 42 | Helium caps suggested_key at 4 (FR-300) — the browser-level pin hotkey silently killed the extension | the `pin-tab` command ships without a suggested key (assignable manually); Alt+Shift+P keeps working inside the panel via the JS handler | FR-300 unit gate (kept green) |

Rejected: keeping both models behind a setting (two ways to pin = a manual page,
and the old one was rejected, not merely disliked). Dropped settings: `pinnedStyle`
(rows do not exist), `dropToPin` (no pinned row to drop onto).

## Wave 5 (2026-12-16, evening) — notices, scroll stability, "Close tabs below"

Three complaints from real daily use; all three were about the panel lying about
where things are: a banner that moved the tree, a list that jumped under the
cursor when closing, and a command that closed by the invisible strip order
instead of what the eye sees.

| # | Finding | Change | Test |
|---|---------|--------|------|
| 43 | Every tab close flashed a "Tab closed" notice; it pushed rows around and blinked out at random | the notice is the ERROR surface only (recovery of unplaced tabs): routine notifications are dropped, Undo lives in the footer pill, the notice is an absolute-positioned overlay outside #tree — it cannot move a row by a pixel | unit: 'closed' notification keeps #notice hidden; jsdom copy-links asserts #notice stays hidden; live: notice show/hide moves no row |
| 44 | Closing a row in a long scrolled list slid the list: the pointer landed on the tab ABOVE where the next one used to be; closing at the bottom scrolled the shortened list | the panel owns scroll anchoring (CSS `overflow-anchor:none` + JS): rows above the fold never slide, the row below lands on the closed row's old top (under the cursor), and at the bottom an invisible temporary spacer (#close-gap) absorbs the missing height — viewport scrollTop never moves. The spacer releases on the first user scroll/view change. FR-212 auto-scroll-to-active is held for 700 ms after a close (the survivor's activation diff must not pull the viewport) | live: mid-list close (scrollTop static, row below lands at the closed top), bottom close (spacer mounts, rows above static, wheel releases), view change releases the spacer |
| 45 | "Close tabs below" closed by the NATIVE tab-strip index: after any manual reorder it closed the wrong set; group rows (no live tab) silently did nothing; pinned tabs below were swept; no confirm above the threshold | the panel sends the concrete list of ids BELOW in the VISIBLE tree (collapsed branches fold into their branch row — they live at its position; filtered-out rows are not "below"); the service revalidates every id (alive, same window, not pinned, not the extension's own tab) and honours closeConfirmThreshold with a confirm; the legacy native-index path stays for keyboard callers | 5 unit cases (tree-order list wins over strip, pinned/foreign/dead ids survive, threshold confirm round-trip, undo restores the set); 6 jsdom panel cases (payload = rows below, reordered tree, collapsed branch, anchor/above never in list, last row = silent no-op, filter); 5 live cases incl. a native strip move that contradicts the tree and a pinned tab under the cut line |

## Wave 6 (2026-12-16, late) — the cut line must be the SCREEN, not the tree

The row-45 fix still trusted the tree: the user's chain window (each tab opened
from the previous) exposed that "below" in their head is a horizontal line across
the panel — everything the eye sees under the cursor, hierarchy be damned.

| # | Finding | Change | Test |
|---|---------|--------|------|
| 46 | On a CHAIN tree "Close tabs below" did nothing: the recursive walk visits every descendant through every ancestor, emitted duplicate ids, and chrome.tabs.remove THROWS on a repeated id — the whole command died silently | idsBelow() cuts the rendered row list at the anchor and dedupes with a Set; the service defensively dedupes again; below-rows bring the rows they HIDE (collapsed branch / depth truncation sit at the branch row) | jsdom chain-tree regression (whole subtree below closes, zero duplicates) + live matrix close-below suite |
| 47 | "below" excluded the anchor's own children when they branched below; the user wants them gone too ("forget the hierarchy") | the cut is strictly visual: every row under the anchor in screen order, whatever branch it belongs to; the anchor itself survives (closing it is a separate × click, like TST) | jsdom: subtree of another branch below the anchor closes; live: anchor + everything under it, pinned survive |
| 48 | The per-row pin icon cost space and fought the close button for a control used once a week; the close "×" was a tiny faint glyph you had to hunt for; when the scrollbar appeared it landed ON the close button — "impossible to hit" | the pin button is gone from rows (menu / strip / Alt+Shift+P); close is a real X icon, always visible, 20 px hit area; rows keep a 14 px right gutter and the tree uses scrollbar-gutter:stable, so the bar never covers the button | live: button opacity/size, its box stays left of the scrollbar, a real CDP mouse click at its coordinates closes the row |
| 49 | "Close tabs below" did not exist on pinned tabs (they have no rows), so the cut line had a hole in it | the pinned strip's context menu offers the same command: everything after the pinned tab in the native order closes (the pinned tab itself never does) | unit: strip-path payload keeps the pinned anchor, closes the native tail |
| 50 | A tall context menu could not be dismissed by keyboard, and a click on the tree behind it hit a menu item that overlapped the point | Escape closes the menu (native-OS behaviour users expect); test helpers dismiss with Escape instead of clicking blind geometry | jsdom: Escape hides #ctxmenu; live suite (close_context helper) |

## Wave 7 (2026-12-17) — the twitch regression + release automation

| # | Finding | Change | Test |
|---|---------|--------|------|
| 51 | Closing a row "twitched" — the list jerked to the top and back (user: "tabs jump, it used to be better"). Two causes: (a) the new synchronous spacer pass read the shared `gapTop` back after `setCloseGap` had legitimately reset it to null (no shortfall) and pinned `scrollTop = null` = 0; (b) the FR-212 hold expired as an absolute 1.5 s window — under load the survivor's activation diff arrived late and pulled the viewport after the window closed | the sync pass keeps its target in a local (never re-reads the shared gap state); the hold now RE-STAMPS on every declined auto-scroll, so it ends 1.5 s after the last close-related repaint, not the first | live: an in-page scroll recorder asserts ZERO scroll events and a constant scrollTop across a close at the bottom of a scrolled list (the old behaviour recorded exactly one clamp event; the null-pin recorded a jump to 0) |
| 52 | Releasing meant hand-made zips and a manual store upload; the store zip also still carried the developer-only `externally_connectable` + external trigger | build.sh strips dev hooks by DEFAULT (`--dev` keeps them for probes); scripts/make_store_zip.sh builds the flat store package with root-guard asserts; release.yml turns a `v*` tag into gates -> GitHub Release (both zips) -> CWS upload+publish when the secrets/variable are configured (the FIRST item still needs the one-time manual dashboard upload — the API cannot create items) | bash -n; workflow parses; zips verified flat (manifest.json at the archive root) |
| 53 | The close button was COMPLETELY dead on a real click while every automated test stayed green: the row handler checked `e.target.classList.contains("close")`, but the pointer lands on the `<path>` inside the SVG icon — a classless node — so the handler fell through to selection. The e2e that "proved" the button used `elementFromPoint` (which sees the button) but then accepted any row repaint as "closed", and rows repaint for unrelated reasons (activation diff, fullRender fallback) — the test was blind by construction | handlers use `e.target.closest(".close")` (defensively `.twisty`/`.pin` too); the test now dispatches a REAL `Input.dispatchMouseEvent` at the button center and proves the TAB count from `chrome.tabs.query` drops by exactly one — a tab cannot repaint itself away. Integrity check: with the fix reverted the test goes RED ("16 -> 16 tabs"), with the fix it passes | live CDP test RED on broken code, GREEN on fixed (the only honest way to ship a click test) |
| 54 | The twitch fix was still one frame late under real load: Chromium clamps `scrollTop` SYNCHRONOUSLY on the first forced layout inside `renderInner` (`treeEl.textContent = ""` collapses scrollHeight -> the scroll event fires mid-render; the rAF re-pin brakes a frame later — clamp-then-brake IS the visible jerk; a setter trace caught exactly this) | the close contract is applied around the wipe: the bottom spacer is PADDED before it (content only grows, scrollTop can never become illegal; worst case = all dead rows' heights), re-mounted after the wipe, and trimmed to its exact residual `target + clientHeight − contentWithoutGap` only once the fresh rows exist — a trim that keeps content ≥ viewport need by construction, so NO clamp can fire at any point | live: zero scroll events + constant scrollTop across closes at the bottom AND middle of a scrolled list; setter trace shows zero native clamps during the close |

## Wave 8 (2026-12-17) — the self-scrolling list + silent subtree close

| # | Finding | Change | Test |
|---|---------|--------|------|
| 55 | On a long list the panel "scrolled to the bottom by itself, no matter which tab is selected" (user report). Reproduced: FR-212 auto-scroll ran on EVERY repaint — with the active tab near the bottom (the usual freshly-opened state), any unrelated diff (tab move, favicon, title) dragged the viewport to it. The feature is "show me the tab switch", not "hunt the active tab down on every update" | the panel tracks the active row id and follows it only when the activation actually changed; a repaint with the same active tab never touches scrollTop. The FR-803 close-hold stays as the second gate | jsdom: repaint with unchanged activation leaves scrollTop at 0 while the active row sits out of view, then a real activation change scrolls it into view; live repro script: scrolled to 0 + unrelated tab move -> viewport stays (was: yanked to 556) |
| 56 | Closing a subtree via × silently destroyed the whole branch when children were hidden (collapsed) — the eye cannot audit what it cannot see, and silent tree destruction is the most surprising close there is. User refinement: "expanded = I see everything, let me close tab by tab; collapsed = ask" | the × follows VISIBILITY: expanded children -> CloseTab only (children re-parent up, silent — no accidental tree loss); collapsed children -> confirm "This tab is collapsed with N tabs inside. Close them all?" then CloseTree. "Close subtree" from menus always confirms with the count (the browser tab menu routes the question through the open panel — a service worker has no window: ConfirmCloseTree). Declining sends nothing; Alt+Shift+W stays a deliberate direct close | jsdom: expanded X -> CloseTab with zero confirms and no CloseTree; collapsed X -> exact question, decline sends nothing, accept cascades; ConfirmCloseTree yes/no paths. Live CDP chain (root+l1..l3): expanded X 5->1 tab per click with kids surviving; collapsed X asks, decline 4->4, accept 4->1 |
| 57 | Closing an expanded parent with the X threw its children to the window root, scattered (user 2026-12-17). Root cause: `cmdCloseTab` AND `_onRemoved` used the `liberate` policy — that is for the explicit "close subtree, free children" command only. New `reparent` policy: children join the grandparent keeping ordinals (exact spot, zero native-strip moves); closing a ROOT still liberates. New e2e `test_reparent_on_close.py`; honesty-checked (revert → red with the user's exact `depth 0` signature). | FIXED |

## Wave 9 (2026-12-23) — the reparented block must not interleave

| # | Finding | Change | Test |
|---|---------|--------|------|
| 58 | After closing an expanded parent the children "landed under the grandparent in random order" (user report). Reproduced in the store: the v1 reparent inherited the children's raw ordinals, but FR-100 reindexes a parent's children by native index whenever a tab opens under it — so the incoming kids could tie with surviving siblings (kid 20 vs sibling 20), and the id tie-break interleaved the block (`A,k1,B,k2,C,k3` instead of `A,k1,k2,k3,B,C`) | reparent is now a positional splice: surviving siblings + kids as one block at the closed node's slot, then a dense (i+1)*10 renumber — no ties, block order and the closed node's own spot are guaranteed; the native mirror gets a strict total order to follow | unit store: kids spliced as an ordered block over ordinal ties, root-close frees kids in order before the other roots, no-tie case stable; treeService FR-118 test asserts ORDER (not raw ordinal values); e2e chain closes P via real mouse X and asserts panel row order + native strip order stay `c1,c2,c3` |
| 59 | The "Tabs from X" row (children of a pinned tab) was a black hole (user 2026-12-23): (a) it could NOT be closed — no X, context menu suppressed, Delete did nothing; (b) every drop on it was silently rejected — `dropZoneAt` forced "into" for the whole row and `applyDrop` returned early, so no tab could ever be placed before the block (only under it); (c) bonus landmine: the synthetic id range `-10^6 - tabId` COLLIDED with group node ids `-(counter)-10^6` | (a) the row gets a real × and Delete/Backspace: confirm "Close N tabs opened from this pinned tab? The pinned tab itself stays." → new SW command `CloseDescendants` (cascade-removes the subtree, undo-able, activates the pinned owner if its child was active); (b) the row is a normal drop target: centre = join the block (parent = the pinned tab), edges = root level right before/after the whole block via an explicit ordinal — its view neighbors are not tabs; (c) synthetic ids moved to `-2*10^6 - tabId` | unit panel: before-edge drop lands above the block, centre drop parents to the pinned tab, X asks → closes the block and spares the pinned tab, decline closes nothing; e2e `test_pinned_virtual_row_webdriver.py` — the same three on a live browser via trusted CDP drags |
| 60 | My wave-9 fix (d) — rendering the block "in tree order at the pinned tab's ordinal" — was itself wrong: the user wants the block CREATED at the start of the list as before ("when I open a child for a pinned tab, the virtual parent must be created at the start, as it was"). My FIRST correction (root ordinal `-1e8 + tabId`) then regressed the other way — "the block appeared at the END" — because Chromium tab ids on this browser reach ~2.1e9, so the anchor went positive and floated past every real ordinal; numeric slot tricks with live tab ids are structurally unsafe | the block's slot is a POSITIONAL RULE in visibleRows: blocks first, then roots in ordinal order; tabs the user explicitly dropped above a block are remembered (panel-side pinnedBefore) and render before it, any later drop clears the mark. The user's suggestion to "just renumber all tab ids on open" was evaluated and rejected: it breaks the native-strip mirror mid-move, undo ordering and storage churn — the rule removes the whole class of bugs instead | e2e (live ids!): the fixture asserts the block is the FIRST row on a real browser; unit: before-drop lands above the block, unit guard: the block is the first row |
| 62 | My `CloseDescendants` on the virtual row broke the wave-8 law the user had just taught me: × of an EXPANDED parent must destroy NOTHING — but it cascaded all block tabs away ("closing the virtual parent closed all children — the behavior must be identical to a normal tab") | the virtual row now follows the exact visibility contract: EXPANDED × = close the row only — the block tabs survive and are freed to the window level (their "parent" row disappears), zero confirms, undoable moves; COLLAPSED × = confirm with the count, then close the block (CloseDescendants); owner survives both | unit: expanded X → no confirm, tabs alive, parentId null, owner pinned; collapsed X → count confirm → block closed; decline → nothing; e2e: live mouse X, asserts child survives at root level |
| 63 | Fix 62 was still wrong two inches away from the finish: freeing the block tabs used a bare `MoveTab(parentId: null)` that kept each tab's BIRTH ordinal — the native strip index at creation time — so late-opened block kids (index 5+ in a 4-tab window) dumped at the END of the list ("its children flew to the END. do you even test?"). And yes — my tests never asserted WHERE the freed tabs land, only THAT they survived: coverage followed the ticket, not the user's actual complaint | the freed block takes the block's slot in block order — the same contract `store.remove("reparent")` gives a normal tab (the synthetic row now really IS "just a tab" in behavior): first child gets the explicit slot below every real root (and after any tab parked above the block), the rest splice after their sibling via the dense-reindex path; `MirrorNow` after the loop — the 60ms mirror debounce can strand the strip mid-moves | unit: freed 13 renders FIRST where the block was (red on the bare-MoveTab code, green after — honesty cycle re-run); e2e (live browser): first-row assert after the real mouse X || 61 | The blue drop line always started at the same fixed x, so while dragging between trees it read as "it will become a child" even when the edge drop targets a row of another level — the landing LEVEL was invisible until after the drop (user 2026-12-23) | the drop line is a sibling marker: it begins at the TARGET row's own indent (`left: calc(--indent * --depth)`), so before/after previews visually sit at the level the tab will land on; centre-drop "into" stays a frame around the row | visual: line indent follows `--depth`; no behavioral change (zones/drop logic covered by FR-104 tests) |

| 64 | The synthetic 'Tabs from X' row was paintable as SELECTED (ctrl+click / ranges / select-all). Its id names no tab in the store, so one ctrl+click quietly poisoned the selection: the next drag batch carried the fake id, the SW rejected the whole 'reparent', and the panel painted 'Move failed' — even over moves that HAD already succeeded (user: "I got move failed. obvious case?") | the view fiction is invisible to selection at every entry (toggle/range/select-all/invert) and filtered out in both drag engines; applyDrop additionally SKIPS ids that stopped being real tabs instead of letting one stale id throw mid-batch | e2e (live browser): ctrl+click the fake row → never `.selected`; drag afterwards lands, no 'Move failed'; unit: same for select-all + no MoveTab ever carries the fake id (red on old code, green after) |
## Wave 10 (2026-12-25) — FR-214: the zombie autoscroll and the swallowed root drop (user's two bugs)

| # | Finding | Change | Test |
|---|---------|--------|------|
| 65 | User: "when the tree is big and scrolls, the panel snaps to the top constantly". Root cause: the edge-autoscroll loop was stopped ONLY by a native HTML5 `dragleave`, which the pointer engine never fires — a drag released inside the top/bottom edge band left a ZOMBIE `setInterval` eating 8px every 16ms forever, dragging the list to the top after the gesture ended (live proof: scrollTop continued to 0 long after `mouseReleased`). The same zombie explains half of bug 1: rows slide under a STATIONARY cursor, so the next release hits a different row than the user aimed at — "sometimes nothing happens" | `clearDrag()` (run on every drag end: pointerup, pointercancel, HTML5 dragend) now stops `scrollDir`/`scrollTimer` unconditionally — the loop can never outlive the gesture | jsdom: release inside the top band, restore scrollTop=100, wait 120ms — scrollTop must not move (zombie ate ~60px on broken code); live e2e (REAL Chromium, 45-row scrolling list): release in the top band, set 240, sleep 1.4s — must stay >200. RED on reverted code, GREEN on fix |
| 66 | The drop committed the zone remembered from the LAST pointermove — Chromium coalesces/swallows final moves and autoscroll moves the world under the pointer, so the commit could name a row the pointer had already left | `endPtrDrag(commit, e)` resolves the target at RELEASE from the release point (`rowFromPoint`); release over the dragged row itself CANCELS (never "move onto yourself"); release in the empty tail space still means "root level, at the end" | jsdom: press B, hover C, pointerup over D with NO final move — parent must be D (old code: B or nothing); live e2e: press B, move over C, release over D — bravo lands under charlie (revert-proven RED/GREEN) |
| 67 | A second "before the block" drop re-computed `min(root ordinals) − 10` while the FIRST parked tab kept its −10: an ordinal TIE whose winner was the id — the drop swapped with or hid behind the row above (the "sometimes nothing happens" at the exact aimed line) | the drop lands ON THE AIMED LINE: with rows already parked, splice after the last parked row (`before:false`, dense renumber → no ties); explicit ordinal only for the very first park (the park itself is written SYNCHRONOUSLY before the await — see row 70; a failed drop un-parks in catch) | jsdom (live service, real store): two children parked above the block render `14, 11, block` — the second directly on the line, no ordinal ties (4 distinct ordinals) |
| 68 | The LAST child dragged out of a block DELETES the synthetic row (visibleRows rule) via snapshot that can beat the drop by one frame — `applyDrop` died in `if (!tnode) return;` SWALLOWING the drop in total silence: the literal "took the child out in front of the tree — nothing happened" | the synthetic row id still carries its meaning (`owner = -2000000 - vid`), and the pinned owner is still a live tab → rebuild the intent from the id. A live block always has kids: no kids = the ghost of the race, so "before" keeps its literal root meaning, "after"/centre still join the owner | jsdom via `window.__ttApplyDrop` hook (the DOM row no longer exists — only a release-point call can aim it): node removed, drop "before" → the tab lands at ROOT, parked, near the top |
| 69 | When the block dies (its last child freed "before" it), the parked rows above it LOST their only reference: the render rule skipped a dead owner and they sank to the ordinal tail — the tab the user had just aimed in front of the tree ended up at the END ("it went somewhere") | `visibleRows` orders parked rows of DEAD owners at the very top first (the promise the aimed line made) before live blocks | jsdom: park 14, drag the last child 13 "before" (block dies) → rows render `14, 13, …` — both stay at the top |
| 70 | My own park-after-the-await from row 67 introduced the very flake it tried to prevent: the snapshot repaint can beat the awaited MoveTab response (proven: the FR-108 edge e2e flaked 2/3 on chromium-159 while passing 5/5 on helium-152 — different machine load). A row painted WITHOUT its parked mark sinks below the block and no later repaint re-decides it — the view stays wrong forever | the mark is written SYNCHRONOUSLY before the await (a failed move un-parks in `catch`), so the first repaint after the move already knows the promise the line made | 5 consecutive chromium-159 runs of the whole pinned-block + FR-214 e2e set: 6 passed × 5 (was: 2 failures in the first 3 runs); 76/76 helium-152 matrix |

Honesty notes: every live e2e above was run RED on stashed/reverted code and GREEN on the fix
(FR-214 e2e file `test/e2e/test_fr214_release_point_webdriver.py`; jsdom set of 6 FR-214 tests,
5 of them fail on reverted app.js). Lesson kept: jsdom cannot see the two biggest pointer bugs
in this engine (no real scrolling, no coalesced events) — every gesture fix here ships with a
REAL-Chromium test.
