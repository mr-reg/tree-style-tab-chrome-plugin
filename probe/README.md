# Probe: measuring the real API in your Helium (Q-11, M0)

This is a probe MV3 extension: it changes **nothing** in the browser, it only reads
the API surface and posts JSON to a local HTTP sink.

## Why the manual step is needed

Verified on Helium 0.16.2.1 (Chromium 152):
- `--headless=new` does not bring the extension up;
- CDP-attach to `chrome-extension://…/panel.html` does not work (the target is created,
  `Runtime.enable` never answers);
- installing a `.crx` from the command line does not work;
- with `--load-extension` the SW does not wake up by itself (you have to open the panel / inspect).

So one click in the GUI is necessary. ~2 minutes.

## Running (2 terminals)

```sh
# 1) the sink
python3 probe/sink.py            # listens on 127.0.0.1:8791, writes probe/results.json

# 2) an isolated profile (your working Helium is left alone)
sh scripts/run_probe.sh
```

`run_probe.sh` opens Helium with a clean profile `/tmp/treetab-probe-profile` and
loads the probe via `--load-extension`. Then in the window that opens:

1. Extensions button (puzzle) → "TreeTab probe" → **plugin icon → panel**
   (or right-click the icon → "Show in side panel").
2. If the panel does not open — that is repro #386: record it (does right-click → Open panel
   work?) and continue via `chrome://extensions` → "Inspect views: service worker"
   (the SW posts the result itself).
3. Open the probe's DevTools (in the panel: right-click → "Inspect") and press "Re-run probe"
   if the sink is empty.
4. Check the shortcuts: `Alt+Shift+J` (open the panel via `_execute_action`),
   `Alt+Shift+K/L/M` (commands). Assign your own shortcut in `chrome://extensions/shortcuts`
   and see whether it shows up in `all_commands`.
5. Close Helium and send the contents of `probe/results.json` (or just say "done").

## What exactly gets recorded (the list for M0-findings.md)

| Block | What we check | Which question it affects |
|---|---|---|
| `_sidePanel` | `getLayout`, `close`, `onOpened/onClosed`, `getPanelBehavior`, what `getOptions` does | FR-000, G-05, C10 |
| `_tabs.events` | whether `onHighlighted` exists | G-09, Q-07 |
| `_tabs.hide/show/label/captureTab` | confirmation of "no" | G-08, G-15, Q-09 |
| `_tabs.createSplit/splitWithTabId` | 152 cannot do it → confirmation | FR-111/split |
| `_tabs.probe` | is `openerTabId` set? is `sessionId` there? `lastAccessed`? | G-01, G-02 |
| `_tabs.updateOpener` | does `tabs.update({openerTabId})` accept (re-parenting) | G-01, D8 |
| `_tabs.queryAllCostMs` | the cost of `tabs.query({})` over N tabs | NFR-01 |
| `_misc.settingsPrivate` / `_misc.layoutPref` | whether `settingsPrivate` is available to a regular extension (can the plugin switch layout/tabbar) | FR-213, G-19.4 |
| `_favicons` | `_favicon/?pageUrl=…` status (200/404/403) | G-17 |
| `_menus.tabContext` | is `contexts:["tab"]` accepted | FR-302, G-06 |
| `_windows` | `type:"panel"`, `tabIds` in `windows.create` | 04 G-07, I8 |
| `_sessions` | `setTabValue` (absence expected) | G-02 |
| `_apis.braveContainers` | whether a Helium-containers API exists | G-12, Q-06 |
| `_storage.quota` | the actual quotas | 05 §5.5 |
| `_misc.theme` | `theme.getColor()` | FR-204 |
| `_misc.devices` | number of devices (for "no syncing") | G-11 |

## Files

- `manifest.json` — MV3 + all the permissions we care about + 4 commands (the suggested_key limit).
- `probe.js` — the probe itself (shared by the SW and the panel).
- `sw.js` — posts the result on startup/install and on a message from the panel.
- `panel.html/panel.js` — shows the JSON, has a "Re-run probe" button.
- `sink.py` — the sink (127.0.0.1:8791) + a `results-<timestamp>.json` copy.
- `../scripts/make_crx.py` — packaging into `.crx` (for the Q-01 B/C variants).

## Reset

```sh
rm -rf /tmp/treetab-probe-profile     # a clean probe profile
pkill -f probe/sink.py               # the sink
```
