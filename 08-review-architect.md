# 08. Architect review (MV3/sidePanel/Chromium internals)

The review is independent: 01–07 were re-read after the scope edits, cross-checked against
`references/chrome-api/` and the M0 measurements (`10-m0-findings.md`). Tone — devil's advocate, no praise.

## Verdict

GO. The architecture (the engine in the SW, the panel as a thin client, our own store) is the
only right one for MV3; alternatives where the panel owns the state die on G-03. But the plan
underestimates three things: the algorithm for ordering native tabs (§B1), the recovery
degradation without `sessionId` (§B2, M0 measurement) and the fact that "everyday usability"
needs M-requirements currently spread over M4–M5 (shortcuts, filter focus, autoscroll).
Corrected M0–M4 estimate: **110–160 h** (was 90–140), M0 is effectively done (−8 h).

## Blocking problems

### B1. Tab order: two truths, not a single algorithm (05 §data, 06 M1)

The panel wants tree traversal order; Chromium lives by `Tab.index`; the user drags both.
05 says "the tree is the source of truth" but does not say **whether we sync the native index
when the tree is reordered**. This is the fork for all of M3 (DnD):

- **"We mirror" variant (recommended):** after any operation on a subtree the panel sends a
  `tabs.move` sequence that brings `index` to the tree traversal order.
  Pros: Ctrl-Tab, "recently closed", the native Helium vertical layout and the screenshot toolbar
  agree with the panel; `move tree` = one `tabs.move([ids], index)` (batched).
  Cons: an `onMoved` storm; every foreign `onMoved` has to be resolved ("who did this?").
  Mandatory parts that 05 does not have:
  1. **echo markers**: a transaction publishes the expected multiset of `(tabId, toIndex)`;
     `onMoved` events falling into the expectation window (250 ms debounce or matching against the
     expected set) do not trigger replanning;
  2. **convergence, not increments**: after the storm — one permutation to the target
     permutation (the minimum number of `move`s is not required; 1–2 passes of stable sort over
     "chains" suffice); looping is excluded because the target order is deterministic;
  3. pinned tabs are not moved (native moving of pinned tabs breaks), groups — moved only as a
     whole (`tabGroups.move`/`tabs.move` with group ids — verify in M3; in 152 group ids have
     "all tabs of the group" semantics).
- **"We don't mirror" variant:** the native order is arbitrary, the panel draws its own. Cheaper
  by ~10 h, but then FR-113 (successor focus), Ctrl-Tab order and everything "outside the panel"
  live their own life, and "two sources of truth" comes back as a review complaint.

The decision is documented in 11-D1: we take "we mirror". Edits: 05 §data ("order" =
the tree's projection into index + convergence rules), 06 M3 (acceptance criterion: a 50-node
tree reordered in ≤1 s, 0 extra events after the storm).

### B2. Recovery without sessionId and without setTabValue is worse than drawn (G-02 after M0)

M0 showed: no `Tab.sessionId` in 152 → "a unique url matches immediately" survives, but a
typical profile (3× gmail, 4× github) matches poorly. The minimally honest scheme
(11-D3):
1. the snapshot stores a **positional fingerprint**: `(windowOrdinal, indexInWindow, url, lastAccessed)`;
2. matching — Hungarian/greedy: first unique urls (1:1), then for the ambiguous ones —
   minimum |Δindex| among equal urls; anything unmatched → "quarantine" (a flat list in the panel,
   with a warning icon and an "attach to…" item);
3. acceptance metric: "≥95% of **unique** urls + ≥80% of ambiguous after a 200-tab
   reboot" — and a "restored N of M" report in the panel (see 09-review-user "What I want"), not
   quiet percentages;
4. once a session (or via a button) a "tree snapshot" in a `sessions`-independent format
   (json into downloads) — the only way to guarantee restoration; its entry is already in
   M4 (FR-502), but export/import should be done **earlier** (M2), and it doubles as the emergency exit.

### B3. The panel↔SW protocol is not specified at schema level (05 §protocol — just a command list)

A minimally working specification, without which M1 will force a refactor in M2:
- transport: one long-lived `runtime.Port` (`chrome.runtime.connect({name:"panel"})`);
  the SW cannot open a port itself — reconnect on the panel's `visibilitychange`/`pageshow`;
- handshake: the panel sends `{t:"hello", lastSeq}`; the SW answers with a snapshot `{t:"state",
  seq, tree[], windows[], prefs}` and catch-up `{t:"delta", seq, ops[]}`;
  missed deltas come from a ring buffer of the last 512 ops (the SW lives ≤30 s without events,
  the panel can survive its restart without rebuilding the DOM);
- idempotency: all deltas are idempotent (upsert/remove by tabId + parentLink),
  a repeated `seq` is dropped;
- commands from the panel: `{t:"op", op:{kind, ids, payload}, nonce}` — answer `{t:"op-done",
  nonce, error?}`; none of this "do it and I'll refresh everything from events myself".
Plus a rule: **the panel never reads `chrome.tabs` directly for the tree** (only
`getLayout`, `theme` fallbacks) — otherwise two readers diverge under races.

### B4. What is physically impossible in the SW is not fully listed in 05

Impossible in the SW (check that nothing leaked into the "engine"): `dataTransfer` (all of DnD —
the panel), `requestIdleCallback`/`IntersectionObserver`/any DOM/`document`, `localStorage`
(in the panel it works, but the "all state in the store" policy forbids it), `setInterval` longer
than minutes (use `alarms` only for real periods; for debouncing — `setTimeout`
recreated per event), `URL.createObjectURL` with large blobs (for json export —
`chrome.downloads.download({data})`, no DOM). Conversely, in the panel this is impossible: `sessions.*`,
`contextMenus.*`, `alarms`, `webNavigation` (available, but the listeners must live **in the SW**,
or they fall asleep). Verification rule: every Chrome-event listener is declared only in sw.js
(a lint script over the sources, M1).

