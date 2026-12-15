#!/usr/bin/env python3
"""Minimal CDP client (no external deps): ws handshake + cmd()."""
import base64, json, os, socket, struct, urllib.request


def targets(base="http://127.0.0.1:9333"):
    return json.load(urllib.request.urlopen(base + "/json/list", timeout=3))


class CDP:
    def __init__(self, ws_url, timeout=20):
        rest = ws_url.split("//", 1)[1]
        hostport, _, path = rest.partition("/")
        host, _, port = hostport.partition(":")
        s = socket.create_connection((host, int(port or 9222)))
        s.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        s.sendall((f"GET /{path} HTTP/1.1\r\nHost: {hostport}\r\nUpgrade: websocket\r\n"
                   f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        buf = b""
        while b"\r\n\r\n" not in buf:
            buf += s.recv(4096)
        assert b"101" in buf.split(b"\r\n")[0], buf[:80]
        self.sock = s
        self.mid = 0

    def _send(self, payload):
        data = payload.encode()
        n = len(data)
        mask = os.urandom(4)
        hdr = b"\x81" + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n))
        self.sock.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _recv(self):
        self.sock.recv(1)  # flags byte
        b2 = self.sock.recv(1)[0]
        n = b2 & 0x7F
        if n == 126:
            n = struct.unpack(">H", self.sock.recv(2))[0]
        elif n == 127:
            n = struct.unpack(">Q", self.sock.recv(8))[0]
        data = b""
        while len(data) < n:
            data += self.sock.recv(n - len(data))
        return data.decode()

    def cmd(self, method, _sid=None, **params):
        self.mid += 1
        msg = {"id": self.mid, "method": method, "params": params}
        if _sid:
            msg["sessionId"] = _sid
        self._send(json.dumps(msg))
        while True:
            m = json.loads(self._recv())
            if m.get("id") == self.mid:
                return m

    def evaluate(self, expr, await_promise=True, user_gesture=False):
        r = self.cmd("Runtime.evaluate", expression=expr, awaitPromise=await_promise,
                     returnByValue=True, userGesture=user_gesture)
        res = r.get("result", {})
        if "exceptionDetails" in res:
            return {"error": str(res["exceptionDetails"].get("exception", {}).get("description", ""))[:300]}
        return {"value": res.get("result", {}).get("value")}
