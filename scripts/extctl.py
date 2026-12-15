#!/usr/bin/env python3
"""Utilities to wake the extension / reach it over CDP without GUI clicks."""
import json
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from cdpmini import CDP, targets  # noqa: E402


def browser_ws(port):
    d = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=3))
    return d["webSocketDebuggerUrl"]


def create_tab(port, url):
    """Open a tab via the browser's CDP (this also wakes a sleeping SW via tabs.onUpdated)."""
    c = CDP(browser_ws(port), timeout=25)
    r = c.cmd("Target.createTarget", url=url)
    return r.get("targetId")


def wake_sw(port, tries=40):
    """Return a CDP connection to the service worker, waking it up if it sleeps."""
    for i in range(tries):
        sw = [t for t in targets(f"http://127.0.0.1:{port}")
              if t.get("type") == "service_worker" and "chrome-extension://" in t.get("url", "")]
        if sw:
            try:
                return CDP(sw[0]["webSocketDebuggerUrl"], timeout=25)
            except Exception:
                pass
        if i == 2:
            create_tab(port, "about:blank")  # a tabs.* event wakes the SW
        time.sleep(0.5)
    return None


def ext_id_from(cdp):
    """Extension id from the SW target URL."""
    for t in targets(f"http://127.0.0.1:{cdp.port if hasattr(cdp, 'port') else 0}"):
        pass
    return None


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9333
    c = wake_sw(port)
    if not c:
        print("SW did not wake up")
        sys.exit(1)
    print("SW:", c.evaluate("self.registration && self.registration.scope"))
