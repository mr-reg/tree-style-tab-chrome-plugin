#!/usr/bin/env python3
"""E2E TreeTab on real Helium (headless) without manual clicks.

Method (the same one that closed Q-11 for probe):
  chromedriver 152 loads dist/ (--load-extension) + opens a local trigger
  page (http://localhost:PORT/), which via chrome.runtime.sendMessage(extId)
  wakes the SW and drives extension commands; results go to document.title.

Scenario:
  1. open 4 tabs (webext command NewTab from root)
  2. read the snapshot, find tabs by url
  3. SetParent: t2->t1, t3->t2, t4->t1
  4. mirrorOrder -> check tab order == DFS (1,3,4? -> 1,t2,t3? no: 1,[2,[3]],[4])
  5. CloseTree(t1, cascade) -> 0 tabs
  6. SW-agnostic reload: recovery check — new cycle: 3 tabs, SetParent,
     "restart" is emulated by restarting the driver on the same profile (storage.local survives)

Run: python3 scripts/e2e.py [--headed]
Requires: built dist/ (scripts/build.sh), /opt/helium/chromedriver.
"""
import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(HERE, "dist")
DRIVER = "/opt/helium/chromedriver"
HELIUM_BIN = "/opt/helium/helium"
import tempfile
PROFILE = tempfile.mkdtemp(prefix="treetab-e2e-")
PORT = 9517
TRIGGER_PORT = 8792
PAGES_PORT = 8793


def unpacked_ext_id(path: str) -> str:
    return "".join(chr(ord("a") + int(c, 16))
                   for c in hashlib.sha256(path.rstrip("/").encode()).hexdigest()[:32])


def free_port(prefer):
    import socket
    for p in (prefer, 0):
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", p))
            port = s.getsockname()[1]
            s.close()
            return port
        except OSError:
            continue
    raise SystemExit("no free port")


TRIGGER_TMPL = """<!doctype html><meta charset=utf-8><title>TRIGGER:init</title>
<body><pre id=out>...</pre><script>
const EXT = "%EXT%";
const URLBASE = "%BASE%";
const results = [];
function step(name, v){ results.push(name+':'+(v===undefined?'ok':JSON.stringify(v)));
  document.title = 'TRIGGER:' + results.join('|').slice(0,1800);
  document.getElementById('out').textContent = results.join('\\n'); }
function cmdOnce(msg){ return new Promise((res,rej)=>{
  let done=false; const to=setTimeout(()=>{ if(!done){done=true; rej(new Error('TIMEOUT msg='+(msg&&msg.m)));} }, 8000);
  try {
    chrome.runtime.sendMessage(EXT, {m:'tt.cmd', msg}, (r)=>{ if(done)return; done=true; clearTimeout(to);
      if(chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message)); else res(r); });
  } catch(e){ if(!done){done=true; clearTimeout(to); rej(new Error('THROW '+e.message));} } }); }
async function cmd(msg, tries){ tries = tries || 20;
  for (let i=0;i<tries;i++){
    try { return await cmdOnce(msg); }
    catch(e){ const m=String(e&&e.message||e);
      if (/Receiving end|Could not establish|message port closed|TIMEOUT/.test(m) && i<tries-1){ await sleep(700); continue; }
      throw e; } } }
async function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
async function tabsLen(){ // tab-order length via our own snapshot
  const r = await cmd({m:'GetSnapshot'});
  if(!r||!r.ok) throw new Error('snapshot fail: '+JSON.stringify(r));
  return r; }
const STEPS = %STEPS%;
(async()=>{
  try {
    await cmd({m:'Ping'});  // wake the SW: retry until registered
    step('ping');
    for (const s of STEPS) {
      const fn = new Function('cmd','sleep','tabsLen','step', 'return (async()=>{'+s.body+'})()');
      try { await fn(cmd, sleep, tabsLen, (v)=>step(s.name, v)); }
      catch(e){ step(s.name+'_ERR', String(e&&e.message||e)); throw e; }
    }
    document.title = 'TRIGGER:DONE|' + results.join('|').slice(0,1700);
  } catch(e){ document.title = 'TRIGGER:ERR|'+String(e&&e.message||e)+'|'+results.join('|').slice(0,1400);
    document.getElementById('out').textContent = String(e && e.stack || e); }
})();
</script>"""


