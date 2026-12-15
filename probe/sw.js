// Probe service worker: boots, runs the API probe, posts the result to the local sink.
// Manifest: MV3, background.type=module, side_panel.default_path = panel.html.
// onMessageExternal — a way to wake the SW and get the result WITHOUT manual clicks:
// a plain page on 127.0.0.1:8791 (see sink.py / scripts/drive_probe.py) sends
// chrome.runtime.sendMessage(extId, {type:"probe"}); this also checks externally_connectable.
import { report, probe } from "./probe.js";

chrome.runtime.onStartup.addListener(() => report("sw:startup"));
chrome.runtime.onInstalled.addListener(() => report("sw:installed"));
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
// G-10: do suggested_key bindings actually fire (incl. the 4th and all_commands) — post a mark to the sink
chrome.commands?.onCommand?.addListener((name) => {
  fetch("http://127.0.0.1:8791/", { method: "POST",
    body: JSON.stringify({ _from: "sw:command:" + name, _ts: Date.now() }) }).catch(() => {});
});
chrome.runtime.onMessage.addListener((m, _s, sendResponse) => {
  if (m?.type === "probe") { report("sw:msg").then((r) => sendResponse({ ok: true, ts: r._ts })); return true; }
});
chrome.runtime.onMessageExternal.addListener((m, sender, sendResponse) => {
  if (m?.type === "hello") { sendResponse({ ok: true, id: chrome.runtime.id, manifest: chrome.runtime.getManifest().version }); return true; }
  if (m?.type === "probe") { report("sw:external").then((r) => sendResponse({ ok: true, ts: r._ts })); return true; }
  if (m?.type === "panel") {  // open panel.html as a tab: chromedriver will see it,
                             // and panel.js runs the probe itself and posts the result
    (async () => {
      const res = { openErr: null, tabErr: null };
      try { const t0 = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
            await chrome.sidePanel.open({ tabId: t0[0].id }); } catch (e) { res.openErr = e.message; }
      try { await chrome.tabs.create({ url: chrome.runtime.getURL("panel.html"), active: false }); }
      catch (e) { res.tabErr = e.message; }
      const r = await probe(); r._from = "sw:panel-probe"; r._panelOpen = res;
      try { await fetch("http://127.0.0.1:8791/", { method: "POST", body: JSON.stringify(r, null, 1) }); } catch (e) {}
      sendResponse({ ok: true, openErr: res.openErr, tabErr: res.tabErr });
    })();
    return true;
  }
});
report("sw:boot");