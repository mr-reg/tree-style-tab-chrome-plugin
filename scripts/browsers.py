#!/usr/bin/env python3
"""browsers.py — config client for the e2e matrix (e2e.config.yaml + e2e.lock.yaml).

  python3 scripts/browsers.py                 # table: browsers, tags, image present?
  python3 scripts/browsers.py --resolve 152   # print image:tag for the milestone
  python3 scripts/browsers.py --pin 152 [--pin 159 ...]  # update e2e.lock.yaml
                                               # (fresh tag date from the registry)
  python3 scripts/browsers.py --json          # machine-readable (for CI)

Tag = branch.x-YYYYMMDD (selenium/standalone-chrome). Pinning keeps runs
reproducible: a date-stamped image never "drifts" when a new build ships.
"""
import argparse
import json
import sys
import urllib.request

import yaml

CONFIG = "e2e.config.yaml"
LOCK = "e2e.lock.yaml"


def load_yaml(path):
    with open(path, encoding="utf-8") as f:
        return yaml.safe_load(f)


def registry_tags(repo, name, page_size=25):
    url = (f"https://registry.hub.docker.com/v2/repositories/{repo}/tags"
           f"?page_size={page_size}&name={name}")
    with urllib.request.urlopen(url, timeout=30) as r:
        data = json.load(r)
    out = []
    for t in data.get("results", []):
        n = t["name"]
        if "grid" in n or "chromedriver" in n:
            continue
        out.append((n, (t.get("last_updated") or "")[:10]))
    return out


def latest_for_branch(cfg, milestone):
    repo = cfg["defaults"]["image_repo"]
    branch = f"{milestone}.0"
    tags = registry_tags(repo, branch, page_size=10)
    if not tags:
        raise SystemExit(f"no tags {repo}:{branch}* in registry")
    return tags[0][0]


def pin(cfg, milestones):
    repo = cfg["defaults"]["image_repo"]
    lock = {}
    try:
        lock = load_yaml(LOCK) or {}
    except FileNotFoundError:
        pass
    for m in milestones:
        tag = latest_for_branch(cfg, int(m))
        lock[str(m)] = {"tag": tag, "branch": f"{m}.0", "image": repo}
        print(f"pinned {m}: {repo}:{tag}")
    with open(LOCK, "w", encoding="utf-8") as f:
        f.write("# e2e matrix image pins (deliberately reproducible runs).\n"
                "# Update: python3 scripts/browsers.py --pin <milestone>\n"
                "# resolve=pinned (in e2e.config.yaml) — docker-e2e then takes the tag from here.\n")
        yaml.safe_dump(lock, f, sort_keys=True)


def resolve(cfg, lock, milestone):
    repo = cfg["defaults"]["image_repo"]
    if str(milestone) in (lock or {}):
        return f"{repo}:{lock[str(milestone)]['tag']}"
    if cfg["defaults"].get("resolve", "pinned") == "pinned":
        raise SystemExit(f"milestone {milestone} is not pinned: "
                         f"python3 scripts/browsers.py --pin {milestone}")
    return f"{repo}:latest-in-{milestone}.0"  # docker-e2e resolves it via the registry


def image_present(image):
    import subprocess
    r = subprocess.run(["docker", "images", "-q", image], capture_output=True, text=True)
    return bool(r.stdout.strip())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pin", action="append", default=[], help="milestone for the pin file")
    ap.add_argument("--resolve", help="print image:tag for the milestone")
    ap.add_argument("--run-list", action="store_true",
                    help="TSV name/milestone/enabled/warn_only (for docker-e2e.sh)")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--offline", action="store_true", help="don't touch docker/registry")
    a = ap.parse_args()
    cfg = load_yaml(CONFIG)
    try:
        lock = load_yaml(LOCK)
    except FileNotFoundError:
        lock = {}

    if a.run_list:
        for b in cfg["browsers"]:
            print(f"{b['name']}\t{b['milestone']}\t"
                  f"{str(bool(b.get('enabled'))).lower()}\t"
                  f"{str(bool(b.get('warn_only'))).lower()}")
        return
    if a.pin:
        pin(cfg, a.pin)
        return
    if a.resolve:
        print(resolve(cfg, lock, a.resolve))
        return

    rows = []
    for b in cfg["browsers"]:
        img = resolve(cfg, lock, b["milestone"])
        rows.append({"name": b["name"], "milestone": b["milestone"], "tier": b["tier"],
                     "enabled": bool(b.get("enabled")), "image": img,
                     "present": image_present(img) if (not a.offline and not a.json) else None,
                     "warn_only": bool(b.get("warn_only"))})
    if a.json:
        print(json.dumps({"defaults": cfg["defaults"], "browsers": rows}, ensure_ascii=False))
        return
    hdr = f"{'browser':<14} {'tier':<7} {'matrix':<7} {'image':<52} local"
    print(hdr)
    print("-" * len(hdr))
    for r in rows:
        mark = {True: "pull" if r["present"] is False else "ok", None: "-", False: "pull"}[r["present"]]
        print(f"{r['name']:<14} {r['tier']:<7} {'ON' if r['enabled'] else 'off':<7} "
              f"{r['image']:<52} {mark}")
    print("\nrun all enabled:  bash scripts/docker-e2e.sh --all")
    print("one browser:      bash scripts/docker-e2e.sh helium-152 [--smoke|--cov]")


if __name__ == "__main__":
    main()
