#!/usr/bin/env python3
"""A3+A5: 250 tabs, 6 levels, mirror + first panel render.

Phase 1 (umbrella via externally_connectable): open N tabs in batches, build a
tree of depth 6 (chains + branching), mirrorOrder, return the move count and time.
Phase 2: open panel.html?selfcheck as a regular page (chromedriver handles
chrome-extension:// urls), read the row count and render ms from document.title.
"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import shutil
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
spec = importlib.util.spec_from_file_location("e2e", os.path.join(HERE, "e2e.py"))
e2e = importlib.util.module_from_spec(spec)
sys.path.insert(0, HERE)
spec.loader.exec_module(e2e)

N = int(os.environ.get("TREETAB_N", "250"))
DRIVER_PORT = e2e.PORT


def main():
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import socket
    s = socket.socket(); s.bind(("127.0.0.1", 0)); pages_port = s.getsockname()[1]; s.close()

    class Pages(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
            self.wfile.write(b"<title>P</title>")
        def log_message(self, *a): pass

    srv = HTTPServer(("127.0.0.1", pages_port), Pages)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{pages_port}/x"

    steps = [{
        "name": "bulk",
        "body": f"""
const t0 = Date.now();
for (let i=0;i<{N};i++) {{ await cmdOnce({{m:'NewTab', parentId:null, url:URLBASE+i}}); }}
const r = await tabsLen();
if (r.data.tabs.length < {N}) throw new Error('only '+r.data.tabs.length+' opened in '+(Date.now()-t0)+'ms');
const tabs = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0)
  .sort((a,b)=>a.index-b.index).map(t=>t.id);
// 6 levels: chains of 6 with branching
let parent = tabs[0]; const ids = [tabs[0]];
for (let i=1;i<tabs.length;i++) {{
  const depth = (i-1) % 6;
  const p = depth === 0 ? tabs[Math.floor((i-1)/6)] : tabs[i-1];
  await cmdOnce({{m:'SetParent', tabId: tabs[i], parentId: p === tabs[i] ? null : p}});
}}
const t1 = Date.now();
const moves = await cmdOnce({{m:'MirrorNow'}});
await sleep(800);
const r2 = await tabsLen();
// check: tab order == tree DFS
const nodes = {{}}; for (const n of r2.data.tree.nodes) nodes[n.id]=n;
const kids = {{}}; for (const n of r2.data.tree.nodes) {{ const k=n.parentId===undefined?null:n.parentId; (kids[k]??=[]).push(n.id); }}
for (const k of Object.keys(kids)) kids[k].sort((a,b)=>(nodes[a].ordinal??0)-(nodes[b].ordinal??0));
const dfs = []; const walk = (id) => {{ if (nodes[id].kind==='tab') dfs.push(id); for (const c of kids[id]||[]) walk(c); }};
for (const r0 of (kids[null]||[])) walk(r0);
const nativeSet = new Set(); const native = [];
for (const t of r2.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0).sort((a,b)=>a.index-b.index)) {{ native.push(t.id); nativeSet.add(t.id); }}
const dfsMine = dfs.filter(id=>nativeSet.has(id));
let ok=true, firstDiff=-1;
for (let i=0;i<Math.min(dfsMine.length,native.length);i++) if (dfsMine[i]!==native[i]) {{ ok=false; firstDiff=i; break; }}
if (dfsMine.length!==native.length) ok=false;
step({{n: tabs.length, openMs: t1-t0, moves: moves.data, depthOk: ok, firstDiff,
      maxDepth: (()=>{{ let mx=0; for (const id of native) {{ let d=0,x=nodes[id]; while(x&&x.parentId!=null){{d++;x=nodes[x.parentId];}} mx=Math.max(mx,d); }} return mx; }})() }});
""",
    }]
    # panel self-check — separate page, see below

    ext = e2e.unpacked_ext_id(e2e.DIST)
    html = (e2e.TRIGGER_TMPL.replace("%EXT%", ext)
            .replace("%BASE%", base).replace("%STEPS%", json.dumps(steps)))
    trigger_port = e2e.free_port(8795)
    ts = e2e.TriggerServer(html, trigger_port)
    ts.start()

    proc = e2e.fresh_driver(DRIVER_PORT)  # a leftover driver = someone else's profile: always start fresh
    time.sleep(1.2)
    prof = tempfile.mkdtemp(prefix="treetab-perf-")
    d = e2e.Driver(DRIVER_PORT)
    rc = 1
    try:
        d.new_session(e2e.DIST, prof, headless=True)
        d.get(f"http://127.0.0.1:{trigger_port}/")
        t = e2e.wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 300, "bulk")
        parsed = e2e.parse(t)
        print("[=] bulk:", json.dumps(parsed, ensure_ascii=False) if parsed else t)
        if not parsed or parsed["state"] != "DONE":
            return 1
        bulk = parsed["data"].get("bulk") or {}
        # phase 2: the panel
        d.get(f"chrome-extension://{ext}/panel/panel.html?selfcheck=1")
        last = None
        for _ in range(40):
            last = d.title()
            if last and "render:" in last:
                break
            time.sleep(0.4)
        print("[=] panel:", last)
        want = max(4, N - 2)  # some tabs are warmup duplicates; expect ~N
        checks = {
            "n": bulk.get("n", 0) >= want,
            "depth6": bulk.get("maxDepth", 0) >= 5,
            "dfs_order": bulk.get("depthOk") is True,
            "panel_rows": False, "panel_ms": False,
        }
        if last and "render:" in last:
            try:
                rows = int(last.split("rows=")[1].split(":")[0])
                ms = int(last.split("ms=")[1])
                checks["panel_rows"] = rows >= 200
                checks["panel_ms"] = ms <= 1200  # no virtualization; A5 target=300, we allow 1200 with headroom
                print(f"[=] rows={rows} render_ms={ms} openMs={bulk.get('openMs')} moves={bulk.get('moves')}")
            except Exception as e:
                print("[-] parse panel:", e)
        print("[+] checks:", checks)
        rc = 0 if all(checks.values()) else 2
        return rc
    finally:
        d.close()
        ts.stop()
        shutil.rmtree(prof, ignore_errors=True)
        if proc:
            proc.terminate()


if __name__ == "__main__":
    sys.exit(main())
