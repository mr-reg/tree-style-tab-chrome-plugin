"""The e2e matrix configuration must itself be covered by tests:
a typo in e2e.config.yaml/e2e.lock.yaml must not "silently" disable a browser.
Tests are offline: docker/network are not touched."""
import importlib.util
import os
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("browsers", ROOT / "scripts" / "browsers.py")
browsers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(browsers)


def test_config_loads_and_shape():
    cfg = browsers.load_yaml(str(ROOT / browsers.CONFIG))
    assert cfg["defaults"]["mode"] in ("docker", "local")
    assert cfg["defaults"]["resolve"] in ("pinned", "latest_in_branch")
    assert cfg["defaults"]["image_repo"]
    tiers = {b["tier"] for b in cfg["browsers"]}
    assert "target" in tiers, "need at least one target browser"
    for b in cfg["browsers"]:
        assert b["name"] and isinstance(b["milestone"], int) and b["milestone"] > 100


def test_enabled_browsers_are_pinned():
    cfg = browsers.load_yaml(str(ROOT / browsers.CONFIG))
    lock = browsers.load_yaml(str(ROOT / browsers.LOCK))
    for b in cfg["browsers"]:
        if not b.get("enabled"):
            continue
        m = str(b["milestone"])
        assert m in lock, f"{b['name']}: milestone {m} is not pinned (scripts/browsers.py --pin {m})"
        assert lock[m]["image"] == cfg["defaults"]["image_repo"]
        assert lock[m]["tag"].startswith(f"{b['milestone']}.0-"), \
            f"pin {m} is not from branch {b['milestone']}.0: {lock[m]['tag']}"


def test_resolve_pinned_prefers_lock(tmp_path):
    cfg = {"defaults": {"image_repo": "selenium/standalone-chrome", "resolve": "pinned"}}
    lock = {"152": {"tag": "152.0-20261212", "image": "selenium/standalone-chrome"}}
    assert browsers.resolve(cfg, lock, 152) == "selenium/standalone-chrome:152.0-20261212"
    # pinned + no pin = a clear error, not lightning/silent skip
    with pytest.raises(SystemExit):
        browsers.resolve(cfg, lock, 111)
    # latest_in_branch — a marker that docker-e2e resolves via the registry
    cfg["defaults"]["resolve"] = "latest_in_branch"
    assert "latest-in" in browsers.resolve(cfg, lock, 111)


def test_smoke_marker_set_exists_in_suite():
    """SMOKE names must exist — otherwise -m smoke silently runs 0 tests."""
    sys.path.insert(0, str(ROOT / "test" / "e2e"))
    conftest = importlib.import_module("conftest")
    files = list((ROOT / "test" / "e2e").glob("test_*.py"))
    names = set()
    for f in files:
        for line in f.read_text(encoding="utf-8").splitlines():
            if line.startswith("def test_"):
                names.add(line.split("(")[0][4:])
    missing = [n for n in conftest.SMOKE if n not in names]
    assert not missing, f"SMOKE markers of nonexistent tests: {missing}"
    assert len(conftest.SMOKE) >= 8, "the smoke layer must be representative"


def test_wdriver_remote_contract():
    """wdriver reads TT_GRID/TT_HOST_IP/TT_EXT_PATH — the contract with docker-e2e.sh."""
    src = (ROOT / "test" / "e2e" / "wdriver.py").read_text(encoding="utf-8")
    for var in ("TT_GRID", "TT_HOST_IP", "TT_EXT_PATH", "Extensions.loadUnpacked"):
        assert var in src, f"wdriver lost the {var} contract"
    sh = (ROOT / "scripts" / "docker-e2e.sh").read_text(encoding="utf-8")
    for var in ("TT_GRID", "TT_HOST_IP", "TT_EXT_PATH", "--shm-size=2g"):
        assert var in sh, f"docker-e2e.sh lost the {var} contract"
