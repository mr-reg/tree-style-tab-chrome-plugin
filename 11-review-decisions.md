# 11. Decisions from the review (08-architect + 09-user)

Each decision: ID, what was decided, source. This is the binding revision of the plan;
01–10 stay as history (M0 fact corrections are already folded into 03/04).

## D1. Tab order = "we mirror" (08-B1)

Target `Tab.index` = the tree traversal order (the pinned zone comes first, within a level —
TST order). Mirroring happens via batched `tabs.move` with echo suppression: a
transaction registers the expected set of `(tabId→toIndex)` with a nonce; matching
`onMoved` events do not trigger replanning; after the storm — one convergence to the target
order (2 passes of stable sort are enough; looping is excluded by the determinism of the target).
Pinned tabs are not moved. Native groups are moved as a whole. Acceptance: reordering 50 nodes ≤1 s,
0 "extra" replans after the storm (e2e).

## D2. Milestone moves (09 "What I want first", 08-C2)

Into M2 instead of M4/M5: the "tabs only" layout screen + first-run (FR-213a, FR-701);
tree export/import as json as an emergency mechanism (FR-502-lite); autoscroll to the active
tab (FR-212-lite); focus-into-filter shortcut; a "assign your keys" instruction screen.
DnD stays in M3, bookmarks/QR/backup-rotation in M4. Honest estimate:
M1 55–75 h, M2 45–65 h, M3 25–35 h, M4 25–35 h, M5 20–30 h (v1 "liveable" ≈ M1+M2).

## D3. Recovery without sessionId (08-B2, M0 measurement)

Snapshot key: `(windowOrdinal, index, url, lastAccessed, title)`. Matching: 1:1 on
unique urls → greedy minimum |Δindex| over the ambiguous ones → the rest go to **quarantine**
(a first-class panel zone "unattached", with "attach to…" and "detach to roots").
Metric: ≥95% of unique, ≥80% of ambiguous over 200 tabs + an "N of M" report in the panel.
Json export (D2) is the guaranteed restoration path; import builds the tree exactly.

## D4. Panel↔SW protocol (08-B3)

One `runtime.Port("panel")`; `{t:"hello",lastSeq} → {t:"state",seq,tree,prefs,windows}`,
catch-up `{t:"delta",seq,ops[]}` from a 512-op ring buffer; commands `{t:"op",op,nonce}` →
`{t:"op-done",nonce,error?}`; deltas are idempotent (upsert/remove). The panel does not read
`chrome.tabs` for the tree. All Chrome event listeners live only in sw.js (lint script).

## D5. Four default shortcuts (08-C3, 09-2, "focus" outranks "collapse all")

`Alt+Shift+T` = toggle panel (`_execute_action`), `Alt+Shift+F` = focus into filter,
`Alt+Shift+W` = close tree, `Alt+Shift+D` = collapse/expand tree. Everything else — via
`all_commands` + manual assignment (instruction in first-run).

## D6. Favicons (08-C4, M0)

Hierarchy: `<img src=…/_favicon/?pageUrl=…>` from the panel DOM → `Tab.favIconUrl` after
complete → domain letter (SVG). No fetch from the SW. The mandatory test is the first task of M2.

## D7. Fallbacks without `chrome.theme` (M0)

Two built-in themes (Proton-like, High Contrast) + `prefers-color-scheme`.
CSS tokens are the single mechanism; in vanilla Chrome the theme will be ignored (one code path).

## D8. Native groups (08-I4)

FR-110 (`tabGroups` synchronization) is an option **off** by default; our own
group-tab (FR-109) is primary. This removes the double "group+tree" semantics from M1–M2.

## D9. What we take from the user complaints as explicit requirements (09)

- FR-800 (M): a restoration report "N of M, broken: …" + manual re-attaching (implementation of D3);
- FR-801 (M): a close-policy indicator in the × tooltip (visible what will happen to the children);
- FR-802 (M): "show the active tab" — auto-expand+scroll on external activation
  (Ctrl-Tab, navigation buttons) — part of FR-103/212, but guarded by its own e2e;
- FR-803 (M): detach subtree by keyboard (to the roots), not only via DnD;
- FR-804 (M2): a "what you won't get" page + "how to enable tabs-only" right in the panel
  (a link in the ⋮ menu), not only in the README;
- FR-805 (S): dragging by the bottom/top edge of the panel = "to a new window" (Chrome
  treats a native drag from the panel beyond its bounds as a drag-tab; checked in M3, on
  failure — a "⧉ new window" button on hover).

## D10. The Q-03 vs Q-12A contradiction is resolved (09)

The default base configuration and all acceptance criteria: **Q-12 A** (Helium vertical layout,
native strip collapsed/disabled, no horizontal tabbar). The "tabbar enabled" variant (vanilla
Chrome) stays supported but not target; the multi-select semantics G-09 and FR-302 are checked
in both layouts, the base one being A.

## D11. Implementation language (implementer's decision)

No build steps: plain ES modules + JSDoc types, `node --test` for the core, e2e on the
chromedriver152+sink combination (drive_probe). TypeScript only if real pain appears;
05 allowed for it. Argument: MV3 loads ESM natively, zero dependencies, NFR-04.

## D12. What we do NOT do no matter what (fixed against regressions)

No container/localization/user-CSS/perf-option/device-share stubs — we do not introduce them (S-1…S-5).
No "separate window" as the primary UI — we do not introduce it (FR-000), including `windows.create(panel)`.
