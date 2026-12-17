"""FR-803 scroll stability on close + FR-802 notice isolation (live browser).

User contract (2026-12-16): closing a row must never slide the list under the
pointer. Rows above the closed one keep their exact screen position; the row that
was below lands on the closed row's old top (standard compaction). At the bottom
of a scrolled list the viewport must NOT jump up to fill the hole: an invisible
spacer (#close-gap) takes the missing height instead and disappears on the first
user scroll. The notice (errors only, FR-802) must not move any row either.

Run (Docker matrix, the single source of truth):
  bash scripts/docker-e2e.sh --all
"""
import os
import sys
import time

import pytest
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import Helium, W  # noqa: E402


@pytest.fixture(scope="function")
def h(request):
    s = Helium(headless=os.environ.get("TT_HEADED") != "1")
    yield s
    s.close()


def long_list(h, n=12):
    """One opener tab + n children: a chain long enough to scroll."""
    h.open_tab(f"{h.base}/alpha.html", "Alpha Page", timeout=25)
    for _ in range(n):
        # the opener URL is what makes them CHILDREN (openerTabId), i.e. one branch
        h.open_tab(f"{h.base}/alpha.html", "Alpha Page")
    time.sleep(1.2)
    h.panel()
    d = h.driver
    # force a short viewport: the list must scroll no matter the window size
    d.execute_script("const t=document.getElementById('tree');"
                     "t.style.height='160px'; t.style.flex='none';")
    return d


def scroll_to_bottom(d):
    # two ticks: the forced height must reach layout BEFORE scrollTop, or the
    # scroll is a no-op and the "visible" window below is really the list top
    d.execute_script("const t=document.getElementById('tree');"
                     "t.style.height='160px'; t.style.flex='none';")
    time.sleep(0.3)
    d.execute_script("document.getElementById('tree').scrollTop = 99999;")
    time.sleep(0.4)


def page_rows(d, rows):
    """Drop the panel's own row (never a valid test target: closing it closes the
    panel window itself) and anything not a test page."""
    return [r for r in rows if "alpha page" in r.get("lab", "").lower()]


def snap(d):
    return d.execute_script("""
      const t = document.getElementById('tree');
      return { st: Math.round(t.scrollTop), vh: t.clientHeight, sh: t.scrollHeight,
        gap: (() => { const g = document.getElementById('close-gap'); return g ? g.style.height : null; })(),
        rows: [...t.querySelectorAll('.row')].map(r => ({ id: r.dataset.id,
          lab: (r.querySelector('.label')||{}).textContent || '',
          y: Math.round(r.getBoundingClientRect().top) })) };""")


def close_row(d, rid):
    el = d.find_element(By.CSS_SELECTOR, f'#tree .row[data-id="{rid}"] .close')
    # JS click: zero mouse movement, no hover-scroll; the button exists per row
    d.execute_script("arguments[0].click();", el)
    # deterministic settle: the row must leave the DOM, then give the activation
    # diff one moment (a busy CI box delivers the second diff late; a fixed sleep
    # alone made this flaky under full-matrix load)
    WebDriverWait(d, W).until(lambda dd: all(r["id"] != rid for r in snap(dd)["rows"]),
                              f"row {rid} did not close")
    time.sleep(0.5)


def test_close_midlist_pointer_neighbour_is_stable(h):
    """Middle of a scrolled list: scrollTop must not move and the row below the
    closed one must land exactly on the closed row's old top (under the cursor)."""
    d = long_list(h)
    d.execute_script("document.getElementById('tree').scrollTop = 200;")
    time.sleep(0.4)
    s2 = snap(d)
    vis = page_rows(d, sorted((r for r in s2["rows"] if 0 <= r["y"] < s2["vh"]), key=lambda r: r["y"]))
    assert len(vis) >= 2, vis
    target, below = vis[0], vis[1]
    close_row(d, target["id"])
    s3 = snap(d)
    assert s3["st"] == s2["st"], f"viewport moved: {s2['st']} -> {s3['st']}"
    landed = next((r for r in s3["rows"] if r["id"] == below["id"]), None)
    assert landed and landed["y"] == target["y"], \
        f"row below at {landed and landed['y']}, closed row was at {target['y']}"


