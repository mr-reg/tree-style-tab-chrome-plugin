# FR-108 wave 9 (user 2026-12-23): the synthetic "Tabs from X" row used to be a
# black hole — every drop on it was silently rejected (no way to place a tab in
# front of the block) and it could not be closed at all (no X, no menu). Now:
# an edge drop lands the tab at ROOT level directly above the block, and the X
# closes the block (confirm first) while the pinned owner survives in the strip.
#
# Drag goes through trusted CDP mouse events (wdriver.drag_panel_row) — the real
# pointer engine path. The confirm dialog is answered by stubbing window.confirm
# in the panel context (the same pattern test_panel_controls_third.py uses).
import os
import sys

import pytest
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import (Helium, drag_panel_row, wait_label, wait_parent, W)  # noqa: E402

PAGES = {"a": "alpha.html", "b": "bravo.html", "c": "charlie.html"}
TITLES = {"a": "Alpha Page", "b": "Bravo Page", "c": "Charlie Page"}


@pytest.fixture(scope="function")
def h(request):
    s = Helium(headless=os.environ.get("TT_HEADED") != "1")
    yield s
    s.close()


def open_page(h, key):
    return h.open_tab(f"{h.base}/{PAGES[key]}", TITLES[key], timeout=25)


def row_of_label(d, part):
    return d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes"
        f"(arguments[0].toLowerCase())); return r ? r.getAttribute('data-id') : null;", part)


def row_order(d):
    return d.execute_script("return [...document.querySelectorAll('#tree .row')]"
                            ".map(r => r.getAttribute('data-id'));")


def _pin_via_menu(d, tab_id):
    d.execute_script(
        "const r = document.querySelector('#tree .row[data-id=\"%s\"]');"
        "const b = r.getBoundingClientRect();"
        "r.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true,"
        " clientX: b.left + 40, clientY: b.top + 8}));" % tab_id)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return [...document.querySelectorAll('#ctxmenu .item')].some(e => /Pin tab/.test(e.textContent))"),
        "row menu did not open")
    d.execute_script(
        "[...document.querySelectorAll('#ctxmenu .item')].find(e => /Pin tab/.test(e.textContent)).click();")


def _pinned_panel_with_child(h):
    """alpha/bravo/charlie rows, bravo pinned, then a child opened FROM bravo:
    the panel regroups it under the synthetic 'Tabs from Bravo' row."""
    open_page(h, "a")
    open_page(h, "b")
    open_page(h, "c")
    h.panel()
    d = h.driver
    wait_label(d, "Alpha")
    wait_label(d, "Charlie")
    bravo_id = row_of_label(d, "bravo")
    panel_handle = d.current_window_handle
    _pin_via_menu(d, bravo_id)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');" % bravo_id),
        "no strip icon for bravo")

    def title_is(wd, part):
        cur = d.current_window_handle
        try:
            d.switch_to.window(wd)
            return part.lower() in (d.title or "").lower()
        finally:
            d.switch_to.window(cur)

    # open a child from bravo's tab (window.open -> openerTabId -> tree child)
    bravo_handle = next(wd for wd in d.window_handles if wd != panel_handle and title_is(wd, "Bravo"))
    before = set(d.window_handles)
    for _attempt in (1, 2):
        d.switch_to.window(bravo_handle)
        d.execute_script(f"window.open({h.base!r} + '/charlie.html', '_blank')")
        try:
            WebDriverWait(d, 10).until(lambda dd: set(dd.window_handles) - before)
            break
        except Exception:
            continue
    d.switch_to.window((set(d.window_handles) - before).pop())
    WebDriverWait(d, 25).until(lambda dd: "Charlie" in dd.title, "child did not load")
    d.switch_to.window(panel_handle)
    vid = -2000000 - int(bravo_id)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const r = document.querySelector('#tree .row[data-id=\"%s\"]');"
        "return !!r && /Tabs from Bravo/i.test(r.textContent);" % vid),
        "no synthetic 'Tabs from Bravo' row")
    # FR-108 (user 2026-12-23): the block must be the FIRST row — a live-ids
    # regression: tab ids ~2.1e9 made every ordinal anchor float below the roots
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const o=[...document.querySelectorAll('#tree .row')];"
        "return o.length > 1 && o[0].dataset.id === '%s';" % vid),
        "the virtual parent did not appear at the start of the list")
    return d, bravo_id, vid


def test_edge_drop_before_the_pinned_block_lands_at_root_level(h):
    """FR-108 (user 2026-12-23): an edge drop on the top of the synthetic row
    must place the tab at ROOT level directly above the block — before, the drop
    was silently eaten and the block could not be preceded at all."""
    d, bravo_id, vid = _pinned_panel_with_child(h)
    alpha_id = row_of_label(d, "alpha")
    drag_panel_row(d, alpha_id, vid, mode="before")
    # alpha is a root already; the point is its POSITION: directly above the block
    WebDriverWait(d, W).until(lambda dd: (
        (lambda o: str(alpha_id) in o and o.index(str(alpha_id)) + 1 == o.index(str(vid)))
        (row_order(dd))), "alpha never landed directly above the pinned block: " + str(row_order(d)))
    assert wait_parent(d, alpha_id, "root") == "root", "alpha must stay a root"


