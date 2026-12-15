#!/usr/bin/env python3
"""Diagnose phase 2: does Chrome write session files on close, and what happens on restore."""
import importlib.util, sys, os, time, json, tempfile, shutil, glob, subprocess, urllib.request
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
spec = importlib.util.spec_from_file_location("e2e", os.path.join(HERE, "e2e.py"))
e2e = importlib.util.module_from_spec(spec); spec.loader.exec_module(e2e)

steps = [{"name": "open", "body": """
const r0 = await tabsLen();
for (let i=0;i<3;i++){ await cmd({m:'NewTab', parentId:null, url:URLBASE+i}); await sleep(300); }
step('opened');
"""}]

def sess_files(prof):
    out = []
    for d in glob.glob(os.path.join(prof, "Default")):
        for f in ("Current Session", "Last Session", "Current Tabs", "Last Tabs", "Preferences"):
            p = os.path.join(d, f)
            if os.path.exists(p):
                out.append(f"{f}={os.path.getsize(p)}")
    return ",".join(out) or "NOTHING"

def main():
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer
    class Pages(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
            self.wfile.write(b"<title>P</title>")
        def log_message(self, *a): pass
    pages_port = e2e.free_port(e2e.PAGES_PORT)
    srv = HTTPServer(("127.0.0.1", pages_port), Pages)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{pages_port}/x"
    ext = e2e.unpacked_ext_id(e2e.DIST)
    html = e2e.TRIGGER_TMPL.replace("%EXT%", ext).replace("%BASE%", base).replace("%STEPS%", json.dumps(steps))
    tp = e2e.free_port(8799)
    ts = e2e.TriggerServer(html, tp); ts.start()
    proc = e2e.fresh_driver(e2e.PORT)
    prof = tempfile.mkdtemp(prefix="treetab-dbg-")
    d = e2e.Driver(e2e.PORT)
    try:
        d.new_session(e2e.DIST, prof, headless=True)
        d.get(base + "warmup"); time.sleep(1)
        d.get(f"http://127.0.0.1:{tp}/")
        print("[1]", e2e.wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 40, "s1"))
        print("[files before close]", sess_files(prof))
        d.close()
        time.sleep(4)
        print("[files after close]", sess_files(prof))
        # session 2
        html2 = (e2e.TRIGGER_TMPL.replace("%EXT%", ext).replace("%BASE%", base)
                 .replace("%STEPS%", json.dumps([{
                     "name": "r", "body": """
const r = await tabsLen();
step(r.data.tabs.map(t=>t.url.slice(URLBASE.length)).join('|'));
"""}])))
        ts2p = e2e.free_port(tp + 1)
        ts2 = e2e.TriggerServer(html2, ts2p); ts2.start()
        d2 = e2e.Driver(e2e.PORT)
        d2.new_session(e2e.DIST, prof, headless=True, restore=True)
        d2.get(base + "warmup2"); time.sleep(1.5)
        d2.get(f"http://127.0.0.1:{ts2p}/")
        print("[2]", e2e.wait_title(d2, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 40, "s2"))
        d2.close()
    finally:
        ts.stop(); shutil.rmtree(prof, ignore_errors=True)
        proc.terminate()
        try: proc.wait(5)
        except Exception: proc.kill()

if __name__ == "__main__":
    main()
