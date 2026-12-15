#!/usr/bin/env python3
"""Why the panel won't open — diagnostics on a live Helium.

The test window (profile treetab-try-profile) restarts with a fresh dist; the first
start tab opens a local trigger page (http://127.0.0.1 — path allowed by
externally_connectable). It sends tt.openPanel to the extension: the extension calls
chrome.sidePanel.open() from the SW and returns diagnostics about API
presence/behavior (plain pages have no chrome.sidePanel — only extension contexts).
The result is visible in document.title: CDP /json/list exposes title outward,
while chrome-extension:// itself is unreachable over CDP in Helium.

Run: python3 scripts/sidebar_probe.py
"""
import hashlib, http.server, os, subprocess, sys, threading, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cdpmini import targets  # noqa: E402

DIST = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dist")
CDP_BASE = "http://127.0.0.1:9333"
TRIGGER_PORT = 8799
EXT_ID = "".join(chr(ord("a") + int(c, 16))
                 for c in hashlib.sha256(DIST.rstrip("/").encode()).hexdigest()[:32])

HTML = f"""<!doctype html><meta charset=utf-8><title>PROBE:init</title>
<body><pre id=o>...</pre><script>
function say(t) {{ document.title = ('PROBE:' + t).slice(0, 1500); document.getElementById('o').textContent = t; }}
function send(msg) {{ return new Promise((res, rej) => {{
  let done = false;
  const to = setTimeout(() => {{ if (!done) {{ done = true; rej(new Error('TIMEOUT')); }} }}, 6000);
  try {{
    chrome.runtime.sendMessage('{EXT_ID}', msg, (r) => {{
      if (done) return; done = true; clearTimeout(to);
      if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message)); else res(r);
    }});
  }} catch (e) {{ if (!done) {{ done = true; clearTimeout(to); rej(new Error('THROW ' + e.message)); }} }}
}}); }}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function retry(m, tries) {{
  let last = '';
  for (let i = 0; i < tries; i++) {{
    try {{ const r = await send(m); if (r && r.ok !== undefined) return r; last = JSON.stringify(r); }}
    catch (e) {{ last = e.message; }}
    await sleep(700);
  }}
  throw new Error('no answer: ' + last);
}}
(async () => {{
  await sleep(600);
  try {{
    await retry({{m:'tt.e2e'}}, 25);          // wakes the SW and checks it
    const r = await retry({{m:'tt.openPanel'}}, 8); // then open the panel
    say(JSON.stringify(r));
  }} catch (e) {{ say('ERR:' + e.message); }}
}})();
</script>"""


class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = HTML.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", TRIGGER_PORT), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print("[*] ext id:", EXT_ID)

    subprocess.run(["pkill", "-f", "treetab-t[r]y-profile"], capture_output=True)
    time.sleep(1.5)
    env = dict(os.environ, DISPLAY=":0")
    subprocess.Popen([
        "/opt/helium/helium", f"--user-data-dir={os.environ.get('HOME', '/tmp')}/treetab-try-profile",
        f"--load-extension={DIST}", f"--disable-extensions-except={DIST}",
        "--password-store=basic", "--no-first-run", "--no-default-browser-check",
        "--disable-sync", "--remote-debugging-port=9333", "--start-maximized",
        f"http://127.0.0.1:{TRIGGER_PORT}/probe", "https://example.com/",
        "https://en.wikipedia.org/wiki/Tree_structure",
    ], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print("[*] window restarted, waiting for CDP...")
    for _ in range(40):
        try:
            targets(CDP_BASE)
            break
        except Exception:
            time.sleep(0.5)

    title = ""
    for _ in range(60):
        time.sleep(0.5)
        for t in targets(CDP_BASE):
            ttl = t.get("title", "")
            if ttl.startswith("PROBE:") and ttl != "PROBE:init":
                title = ttl
        if title.startswith("PROBE:{") or title.startswith("PROBE:ERR") or title.startswith("PROBE:THROW"):
            break
    print("[=] trigger:", title[:900])

    time.sleep(1.5)
    ts = targets(CDP_BASE)
    panel = [t for t in ts if "panel/panel.html" in t.get("url", "")]
    sw = [t for t in ts if "sw.js" in t.get("url", "")]
    print(f"[=] targets: {len(ts)}, panel documents: {len(panel)}, SW target: {len(sw)}")
    for t in ts:
        print("   ", t.get("type"), "|", t.get("url", "")[:95])
    if panel:
        print("[+] PANEL ALIVE: a panel document exists — sidePanel UI works in Helium")
    elif '"opened":true' in title:
        print("[-] sidePanel.open() from SW succeeded but there is no panel document: the panel does not render, and the extension cannot work around that")
    elif '"hasSidePanel":false' in title:
        print("[-] chrome.sidePanel missing from the extension: Helium does not grant the extension sidePanel API")
    else:
        print("[-] panel did not open (see title above)")


if __name__ == "__main__":
    main()