def test_close_at_bottom_keeps_viewport_and_spacers_the_gap(h):
    """Bottom of a scrolled list: the shortened content must not drag the viewport
    up (#close-gap absorbs the height), rows above do not move, and the first user
    scroll gesture releases the spacer."""
    d = long_list(h)
    scroll_to_bottom(d)
    s2 = snap(d)
    vis = page_rows(d, sorted((r for r in s2["rows"] if 0 <= r["y"] < s2["vh"]), key=lambda r: r["y"]))
    assert len(vis) >= 2, vis
    target, above = vis[-1], vis[-2]
    close_row(d, target["id"])
    s3 = snap(d)
    assert s3["st"] == s2["st"], f"viewport jumped at the bottom: {s2['st']} -> {s3['st']}"
    stayed = next((r for r in s3["rows"] if r["id"] == above["id"]), None)
    assert stayed and stayed["y"] == above["y"], "a row above the closed one slid"
    assert s3["gap"] is not None, "no spacer: the list content is short and the clamp would bite"
    # FR-803: the spacer is temporary — the first wheel releases it
    d.execute_script("document.getElementById('tree')"
                     ".dispatchEvent(new WheelEvent('wheel', {deltaY: -40, bubbles: true}));")
    time.sleep(0.4)
    assert snap(d)["gap"] is None, "the spacer survived the user's scroll"


def test_view_change_releases_the_close_gap(h):
    """The spacer belongs to the close, not to the session: any view change (a
    filter repaint) or user gesture releases it. (Hiding rows shortens the content,
    so scrollTop clamping under a filter is physics, not a bug — what must not
    survive is the spacer itself.)"""
    d = long_list(h)
    scroll_to_bottom(d)
    s2 = snap(d)
    vis = page_rows(d, sorted((r for r in s2["rows"] if 0 <= r["y"] < s2["vh"]), key=lambda r: r["y"]))
    close_row(d, vis[-1]["id"])
    # the spacer exists only when the content actually got short (clamp would bite);
    # otherwise the ordinary compaction left room and no spacer is owed. The anchor
    # pass runs on the next frame — wait for either stable state instead of assuming.
    def owed_or_spacer(dd):
        s = snap(dd)
        return s["gap"] is not None or s["st"] + s["vh"] < s["sh"] or s is None
    WebDriverWait(d, W).until(
        lambda dd: (lambda s: s["gap"] is not None or s["st"] + s["vh"] < s["sh"])(snap(dd)),
        lambda dd: f"neither a spacer nor room below: {snap(dd)}")
    d.execute_script("const f=document.getElementById('filter'); f.value='zzz-no-match';"
                     "f.dispatchEvent(new Event('input', {bubbles: true}));")
    time.sleep(0.6)
    assert snap(d)["gap"] is None, "the spacer survived a view change"
    # clearing the filter returns the full list, still with no spacer
    d.execute_script("const f=document.getElementById('filter'); f.value='';"
                     "f.dispatchEvent(new Event('input', {bubbles: true}));")
    time.sleep(0.6)
    assert snap(d)["gap"] is None


def test_notice_overlay_does_not_move_rows(h):
    """FR-802: the notice floats over the tree — showing it must not shift a row
    by even one pixel (it used to be a layout row and bounced the whole list)."""
    d = long_list(h, n=3)
    y0 = snap(d)["rows"]
    # raise the notice visually (the FR at stake is its layout isolation: wherever
    # it lives in the DOM, showing it may not shift a row)
    d.execute_script("document.getElementById('notice-text').textContent='probe';"
                     "document.getElementById('notice').hidden=false;")
    time.sleep(0.3)
    y1 = snap(d)["rows"]
    assert [r["y"] for r in y0] == [r["y"] for r in y1], "rows moved when the notice showed"
    assert d.find_element(By.ID, "notice").value_of_css_property("position") == "absolute"


