#!/usr/bin/env python3
"""A6: idle CPU of the extension process with the panel closed (after loading 200 tabs).

Method: same umbrella as e2e_perf — open N tabs, build a couple of levels,
wait for things to settle, then sample the CPU of the --type=extension process
via /proc for 20 s. The SW sleeps (MV3 idle ~30 s), so we measure the "quiet"
background: alarms/subscriptions/retries.
Threshold: <= 1.5% of an average core.
"""
import importlib.util, json, os, subprocess, sys, time, tempfile, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
spec = importlib.util.spec_from_file_location("e2e", os.path.join(HERE, "e2e.py"))
e2e = importlib.util.module_from_spec(spec)
sys.path.insert(0, HERE)
spec.loader.exec_module(e2e)

N = int(os.environ.get("TREETAB_N", "200"))
DRIVER_PORT = e2e.PORT


def main():
    steps = [{
        "name": "bulk",
        "body": f"""
for (let i=0;i<{N};i++) {{ await cmdOnce({{m:'NewTab', parentId:null, url:URLBASE+i}}); }}
const r = await tabsLen();
if (r.data.tabs.length < {N} - 5) throw new Error('only '+r.data.tabs.length+' opened');
const tabs = r.data.tabs.filter(t=>t.url.indexOf(URLBASE)>=0).sort((a,b)=>a.index-b.index).map(t=>t.id);
for (let i=1;i<tabs.length;i++) {{ if (i%5) await cmdOnce({{m:'SetParent', tabId: tabs[i], parentId: tabs[i-1]}}); }}
await cmdOnce({{m:'MirrorNow'}});
step('opened:'+tabs.length);
""",
    }]
    pages_port = e2e.free_port(e2e.PAGES_PORT)
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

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
    prof = tempfile.mkdtemp(prefix="treetab-idle-")
    d = e2e.Driver(DRIVER_PORT)
    try:
        d.new_session(e2e.DIST, prof, headless=True)
        d.get(f"http://127.0.0.1:{trigger_port}/")
        t = e2e.wait_title(d, lambda x: x.startswith("TRIGGER:DONE") or x.startswith("TRIGGER:ERR"), 300, "bulk")
        parsed = e2e.parse(t)
        if not parsed or parsed["state"] != "DONE":
            print("[-] bulk failed:", t)
            return 1
        print("[=] bulk:", json.dumps(parsed["data"], ensure_ascii=False)[:120])
        d.get("about:blank")  # the panel was never opened; browser stays alive, SW will go idle
        time.sleep(8)  # SW should go idle; let mirror/save finish
        pids = [int(p) for p in subprocess.check_output(
            ["pgrep", "-f", f"user-data-dir={prof}"]).decode().split()]
        # In MV3 a sleeping SW has no process of its own: the idle background lives
        # in the browser process (+utility). An SW process appears only while the SW
        # is active — we look for it too.
        ext_pids = set()
        kinds = {}
        import re as _re
        for p in pids:
            try:
                cl = open(f"/proc/{p}/cmdline", "rb").read().decode(errors="replace")
            except OSError:
                continue
            m = _re.search(r"--type=([a-z-]+)", cl)
            t = m.group(1) if m else "browser"
            kinds[t] = kinds.get(t, 0) + 1
            if m is None or t in ("service-worker", "extension", "utility"):
                ext_pids.add(p)
        if not ext_pids:
            print("[!] no browser/utility process; kinds:", kinds)
            return 3

        def cpu_ticks(p):
            st = open(f"/proc/{p}/stat").read().split()
            return int(st[13]) + int(st[14])

        win = 20
        before = {p: cpu_ticks(p) for p in ext_pids}
        time.sleep(win)
        after = {}
        for p in before:
            try:
                after[p] = cpu_ticks(p)
            except OSError:
                pass
        hz = os.sysconf("SC_CLK_TCK")
        pct = sum((after[p] - before[p]) / hz / win * 100 for p in after) / max(1, len(after))
        print(f"[=] A6 idle CPU of extension process, {win}s window: {pct:.2f}% (pids {sorted(after)})")
        ok = pct <= 1.5
        print("[+]" if ok else "[-]", "A6 idle CPU <= 1.5%")
        return 0 if ok else 2
    finally:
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
