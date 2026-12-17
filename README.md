# TreeTab

A tab-tree extension for Chromium browsers — the equivalent of Firefox's
**Tree Style Tab** — living entirely in the browser's **built-in side panel**
(`chrome.sidePanel`). No separate window, no embedded HTML, no popup iframe:
the tree is a real side panel, docked to the window, `Alt+Shift+S` to toggle.

Status: working v1, English-only UI. Developed and tested against
**Helium 0.16.2.1 (Chromium 152)** and **Chromium 159**; any Chromium ≥ 116
should work (feature-detected).

## Features (v1)

- vertical tree: every tab is shown under the tab that opened it (the opener
  link survives restarts and session restores), collapse/expand, drag & drop
  re-parenting and re-ordering;
- Firefox-model pinning: one click pins a tab natively — it leaves the tree and
  joins the icon strip on top (click switches, middle-click closes, right-click
  unpins); tabs opened from a pinned tab regroup under a "Tabs from X" row;
- the native tab strip mirrors the tree order (DFS), so keyboard/OS-level tab
  switching follows the tree;
- close semantics that do not surprise: "Close tabs opened from this one",
  subtree close with undo ("Undo close subtree"), mass-close confirmation;
- auto-collapse of idle branches, auto-pin rules, duplicate detection
  ("Close duplicate tabs…"), tab search/filter (`/`), live indicators
  (audio/pinned), session pruning of orphans;
- share a subtree as QR / copy as Markdown list, bookmarks import into tree;
- keyboard-first: every command has a shortcut (`Alt+T` new child tab,
  `Alt+Shift+T` collapse subtree, `Alt+Shift+Z` undo close, `Alt+I`/`Alt+O`
  move the tab up/down its level, `Alt+Shift+O` lift it out of its parent,
  `Alt+Shift+P` native pin; dragging a tab needs no modifier — press and move);
- settings page with live theme, sensible defaults, per-section guards,
  "Restore defaults…";
- recovery: after a browser crash or an extension update the tree is rebuilt
  from opener history; unplaced tabs are listed with a one-click "place back".

## Install

1. Build: `bash scripts/build.sh` → `dist/`
   (or download a released `treetab-<version>.zip` and unpack it — it expands
   to a single `treetab-<version>/` folder with `INSTALL.txt` inside; the zip
   is a release artifact, not committed).
2. Open `chrome://extensions` (Helium: `helium://extensions`).
3. Enable **Developer mode**.
4. **Load unpacked** → select `dist/` (or the unpacked `treetab-<version>/`
   folder — the one that contains `manifest.json`).
5. Click the TreeTab toolbar icon (or right-click a tab → Extensions →
   TreeTab → More actions). Pin the panel via the browser menu to keep it open
   across tabs.

For a nicer companion: in Helium set Settings → Appearance → Browser layout →
Vertical, so the native strip becomes a thin rail and the tree sits on the
right. The extension cannot hide the horizontal tab strip itself — no
extension can (verified empirically, see `04-feasibility-gaps.md` §G-19).

## Releases

- Source of truth: git tag `vX.Y.Z` == `dist-src/manifest.json` version
  (gated by the unit tests). Pushing the tag runs the `release.yml` workflow:
  regression gate, GitHub Release with two zips — `treetab-<v>.zip`
  (unpacked-load folder) and `treetab-store-<v>.zip` (Chrome Web Store, flat) —
  and, once the CWS secrets are configured, upload + publish via the store API.
- The FIRST store item must be uploaded once manually in the
  [Developer Dashboard](https://chrome.google.com/webstore/devconsole) (the API
  cannot create items); `docs/STORE-LISTING.md` is the copy-paste kit for that.
- Local builds: `bash scripts/make_package.sh` (folder zip) /
  `bash scripts/make_store_zip.sh` (store zip). `scripts/build.sh` strips
  developer hooks by default; `--dev` keeps them for the local probes.

## Repository layout

| Path | Contents |
|---|---|
| `src/` | the extension: `core/` (tree store, policies, pure logic), `bg/` (service worker), `panel/` (side panel UI), `options/`, `shared/` (protocol/bridge/config), `strings/en.js` (all UI strings) |
| `dist-src/manifest.json` | the MV3 manifest (copied into `dist/` by the build) |
| `test/unit`, `test/panel` | Node unit tests + jsdom integration (panel/options/SW) |
| `test/e2e/` | WebDriver (Selenium) e2e suite, run in the Docker matrix |
| `scripts/` | build, coverage, regression gate, Docker matrix, probes |
| `docs/` | e2e matrix notes, UX review log, Yandex Browser analysis |
| `01…11-*.md` (root) | research & design: TST feature inventory, requirements (FR-xxx), Chrome capability study, gap analysis (G-xx), architecture, implementation plan, review notes |
| `probe/` | MV3 probe extension used to measure the real API surface (see its README) |
| `AGENTS.md` | the development rules this repo enforces |

## Development

```bash
bash scripts/build.sh            # dist/ (no bundler; MV3 eats ES modules)
bash scripts/regress.sh --quick  # unit + jsdom + FR-matrix, no browser
bash scripts/regress.sh          # full gate incl. live Helium e2e (needs /opt/helium)
node scripts/coverage.mjs        # coverage gate for src/ (threshold 80%)

# e2e matrix (Docker; the single source of truth for e2e):
bash scripts/docker-e2e.sh --all # 51 WebDriver tests × pinned browser images
```

Python tooling needs `selenium` (local `.venv-e2e/`, see `scripts/setup_e2e.sh`);
the Docker matrix needs Docker and pulls the pinned images listed in
`e2e.lock.yaml`. Browsers/versions: `e2e.config.yaml`.

The design docs are honest documents: `04-feasibility-gaps.md` lists what a
side-panel tree **cannot** do in Chromium (and what we do instead), and
`docs/YANDEX-BROWSER.md` documents a browser that blocks unpacked extensions
outright. Read them before planning features that assume CDP or tab-strip
control.

## License

MIT — see [LICENSE](LICENSE). Vendored third-party code and its license:
[LICENSE.third-party.txt](LICENSE.third-party.txt).
