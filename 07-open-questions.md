# 07. Open questions, risks, what I need from you

The questions are phrased so they can be answered with one word/choice.
The Q numbers are used in 02 (requirements) and 06 (the plan).

## Q-01. Installation in Helium: how do you plan to install the extension? (an answer is needed before M2)

Found: a `.crx` from the CLI does **not** install in Helium 0.16.2.1 (the window opened, the panel
did not appear); `--load-extension` works; Developer Mode is available in Helium (there is
`resources/extstore_fixups`, an installed uBlock coming from the `--load-extension` path
`/opt/helium/resources/ublock`).
Options:
- **A. Developer Mode + "Load unpacked"** (the most reliable; cons: the "Developer Mode"
  warning and code shared via a folder).
- **B. Our own `.crx` + an install policy** (`ExtensionInstallForcelist`/`ExtensionSettings`
  via `/etc/opt/chromium/policies/managed/*.json`; in Helium #1737 "Extension Policies
  Failing" — needs checking).
- **C. Chrome Web Store** (Helium installs from CWS: #2275 "unable to install one particular
  extension" — selectively).
- **D. For yourself only: A**, then consider C.

My recommendation: **D** (A now, C eventually), B — only if A annoys you.

## Q-02. How much "exactly like TST" is needed? (affects the volume by 1.5–2×)

TST = 124 js files, ~854 localization entries, dozens of enum policies. "Exactly the same" in
full = M0–M6 + another ~80–120 h for option parity. Options:
- **A. A port of the core (M0–M4) + parity on daily scenarios** (recommended): the same feel,
  ~90% of the features, without 100 options.
- **B. 1:1 on options** (including all "Open as…" triggers, all themes, all warning modes).
- **C. A minimally working vertical tree (M0–M2)**, the rest as it becomes necessary.

## Q-03. The conflict with Helium's native vertical tabs (an answer is needed before M1)

Helium has its own vertical tabs (`ui/layout/vertical.patch`) and it **will not let an extension
hide them** (G-04, issue #2490 is open). So three pictures are possible:
- **A. We are the panel, the native vertical tabs are off** (recommended): a clean TST experience,
  a horizontal tabbar + our panel.
- **B. Coexistence**: Helium's vertical tabs + our panel next to them (a double tab
  list; space, consistency — pain).
- **C. We are the only tabs, the tabbar is hidden by the user's hand** (in Helium that is
  possible with a frameless mode; then our UI must support a "full tab bar" mode: hover, contexts, etc.).
The answer is needed as "what will you enable in Helium", because that determines the row height,
the presence of a "native" context and the point of part of the menu (FR-302 becomes meaningless under C).

## Q-04. What do we do about the "panel header" (G-04)?

Chrome/Helium do not let you remove it. Design options:
- **A. Accept it**, a dense UI (a 24 px row, 20 px compact).
- **B. Accept it + ask Helium for an upstream patch** (they already have request #2490; we can
  write them a "hide panel header for extension panels" patch). I recommend A + filing
  an upstream request without blocking ourselves.

## Q-05. Double truth about the tab order (G-04)

Tabs physically live in the tabbar, it sets the order. In the panel we can also reorder.
- **A. The panel always mirrors the real order** (recommended): DnD in the panel = `tabs.move`.
- **B. The panel has "its own" order** (the tree looks nicer, but it lies to the tabbar; when
  switching via Ctrl-Tab the order is "not the right one").

## Q-06. ~~Helium Containers~~ — **CLOSED: WE DON'T DO IT (the user's decision, S-1)**

The question is withdrawn: containers are excluded from v1 entirely (02 §0', 04 §G-20). For
reference: Helium's UI has containers (a Brave port), but of the 129 extension namespaces in the
152 binary `braveContainers` is absent — so there would be nothing to "play" with at all.
We do not introduce `ContainerProvider` in the code even as a stub.

## Q-07. Multiselect: is synchronization with the tabbar needed? (G-09)

- **A. Our selection = the source of truth**, we highlight the tabbar best-effort (recommended).
- **B. Two-way synchronization via `tabs.highlight`/`onHighlighted`** — nicer,
  but an event storm, and the "highlighted" semantics in the Helium vertical layout is unknown.

## Q-08. Shortcuts (G-10): your defaults?

F1 is not allowed (Chrome requires Ctrl/Alt). I propose:
- open/close the panel — `Alt+Shift+T` (`_execute_action`, 1 of the 4 slots);
- collapse all — `Alt+Shift+C`; expand all — `Alt+Shift+E`;
- close tree — `Alt+Shift+W`; everything else — via `all_commands` and a settings screen.
I need your verdict (or your own set), since those are 4 default slots = 1/4 of the whole limit.

## Q-09. A tab preview (C4) — wait for 155+ or cut it?

Helium 152 has no `tabs.captureTab` (grep). In Chrome it is experimental even in 152.
- **A. We cut it in v1** (recommended), a tooltip + favicon.
- **B. We do it once the API appears** (a feature flag).

## Q-10. Licensing (TST is MPL-2.0)

Porting "by ideas/requirements" (what these files are) is clean. Copying code lines or
`_locales` from TST makes our files MPL derivative (an obligation to keep the notice).
- **A. Clean-room** (recommended): we write all strings/code from scratch; in the README — "inspired
  by Tree Style Tab (piroor), MPL-2.0".
- **B. I allow borrowing localization/small fragments** → then MPL headers + ATTRIBUTION.

## Q-11. Your participation in M0 (2 minutes in the GUI, once)

Automating Helium did not work (03 §3.13): CDP does not attach to an extension page,
headless does not bring the extension up, a `.crx` does not install from the CLI. One manual run
is needed: start the probe and open its panel (or `chrome://extensions` → Inspect views).
- **A. You do it yourself per the `probe/README.md` instructions** (recommended, the file is ready).
- **B. We run it on vanilla Chrome** (fully automatic) + a manual cross-check on Helium later.
- **C. We start M1 without probes** (risk: some of the facts about Helium will turn out wrong;
  06 M0 then goes "to the tail").

## Risks (not questions, but things to keep in mind)

| # | Risk | Probability | What we do |
|---|---|---|---|
| R-1 | Helium #386: the panel does not open by click/shortcut | medium | 3 entry paths + a manual test on 0.16.2.1 (M0) |
| R-2 | Helium's slow extension start (#1199/#2987) → races during recovery | high | lazy recovery, idempotency (05 §5.9-4) |
| R-3 | No `setTabValue` → the tree recovery is a heuristic | medium | sessionId + fingerprint, metric ≥95%, degrade gracefully |
| R-4 | The MV3 SW dies → "twitching" of the panel | medium | deltas + snapshot, no keepalive |
| R-5 | Double navigation (tabbar+panel) annoys the user | medium | Q-03/Q-05 before M1 |
| R-6 | The panel header eats space | low (trimmed in Helium) | a dense UI, an upstream request |
| R-7 | The "who opened it" heuristics get it wrong (D1) | medium | a confidence threshold, "no control", logs explaining the choice |
| R-8 | Helium moves to 159+ and breaks something | medium | feature-detection + a CI version matrix |
| R-9 | A conflict with existing extensions (uBlock, DarkReader, Sidebery ports) | low | we touch nothing in page DOMs (we have no content scripts in v1) |
| R-10 | The TST volume (M0–M6 ≈ 150–230 h) is larger than expected | medium | Q-02: scope A (M0–M4 ≈ 90–140 h) |

## What I consider settled (so as not to ask about trivia)

- MV3, no `debugger`, no content scripts in v1, no telemetry, no external CDNs;
- the panel = a global side panel; the engine = the SW; state = `storage.local`, settings = `storage.sync`;
- TypeScript + `node:test` + e2e on vanilla Chromium in CI, manual acceptance on Helium;
- a clean `core/` without `chrome.*` (testable in Node);
- licensing: clean-room (A), unless you say otherwise;
- UI language: **en only** (S-2), the language of documentation/comments: Russian
  *(stale — the project is now English-only; see AGENTS.md §5)*.

## Q-12. Hiding the horizontal tabbar (FR-213) — how do we live with it?

Technically, from an extension — **impossible** (04 §G-19.1: no `tabStrip` API, no
`windows.tabStripVisible`, no `frame` in `windows.update`; `TabStripVisible` in the binary is a
metric name). What I can do and what your choice means:

- **A. Helium → vertical layout + our extension, we collapse the native vertical strip
  into icons** (recommended). No horizontal tabbar at all; our list is the primary one;
  the collapsed native strip stays as "emergency" access to the tabs (it too cannot be removed
  by an extension). One click in `helium://settings` + one checkbox in the Helium settings.
- **B. A + Zen Mode** (`helium.browser.zen_mode`, pin — `Ctrl+Shift+L`): additionally
  the top chrome strip hides (the address bar slides out on hover). The most
  "tabs only" possible, but the address bar becomes a hover-ephemeral thing — not everyone's cup
  of tea for every day.
- **C. A Chromium-compatible path without a layout change:** the tabbar stays, but our extension
  duplicates the tabs in the panel (a TST-like UX "as in Firefox over the native tabbar").
  The worst option in terms of screen space, but it works in vanilla Chrome.

My default plan if there is no answer: I do A, include a hint switch
for Zen Mode (B) and build the UI so that C also works (the layout must not break the extension).

## Q-13. Scope trivia I decided myself (object if it is not so)

- The string language is `en` only, but extracted into `strings/en.ts` so that `ru` would be added
  by one file.
- Themes: 2 built-in + automatic browser colours; **we do not give the user their own CSS** (S-3).
- Performance/rendering: **no user switches**, constants in
  `config/perf.ts` (the virtualization window, debounce, favicon cache) (S-4).
- Cross-device exchange: Copy Links / a link QR only (FR-505); no "Send to Device" (S-5).
