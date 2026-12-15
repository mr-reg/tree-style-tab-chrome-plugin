# 09. User review (I am exactly the person this is being written for)

I read this as a person who has had TST in Firefox for years, 150–200 tabs is normal,
reboots several times a day (Gentoo does not stand still), and I am being promised a side panel
in Helium instead. I don't develop browser internals, but I can build a patch in a fork.

## User verdict

Partially. I will switch if three things happen: the layout per Q-12 A (no horizontal
tabbar, the native strip collapsed), tree restoration after a reboot ≥99% on my profile,
not "≥95% over 200 tabs" from the M1 acceptance, and the panel guaranteedly opens by shortcut
and survives a browser restart. The core (nesting, collapse, parent close policies,
search) is planned as `M` — that is exactly what I use, you got it right here.
Until then Firefox with TST stays my working browser and this is a test ground.

## What annoys me already

1. **Two tab lists and a header that cannot be removed.** While the native Helium vertical
   strip is visible, I have two tab lists; collapsing it to "zero" is impossible (G-19.3: "it too
   cannot be removed by a plugin"), and the 24–40 px panel header is not hidden at all (W-03, Helium #2490).
   *What I want:* in reply — not "accept it as a given", but the exact place in Helium's code where
   the hole is, so I can build myself a patch; and a promise that the extension lives correctly at
   zero native-strip width once such a patch exists.
2. **Four shortcuts for life.** `suggested_key` max 4 (FR-300), F1 is dead (G-10), ~50 TST
   commands are left with one key per command and Ctrl/Alt only.
   Of the 4 proposed (Q-08) "expand all" I need less often than "focus to parent".
   *What I want:* keep the expand-all slot for me, that is enough; but let the key-assignment
   screen (M5) move into M2 — without it the first week is infuriating.
3. **Recovery after a reboot is a heuristic.** M1 acceptance: "≥95% of links restored over
   200 tabs" — that is up to 10 broken children per each of my reboots, and there are several reboots a
   day; D8 honestly says "Reopen Closed" will not bring the tree back. TST restored it exactly.
   *What I want:* after every start a report "restored N of M, broken: …" with a
   "attach manually" button, not silent orphans.
4. **Search requires focus in the panel.** There is a filter (FR-203, that is good), but you have
   to invoke it by clicking into the panel or `/` inside the panel; my Ctrl-F belongs to the page and
   is unavailable to the extension. *What I want:* one of the four slots for "focus into filter", otherwise
   I will be hunting 100+ tabs with my eyes.
5. **The panel cannot be opened programmatically and cannot be treated as "persistent" (G-04, G-05),
   plus R-1 (#386) with "medium" probability: the panel does not open on click at all.**
   If that reproduces on my 0.16.2.1 — I will not reach M2. *What I want:* repro #386 as
   the first item of M0, with my participation, not "three entry paths on paper".
6. **You cannot drag a tab/tree with the mouse outside the panel (G-07, A4).** "Move to New
   Window" as a menu item is not the same thing — I drag a tab into a new window dozens of times a day.
   *What I want:* at least a drag onto the window edge = "new window", or a shortcut for this command.
7. **"Opened by whom" triggers outside the panel are heuristics (D1, 5.4).** A plain click on a
   link does give openerTabId and nesting survives — that is the main thing, no worries here.
   But different policies for Ctrl-click and middle click in content will require an
   `<all_urls>` script by consent. *What I want:* that consent explained by one
   clear screen (H5), not a silent degradation.

## TST muscle memory you broke

- `F1` — show/hide the sidebar → does not carry over. Alt+Shift+T I will relearn in two days.
- ~50 shortcuts (`Alt+↑/↓`, `Alt+Shift+←→`, F2) → do not carry over, 4 slots (G-10).
- Ctrl-F search across tabs → partially: the filter itself exists, focus to it is not
  moved by a hotkey by default.
- `Ctrl-W` on a parent → **carries over**: FR-105 `M` distinguishes "from the panel" from "from outside
  (tabbar, Ctrl-W)", the close/liberate/promote policies are in place. That is what keeps me
  at this desk.
- Collapsed the read tree, expanded the working one (A2/FR-102, auto-expand FR-103) →
  carries over.
- Browser restart → same tree structure → partially: our own store + `sessionId`
  instead of `setTabValue`, accuracy is heuristic (G-02, metric ≥95%).
- Dragging the tree outside the panel into a new window → does not carry over (G-07), menu/button only.
- Middle click on a tab = clipboard (D4) → exists, but M5; dblclick-close (FR-402) is also M5 —
  a trifle, but exactly the kind you notice in the first week.
- Tab preview on hover (C4) → will not happen (G-15). Made my peace, a tooltip with a favicon is fine.

## About hiding the tab bar

The honest answer, and this is not an excuse. Measured: 143 namespaces in the binary, `tabStrip` — 0,
`windows.json` — 0, the reference page — 404, `TabStripVisible` — a metric name (04 §9.1).
A plugin cannot hide the tabbar and never will; **but Helium itself does it with one setting**,
and that is exactly what in Firefox I did via userChrome.css. The Q-12 A usable compromise:
what I click once — 1) `helium://settings` → Appearance → Browser layout →
Vertical tabs (the horizontal tabbar is gone); 2) turn on collapsing the native vertical
strip to icons; 3) install the extension. Zen Mode (B) with an address bar on hover I don't need,
I leave it as a checkbox "for the desperate".

