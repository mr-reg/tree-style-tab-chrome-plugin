"""Drag&drop and pinning on a live browser: the pointer engine + row pin button.

FR-104 (drag reorder / child / out-of-parent), FR-108 (pin from the row).
DnD here is driven by trusted CDP mouse events through wdriver.drag_panel_row —
the very input path of a real mouse (pointerdown/move/up), not synthetic JS.

Run (Docker matrix, the single source of truth):
  bash scripts/docker-e2e.sh --all
"""
import os
import sys

import pytest
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import (Helium, wait_label, drag_panel_row, node_parent, wait_parent, W)  # noqa: E402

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


def _panel_with_three(h):
    open_page(h, "a")
    open_page(h, "b")
    open_page(h, "c")
    h.panel()
    d = h.driver
    wait_label(d, "Alpha")
    wait_label(d, "Charlie")
    return d


def test_drag_row_onto_another_row_makes_it_a_child(h):
    """FR-104: centre drop = into (child of the target)."""
    d = _panel_with_three(h)
    alpha_id, charlie_id = row_of_label(d, "alpha"), row_of_label(d, "charlie")
    assert alpha_id and charlie_id
    drag_panel_row(d, charlie_id, alpha_id, mode="into")
    assert wait_parent(d, charlie_id, alpha_id) == str(alpha_id), "Charlie did not become a child of Alpha"


def test_drag_to_edge_reorders_without_reparent(h):
    """FR-104: edge drop = before/after between siblings; the level is kept."""
    d = _panel_with_three(h)
    alpha_id, bravo_id, charlie_id = (row_of_label(d, k) for k in ("alpha", "bravo", "charlie"))
    alpha_parent = node_parent(d, alpha_id)
    drag_panel_row(d, charlie_id, alpha_id, mode="before")
    assert wait_parent(d, charlie_id, alpha_parent) == str(alpha_parent), "drop level must match the target's level"
    d.execute_script("window.__tt_order = () => [...document.querySelectorAll('#tree .row')]"
                     ".map(r => r.getAttribute('data-id'));")
    order = d.execute_script("return window.__tt_order();")
    assert order.index(str(charlie_id)) < order.index(str(alpha_id)), f"reorder failed: {order}"


def test_drag_child_onto_root_row_edge_liberates_it(h):
    """FR-104: dropping a child onto the edge of a row of ANOTHER level moves it
    out of its parent to that row's level (the move that was impossible before)."""
    d = _panel_with_three(h)
    alpha_id, bravo_id, charlie_id = (row_of_label(d, k) for k in ("alpha", "bravo", "charlie"))
    drag_panel_row(d, charlie_id, alpha_id, mode="into")
    assert wait_parent(d, charlie_id, alpha_id) == str(alpha_id)
    drag_panel_row(d, charlie_id, alpha_id, mode="after")  # alpha's level = one up
    assert wait_parent(d, charlie_id, node_parent(d, alpha_id)) is not None
    assert node_parent(d, charlie_id) == str(node_parent(d, alpha_id)), \
        "child was not liberated to the target row's level"


def _pin_state(d, tab_id):
    return d.execute_async_script(
        """const done = arguments[arguments.length - 1];
        chrome.tabs.query({}, ts => done(ts.filter(t => String(t.id) === arguments[0] && t.pinned).length > 0));""",
        str(tab_id))


def _pin_via_menu(d, tab_id):
    """Open the row's context menu and click Pin tab."""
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


def test_pin_moves_the_tab_to_the_strip_and_back(h):
    """FR-108 (FF model): Pin tab pins the tab NATIVELY — the row disappears and an
    icon shows in the pinned strip; Unpin from the strip's menu returns it.
    (The per-row pin button was removed wave 6: the menu/keyboard do it.)"""
    d = _panel_with_three(h)
    bravo_id = row_of_label(d, "bravo")
    _pin_via_menu(d, bravo_id)
    WebDriverWait(d, W).until(lambda _: _pin_state(d, bravo_id), "tab did not become pinned")
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');" % bravo_id),
        "no icon in the pinned strip")
    assert not d.execute_script(
        "return !!document.querySelector('#tree .row[data-id=\"%s\"]');" % bravo_id),         "a pinned tab must have no row in the tree (the icon is its row)"
    # unpin from the strip context menu
    d.execute_script(
        "const c = document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');"
        "c.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));" % bravo_id)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#ctxmenu .item')"), "strip menu did not open")
    d.execute_script(
        "[...document.querySelectorAll('#ctxmenu .item')].find(e => /Unpin tab/.test(e.textContent)).click();")
    WebDriverWait(d, W).until(lambda _: not _pin_state(d, bravo_id), "tab stayed pinned")
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#tree .row[data-id=\"%s\"]');" % bravo_id),
        "row did not come back after unpin")


