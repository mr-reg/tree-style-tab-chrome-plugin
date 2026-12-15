#!/usr/bin/env python3
"""Direct CDP attach to the extension's service worker (Helium exposes the SW target in /json/list).
Answers: does the extension have chrome.sidePanel and what does open() do."""
import json, sys, time

import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdpmini import CDP, targets  # noqa: E402

CDP_BASE = "http://127.0.0.1:9333"

EXPR = """(async () => {
  const d = { ext: chrome.runtime.id, sp: typeof chrome.sidePanel,
    open: typeof chrome.sidePanel?.open, behavior: typeof chrome.sidePanel?.setPanelBehavior,
    actions: typeof chrome.action };
  let ws = [];
  try { ws = await chrome.windows.getAll(); d.windows = ws.map(w => ({id: w.id, type: w.type})); } catch (e) { d.werr = String(e); }
  try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); d.behaviorOk = true; } catch (e) { d.behaviorErr = String(e); }
  try { await chrome.sidePanel.open({ windowId: ws.find(w=>w.type==='normal').id }); d.opened = true; } catch (e) { d.openErr = String(e.message || String(e)); }
  try { d.opts = await chrome.sidePanel.getOptions({ windowId: ws.find(w=>w.type==='normal').id }); } catch (e) { d.optsErr = String(e.message || String(e)); }
  return JSON.stringify(d);
})()"""


def main():
    sws = [t for t in targets(CDP_BASE) if t.get("type") == "service_worker"
           and "pkaeakbbefkpmlnjadfjaghhaiolepdh" in t.get("url", "")]
    if not sws:
        print("[-] no SW target: the extension is not loaded at all")
        for t in targets(CDP_BASE):
            print("   ", t.get("type"), "|", t.get("url", "")[:90])
        return 1
    c = CDP(sws[0]["webSocketDebuggerUrl"], timeout=25)
    r = c.evaluate(EXPR)
    print("[=] SW:", json.dumps(r, ensure_ascii=False)[:1500])
    return 0


if __name__ == "__main__":
    sys.exit(main())
