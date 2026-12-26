# FR-214 (user 2026-12-25): two bugs born in the SAME pointer-drag engine, invisible
# to jsdom because it has neither a scrolling list nor real pointer coalescing.
#
# 1) The edge autoscroll loop (8px/16ms) was stopped only by a native HTML5
#    `dragleave` — which the pointer engine NEVER fires. A drag released inside the
#    top/bottom edge band left a ZOMBIE setInterval scrolling the tree to the top
#    forever ("the big list keeps snapping back to the top"), and it also slid rows
#    under a stationary cursor so the NEXT release hit another row than the user
#    aimed at ("taking a child out of a pinned tree to the root does nothing").
# 2) The drop committed the zone remembered from the last pointermove; Chromium can
#    swallow the final move (and autoscroll moves the WORLD under the pointer), so
#    the target must be resolved from the RELEASE point.
import json
import os
import sys
import time

import pytest
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import Helium, node_parent, wait_parent, W  # noqa: E402


@pytest.fixture(scope="function")
def h(request):
    s = Helium(headless=os.environ.get("TT_HEADED") != "1")
    yield s
    s.close()


def _seed_long_tree(h, n=45):
    """Panel + ~n+3 root rows so the tree scrolls. Returns the driver."""
    h.open_tab(f"{h.base}/alpha.html", "Alpha Page", timeout=25)
    h.panel()
    d = h.driver
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#tree')"))
    d.execute_async_script("""
      const done = arguments[arguments.length - 1];
      const base = arguments[0];
      (async () => {
        for (let i = 0; i < 45; i++) {
          await new Promise(r => chrome.tabs.create({url: base + '/charlie.html', active: false}, r));
        }
        done(true);
      })();""", h.base)
    WebDriverWait(d, W * 3).until(lambda dd: dd.execute_script(
        "return document.querySelectorAll('#tree .row').length >= 40;"),
        "the tree never grew to 40 rows")
    # real scroll geometry must exist
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const t = document.querySelector('#tree');"
        "return t.scrollHeight > t.clientHeight + 40;"),
        "the fixture list does not scroll")
    return d


def _mouse(d, kind, x, y, buttons=1):
    d.execute_cdp_cmd("Input.dispatchMouseEvent", {
        "type": kind, "x": x, "y": y, "button": "left",
        "clickCount": 1, "buttons": buttons if kind != "mouseReleased" else 0})


def _drag_ending_in_top_band(d):
    """Press a middle row, arm the drag, glide into the TOP edge band and release
    inside it — the historic trigger of the zombie autoscroll interval."""
    geo = d.execute_script("""
      const t = document.querySelector('#tree');
      const rows = [...t.querySelectorAll('.row')];
      const r = rows[Math.floor(rows.length / 2)].getBoundingClientRect();
      const tr = t.getBoundingClientRect();
      return {x: r.x + 60, y0: r.y + r.height / 2, top: tr.top + 4};""")
    _mouse(d, "mousePressed", geo["x"], geo["y0"])
    for i in range(1, 9):
        _mouse(d, "mouseMoved", geo["x"], geo["y0"] - (geo["y0"] - geo["top"]) * i / 8)
        time.sleep(0.02)
    time.sleep(0.4)  # let the autoscroll spin a while
    _mouse(d, "mouseReleased", geo["x"], geo["top"], buttons=0)


def test_edge_autoscroll_dies_with_the_gesture(h):
    """Release inside the top band used to leave the scroll loop ALIVE: every later
    user scroll was eaten back to the top. After the fix the interval must not
    outlive the gesture — a scrolled position stays scrolled."""
    d = _seed_long_tree(h)
    _drag_ending_in_top_band(d)
    d.execute_script("document.querySelector('#tree').scrollTop = 240")
    # give a live interval several dozen periods to reveal itself
    time.sleep(1.4)
    pos = d.execute_script("return document.querySelector('#tree').scrollTop")
    assert pos > 200, f"the list is being dragged to the top by itself (scrollTop={pos}) — zombie autoscroll"


def test_the_drop_follows_the_release_point_not_the_last_move(h):
    """The committed zone came from the last pointermove; the pointer was actually
    elsewhere at release (coalesced events, autoscroll sliding rows). The drop must
    follow the RELEASE point: press B, hover C, release over D -> B lands under D,
    not C. Fixture tabs are created from the SERVICE WORKER so they are root
    siblings: a panel-page opener would nest them and legit cycle-rejects would
    mask the bug (learned the hard way)."""
    h.open_tab(f"{h.base}/alpha.html", "Alpha Page", timeout=25)
    h.panel()
    d = h.driver
    ids = d.execute_async_script("""
      const done = arguments[arguments.length - 1];
      const base = arguments[0];
      (async () => {
        const b = await chrome.tabs.create({ url: base + '/bravo.html', active: false });
        const c = await chrome.tabs.create({ url: base + '/charlie.html', active: false });
        done([b.id, c.id]);
      })();""", h.base)
    b_id, c_id = str(ids[0]), str(ids[1])
    WebDriverWait(d, W * 2).until(lambda dd: dd.execute_script(
        "const r = [...document.querySelectorAll('#tree .row')].map(x => x.dataset.id);"
        "return r.includes(arguments[0]) && r.includes(arguments[1]);", b_id, c_id),
        "bravo/charlie rows never appeared")

    def pt(tid):
        return d.execute_script("""
          const el = [...document.querySelectorAll('#tree .row')].find(r => r.dataset.id === arguments[0]);
          const b = el.getBoundingClientRect();
          return {x: b.x + 60, y: b.y + b.height * 0.5};""", tid)

    d.execute_script("""
      window.__errs = [];
      const w = console.warn.bind(console);
      console.warn = (...a) => { window.__errs.push(a.map(String).join(' ')); w(...a); };""")
    src, tgt = pt(b_id), pt(c_id)
    assert abs(src["y"] - tgt["y"]) > 10, "the two rows must be different lines"
    _mouse(d, "mousePressed", src["x"], src["y"])
    _mouse(d, "mouseMoved", src["x"] - 20, src["y"] + 3)  # arm the drag
    _mouse(d, "mouseMoved", tgt["x"], tgt["y"] - 28)      # last move: over C
    # NO final move — release directly over D (the lost-move simulation)
    _mouse(d, "mouseReleased", tgt["x"], tgt["y"], buttons=0)
    parent = wait_parent(d, b_id, c_id)
    assert parent == c_id, (
        f"bravo({b_id}) must follow the release point (parent=charlie {c_id}), got {parent}; "
        f"warns: {d.execute_script('return String(window.__errs);')!r}")