class Driver:
    def __init__(self, port):
        self.port = port
        self.session = None

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data,
                                     method=method, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
        try:
            j = json.loads(raw)
        except Exception:
            return raw.decode("utf-8", "ignore")
        val = j.get("value") if isinstance(j, dict) else None
        if isinstance(val, dict) and ("message" in val or "error" in val):
            raise RuntimeError(f"webdriver {method} {path}: {val}")
        return val

    def new_session(self, ext_dir, profile, headless=True, restore=False):
        args = [f"--user-data-dir={profile}", f"--load-extension={ext_dir}",
                f"--disable-extensions-except={ext_dir}", "--no-first-run",
                "--no-default-browser-check", "--disable-sync",
                "--disable-background-timer-throttling",
                f"--remote-debugging-port={PORT + (2 if restore else 1)}"]
        if headless:
            args += ["--headless=new", "--disable-gpu"]
        prefs = {"profile": {"exit_type": "Normal", "exited_cleanly": True}}
        if restore:
            prefs["session"] = {"restore_on_startup": 1}
        val = self.req("POST", "/session", {"capabilities": {"alwaysMatch": {
            "browserName": "chrome",
            "goog:chromeOptions": {"binary": HELIUM_BIN, "args": args, "prefs": prefs}}}})
        if isinstance(val, dict):
            self.session = val.get("sessionId")
        else:
            self.session = val if isinstance(val, str) else None
        return self.session

    def get(self, url):
        return self.req("POST", f"/session/{self.session}/url", {"url": url})

    def title(self):
        return self.req("GET", f"/session/{self.session}/title")

    def source(self):
        return self.req("GET", f"/session/{self.session}/source")

    def close(self):
        try:
            self.req("DELETE", f"/session/{self.session}")
        except Exception:
            pass