What does NOT suit me about this compromise: the collapsed native strip still eats
width and duplicates the list, the panel header is there forever, and the extension cannot fix it.
My qualification is enough to build Helium with a patch — "they already have request #2490"
(Q-04) does not satisfy me as an answer: give me the map — which class draws the panel header,
and I will write the patch myself. Second: FR-213 with its instruction got shoved into M4, but it is
needed in the very first hour. Five lines in the README with the path to the setting — that is not M4,
that is M0 together with `go`. And notice the contradiction: the Q-03 A recommendation ("horizontal
tabbar + our panel") contradicts the Q-12 A recommendation (no tabbar). When I answer questions about
Q-03 I will answer from Q-12 A — clean this out of the plans before M1, because the layout determines
the multi-select semantics (G-09: "unknown" in the Helium vertical) and the point of FR-302.

## What I want first

1. A panel with the tree: nesting, collapse/expand, parent close policies
   (M1+M2, 45–65 h) — the order is right, M1 before UI is justified here.
2. An intact tree after a reboot (FR-112 is already in M1 — correct), BUT: backup rotation
   (FR-503) out of M4 into my M2, and a restoration report instead of quiet ≥95%.
3. Search across tabs (FR-203, M2) — ok, plus a focus shortcut (see above).
4. A working panel shortcut (in the M2 acceptance — ok) + a key-assignment screen
   instead of M5.
5. The "tabs only" instruction and first run (FR-213/FR-701, M4 per the plan) — move to M2.
   DnD (M3) and bookmarks (M4) can wait; without them the week is hard but doable.

About the hours: "90–140 h core" is pretty, but the v1 DoD requires FR-300/301, and the traceability
matrix puts them in M5; R-10 itself admits 150–230 h. Say honestly "a daily-usable
version is ~150 hours", I won't be offended; I get offended when the estimate lies.

## Missing for happiness

- A check in M0 and a guarantee: a panel open before closing comes back open
  after a reboot; otherwise it is an extra click every day — and I count those.
- A tree restoration report after start + manual re-attaching of the broken ones (see above).
- "Show the active tab": when Ctrl-Tab lands on an off-screen tab — auto-expand the branch and
  scroll to it. FR-212/out-of-view lives in M5 — move it to M2, this is about 100+ tabs.
- An indicator of the active parent close policy when hovering over × (TST has five
  policies, I must see what will happen to my eight children).
- `detach subtree` (detach a subtree to the roots) by keyboard, not only by dragging.
- A "what you won't get" page (the user-facing version of the table in 04) and the README layout —
  on day one, not as an M6 release appendix.
- A skeleton/indicator while the SW is cold: 50 ms (G-03) is invisible, but "the panel is silent, then
  suddenly" on old hardware looks like a crash.

## Conditions under which I stay on Firefox

1. The native vertical strip is not removable/collapsible and sits next to my panel
   as a second permanent tab list.
2. A real run of my 150–200 tabs through a reboot yields <99% of links or requires
   a manual "Try to recover tree structure" (5.5 item 5) more than once a week.
3. #386 confirms on my Helium 0.16.2.1: the panel does not open by click/shortcut.
4. The "closed a parent" race (5.9-1, R-2) even twice leaves orphans or garbage in the store —
   I don't use a tree I don't trust.
5. Search and arrow keys require keeping focus in the panel all day.
6. Every Helium install/update requires dancing (`Load unpacked`, #1737, #2275)
   — I am patient, but not infinitely.

And honestly, what is good in the plan: the limits are measured, not "probably" (04 §9 — grep
over the binary instead of trusting luck) — that is rare; the dropped containers/localization/CSS/
perf options are decided against bringing back as stubs — exactly what I don't need, thank you;
the engine in the SW with a thin-client panel — the only honest architecture in MV3, I don't
see the internals, and that is right.
