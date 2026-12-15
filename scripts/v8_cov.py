#!/usr/bin/env python3
"""v8_cov.py — V8 coverage report from e2e_cov (JSONL files in a directory).

Metrics (per function of the extension's dist files):
  lines%  — share of executed characters (ranges with count>0 on the range tree,
            accounting for nested "holes" — like the V8 dashboard);
  funcs   — covered/total functions (function entries with count>0 anywhere).
Plus top uncovered functions — a direct "what to add to Selenium tests" list.

Usage:
  python3 scripts/v8_cov.py /tmp/ttcov [--min-lines 60] [--json out.json]
"""
import argparse
import glob
import json
import os
import sys
from collections import defaultdict


def covered_symbols(functions, src_len):
    """Exact coverage: for EACH record (one session's script) compute
    covered = executed ranges minus "holes" (count==0 without children), then
    union across all records of the URL. The naive "parent.count>0 => whole span"
    lies: a script's top level always executes; summing without a per-session
    union also lies (several panel reloads fill the cap)."""
    per_record = []
    for f in functions:
        cov, holes = [], []

        def walk(ranges):
            for r in ranges:
                kids = r.get("children") or []
                if r["count"] > 0:
                    cov.append((r["start"], r["end"]))
                    walk(kids)      # child holes are subtracted from this same record
                elif not kids:
                    holes.append((r["start"], r["end"]))
                else:
                    walk(kids)
        walk(f["ranges"])
        per_record.append(_sub(_norm(cov), _norm(holes)))
    merged = []
    for ivs in per_record:
        merged.extend(ivs)
    exact = _norm(merged)          # union across records — already normalized
    return min(_meas(exact), src_len if src_len else 0)


def _norm(ivs):
    ivs = sorted(ivs)
    out = []
    for a, b in ivs:
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], b))
        else:
            out.append((a, b))
    return out


def _sub(a, b):
    """a - b for normalized interval lists."""
    out = []
    j = 0
    for x1, x2 in a:
        cur = x1
        while j < len(b) and b[j][1] <= cur:
            j += 1
        k = j
        while k < len(b) and b[k][0] < x2:
            if b[k][0] > cur:
                out.append((cur, b[k][0]))
            cur = max(cur, b[k][1])
            k += 1
        if cur < x2:
            out.append((cur, x2))
    return out


def _meas(a):
    return sum(b - a_ for a_, b in a)


def load(dirpath):
    files = defaultdict(lambda: {"functions": [], "src": None})
    for path in glob.glob(os.path.join(dirpath, "*.jsonl")):
        for line in open(path, encoding="utf-8"):
            rec = json.loads(line)
            f = files[rec["url"]]
            f["functions"].extend(rec["functions"])
    return files


def dist_sources(files):
    """Mapping url -> dist/ file and its length."""
    out = {}
    for url in files:
        if "chrome-extension://" not in url:
            continue
        rel = url.split("chrome-extension://", 1)[1].split("/", 1)[1]
        p = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "dist", rel)
        out[url] = (rel, os.path.getsize(p) if os.path.exists(p) else None)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir")
    ap.add_argument("--min-lines", type=float, default=0.0)
    ap.add_argument("--json")
    a = ap.parse_args()
    files = load(a.dir)
    srcs = dist_sources(files)
    rows, uncovered_fns = [], []
    tot_lines = cov_lines = tot_f = cov_f = 0
    for url, d in sorted(files.items()):
        rel, size = srcs.get(url, (url, None))
        if size is None:
            continue
        # function dedup: the same script URL can arrive from several targets
        seen, funcs = set(), []
        for f in d["functions"]:
            key = (f["name"], f["ranges"][0]["start"] if f["ranges"] else 0)
            if key in seen:
                continue
            seen.add(key)
            funcs.append(f)
        c = covered_symbols(funcs, size)
        n_f = len([f for f in funcs if not f["isBlock"]])
        k_f = len([f for f in funcs if not f["isBlock"]
                   and any(r["count"] > 0 for r in f["ranges"])])
        for f in funcs:
            if not f["isBlock"] and f["name"] and not any(r["count"] > 0 for r in f["ranges"]):
                uncovered_fns.append((rel, f["name"]))
        rows.append((rel, size, c, n_f, k_f))
        tot_lines += size
        cov_lines += min(c, size)
        tot_f += n_f
        cov_f += k_f
    print(f"{'file':38} {'bytes':>7} {'lines%':>7} {'funcs':>8}")
    for rel, size, c, n_f, k_f in rows:
        pct = 100 * c / size if size else 100
        print(f"{rel:38} {size:>7} {pct:>6.1f}% {k_f:>3}/{n_f}")
    lp = 100 * cov_lines / tot_lines if tot_lines else 0
    print(f"\nTOTAL e2e coverage: lines {lp:.1f}%  |  functions {cov_f}/{tot_f} "
          f"({100 * cov_f / tot_f if tot_f else 0:.0f}%)")
    if uncovered_fns:
        print("\nUncovered functions (candidates for Selenium tests):")
        cnt = defaultdict(int)
        for rel, name in uncovered_fns:
            cnt[(rel, name)] += 1
        try:
            for (rel, name), _ in sorted(cnt.items())[:40]:
                print(f"  {rel} :: {name}")
        except BrokenPipeError:
            return 0
    if a.json:
        json.dump({"lines_pct": lp, "funcs": [cov_f, tot_f],
                   "files": [{"file": r, "lines_pct": 100 * c / s if s else 100,
                              "funcs": [k, n]} for r, s, c, n, k in rows],
                   "uncovered": [{"file": r, "fn": n} for r, n in uncovered_fns]},
                  open(a.json, "w"), indent=1, ensure_ascii=False)
    if lp < a.min_lines:
        print(f"\nBELOW THRESHOLD {a.min_lines}%")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