## Medium

1. **M1 is too fat** (tree + store + journal + recovery + tests). Split: M1a — store + pure
   functions + unit tests (no browser), M1b — live tabs + opener heuristics + recovery skeleton.
   Otherwise "M1 acceptance" drags on and there is no early feedback.
2. **M4/M5 priorities vs everyday usability.** The FR-213 instruction, FR-701
   first-run, FR-212 autoscroll, "focus into filter", the keys screen — move into M2
   (agreed with review 09; details in 11-D2). Bookmarks/backups/QR — M4 as before.
3. **`commands`: 4 slots means 4 for the whole extension, `_execute_action` included.**
   Default (11-D5): `Alt+Shift+T` toggle panel (= `_execute_action`),
   `Alt+Shift+F` focus-into-filter, `Alt+Shift+W` close tree, `Alt+Shift+E` collapse tree;
   everything else — `all_commands` + manual assignment in `chrome://extensions/shortcuts`
   (an instruction screen in M2 instead of M5).
4. **Favicons.** M0: `fetch` from the SW to `_favicon` does not work; `Tab.favIconUrl` for
   example.com did not arrive (but title/complete did — a "favicon later than
   complete" race is possible). Matrix for M2: `<img _favicon>` from the panel (primary), `favIconUrl` after
   `complete+500ms` (supplementary), domain letter (fallback). Do not put this in M1.
5. **`contextMenus` `tab`: "accepted" ≠ "visible next to the native menu"** — in M2
   verify in headed Helium and keep "items at the very bottom of the menu" as the expected outcome.
6. **"Opened by whom" heuristics must be switchable off with one button** (and must not require
   `<all_urls>` by default; a content script for Ctrl/middle-click — opt-in only,
   an explanation screen — M2).
7. **Tests: the e2e rig already exists (drive_probe.py).** Extend it by M1a: the same
   chromedriver+sink combination = an e2e runner (scenarios in js, asserts in python). Close
   NFR-07 on it, not "we'll invent something later" (06 does not have this).

## Minor

- 02 FR-300: "F1 is impossible" — additionally: `suggested_keys` being "suggested" is a
  best-effort heuristic, real conflict resolution between extensions is not guaranteed; the doc
  says so, in the UI — show the current binding status (M2 screen).
- 03: the Helium API list (129 namespaces, from the binary's IDL) **does not contain `theme`,
  `system.*` as separate blobs, nor `menus`** — the line in 03 about "theme* not shown in
  navigation" must now reference the 10 §2 measurement, not "the docs exist".
- `windows.create({type:'panel'})→popup` — add to 02 as an explicit W (someone will
  definitely suggest "make it a separate window like SideView").
- `storage.sync` 100 KiB / 8 KiB per item (measured) — settings must fit; preview cache
  and favicon cache — local only (or don't cache at all).
- `sessions.getDevices()` returned `[]` — fine, we don't use it (S-5), but don't delete the line
  from 03 so nobody "researches" it again.

## Factual errors (before the M0 edits) — the summary is already folded into 03/04

| File:place | Was | Now (M0 measurement) |
|---|---|---|
| 03 §sidePanel, "theme = 120+" | "follow the browser theme" is implementable | no `chrome.theme` in Helium 152 (undefined despite the permission; 0 IDL) → FR-204 degrades |
| 04 G-02 | matching by `sessionId` | the field is absent → positional fingerprint + quarantine (11-D3) |
| 04 G-17 | `_favicon` "being measured" | fetch from the SW is dead; only `<img>` from the panel / fallback |
| 02 FR-502/503 | session export in M4 | export is an emergency mechanism, M2 |
| probe | `Object.getPrototypeOf` for API methods | API methods are own-properties of the object; otherwise false "no API" (was in probe v1) |

## What the plan is missing (checklist)

- [ ] an e2e runner on drive_probe (M1a) — scenarios: 50 s of create/close/move with a tree oracle;
- [ ] stress scenario "kill the SW during a batch operation" (M1b; NFR-03 becomes checkable);
- [ ] scenario "two windows: we toss a tab window-to-window" (attach/detach — one line only in 06);
- [ ] "panel open → browser restart → panel open again?" — Helium's behaviour is unknown,
      verify with a headed run (09 "Missing" item 1); the answer affects the first-run guide;
- [ ] limits: 500 tabs, 20 nesting levels, a tree with 30 roots — an entry into the M6 perf profile,
      but generate the tab profile file already in M1 (otherwise NFR-01 has nothing to be measured with);
- [ ] update policy: `tree.v1` → `v2` (migration + rollback), mentioned in 05, absent from the plan;
- [ ] a Known-issues page in the extension itself (a link from the panel), not only the README.

## What I would have done differently (max 5)

1. I would start M1a not with the tree but with **the protocol and the store** (B3) — a panel
   with two clients (a test html + the real one) validates the contract immediately.
2. I would move the FR-213/FR-701 instruction into M1: without it you cannot "live" in Helium
   from the first working build (see 09).
3. I would make "unattached-tab quarantine" a first-class UI surface (not an error),
   otherwise the recovery heuristic will look like a bug.
4. I would drop "Chromium native groups" through M3 in favour of our own
   group-tab (FR-109) — the double "group+tree" semantics is expensive; keep `tabGroups`
   integration as an option that is off by default.
5. I would publish up front (M2) in the README "what you won't get" and "how to enable tabs-only" —
   that removes 80% of future questions to the author.