def test_close_button_stays_reachable_with_a_scrollbar(h):
    """User 2026-12-16/17: "when a scrollbar appears, hitting the close button is
    impossible" — and after the icon made it visible, the REAL click stopped working
    (the handler read e.target.classList while the pointer lands on the SVG <path>
    inside the button). A JS .click() on the span hides that: it must be a real
    mouse event at the button's coordinates, and the proof is the TAB dying —
    rows can repaint for unrelated reasons, a tab cannot lie."""
    d = long_list(h, 14)
    d.execute_script("document.getElementById('tree').style.maxHeight='140px'")
    time.sleep(0.3)
    geo = d.execute_script("""
      const t = document.getElementById('tree');
      const c = document.querySelector('.row .close');
      const cb = c.getBoundingClientRect(), tb = t.getBoundingClientRect();
      const cs = getComputedStyle(c);
      return { scrollable: t.scrollHeight > t.clientHeight + 4,
               opacity: parseFloat(cs.opacity),
               closeRight: cb.right, treeRight: tb.right, width: cb.width };""")
    assert geo["scrollable"], "the tree must actually scroll for this test"
    assert geo["opacity"] > 0.4, "close button invisible at rest: %s" % geo["opacity"]
    assert geo["width"] >= 16, "close button too small to hit"
    # the button never sits under the scrollbar gutter (rows pad their right edge)
    assert geo["closeRight"] <= geo["treeRight"] - 12 + 1, (
        "close button (%s) is inside the scrollbar gutter (tree ends %s)"
        % (geo["closeRight"], geo["treeRight"]))
    # a mid-viewport TEST PAGE row (never the panel's own row: activating it moves focus)
    mid = d.execute_script("""
      const t = document.getElementById('tree');
      const rows = [...t.querySelectorAll('.row')].filter(r =>
        !r.classList.contains('hidden-filter') && !r.classList.contains('orphan-row')
        && (r.querySelector('.label') || {}).textContent.toLowerCase().includes('alpha')
        && r.querySelector('.close') && !r.querySelector('.close').hidden);
      const box = t.getBoundingClientRect();
      const y = box.top + box.height / 2;
      let best = null, bd = 1e9;
      for (const r of rows) { const d0 = Math.abs(r.getBoundingClientRect().top - y);
        if (d0 < bd) { bd = d0; best = r; } }
      return best ? best.dataset.id : null;""")
    assert mid, "no alpha row to click"
    tabs0 = d.execute_async_script("const cb = arguments[0]; chrome.tabs.query({}, ts => cb(ts.length));")
    pt = d.execute_script("""
      const c = document.querySelector('[data-id="' + arguments[0] + '"] .close');
      const b = c.getBoundingClientRect();
      return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)];""", mid)
    who = d.execute_script("""
      const e = document.elementFromPoint(arguments[0], arguments[1]);
      if (!e) return 'none';
      const btn = e.closest ? e.closest('.close') : null;
      return btn ? 'close' : (e.tagName + '|' + (e.className.baseVal !== undefined ? e.className.baseVal : e.className));
    """, pt[0], pt[1])
    assert who == "close", "the point over the close button hits: " + str(who)
    for kind in ("mousePressed", "mouseReleased"):
        d.execute_cdp_cmd("Input.dispatchMouseEvent",
                          {"type": kind, "x": pt[0], "y": pt[1], "button": "left", "clickCount": 1})
    time.sleep(0.9)
    tabs1 = d.execute_async_script("const cb = arguments[0]; chrome.tabs.query({}, ts => cb(ts.length));")
    assert tabs1 == tabs0 - 1, (
        f"real mouse click on the X did not close the tab: {tabs0} -> {tabs1} (row {mid})")
    gone = d.execute_script(
        "return ![...document.getElementById('tree').querySelectorAll('.row')]"
        ".some(function (r) { return r.dataset.id === String(arguments[0]); });", mid)
    assert gone, "the tab died but its row is still painted"
    print("OK: real mouse click on the visible X, clear of the scrollbar, closes the tab")


def test_closing_near_the_bottom_never_twitches(h):
    """User (v0.3.0 live): closing while scrolled "twitches" — a visible jerk.
    That is the clamp-then-brake pattern: rows vanish, the browser clamps
    scrollTop at paint, a frame later the fixer pulls it back. Contract: ZERO
    scroll events during a close, scrollTop constant, missing bottom height
    becomes the temporary gap."""
    d = long_list(h, 16)
    scroll_to_bottom(d)
    d.execute_script("""
      const t = document.getElementById('tree');
      window.__moves = []; window.__before = t.scrollTop;
      t.addEventListener('scroll', () => window.__moves.push(t.scrollTop), {passive: true});""")
    victim = d.execute_script("""
      const rows = [...document.querySelectorAll('#tree .row')].filter(r =>
        !r.classList.contains('orphan-row') && !r.classList.contains('newtab-row')
        && (r.querySelector('.label') || {}).textContent.toLowerCase().includes('alpha')
        && r.querySelector('.close') && !r.querySelector('.close').hidden);
      return rows.length ? rows[rows.length - 1].dataset.id : null;""")
    assert victim, "no closable alpha row"
    d.find_element(By.CSS_SELECTOR, f".row[data-id='{victim}'] .close").click()
    time.sleep(0.9)  # several frames: a clamp-and-return would be long over
    s = d.execute_script("""
      const t = document.getElementById('tree');
      return { moves: window.__moves, before: window.__before, st: t.scrollTop,
               sh: t.scrollHeight, vh: t.clientHeight };""")
    assert s["moves"] == [], f"scrollTop physically moved during close: {s['moves']}"
    assert s["st"] == s["before"], f"scrollTop changed: {s['before']} -> {s['st']}"
