#!/usr/bin/env python3
"""Run the plugin in Yandex Browser: loadUnpacked + panel/options via SW.

In Yandex, unpacked-extension pages are blocked for EXTERNAL navigation
(ERR_BLOCKED_BY_CLIENT) but work when the tab is created from the extension
itself (chrome.tabs.create from the SW) or opened via
chrome.runtime.openOptionsPage()."""
import json, os, subprocess, sys, tempfile, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(HERE))
from cdpmini import CDP  # noqa: E402

PORT = 19512
YB = "/opt/yandex/browser/yandex_browser"


def main():
    prof = tempfile.mkdtemp(prefix="ya-run-")
    headed = "--headed" in sys.argv
    args = [YB] + ([] if headed else ["--headless=new"]) + [
        "--disable-gpu", "--no-first-run", f"--user-data-dir={prof}",
        f"--remote-debugging-port={PORT}", "about:blank"]
    p = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    rc = 1
    try:
        time.sleep(7 if not headed else 9)
        ver = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version", timeout=5))
        c = CDP(ver["webSocketDebuggerUrl"], timeout=30)
        r = c.cmd("Extensions.loadUnpacked", path=os.path.join(ROOT, "dist"))
        if "result" not in r:
            print("FATAL loadUnpacked:", json.dumps(r)[:200]); return 1
        ext = r["result"]["id"]
        print("ext_id:", ext)
        time.sleep(3)
        tl = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=5))
        sw = [t for t in tl if t["type"] == "service_worker" and ext in t["url"]]
        if not sw:
            print("FATAL: SW did not start (extension not active)"); return 1
        cs = CDP(sw[0]["webSocketDebuggerUrl"], timeout=25)
        print("SW env:", cs.evaluate(
            "JSON.stringify({sp:typeof chrome.sidePanel, act:typeof chrome.action,"
            "tabs:typeof chrome.tabs, id:chrome.runtime.id})").get("value"))

        # 1) options via the standard API — works (verified)
        cs.evaluate("chrome.runtime.openOptionsPage().catch(()=>{})")
        time.sleep(5)
        # 2) panel — as a tab from the SW (external navigation is blocked by Yandex)
        expr = ("new Promise(res=>chrome.tabs.create({url:'panel/panel.html',active:true},"
                "t=>res(JSON.stringify({id:!!t,status:t&&t.status}))))")
        print("tabs.create:", cs.evaluate(expr).get("value"))
        time.sleep(6)
        tl = json.load(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=5))
        pan = [t for t in tl if t["type"] == "page" and "panel.html" in t["url"]]
        opt = [t for t in tl if t["type"] == "page" and "options.html" in t["url"]]
        rc = 0
        if opt:
            co = CDP(opt[0]["webSocketDebuggerUrl"], timeout=20)
            v = co.evaluate("JSON.stringify({blocked:/blocked by Yandex/.test(document.body?document.body.innerText:''),inputs:document.querySelectorAll('input,select').length})")
            print("options:", v.get("value"))
        if pan:
            cp = CDP(pan[0]["webSocketDebuggerUrl"], timeout=20)
            for _ in range(4):
                v = cp.evaluate(
                    "JSON.stringify({rs:document.readyState,"
                    "blocked:/blocked by Yandex/.test(document.body?document.body.innerText:''),"
                    "rows:document.querySelectorAll('#tree .row').length,"
                    "hasTabs:!!(window.chrome&&chrome.tabs),"
                    "swReady:!!document.getElementById('tree')})", await_promise=False)
                print("panel:", v.get("value"))
                js = v.get("value") or "{}"
                if '"hasTabs":true' in js:
                    break
                time.sleep(2)
            else:
                rc = 2
        else:
            print("panel target not found"); rc = 2
        return rc
    finally:
        p.terminate()
        try: p.wait(timeout=5)
        except Exception: p.kill()
        print("rc", rc)
        sys.exit(rc)


main()