def test_alt_p_pins_active_row_from_keyboard(h):
    """FR-108: Alt+Shift+P pins/unpins the active row (keyboard-first users)."""
    d = _panel_with_three(h)
    bravo_id = row_of_label(d, "bravo")
    d.execute_script(
        "document.querySelector('#tree .row[data-id=\"%s\"] .label').click();" % bravo_id)
    # the row click activates with a 180ms debounce — Alt+P works on the ACTIVE row
    WebDriverWait(d, W).until(
        lambda dd: dd.execute_script(
            "return document.querySelector('#tree .row.active')?.dataset.id") == str(bravo_id),
        "bravo row did not become active")
    d.execute_script("document.getElementById('tree').focus();")
    # CDP delivers the key EXACTLY as a real browser does (Shift → uppercase key),
    # without ActionChains' modifier quirks (modifiers: Alt=1|Shift=8 = 9)
    def press_p():
        for t in ("keyDown", "keyUp"):
            d.execute_cdp_cmd("Input.dispatchKeyEvent", {
                "type": t, "key": "P", "code": "KeyP", "windowsVirtualKeyCode": 80,
                "nativeKey": 2097744, "modifiers": 9})
    press_p()
    WebDriverWait(d, W).until(lambda _: _pin_state(d, bravo_id), "Alt+Shift+P did not pin the active tab")
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');" % bravo_id),
        "Alt+Shift+P did not move the tab into the strip")
    d.execute_script(
        "const c = document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');"
        "c.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));" % bravo_id)
    d.execute_script(
        "[...document.querySelectorAll('#ctxmenu .item')].find(e => /Unpin tab/.test(e.textContent)).click();")
    WebDriverWait(d, W).until(lambda _: not _pin_state(d, bravo_id), "Alt+Shift+P did not unpin again")


def test_pinned_parent_gets_a_synthetic_children_row(h):
    """FR-108 (FF model): a child opened from a pinned tab must not dangle — a
    synthetic 'Tabs from X' row heads the tree and the child hangs under it in the
    DOM, while the real store parent stays the pinned tab and the pinned tab itself
    lives only as a strip icon (no row)."""
    d = _panel_with_three(h)
    bravo_id = row_of_label(d, "bravo")
    charlie_ids = d.execute_script(
        "return [...document.querySelectorAll('#tree .row')]"
        ".filter(r => /charlie/i.test(r.querySelector('.label').textContent))"
        ".map(r => r.getAttribute('data-id'));")
    panel_handle = d.current_window_handle

    # pin bravo: its row disappears, an icon appears in the strip
    _pin_via_menu(d, bravo_id)
    WebDriverWait(d, W).until(lambda _: _pin_state(d, bravo_id), "bravo not pinned")
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#pinned-strip .pcell[data-id=\"%s\"]');" % bravo_id),
        "no strip icon for bravo")
    assert not d.execute_script(
        "return !!document.querySelector('#tree .row[data-id=\"%s\"]');" % bravo_id), \
        "pinned tab must have no row"

    # open a child FROM bravo's tab (window.open → openerTabId → tree child, FR-400)
    bravo_handle = next(wd for wd in d.window_handles if wd not in (panel_handle,) and
                        _title_is(d, wd, "Bravo"))
    before = set(d.window_handles)
    for _attempt in (1, 2):  # headless popup blocker sometimes eats the first open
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

    # the view regroups: synthetic 'Tabs from Bravo Page' row heads the tree, the
    # new tab renders under it; the real store still says: parent = bravo
    vid = -1000000 - int(bravo_id)
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const r = document.querySelector('#tree .row[data-id=\"%s\"]');"
        "return !!r && /Tabs from Bravo/i.test(r.textContent);" % vid),
        "no synthetic 'Tabs from' row after pinning the parent")
    WebDriverWait(d, W).until(lambda dd: dd.execute_script(
        "const v=document.querySelector('#tree .row[data-id=\"%s\"]');"
        "const kids=[...document.querySelectorAll('#tree .row')];"
        "const i=kids.indexOf(v);return i >= 0 && i + 1 < kids.length && "
        "/charlie/i.test(kids[i+1].querySelector('.label').textContent);" % vid),
        "new child does not render right under the synthetic row")
    all_charlies = d.execute_script(
        "return [...document.querySelectorAll('#tree .row')]"
        ".filter(r => /charlie/i.test(r.querySelector('.label').textContent))"
        ".map(r => r.getAttribute('data-id'));")
    new_charlie = [x for x in all_charlies if x not in charlie_ids]
    assert len(new_charlie) == 1, f"expected exactly one new charlie row, got {all_charlies}"
    assert node_parent(d, new_charlie[0]) == str(bravo_id), \
        "the real tree in the background must still parent the child to the pinned tab"


def _title_is(d, handle, part):
    cur = d.current_window_handle
    try:
        d.switch_to.window(handle)
        return part.lower() in (d.title or "").lower()
    finally:
        d.switch_to.window(cur)
