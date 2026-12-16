#!/usr/bin/env python3
"""FR matrix: every M/S requirement in 02-requirements must have
(a) a trace in src/ or scripts/ and (b) a regression binding in tests: an FR tag in
test/**.js or a live e2e phase (E2E_LINK — phases of scripts/e2e*.py on real Helium).
C/D features — listed as "deferred", not an error. Non-zero exit on breach."""
import re, subprocess, sys, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REQ = os.path.join(ROOT, "02-requirements.md")

# Features verified by live e2e/DnD on real Helium rather than a unit/panel test:
# phase in e2e.py/e2e_dnd.py -> which FRs it guards. Key — FR.
E2E_LINK = {
    "FR-101": "e2e.py:dfs/mirror + e2e_dnd.py",
    "FR-104": "e2e_dnd.py (A7 synthetic DnD) + test_drag_pin_webdriver.py (live pointer drag)",
    "FR-107": "e2e_dnd.py (multi-drag)",
    "FR-108": "test_drag_pin_webdriver.py (native pin -> strip, keyboard pin, synthetic children row)",
    "FR-115": "e2e.py:undo",
    "FR-117": "e2e.py:group (native group)",
    "FR-120": "e2e_dnd.py:group-tab",
    "FR-121": "e2e_dnd.py:group-tab",
    "FR-500": "e2e.py:save",
    "FR-501": "e2e.py:restore_chain/restore_group",
    "FR-600": "e2e.py:keys + test/panel/sw.test.js",
}

def rows():
    out = []
    for line in open(REQ, encoding="utf-8"):
        if not line.strip().startswith("|"): continue
        cells = [c.strip() for c in line.split("|")]
        if len(cells) < 5: continue
        m = re.match(r"^(~~)?(FR-[0-9]+[a-z]?)(~~)?$", cells[1].replace(" ", ""))
        if not m: continue
        out.append((m.group(2), cells[3].split()[0] if cells[3] else "?", cells[1].startswith("~~"), cells[2][:70]))
    return out

def grep_files(fr, where):
    r = subprocess.run(f"grep -rl '{fr}' {where} 2>/dev/null | head -3",
                       shell=True, cwd=ROOT, capture_output=True, text=True)
    return [x for x in r.stdout.split() if not x.endswith(".md")]

def covered(fr):
    return grep_files(fr, "src/ scripts/")

def tested(fr):
    t = grep_files(fr, "test/")
    if t: return t
    if fr in E2E_LINK: return [E2E_LINK[fr]]
    return []

def main():
    rs = rows()
    missing, untested, ok, later = [], [], [], []
    for fr, mode, struck, desc in rs:
        if struck: continue
        files = covered(fr)
        if mode.startswith("M") or mode.startswith("S"):
            if not files: missing.append((fr, desc))
            elif not tested(fr): untested.append((fr, desc))
            else: ok.append((fr, files, tested(fr)))
        else:
            later.append((fr, mode, desc))
    print(f"M/S: {len(ok)} code+test  |  {len(missing)} without code  |  {len(untested)} WITHOUT TEST  |  {len(later)} deferred (C/W/D)")
    for fr, desc in missing:
        print(f"  [no code]  {fr} — {desc}")
    for fr, desc in untested:
        print(f"  [no test] {fr} — {desc}")
    print("\nDeferred by scope (informational):")
    for fr, mode, desc in later:
        print(f"  {fr} ({mode}) — {desc}")
    return 1 if (missing or untested) else 0

sys.exit(main())