class TriggerServer:
    """Serves trigger.html; catches nothing — status lives only in title."""

    def __init__(self, html, port):
        self.html = html
        self.port = port
        self.proc = None

    def start(self):
        html_b64 = base64.b64encode(self.html.encode()).decode()
        code = (
            "import http.server,base64\n"
            f"HTML=base64.b64decode('{html_b64}')\n"
            "H=type('H',(http.server.BaseHTTPRequestHandler,),{"
            "'do_GET':lambda s:(s.send_response(200),"
            "s.send_header('Content-Type','text/html; charset=utf-8'),"
            "s.end_headers(),s.wfile.write(HTML)),"
            "'log_message':lambda s,*a:None})\n"
            "class S(http.server.ThreadingHTTPServer): daemon_threads=True\n"
            f"S(('127.0.0.1',{self.port}),H).serve_forever()\n"
        )
        self.proc = subprocess.Popen([sys.executable, "-c", code],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/", timeout=1) as r:
                    if r.status == 200: return
            except Exception:
                time.sleep(0.1)
        raise RuntimeError("trigger server did not come up")

    def stop(self):
        if self.proc:
            self.proc.terminate()


def wait_title(d, pred, seconds, label):
    deadline = time.time() + seconds
    last = None
    while time.time() < deadline:
        try:
            t = d.title()
        except Exception as e:
            t = f"ERR {type(e).__name__}"
        if t != last:
            print(f"    [{label}] {t[:200]}")
            last = t
        if pred(t):
            return t
        time.sleep(0.6)
    return last


def parse(title):
    if not title or not title.startswith("TRIGGER:"):
        return None
    body = title[len("TRIGGER:"):]
    parts = body.split("|")
    out = {}
    for p in parts[1:]:
        if ":" in p:
            k, v = p.split(":", 1)
            try:
                out[k] = json.loads(v)
            except Exception:
                out[k] = v
    return {"state": parts[0], "data": out}


# ----------------------- scenario steps (JS inside trigger) -------------------
def find_tab(r, url):
    for t in r["data"]["tabs"]:
        if t["url"] == url:
            return t["id"]
    return None


JS_OPEN = """
const r0 = await tabsLen();
const base = r0.data.tabs.length;
for (let i=0;i<4;i++){ await cmd({m:'NewTab', parentId:null, url:URLBASE+i}); await sleep(400); }
const r = await tabsLen();
if (r.data.tabs.length !== base+4) throw new Error('expected +4 tabs, got '+(r.data.tabs.length-base));
const ids = []; for (let i=0;i<4;i++){ const t=r.data.tabs.find(t=>t.url===URLBASE+i); if(!t) throw new Error('tab '+i+' missing'); ids.push(t.id); }
globalThis.__ids = ids;
step({created: ids, n: r.data.tabs.length});
"""

JS_TREE = """
const ids = globalThis.__ids;
await cmd({m:'SetParent', tabId: ids[1], parentId: ids[0]});
await cmd({m:'SetParent', tabId: ids[2], parentId: ids[1]});
await cmd({m:'SetParent', tabId: ids[3], parentId: ids[0]});
const moved = await cmd({m:'MirrorNow', tabIds: ids});
await sleep(500);
const r = await tabsLen();
const order = r.data.tabs.slice().sort((a,b)=>a.index-b.index).map(t=>t.url.slice(URLBASE.length));
step({order, expected: ['0','1','2','3']});
"""



JS_CLOSE = """
const ids = globalThis.__ids;
const r0 = await tabsLen();
await cmd({m:'CloseTree', tabId: ids[0], mode:'cascade'});
await sleep(600);
const r = await tabsLen();
const mine = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0);
if (mine.length !== 0) throw new Error('cascade left '+mine.length+' tabs');
step({closed: r0.data.tabs.length - r.data.tabs.length, remaining: r.data.tabs.length});
"""

JS_UNDO = """
const back = await cmd({m:'UndoClose', count: 4});
await sleep(800);
const r = await tabsLen();
const mine = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0).map(t=>t.url.slice(URLBASE.length)).sort();
step({opened: (back.data||[]).length, urls: mine});
globalThis.__undone = mine;
"""

JS_GROUP = """
const r = await tabsLen();
const byUrl = {}; for (const t of r.data.tabs) byUrl[t.url.slice(-1)] = t.id;
const gid = await cmd({m:'NewGroup', windowId: r.data.windowId ?? undefined, title:'E2E'});
if (typeof gid.data !== 'number' || gid.data >= 0) throw new Error('bad group id: '+JSON.stringify(gid));
await cmd({m:'SetParent', tabId: byUrl['0'], parentId: gid.data});
const moved = await cmd({m:'MirrorNow'});
const snap = await tabsLen();
const gnode = snap.data.tree.nodes.find(n=>n.id===gid.data);
const child = snap.data.tree.nodes.find(n=>n.id===byUrl['0']);
if (!gnode || child.parentId !== gid.data) throw new Error('group wiring failed');
globalThis.__gid = gid.data;
step({gid: gid.data, ok: true});
"""

JS_KEYS = """
// FR-600: commands run through the dispatcher (headless cannot press accelerators,
// but runCommand() is the exact code path chrome.commands calls).
const r0 = await tabsLen();
const byU = {}; for (const t of r0.data.tabs) byU[t.url.slice(URLBASE.length)] = t.id;
const t0 = byU['0']; if (t0 == null) throw new Error('no tab 0 for keys');
await cmd({m:'Activate', tabId: t0, windowId: r0.data.windowId ?? undefined}); await sleep(150);
const c1a = await cmd({m:'RunCommand', command:'toggle-collapse'});
const c1b = await cmd({m:'RunCommand', command:'toggle-collapse'});
if (!c1a.data || !c1b.data || c1a.data.collapsed === c1b.data.collapsed)
  throw new Error('toggle-collapse not flipping: '+JSON.stringify(c1a.data)+JSON.stringify(c1b.data));
const c2 = await cmd({m:'RunCommand', command:'new-tree-tab'});
if (typeof c2.data?.id !== 'number') throw new Error('new-tree-tab: '+JSON.stringify(c2));
const c3 = await cmd({m:'RunCommand', command:'collapse-others'});
if (c3.data !== true) throw new Error('collapse-others: '+JSON.stringify(c3));
const c4 = await cmd({m:'RunCommand', command:'close-tree'});
if (!c4.data || c4.data.closed == null) throw new Error('close-tree: '+JSON.stringify(c4));
const c5 = await cmd({m:'RunCommand', command:'undo-close'});
if (!Array.isArray(c5.data)) throw new Error('undo-close: '+JSON.stringify(c5));
// detach-subtree + cycle-native-group — on THROWAWAY tabs, don't touch the restore scheme
const sp = await cmd({m:'NewTab', parentId: null, windowId: r0.data.windowId ?? undefined});
const sp2 = await cmd({m:'NewTab', parentId: sp.data.id, windowId: r0.data.windowId ?? undefined});
await cmd({m:'Activate', tabId: sp2.data.id, windowId: r0.data.windowId ?? undefined}); await sleep(100);
const c6 = await cmd({m:'RunCommand', command:'detach-subtree'});
if (c6.data !== true) throw new Error('detach-subtree: '+JSON.stringify(c6));
const c7 = await cmd({m:'RunCommand', command:'cycle-native-group'});
if (c7.data !== false) throw new Error('cycle-native-group outside group should be false: '+JSON.stringify(c7));
await cmd({m:'CloseTab', tabId: sp2.data.id}).catch(()=>{});
await cmd({m:'CloseTab', tabId: sp.data.id}).catch(()=>{});

// diagnostics: what parent 0/1/2/3 have after the keys phase (before save)
const snk = await cmd({m:'GetSnapshot', windowId: r0.data.windowId ?? undefined});
const nn = {}; for (const n of snk.data.tree.nodes) nn[n.id]=n;
const uu = {}; for (const t of snk.data.tabs) uu[t.url.slice(URLBASE.length)]= nn[t.id] ? (nn[t.id].parentId==null?'ROOT':nn[t.id].parentId) : 'NONE';
step({keys: true, child: c2.data.id, closed: c4.data.closed, reopened: c5.data.length, detached: true, par: uu});
"""

JS_SAVE = """
await cmd({m:'SaveNow'});
const dbg = await cmd({m:'DbgStorageKeys'});
step('saved:' + JSON.stringify(dbg.data ?? dbg));
"""


JS_RESTORE = """
// recovery is async (SW starts, reads the snapshot, matches) — re-read until links appear
let r=null, mine=[], nodes={}, urlOf={}, g=null, tab0=null, chain=false, anyParents=0, lastWins=[];
const kids = (pid) => mine.filter(t => nodes[t.id] && nodes[t.id].parentId===pid);
for (let attempt=0; attempt<40; attempt++) {
  await sleep(500);
  r = await tabsLen();
  lastWins = [...new Set(r.data.tabs.map(t=>t.windowId))];
  mine = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0);
  nodes = {}; for (const n of r.data.tree.nodes) nodes[n.id]=n;
  urlOf = {}; for (const t of r.data.tabs) urlOf[t.id] = t.url.slice(URLBASE.length);
  g = r.data.tree.nodes.find(n=>n.kind==='group');
  if (mine.length < 4) { if (attempt === 39) throw new Error('restore: only '+mine.length+' tabs came back (wins='+JSON.stringify(lastWins)+')'); continue; }
  if (!g) continue;
  // chain: group -> '0' -> '1' -> '2' (child with url '3' not required: restore may produce duplicate urls)
  tab0 = mine.find(t => urlOf[t.id]==='0' && nodes[t.id] && nodes[t.id].parentId===g.id);
  chain = !!(tab0 && kids(tab0.id).some(a=>urlOf[a.id]==='1' && kids(a.id).some(b=>urlOf[b.id]==='2')));
  anyParents = mine.filter(t => nodes[t.id] && nodes[t.id].parentId != null).length;
  if (chain) break;
}
const dump = r.data.tabs.map(t=>(t.url.slice(URLBASE.length)||"?")+":"+((nodes[t.id]&&nodes[t.id].parentId!==undefined)?nodes[t.id].parentId:'NONE')).join(',');
const rep = await cmd({m:'GetRecoveryReport'});
step({restored: mine.length, group_kept: !!g, chain, anyParents, dump, rep: JSON.stringify(rep.data).slice(0,150)});
"""

def driver_alive(port=PORT):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/status", timeout=2):
            return True
    except Exception:
        return False


def fresh_driver(port=PORT):
    """Always a fresh chromedriver: a leftover driver from a previous crash is someone
    else's browser with an old profile; sessions stick to it and the scenario sees foreign tabs."""
    import signal
    if driver_alive(port):
        out = subprocess.run(["pgrep", "-f", f"chromedriver --port={port}"],
                             capture_output=True, text=True).stdout
        for pid in out.split():
            try:
                os.kill(int(pid), signal.SIGTERM)
            except (ProcessLookupError, ValueError):
                pass
        while driver_alive(port):
            time.sleep(0.3)
    p = subprocess.Popen([DRIVER, f"--port={port}"],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(40):
        if driver_alive(port):
            return p
        time.sleep(0.25)
    return p


def main():
    args = sys.argv[1:]
    headed = "--headed" in args
    if not os.path.isdir(DIST):
        sys.exit("no dist/ — run scripts/build.sh")
    ext_id = unpacked_ext_id(DIST)
    print(f"[*] ext id: {ext_id}")

    # example.com pages are not needed — the SW creates tabs itself; but does example.com resolve? No!
    # Use chrome-extension pages? tabs.create(url) without network — take data:? MV3 forbids
    # creation of data: tab from the extension? It allows it via tabs.create (page URL), blocks navigation
    # from content. Use local http pages: spin up a micro-server with pages 0..3.
    global PAGES
    port = free_port(PAGES_PORT)
    trigger_port = free_port(TRIGGER_PORT)

    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Pages(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(f"<title>P{self.path}</title>page {self.path}".encode())

        def log_message(self, *a):
            pass

    pagesrv = HTTPServer(("127.0.0.1", port), Pages)
    threading.Thread(target=pagesrv.serve_forever, daemon=True).start()

    base = f"http://127.0.0.1:{port}/"

    # the step template uses base
    js_open = JS_OPEN.replace("https://example.com/", "${B}/") if False else None
    steps = [
        {"name": "open", "body": JS_OPEN},
        {"name": "tree", "body": JS_TREE},
        {"name": "close", "body": JS_CLOSE},
        {"name": "undo", "body": JS_UNDO},
        {"name": "group", "body": JS_GROUP},
        {"name": "keys", "body": JS_KEYS},
        {"name": "save", "body": JS_SAVE},
    ]
    html = (TRIGGER_TMPL.replace("%EXT%", ext_id)
            .replace("%BASE%", base).replace("%STEPS%", json.dumps(steps)))
    ts = TriggerServer(html, trigger_port)
    ts.start()

    # chromedriver
    def driver_alive():
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/status", timeout=2):
                return True
        except Exception:
            return False

    proc = fresh_driver(PORT)
    d = Driver(PORT)
    for _ in range(50):
        try:
            d.req("GET", "/status")
            break
        except Exception:
            time.sleep(0.2)
    rc = 1
    try:
        sid = d.new_session(DIST, PROFILE, headless=not headed)
        print(f"[*] session {sid}")
        # warmup: a regular page, to wake the SW
        d.get(base + "warmup")
        time.sleep(1.2)
        d.get(f"http://127.0.0.1:{trigger_port}/")
        t = wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 45, "run")
        parsed = parse(t)
        print("[=] phase1 result:", json.dumps(parsed, ensure_ascii=False)[:1500] if parsed else t)

        # ---- phase 2: "restart" — same profile session, restore_on_startup ----
        if parsed and parsed["state"] == "DONE":
            d.close()
            time.sleep(4)  # Chrome writes Last Session asynchronously: 1.5s doesn't survive to commit on a loaded machine
            html2 = (TRIGGER_TMPL.replace("%EXT%", ext_id)
                     .replace("%BASE%", base).replace("%STEPS%", json.dumps([{"name": "restore", "body": JS_RESTORE}])))
            trigger_port2 = free_port(trigger_port + 1)
            ts2 = TriggerServer(html2, trigger_port2)
            ts2.start()
            try:
                d2 = Driver(PORT)
                sid2 = d2.new_session(DIST, PROFILE, headless=not headed, restore=True)
                print(f"[*] session2 {sid2}")
                d2.get(base + "warmup2")
                time.sleep(1.5)
                d2.get(f"http://127.0.0.1:{trigger_port2}/")
                t2 = wait_title(d2, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 60, "r2")
                parsed2 = parse(t2)
                print("[=] phase2 result:", json.dumps(parsed2, ensure_ascii=False) if parsed2 else t2)
                # close phase 2
                try: d2.close()
                except Exception: pass
            finally:
                ts2.stop()
        else:
            parsed2 = None
        if parsed and parsed["state"] == "DONE":
            dd = parsed["data"]
            order = [u for u in ((dd.get("tree") or {}).get("order") or []) if str(u).isdigit()]
            checks = {
                "open": (dd.get("open") or {}).get("n", 0) >= 5,
                "dfs": order == ["0", "1", "2", "3"],
                "close": (dd.get("close") or {}).get("remaining", 99) == 1,
                "undo": sorted((dd.get("undo") or {}).get("urls", [])) == ["0", "1", "2", "3"],
                "group": (dd.get("group") or {}).get("ok") is True,
                "keys": (dd.get("keys") or {}).get("keys") is True,
                "save": str(dd.get("save", "")).startswith("saved"),
            }
            r2 = (parsed2 or {}).get("data", {}).get("restore") if parsed2 else None
            if not isinstance(r2, dict): r2 = None
            checks["restore_chain"] = bool(r2) and r2.get("chain") is True
            checks["restore_group"] = bool(r2) and r2.get("group_kept") is True
            print("[+] checks:", checks)
            rc = 0 if all(checks.values()) else 2
        else:
            print("[-] failed; source:")
            try:
                src = d.source()
                i = src.find('id="out"')
                print(src[i:i + 2000])
            except Exception as e:
                print("source err", e)
    finally:
        d.close()
        ts.stop()
        if proc:
            proc.terminate()
            try:
                proc.wait(5)
            except Exception:
                proc.kill()
    return rc


if __name__ == "__main__":
    sys.exit(main())
