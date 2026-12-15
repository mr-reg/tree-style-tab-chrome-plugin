#!/usr/bin/env python3
"""A7: panel DnD handlers (synthetic DragEvents — trusted drag is not possible headless).

Phase 1: the umbrella opens 6 tabs and builds two branches.
Phase 2: panel.html?selfcheck=dnd drags the second row onto the first and reports
in document.title: PANEL:dnd:ok / PANEL:dnd:bad:...
"""
import importlib.util, json, os, subprocess, sys, time, tempfile, shutil, threading, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
spec = importlib.util.spec_from_file_location("e2e", os.path.join(HERE, "e2e.py"))
e2e = importlib.util.module_from_spec(spec)
sys.path.insert(0, HERE)
spec.loader.exec_module(e2e)

DRIVER_PORT = e2e.PORT


def main():
    steps = [{"name": "mk", "body": """
for (let i=0;i<6;i++) { await cmdOnce({m:'NewTab', parentId:null, url:URLBASE+i}); await sleep(80); }
const r = await tabsLen();
const tabs = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0).sort((a,b)=>a.index-b.index).map(t=>t.id);
await cmdOnce({m:'SetParent', tabId: tabs[1], parentId: tabs[0]});
await cmdOnce({m:'SetParent', tabId: tabs[3], parentId: tabs[2]});
await cmdOnce({m:'MirrorNow'});
step('tree:'+tabs.length);
"""}]
    pages_port = e2e.free_port(e2e.PAGES_PORT)

    class Pages(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<title>P</title>")
        def log_message(self, *a):
            pass

    srv = HTTPServer(("127.0.0.1", pages_port), Pages)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{pages_port}/x"

    ext = e2e.unpacked_ext_id(e2e.DIST)
    html = (e2e.TRIGGER_TMPL.replace("%EXT%", ext)
            .replace("%BASE%", base).replace("%STEPS%", json.dumps(steps)))
    trigger_port = e2e.free_port(8795)
    ts = e2e.TriggerServer(html, trigger_port)
    ts.start()

    proc = e2e.fresh_driver(DRIVER_PORT)  # a leftover driver = someone else's profile: always start fresh
    time.sleep(1.2)
    prof = tempfile.mkdtemp(prefix="treetab-dnd-")
    d = e2e.Driver(DRIVER_PORT)
    try:
        d.new_session(e2e.DIST, prof, headless=True)
        d.get(f"http://127.0.0.1:{trigger_port}/")
        t = e2e.wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 240, "mk")
        parsed = e2e.parse(t)
        if not parsed or parsed["state"] != "DONE":
            print("[-] mk failed:", t)
            return 1
        print("[=] mk:", json.dumps(parsed["data"], ensure_ascii=False)[:120])
        d.get(f"chrome-extension://{ext}/panel/panel.html?selfcheck=dnd")
        last = None
        for _ in range(40):
            last = d.title()
            if last and "dnd:" in last:
                break
            time.sleep(0.4)
        print("[=] panel:", last)
        ok = bool(last) and "dnd:ok" in last
        print("[+] " if ok else "[-] ", "A7 synthetic DnD reparent")
        # ——— phase 3: group-tab.html (FR-121) ———
        gid = None
        trig2_html = (e2e.TRIGGER_TMPL.replace("%EXT%", ext)
                      .replace("%BASE%", base).replace("%STEPS%", json.dumps([{
                          "name": "grp",
                          "body": """
const r0 = await tabsLen();
const g = await cmdOnce({m:'NewGroup', windowId: r0.data.windowId ?? undefined, title:'SMOKE'});
await cmdOnce({m:'SetParent', tabId: r0.data.tabs.slice(-1)[0].id, parentId: g.data});
step('gid:'+g.data);
"""}])))
        ts2_port = e2e.free_port(8796)
        ts2 = e2e.TriggerServer(trig2_html, ts2_port)
        ts2.start()
        d.get(f"http://127.0.0.1:{ts2_port}/")
        t2 = e2e.wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 60, "grp")
        p2 = e2e.parse(t2)
        gid = p2 and p2["data"].get("grp", "").split(":")[-1].strip().strip('"')
        gt_ok = False
        if gid:
            d.get(f"chrome-extension://{ext}/panel/group-tab.html#{gid}")
            for _ in range(20):
                t3 = d.title()
                if t3 and "SMOKE" in t3:
                    src = d.source()
                    gt_ok = "SMOKE" in src
                    break
                time.sleep(0.4)
            if not gt_ok:
                print("[=] group-tab title/src:", t3, (d.source() or "")[:200].replace("\n", " "))
        print("[+]" if gt_ok else "[-]", "group-tab renders (FR-121)")
        ts2.stop()
        return 0 if (ok and gt_ok) else 2
    finally:
        d.close()
        ts.stop()
        shutil.rmtree(prof, ignore_errors=True)
        if proc:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
        subprocess.run(["pkill", "-f", f"user-data-dir={prof}"], capture_output=True)


if __name__ == "__main__":
    sys.exit(main())
