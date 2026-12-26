# Installing TreeTab (Helium / Chromium 116+)

1. Build the extension:
   `bash scripts/build.sh`  → the `dist/` directory
   (or download a released `treetab-store-<ver>.zip` and unpack it into an
   empty folder — the store zip has no wrapper folder, its root is the
   extension itself, so the unpacked folder is what step 4 wants).
2. In Helium open `helium://extensions` (or `chrome://extensions`).
3. Turn on **Developer mode** (the switch at the top right).
4. **Load unpacked** → select the `dist/` directory (or the unpacked zip).
5. Open the side panel: click the TreeTab icon in the toolbar
   (or right-click a tab → Extensions → TreeTab → More actions).
6. The panel docks on the right. To keep it open across tabs:
   click the extension icon → "Allow in all sites/Continue in TreeTab" →
   Chrome itself keeps the side panel per window.

Horizontal tabbar: the extension cannot hide it (see docs/04 §G-19).
In Helium one time is enough: Settings → Appearance → Browser layout → **Vertical**,
the native tab strip becomes a narrow vertical strip and the TreeTab tree goes on the right.

## Verification

- `node --test test/unit/` — unit tests for the core and the background layer (65).
- `bash scripts/build.sh && python3 scripts/e2e.py` — live e2e on Helium
  (requires `/opt/helium/chromedriver`), expected final line:
  `checks: {open..restore_group: True}`.

## Keyboard shortcuts

`chrome://extensions/shortcuts` — assigned there (chrome.commands).
By default: Alt+Shift+T collapse, Alt+T new child, Alt+Shift+Z undo, Alt+Shift+O collapse others.

## Updating

Load unpacked picks up changes after the Refresh button on the extensions page.