def test_centre_drop_on_the_pinned_block_joins_it(h):
    """FR-108: dropping into the middle of the synthetic row joins the block —
    the real parent becomes the pinned tab (the view has no real parent row)."""
    d, bravo_id, vid = _pinned_panel_with_child(h)
    alpha_id = row_of_label(d, "alpha")
    drag_panel_row(d, alpha_id, vid, mode="into")
    assert wait_parent(d, alpha_id, bravo_id) == str(bravo_id), \
        "the centre drop must parent the tab to the pinned tab itself"


def test_x_on_the_pinned_block_frees_the_tabs_and_kills_nothing(h):
    """FR-108 (user: "closing the virtual parent closed all children — it must
    behave exactly like a normal tab"): × on an EXPANDED block closes only the
    row — every tab survives and moves to the window level; the pinned owner
    stays in the strip."""
    d, bravo_id, vid = _pinned_panel_with_child(h)
    alpha_id = row_of_label(d, "alpha")
    child = d.execute_script(
        "const v=document.querySelector('#tree .row[data-id=\"%s\"]');" % vid
        + "const rows=[...document.querySelectorAll('#tree .row')];"
        + "const i=rows.indexOf(v);return i>=0&&i+1<rows.length?rows[i+1].dataset.id:null;")
    assert child, "the block must have its child row rendered"
    # FR-108 (user 2026-12-23, "its children flew to the END"): the freed tabs
    # must take the BLOCK's slot — the very top — not dump behind the other roots
    pt = d.execute_script(
        "const c = document.querySelector('#tree .row[data-id=\"%s\"] .close');"
        "const b = c.getBoundingClientRect();"
        "return [Math.round(b.left + b.width / 2), Math.round(b.top + b.height / 2)];" % vid)
    assert pt, "the synthetic row must expose a close button now"
    for kind in ("mousePressed", "mouseReleased"):
        d.execute_cdp_cmd("Input.dispatchMouseEvent", {
            "type": kind, "x": pt[0], "y": pt[1], "button": "left", "clickCount": 1})
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !document.querySelector('#tree .row[data-id=\"%s\"]');" % vid),
        "the synthetic row survived its own X")
    # ORDER ASSERT: the block sat at the top above [alpha, charlie-root, ...];
    # after the X the freed child must be the FIRST row, before alpha.
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const o=[...document.querySelectorAll('#tree .row')].map(r=>r.dataset.id);"
        "return o.length>1 && o[0]==='%s' && o.indexOf('%s') < o.indexOf('%s');"
        % (child, child, alpha_id)),
        "freed block tab did not take the block's slot at the top: " + str(row_order(d)))
    alive = d.execute_async_script(
        "const cb=arguments[0]; chrome.tabs.query({}, ts=>cb(ts.map(t=>t.id)));")
    assert child is not None and int(child) in alive, \
        "wave-8 contract: a plain close destroys nothing — the block tab survives"
    assert int(bravo_id) in alive, "the pinned tab itself must stay open"
    assert wait_parent(d, child, "root") == "root", "the freed block tab is at window level"


def test_the_fake_row_never_poisons_a_drag_batch(h):
    """FR-108 (user 2026-12-23, "Move failed"): ctrl+click used to add the
    synthetic 'Tabs from X' row to the selection. Its id names no tab in the
    store, so the whole drag batch died with 'reparent rejected' - and the
    notice even claimed failure over the moves that HAD succeeded. The fake row
    must be invisible to selection, and a drag after touching it must work."""
    d, bravo_id, vid = _pinned_panel_with_child(h)
    alpha_id = row_of_label(d, "alpha")
    # ctrl+click the synthetic row: nothing may become "selected"
    d.execute_script(
        "const r = document.querySelector('#tree .row[data-id=\"%s\"]');"
        "const b = r.getBoundingClientRect();"
        "r.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true,"
        " ctrlKey: true, clientX: b.left + 40, clientY: b.top + 8}));" % vid)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script("return true"))
    assert d.execute_script(
        "return [...document.querySelectorAll('#tree .row.selected')]"
        ".map(r => r.dataset.id).includes('%s');" % vid) is False, \
        "the synthetic row joined the selection"
    # now drag alpha below the last row: it must land, no 'Move failed' toast
    last_id = d.execute_script(
        "const o=[...document.querySelectorAll('#tree .row')];"
        "return o[o.length - 1].dataset.id;")
    assert last_id not in (str(vid),), "fixture: the block is first, something must follow it"
    drag_panel_row(d, alpha_id, last_id, mode="after")
    WebDriverWait(d, W).until(lambda dd: (
        (lambda o: o.index(str(alpha_id)) == len(o) - 1 or
                   o.index(str(alpha_id)) == o.index(str(last_id)) + 1)
        (row_order(dd))),
        "drag after touching the fake row did not land: " + str(row_order(d)))
    assert d.execute_script(
        "return ![...document.querySelectorAll('.notice,#notice')]"
        ".some(n => /Move failed/.test(n.textContent));"), "'Move failed' poisoned the drag"
