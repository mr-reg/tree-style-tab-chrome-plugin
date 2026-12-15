#!/usr/bin/env python3
"""e2e_cov.py — V8 Precise Coverage of a live TreeTab Selenium session.

How it's computed: Selenium drives clicks in Helium with --remote-debugging-port; we
poll /json/list and, for EVERY extension target (panel, options, SW), attach a
separate CDP channel (cdpmini) and enable Profiler.startPreciseCoverage. V8 counts
execution of all the target's scripts FROM THE MOMENT it was enabled (the
puppeteer-coverage mechanic), so no "pre-compilation" auto-attach is needed — moreover,
waitForDebuggerOnStart conflicts with chromedriver and hangs the targets.

Limitation (honestly): code that ran before attaching (SW init on cold start, the
panel's first frames) isn't counted — the metric is conservative; jsdom units guard those paths.

Activation: fixture h takes the directory from TT_COV_DIR. Report: scripts/v8_cov.py.
"""
import json
import os
import sys
import threading
import time
import urllib.request
import uuid

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if os.path.join(_ROOT, "scripts") not in sys.path:
    sys.path.insert(0, os.path.join(_ROOT, "scripts"))
from cdpmini import CDP  # zero-dependency ws client (already in the repo)


def _targets(port):
    return json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=3))


class CovSession:
    """Box over the CDP port of the Selenium browser: target tracking + coverage collection."""

    def __init__(self, port, out_dir, ext_id):
        self.port, self.ext_id = port, ext_id
        os.makedirs(out_dir, exist_ok=True)
        self.out = os.path.join(out_dir, f"cov-{uuid.uuid4().hex[:8]}.jsonl")
        self.conns = {}          # ws_url -> CDP
        self._stop = threading.Event()
        self._thread = None
        self._lock = threading.Lock()

    def _mine(self, t):
        u = t.get("url") or ""
        return self.ext_id in u and t.get("type") in ("page", "service_worker", "other")

    def _poll(self):
        while not self._stop.is_set():
            try:
                for t in _targets(self.port):
                    ws = t.get("webSocketDebuggerUrl")
                    if not ws or not self._mine(t) or ws in self.conns:
                        continue
                    try:
                        c = CDP(ws, timeout=10)
                        c.cmd("Profiler.enable")
                        c.cmd("Profiler.startPreciseCoverage", callCount=True, detailed=True)
                        with self._lock:
                            self.conns[ws] = c
                    except Exception:
                        pass
            except Exception:
                pass
            time.sleep(0.15)

    def start(self):
        self._thread = threading.Thread(target=self._poll, daemon=True)
        self._thread.start()

    @staticmethod
    def _conv(ranges):
        out = []
        for r in ranges:
            d = {"count": r.get("count", 0), "start": r.get("startOffset", 0),
                 "end": r.get("endOffset", 0)}
            if r.get("ranges"):
                d["children"] = CovSession._conv(r["ranges"])
            out.append(d)
        return out

    def stop(self, tag):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=2)
        n = 0
        with self._lock:
            conns = list(self.conns.values())
        for c in conns:
            try:
                res = c.cmd("Profiler.takePreciseCoverage")
                rows = res.get("result", {}).get("result", [])
            except Exception:
                continue
            for e in rows:
                url = e.get("url", "")
                if self.ext_id not in url:
                    continue
                funcs = [{"name": f.get("functionName", ""),
                          "isBlock": f.get("isBlockCoverage", False),
                          "ranges": self._conv(f.get("ranges", []))}
                         for f in e.get("functions", [])]
                with open(self.out, "a", encoding="utf-8") as fh:
                    fh.write(json.dumps({"tag": tag, "url": url, "functions": funcs}) + "\n")
                n += 1
        for c in conns:
            try:
                c.sock.close()
            except Exception:
                pass
        return n
