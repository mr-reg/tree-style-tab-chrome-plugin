# FR-118 wave 8 (user 2026-12-17): closing a parent tab with the X (children
# expanded) must re-parent the children to the GRANDPARENT at the parent's own
# spot — before, they were freed to the window root and scattered across the top
# level (user report 2026-12-17).
#
# All chrome.* oracles run in the PANEL context (the extension page): content
# pages expose no chrome.windows/chrome.tabs. Tab creation goes through the
# panel bridge (synchronous request) and is observed through the panel DOM
# (synchronous poll), so no async callback can be orphaned by a focus move.
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import Helium  # noqa: E402

FIND = "document.querySelectorAll('#tree .row')"


def _async(d, js, tries=4):
    """Async chrome.* oracle that survives the occasional 'script timeout'
    while the service worker is busy creating/closing tabs: retry, do not
    fail the scenario on one stalled round-trip."""
    last: Exception = RuntimeError("async oracle: no attempt ran")
    for _ in range(tries):
        try:
            return d.execute_async_script(js)
        except Exception as e:  # noqa: BLE001 — selenium TimeoutException etc.
            last = e
            time.sleep(0.8)
    raise last


def _row_ids(d):
    return d.execute_script(f"return [...{FIND}].map(r => Number(r.dataset.id));")


def _rows(d):
    return d.execute_script(f"""
      return [...{FIND}].map(r => ({{
        id: Number(r.dataset.id),
        depth: Number((r.className.match(/l(\\d)/) || [0, "0"])[1])
      }}));""")


def test_closing_a_parent_reparents_children_in_place():
    h = Helium(headless=True)
    try:
        h.open_tab(f"{h.base}/alpha.html", "Alpha Page")
        h.panel()
        d = h.driver
        d.set_script_timeout(15)
        time.sleep(1.0)

        wid = d.execute_async_script(
            "const cb=arguments[0]; chrome.windows.getCurrent({}, w=>cb(w.id));")
        alpha = d.execute_async_script("""
          const cb = arguments[0];
          chrome.tabs.query({}, ts => cb(ts.filter(t => t.url.includes('alpha'))[0].id));""")

        def alive():
            return set(_async(d,
                "const cb=arguments[0]; chrome.tabs.query({}, ts=>cb(ts.map(t=>t.id)));"))

        def new_child(parent):
            before = alive()
            d.execute_script(
                "window.__ttBridge.request({m:'NewTab', parentId: arguments[0], windowId: arguments[1], active:false});",
                parent, wid)
            # background tabs are created slowly (shared single-threaded fixture
            # server); chrome.tabs.query is the authoritative oracle — the panel
            # DOM repaints a beat later and is awaited before assertions
            deadline = time.time() + 30
            while time.time() < deadline:
                fresh = [i for i in alive() if i not in before]
                if len(fresh) == 1:
                    return fresh[0]
                time.sleep(0.25)
            raise AssertionError(f"no single new tab under {parent}")

        def wait_panel_synced():
            """Panel rows must mirror the live tabs before depth assertions."""
            deadline = time.time() + 15
            while time.time() < deadline:
                if set(_row_ids(d)) == alive():
                    return
                time.sleep(0.3)
            raise AssertionError("panel DOM never caught up with chrome.tabs.query")

        # chain: alpha -> X -> P -> [c1,c2,c3]; X is the surviving grandparent
        X = new_child(alpha)
        P = new_child(X)
        kids = [new_child(P) for _ in range(3)]
        wait_panel_synced()

        depths = {r["id"]: r["depth"] for r in _rows(d)}
        assert depths[P] == depths[X] + 1 and all(depths[k] == depths[P] + 1 for k in kids), \
            f"precondition: nested chain expected, got depths { {k % 1000: depths[k] for k in kids} }"

        # real mouse click on P's X (P is expanded: its children are visible)
        pt = d.execute_script("""
          const c = document.querySelector('[data-id="' + arguments[0] + '"] .close');
          const b = c.getBoundingClientRect();
          return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)];""", P)
        for kind in ("mousePressed", "mouseReleased"):
            d.execute_cdp_cmd("Input.dispatchMouseEvent",
                              {"type": kind, "x": pt[0], "y": pt[1], "button": "left", "clickCount": 1})
        # the parent must really die first, then the panel must mirror the result
        deadline = time.time() + 15
        while time.time() < deadline and P in alive():
            time.sleep(0.3)
        wait_panel_synced()

        rows = _rows(d)
        after = {r["id"]: r["depth"] for r in rows}
        order = [r["id"] for r in rows]
        assert P not in after, "the closed parent's row must be gone"
        assert all(k in after for k in kids), "children must survive the parent's plain close"
        assert all(after[k] == after[X] + 1 for k in kids), \
            f"children must sit under surviving X (depth {after[X] + 1}), not scatter: { {k % 1000: after[k] for k in kids} }"
        assert [i for i in order if i in set(kids)] == kids, "children keep their relative order"

        alive = _async(d, 
            "const cb=arguments[0]; chrome.tabs.query({}, ts=>cb(ts.map(t=>t.id)));")
        assert P not in alive, "the closed parent is really gone from the window"
        assert all(k in alive for k in kids), "the children really survive"
        native = [t for t in _async(d, 
            "const cb=arguments[0]; chrome.tabs.query({}, ts=>cb(ts.filter(t=>!t.pinned).map(t=>t.id)));")
            if t in set(kids)]
        assert native == kids, "the native strip order must not scatter either"
    finally:
        h.close()
