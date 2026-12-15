#!/usr/bin/env python3
"""Pack an unpacked extension directory into Chrome Self-Extension Format (.crx).

Helium/Chromium on Linux cannot "Pack extension" from CLI, and installing an unpacked
dir needs Developer Mode. This script produces a signed .crx (magic "Cr20"):
  Cr20 | len(pubkey DER) | pubkey | len(signature) | RSASSA-PKCS1-v1_5(SHA-256(zip)) | zip
Chrome's Cr20 signature is over the ZIP payload (not over a "version+length" header as
the legacy CrxFileHeader suggests); see extensions/common/crx_file.* / signature_seal.

Requires: openssl CLI + zip.  Key is generated once and kept next to the output so the
extension id stays stable across rebuilds.

Usage: scripts/make_crx.py <src_dir> <out.crx> [--key key.pem] [--id-out id.txt]
"""
import os, subprocess, struct, sys, hashlib

def sh(cmd, **kw):
    return subprocess.run(cmd, shell=isinstance(cmd, str), check=True,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kw)

def ext_id_from_pubkey(der: bytes) -> str:
    h = hashlib.sha256(der).hexdigest()[:32]
    return "".join(chr(ord("a") + int(c, 16)) for c in h)

def main():
    args = sys.argv[1:]
    if len(args) < 2:
        print(__doc__); sys.exit(2)
    src, out = args[0], args[1]
    key = None
    if "--key" in args:
        key = args[args.index("--key") + 1]
    id_out = None
    if "--id-out" in args:
        id_out = args[args.index("--id-out") + 1]
    src = os.path.abspath(src)
    if not os.path.isfile(os.path.join(src, "manifest.json")):
        sys.exit(f"no manifest.json in {src}")
    tmp = os.path.join(os.path.dirname(os.path.abspath(out)) or ".",
                       os.path.basename(out) + ".zip")
    if os.path.exists(tmp):
        os.remove(tmp)
    # zip contents at archive root (manifest.json at top level)
    names = []
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules")]
        for f in files:
            if f.endswith((".crx", ".zip")) or f.startswith("key.pem"):
                continue
            p = os.path.join(root, f)
            names.append(os.path.relpath(p, src))
    names = sorted(names)
    sh(["zip", "-X", "-q", "-b", os.path.dirname(tmp) or ".", tmp] + names, cwd=src)
    if not key:
        key = os.path.join(os.path.dirname(os.path.abspath(out)) or ".", "crx-key.pem")
    if not os.path.exists(key):
        sh(["openssl", "genrsa", "-out", key, "2048"])
    pub = tmp + ".pub.der"
    sh(["openssl", "rsa", "-in", key, "-pubout", "-outform", "DER", "-out", pub])
    sig = tmp + ".sig"
    sh(["openssl", "dgst", "-sha256", "-sign", key, "-out", sig, tmp])
    pubb, sigb, zipb = open(pub, "rb").read(), open(sig, "rb").read(), open(tmp, "rb").read()
    crx = b"Cr20" + struct.pack("<I", len(pubb)) + pubb + struct.pack("<I", len(sigb)) + sigb + zipb
    with open(out, "wb") as f:
        f.write(crx)
    for p in (tmp, pub, sig):
        os.remove(p)
    eid = ext_id_from_pubkey(pubb)
    print(f"wrote {out} ({len(crx)} bytes)  zip={len(zipb)} pubkey={len(pubb)} sig={len(sigb)}")
    print(f"extension id: {eid}")
    if id_out:
        open(id_out, "w").write(eid + "\n")

if __name__ == "__main__":
    main()
