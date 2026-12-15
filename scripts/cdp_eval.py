#!/usr/bin/env python3
"""Minimal CDP client: evaluate JS in a target of a Chromium/Chrome/CDP-enabled browser.
Usage: cdp_eval.py PORT TARGET_URL_SUBSTRING "js expression"
Prints JSON {ok, value|exception} ."""
import json, urllib.request, socket, base64, os, struct, re, sys

def http(method, base, path):
    req = urllib.request.Request(base + path, method=method)
    return json.load(urllib.request.urlopen(req, timeout=5))

def main():
    port = sys.argv[1]
    needle = sys.argv[2]
    expr = sys.argv[3]
    base = f"http://127.0.0.1:{port}"
    tg = http("GET", base, "/json/list")
    t = next((x for x in tg if needle in x.get("url", "")), None)
    if not t:
        t = http("PUT", base, "/json/new?x") if False else None
    if not t:
        print(json.dumps({"ok": False, "error": "target not found",
                          "targets": [x.get("url") for x in tg]})); return
    ws = t["webSocketDebuggerUrl"]
    m = re.match(r"ws://([^:/]+):(\d+)(/.*)", ws)
    host, port2, path = m.group(1), int(m.group(2)), m.group(3)
    s = socket.create_connection((host, port2), timeout=15)
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}:{port2}\r\nUpgrade: websocket\r\n"
              f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += s.recv(4096)
    state = {"buf": buf}

    def send(obj):
        p = json.dumps(obj).encode()
        mask = os.urandom(4)
        l = len(p)
        hdr = b"\x81"
        if l < 126: hdr += bytes([0x80 | l])
        elif l < 65536: hdr += bytes([0x80 | 126]) + struct.pack(">H", l)
        else: hdr += bytes([0x80 | 127]) + struct.pack(">Q", l)
        s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(p)))

    def recv_frame():
        d = state["buf"]
        def need(n):
            nonlocal d
            while len(d) < n:
                d += s.recv(65536)
        payload = b""
        while True:  # handle fragmented frames
            need(2)
            fin = d[0] & 0x80
            ln = d[1] & 0x7F; off = 2
            if ln == 126:
                need(4); ln = struct.unpack(">H", d[2:4])[0]; off = 4
            elif ln == 127:
                need(10); ln = struct.unpack(">Q", d[2:10])[0]; off = 10
            need(off + ln)
            payload += d[off:off + ln]
            state["buf"] = d[off + ln:]
            d = state["buf"]
            if fin:
                break
        return json.loads(payload.decode("utf8", "replace"))

    _id = 0
    def call(method, params=None):
        nonlocal _id
        _id += 1
        send({"id": _id, "method": method, "params": params or {}})
        while True:
            f = recv_frame()
            if f.get("id") == _id:
                return f

    call("Runtime.enable")
    r = call("Runtime.evaluate", {
        "expression": f"(async () => {{ const v = await (async()=>{{{expr}}};)(); return JSON.stringify(v===undefined?null:v); }})()",
        "returnByValue": True, "awaitPromise": True, "timeout": 20000})
    res = r.get("result", {}).get("result", {})
    exc = r.get("result", {}).get("exceptionDetails")
    if exc:
        print(json.dumps({"ok": False, "error": exc.get("exception", {}).get("description") or exc.get("text")}))
    else:
        try:
            print(json.dumps({"ok": True, "value": json.loads(res.get("value"))}, ensure_ascii=False))
        except Exception:
            print(json.dumps({"ok": True, "value": res.get("value")}, ensure_ascii=False))

if __name__ == "__main__":
    main()
