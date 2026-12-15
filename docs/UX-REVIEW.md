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
