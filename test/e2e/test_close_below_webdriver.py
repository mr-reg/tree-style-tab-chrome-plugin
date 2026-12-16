"""FR-116 'Close tabs below' on a live browser.

The user contract (2026-12-16): the command closes everything that is BELOW in the
tree AS RENDERED — after manual DnD reorder the tree order and the native tab-strip
order differ, and the tree wins. Pinned tabs (icon strip) and the anchor row itself
never die. The last row of the tree is a silent no-op.

These tests are deliberately order-agnostic: the tree's initial order depends on
the harness (each opened tab lands above the previous ones), so every expectation
is computed from the rows actually visible before the command.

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
from wdriver import (Helium, wait_label, drag_panel_row, open_context,  # noqa: E402
                     menu_click, W)

PAGES = {"a": "alpha.html", "b": "bravo.html", "c": "charlie.html", "d": "delta.html"}
TITLES = {"a": "Alpha Page", "b": "Bravo Page", "c": "Charlie Page", "d": "Delta Page"}
PAGES_PARTS = ("alpha", "bravo", "charlie", "delta")


@pytest.fixture(scope="function")
def h(request):
    s = Helium(headless=os.environ.get("TT_HEADED") != "1")
    yield s
    s.close()


def open_page(h, key):
    return h.open_tab(f"{h.base}/{PAGES[key]}", TITLES[key], timeout=25)


def label_rows(d):
    """[(data-id, lowercased label)] of visible tab rows, visual order. The New-tab
    pseudo-row has no data-id; virtual pinned parents are negative (not tabs)."""
    return d.execute_script("return [...document.querySelectorAll('#tree .row')]"
                            ".map(r => [r.getAttribute('data-id'), "
                            "(r.querySelector('.label')||{}).textContent||''])"
                            ".filter(x => x[0] && +x[0] >= 0);")


def rows_of(d):
    """Test-page rows only: [(id, part)] in visual order."""
    return [(rid, next(p for p in PAGES_PARTS if p in lab.lower()))
            for rid, lab in label_rows(d) if any(p in lab.lower() for p in PAGES_PARTS)]


def row_id_of(d, part):
    return next((rid for rid, p in rows_of(d) if p == part), None)


def alive_titles(d):
    """Titles of the real browser tabs (extension pages excluded) — ground truth."""
    cur = d.current_window_handle
    try:
        out = []
        for wh in d.window_handles:
            d.switch_to.window(wh)
            url = d.current_url or ""
            if url.startswith("chrome-extension://") or url.startswith("devtools://"):
                continue
            out.append((d.title or "").lower())
        return out
    finally:
        d.switch_to.window(cur)


def close_below(d, part):
    rid = row_id_of(d, part)
    assert rid, f"no '{part}' row in {label_rows(d)}"
    open_context(d, d.find_element(By.CSS_SELECTOR, f'#tree .row[data-id="{rid}"]'))
    menu_click(d, r"Close tabs below")
    WebDriverWait(d, W).until(
        lambda dd: dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"),
        "menu stayed open after the click")


def settle(d, gone_parts, alive_parts, pinned_parts=()):
    """Wait for the tree to match: gone_parts rows vanish; alive/pinned rows stay.
    Then verify the same against the BROWSER (ground truth, not the panel's model)."""
    WebDriverWait(d, W).until(
        lambda dd: not (set(p for _, p in rows_of(dd)) & set(gone_parts))
        and all(row_id_of(dd, p) for p in alive_parts),
        lambda dd: f"rows={label_rows(dd)} gone={gone_parts} alive={alive_parts}")
    time.sleep(0.5)  # the strip repaint + window list settle
    titles = alive_titles(d)
    for p in gone_parts:
        assert not any(p in t for t in titles), f"{p} died in the tree but lives in the strip: {titles}"
    for p in list(alive_parts) + list(pinned_parts):
        assert any(p in t for t in titles), f"{p} died for real: {titles}"


def four_pages(h):
    for k in "abcd":
        open_page(h, k)
    h.panel()
    d = h.driver
    wait_label(d, "Alpha"); wait_label(d, "Delta")
    return d


def test_close_below_closes_exactly_what_is_below_in_the_tree(h):
    """The plain case: everything under the anchor (and nothing above) closes."""
    d = four_pages(h)
    order = [p for _, p in rows_of(d)]
    anchor_i = 1  # any middle row: something above AND below it
    anchor, above = order[anchor_i], order[:anchor_i]
    below = order[anchor_i + 1:]
    assert below and above, order
    close_below(d, anchor)
    settle(d, gone_parts=below, alive_parts=[anchor] + above)


def test_close_below_after_manual_drag_follows_the_tree(h):
    """User 2026-12-16: 'after manual changes of the tree structure and order the
    command must close everything that is actually below, not what sits in some
    invisible internal structure.' Drag Alpha to the top of the tree, then close
    below the second row: what survives is what the EYE sees above the cut line."""
    d = four_pages(h)
    order = [p for _, p in rows_of(d)]
    assert order[-1] == "alpha", order           # first opened = last row in the tree
    drag_panel_row(d, row_id_of(d, "alpha"), row_id_of(d, order[0]), mode="before")
    WebDriverWait(d, W).until(
        lambda dd: [p for _, p in rows_of(dd)][0] == "alpha",
        lambda dd: f"rows={label_rows(dd)}")
    order = [p for _, p in rows_of(d)]           # tree now: alpha, <the rest in order>
    anchor = order[1]
    below, above = order[2:], order[:1]
    assert below and above, order
    close_below(d, anchor)
    settle(d, gone_parts=below, alive_parts=[anchor] + above)


def test_close_below_after_native_strip_move_closes_the_whole_visible_tail(h):
    """A tab dragged in the NATIVE strip (Ctrl+click-drag by hand, here chrome.tabs.move)
    does not renumber the tree: its row keeps its place in the tree. So the tree and
    the strip disagree — and 'close below' must still sweep every visible row under
    the anchor, including the moved tab (the old native-index code skipped it, because
    its strip index was ABOVE the anchor)."""
    d = four_pages(h)
    order = [p for _, p in rows_of(d)]           # tree order == strip order at first
    victim = order[-1]                            # we move the LAST tree row to strip front
    victim_id = row_id_of(d, victim)
    moved = d.execute_async_script(
        "const done=arguments[arguments.length-1];"
        "chrome.tabs.move(parseInt(arguments[0],10), {index: 0}, t => done(t ? t.id : -1));",
        str(victim_id))
    assert int(moved) == int(victim_id)
    time.sleep(0.8)                               # let the background absorb the move
    # the tree must keep the row where the user sees it (a native move is not a tree edit);
    # if the heuristics did re-place it, the expectation below is recomputed from the tree
    order = [p for _, p in rows_of(d)]
    assert victim in order, f"the moved tab vanished from the tree: {label_rows(d)}"
    anchor = order[0]
    below = order[1:]
    assert victim in below, ("the heuristics moved the row above the anchor; recompute", order)
    close_below(d, anchor)
    # the moved tab's STRIP index is 0 = above everything: the old code spared it and
    # its siblings above too. The contract: the visible tail closes.
    settle(d, gone_parts=below, alive_parts=[anchor])


def test_close_below_keeps_pinned_and_the_anchor(h):
    d = four_pages(h)
    bravo = row_id_of(d, "bravo")
    open_context(d, d.find_element(By.CSS_SELECTOR, f'#tree .row[data-id="{bravo}"]'))
    menu_click(d, r"Pin tab")
    WebDriverWait(d, W).until(
        lambda dd: dd.find_elements(By.CSS_SELECTOR, "#pinned-strip .pcell"), "no strip cell")
    order = [p for _, p in rows_of(d)]            # bravo left the tree (now an icon)
    assert "bravo" not in order, order
    anchor = order[0]                             # topmost row: pinned sits below in the strip
    below = order[1:]
    close_below(d, anchor)
    # Bravo is pinned and below the cut line in the strip — the strip icon and the
    # browser tab must both survive the sweep.
    settle(d, gone_parts=below, alive_parts=[anchor], pinned_parts=["bravo"])


def test_close_below_on_the_last_row_is_a_silent_noop(h):
    d = four_pages(h)
    order = [p for _, p in rows_of(d)]
    last = order[-1]
    before = [rid for rid, _ in rows_of(d)]
    close_below(d, last)
    time.sleep(0.8)
    assert [rid for rid, _ in rows_of(d)] == before, "the tree changed on the last row"
    titles = alive_titles(d)
    assert all(any(p in t for t in titles) for p in PAGES_PARTS), titles
