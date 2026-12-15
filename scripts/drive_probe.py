#!/usr/bin/env python3
"""M0: fully automatic burn-in of probe/ in Helium via chromedriver.

Working around Helium's limits (CDP won't attach to chrome-extension://, headless
won't load extensions, .crx can't be installed from CLI, with --load-extension the
service worker doesn't start on its own):

  1. chromedriver 152 can load a profile with --load-extension;
  2. a regular http page /trigger (served by probe/sink.py) sends
     chrome.runtime.sendMessage(extId, {...}) — externally_connectable wakes the
     service worker, which runs the probe and posts the result back to the sink;
  3. status is visible in the page's document.title (TRIGGER:hello=ok:probe=ok).

Run:  first `python3 probe/sink.py`, then `python3 scripts/drive_probe.py [--seconds 40] [--headed]`
Result: probe/results.json (key = source: sw:boot, sw:external, panel:...).
"""
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBE_DIR = os.path.join(HERE, "probe")
DRIVER = "/opt/helium/chromedriver"
HELIUM_BIN = "/opt/helium/helium"
SINK = "http://127.0.0.1:8791"
PROFILE = "/tmp/treetab-probe-driver-profile"
PORT = 9515


def unpacked_ext_id(path: str) -> str:
    """Chromium: first 32 hex chars of sha256(abs path without trailing slash),
    each digit 0..f -> letter a..p. Verified: for this path it yields
    omeodpkkahdkjenaphkjnpkbboladghd (same id Helium actually issues)."""
    return "".join(chr(ord("a") + int(c, 16))
                   for c in hashlib.sha256(path.rstrip("/").encode()).hexdigest()[:32])


class Driver:
    """Minimal WebDriver client (stdlib)."""

    def __init__(self, port=PORT):
        self.port = port
        self.session = None
        self.caps = {}

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data,
                                     method=method, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=40) as r:
            raw = r.read()
        try:
            j = json.loads(raw)
        except Exception:
            return raw.decode("utf-8", "ignore")
        val = j.get("value") if isinstance(j, dict) else None
        if isinstance(val, dict) and ("message" in val or "error" in val):
            raise RuntimeError(f"webdriver {method} {path}: {val}")
        return val

    def new_session(self, binary, ext_dir, profile, headless=True):
        args = [f"--user-data-dir={profile}", f"--load-extension={ext_dir}",
                f"--disable-extensions-except={ext_dir}", "--no-first-run",
                "--no-default-browser-check", "--disable-sync",
                "--disable-background-timer-throttling", "--remote-debugging-port=9516"]
        if headless:
            args += ["--headless=new", "--disable-gpu"]
        val = self.req("POST", "/session", {"capabilities": {"alwaysMatch": {
            "browserName": "chrome",
            "goog:chromeOptions": {"binary": binary, "args": args}}}})
        # chromedriver 152 puts sessionId inside value
        if isinstance(val, dict):
            self.session = val.get("sessionId")
            self.caps = val.get("capabilities", {})
        else:
            self.session = val if isinstance(val, str) else None
        return self.session

    def get(self, url):
        return self.req("POST", f"/session/{self.session}/url", {"url": url})

    def title(self):
        return self.req("GET", f"/session/{self.session}/title")

    def close(self):
        try:
            self.req("DELETE", f"/session/{self.session}")
        except Exception:
            pass


def sink_status():
    """> None if the sink is unreachable; {} if alive but no results yet."""
    try:
        with urllib.request.urlopen(SINK + "/status", timeout=5) as r:
            return json.load(r)
    except Exception:
        return None


def main():
    args = sys.argv[1:]
    seconds = int(args[args.index("--seconds") + 1]) if "--seconds" in args else 40
    headed = "--headed" in args
    ext_id = unpacked_ext_id(PROBE_DIR)
    print(f"[*] extension id: {ext_id}")
    st0 = sink_status()
    if st0 is None:
        sys.exit("sink not answering on " + SINK + "/status — run: python3 probe/sink.py")
    print(f"[*] sink alive, results so far: {sorted(st0.keys()) or 'none'}")
    if not os.path.exists(DRIVER):
        sys.exit(f"no chromedriver: {DRIVER}")

    # if chromedriver already listens on the port — reuse it, otherwise spawn our own
    def driver_alive():
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/status", timeout=2) as r:
                return r.status == 200
        except Exception:
            return False

    proc = None
    if not driver_alive():
        proc = subprocess.Popen([DRIVER, f"--port={PORT}", "--log-level=error"],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    d = Driver()
    try:
        for _ in range(50):
            try:
                d.req("GET", "/status")
                break
            except Exception:
                time.sleep(0.2)
        sid = d.new_session(HELIUM_BIN, PROBE_DIR, PROFILE, headless=not headed)
        print(f"[*] session: {sid}")
        d.get(f"{SINK}/trigger?ext={ext_id}")
        deadline, last = time.time() + seconds, None
        while time.time() < deadline:
            try:
                t = d.title()
                if t != last:
                    last = t
                    print(f"    title: {t}")
            except Exception as e:
                print(f"    title err: {type(e).__name__}")
            st = sink_status() or {}
            if sorted(st.keys()) != sorted(st0.keys()):
                st0 = st
                print(f"    sink:  {sorted(st.keys())}")
            if st.get("sw:external"):
                print("[+] external umbrella passed (hello+probe via externally_connectable)")
                break
            time.sleep(1)
        st = sink_status() or {}
        print(f"[=] final set: {sorted(st.keys()) or 'EMPTY'}")
        return 0 if st.get("sw:external") else 1
    finally:
        d.close()
        if proc:
            proc.terminate()
            try:
                proc.wait(5)
            except Exception:
                proc.kill()


if __name__ == "__main__":
    sys.exit(main())
