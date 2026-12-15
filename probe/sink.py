#!/usr/bin/env python3
"""Probe-result sink + trigger-page server.

Run:  python3 sink.py [port]
- POST /            — probe result (merged into results.json by _from,
                      separate copies results-<stamp>-<from>.json)
- GET  /trigger     — page that wakes the service worker via
                      chrome.runtime.sendMessage (externally_connectable) and writes
                      status into document.title: TRIGGER:hello=ok:probe=ok
- GET  /status      — summary: which _from values have been received so far
"""
import http.server, json, sys, os, datetime, hashlib

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
LATEST = os.path.join(HERE, "results.json")

TRIGGER = """<!doctype html><meta charset=utf-8><title>TRIGGER:boot</title>
<body><pre id=o></pre><script>
const EXT = new URLSearchParams(location.search).get('ext');
const log = (s)=>{document.getElementById('o').textContent += s + String.fromCharCode(10);
                  document.title = 'TRIGGER:' + s; console.log(s)};
const say = (t)=>document.title = 'TRIGGER:' + t;
function send(msg){ return new Promise((res)=>{ try {
    chrome.runtime.sendMessage(EXT, msg, (r)=>{ const e=chrome.runtime.lastError;
      res(e ? ('ERR '+e.message) : (r&&r.ok ? 'ok' : 'nope:'+JSON.stringify(r))); });
  } catch(e){ res('THROW '+e.message); } }); }
(async ()=>{
  if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) return say('no-chrome-runtime');
  const h = await send({type:'hello'}); log('hello='+h);
  if (h.startsWith('ok')) { const p = await send({type:'probe'}); log('probe='+p); say('hello=ok:probe='+p); }
  else say('hello='+h);
})();
</script>"""

def load():
    try: return json.load(open(LATEST))
    except Exception: return {}

class H(http.server.BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS, GET")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def do_GET(self):
        if self.path.startswith("/trigger"):
            b = TRIGGER.encode(); self.send_response(200)
            self.send_header("Content-Type","text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
        elif self.path.startswith("/status"):
            d = load(); body = json.dumps({k: v.get("_ts") for k,v in d.items()}, indent=1).encode()
            self.send_response(200); self._cors()
            self.send_header("Content-Type","application/json"); self.end_headers(); self.wfile.write(body)
        else:
            self.send_response(404); self.end_headers()

    def do_POST(self):
        n = int(self.headers.get("content-length", 0))
        data = self.rfile.read(n)
        stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
        try:
            d = json.loads(data)
            src = d.get("_from", "unknown")
            allr = load(); allr[src] = d
            json.dump(allr, open(LATEST, "w"), indent=1)
            open(os.path.join(HERE, f"results-{stamp}-{src.replace(':','_')}.json"), "wb").write(data)
            print(f"[{stamp}] GOT {len(data)}b from={src} "
                  f"sidePanel.methods={len(d.get('_sidePanel', {}).get('methods', []))} "
                  f"tabs.events={len(d.get('_tabs', {}).get('events', []))}", flush=True)
        except Exception as e:
            print(f"[{stamp}] GOT {len(data)}b (unparsed: {e})", flush=True)
            open(LATEST + ".last", "wb").write(data)
        self.send_response(200); self._cors(); self.end_headers(); self.wfile.write(b"ok")

    def log_message(self, *a):
        pass

if __name__ == "__main__":
    print(f"sink listening on 127.0.0.1:{PORT} -> {LATEST}", flush=True)
    http.server.HTTPServer(("127.0.0.1", PORT), H).serve_forever()