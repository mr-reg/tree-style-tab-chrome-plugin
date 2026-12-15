#!/usr/bin/env python3
"""Generate simple tree PNG icons (16/32/48/128) without PIL."""
import os, struct, zlib

def png(path, size, draw):
    px = [[0, 0, 0, 0] for _ in range(size * size)]
    for y in range(size):
        for x in range(size):
            px[y * size + x] = draw(x, y, size)
    raw = b"".join(b"\x00" + b"".join(bytes(c) for c in px[y * size:(y + 1) * size]) for y in range(size))
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    with open(path, "wb") as f:
        f.write(sig + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))

ACCENT = (11, 98, 212, 255)
DARK = (28, 27, 26, 255)

def tree(x, y, s):
    u = s / 16  # unit
    def box(x0, y0, w, h, col, r=0):
        return x0 * u <= x < (x0 + w) * u and y0 * u <= y < (y0 + h) * u
    # rounded background square
    if (x - s / 2) ** 2 + (y - s / 2) ** 2 > (s * 0.52) ** 2:
        return [0, 0, 0, 0]
    col = DARK
    # vertical "trunk" on the left
    if box(3, 2, 1.6, 12, col):
        return ACCENT
    # branches
    for i, yy in enumerate((3.5, 7, 10.5, 14)):
        if box(4.6, yy - 0.7, 9.4 - i * 0.6, 1.5, col):
            return ACCENT if i == 0 else col
    return [0, 0, 0, 0]

out = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "icons"))
os.makedirs(out, exist_ok=True)
for s in (16, 32, 48, 128):
    png(os.path.join(out, f"icon{s}.png"), s, tree)
    print("wrote", os.path.join(out, f"icon{s}.png"))
