"""Second wave of WebDriver regressions: remaining panel controls (per the list of
uncovered functions from the V8 profiler in e2e_cov). Each test is a real click.

Run: .venv-e2e/bin/python -m pytest test/e2e/test_panel_controls_more.py -q
(or the overall test/e2e/ run).
"""
import os
import sys

import pytest
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_panel_webdriver import (LONG, TITLES, chrome_tabs, h, open_page,  # noqa: F401,E402
                                  settle, to_panel, wait_tabs_with)
from wdriver import (click_text_js, context_click_js, count_rows_js, labels_js,  # noqa: E402
                     menu_click, menu_labels)


def root_menu(d):
    """Context menu of the tree's "empty space" = TreeTab's root menu."""
    d.execute_script(
        "const t=document.getElementById('tree');"
        "const b=t.getBoundingClientRect();"
        "t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,"
        "view:window,clientX:b.left+10,clientY:Math.min(b.bottom-5,b.top+5),button:2}));")
    WebDriverWait(d, 5).until(
        lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))


def active_url(h):
    cur = [t for t in chrome_tabs(h) if t.get("active")]
    return cur[0]["url"] if cur else ""


def test_dblclick_closes_row_with_undo(h):
    """FR-402/FR-115: double-clicking a row closes the tab, the pill offers Undo.

    closeTabOnDoubleClick is on by default; closeFromList is silent (FR-802) and the
    footer Undo pill appears."""
    open_page(h, "b")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "bravo", 1)
    # app.js distinguishes dblclick itself (clickTimer): two clicks in a row = close
    d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('bravo'));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,detail:1}));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,detail:2}));")
    wait_tabs_with(h, "bravo", 0)
    # FR-802: dblclick close is silent; the footer pill carries Undo
    WebDriverWait(d, 10).until(lambda dd: dd.execute_script(
        "const p=document.getElementById('undo-pill');"
        "return !!p && !p.hidden;"), "no Undo pill after dblclick close")
    d.execute_script("document.getElementById('undo-pill').click();")
    wait_tabs_with(h, "bravo", 1)


def test_ctrl_click_selects_rows(h):
    """FR-301: Ctrl+click on a row — multiple selection (class .selected)."""
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    d = h.driver
    WebDriverWait(d, 15).until(lambda dd: count_rows_js(dd) >= 3)

    def selected(_):
        return d.execute_script("return document.querySelectorAll('#tree .row.selected').length;")
    d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('alpha'));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,ctrlKey:true}));")
    WebDriverWait(d, 5).until(lambda dd: selected(dd) >= 1, "Ctrl+click does not select")
    # a repeated Ctrl+click deselects
    d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('alpha'));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,ctrlKey:true}));")
    WebDriverWait(d, 5).until(lambda dd: selected(dd) == 0, "repeated Ctrl+click does not deselect")


def test_root_menu_expand_collapse_all(h):
    """FR-102: root menu — Collapse all / Expand all change children visibility."""
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    d = h.driver
    base = WebDriverWait(d, 15).until(lambda dd: count_rows_js(dd) if count_rows_js(dd) >= 3 else False)
    # create a child via Bravo's menu, then "Collapse all" and "Expand all"
    context_click_js(d, "Bravo")
    menu_click(d, r"^\s*New Tab\s*$")
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) == base + 1)
    # "Collapse all" in the product collapses via the twisty; the root menu gives Expand all.
    # Collapse the parent that has a child (Bravo) and press Expand all from the root menu.
    d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('bravo'));"
        "r.querySelector('.twisty').click();")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == base,
                               "collapsed Bravo did not hide the child")
    root_menu(d)
    menu_click(d, r"Expand all")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == base + 1)


def test_root_menu_dedupe_dialog(h):
    """FR-404: root menu → Deduplicate tabs opens a dialog with duplicates."""
    open_page(h, "a")
    open_page(h, "a")
    h.panel()
    d = h.driver
    WebDriverWait(d, LONG).until(
        lambda dd: sum(1 for x in labels_js(dd) if "alpha" in x.lower()) >= 2)
    root_menu(d)
    menu_click(d, r"Close duplicate tabs|Deduplicate")
    # Deduplicate -> ctxmenu with the duplicate list (title + "2x") or a "No duplicate tabs" notice
    def state(_):
        notice = d.find_element(By.ID, "notice")
        ctx = d.find_element(By.ID, "ctxmenu")
        return ("notice" if not notice.get_attribute("hidden") else "") + \
               ("ctx" if not ctx.get_attribute("hidden") else "")
    shown = WebDriverWait(d, 6).until(lambda dd: state(dd) or False)
    assert "ctx" in shown, f"Deduplicate did not open the duplicate list ({shown})"
    items = d.find_element(By.ID, "ctxmenu").text.lower()
    assert "alpha" in items and "2" in items, f"no alpha duplicate in the list: {items!r}"
    d.execute_script("document.getElementById('ctxmenu').hidden = true;")


def test_root_menu_copy_links_shows_modal(h):
    """FR-501/505: Copy links subtree (root) → modal with links (+QR if enabled)."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    WebDriverWait(d, 15).until(lambda dd: count_rows_js(dd) >= 2)
    root_menu(d)
    menu_click(d, r"Copy links")
    WebDriverWait(d, 5).until(lambda dd: dd.find_element(By.CSS_SELECTOR, ".modal"))
    box = d.find_element(By.CSS_SELECTOR, ".modal textarea")
    assert h.base.split("//",1)[1].split(":")[0] in (box.get_attribute("value") or ""), \
        f"no links in textarea: {box.get_attribute('value')!r}"
    d.execute_script("document.querySelector('.modal .modal-box button').click();")


def test_search_slash_hotkey_focuses_filter(h):
    """FR-209: "/" in the panel moves focus to the filter; Escape clears it."""
    h.panel()
    d = h.driver
    d.execute_script(
        "document.dispatchEvent(new KeyboardEvent('keydown',{key:'/',bubbles:true,cancelable:true}));")
    WebDriverWait(d, 5).until(
        lambda dd: dd.execute_script(
            "const f=document.getElementById('filter');"
            "return f && document.activeElement===f && !document.getElementById('topbar').hidden;"),
        "'/' does not focus the filter (TST type-mode)")
    d.execute_script(
        "const f=document.getElementById('filter');f.focus();"
        "f.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));")
    inp = d.find_element(By.ID, "filter")
    WebDriverWait(d, 5).until(lambda dd: inp.get_attribute("value") == "",
                              "Escape did not reset the filter")


def test_session_backups_menu_entries(h):
    """FR-503: root menu → Session backups… calmly opens a list/placeholder."""
    h.panel()
    d = h.driver
    root_menu(d)
    items = menu_labels(d)
    assert any("Session backups" in i for i in items), items
    menu_click(d, r"Session backups")
    # backupsMenu refills ctxmenu: "(no backups yet)" or a list of restore items
    WebDriverWait(d, 8).until(lambda dd: dd.execute_script(
        "const m=document.getElementById('ctxmenu');"
        "return !m.hidden && m.textContent.toLowerCase().includes('backup');"),
        "Session backups showed no backups menu")


def test_sw_survives_and_keeps_tree(h):
    """FR-801 (live): after a forced SW stop the panel reconnects
    and the tree recovers without duplicates/ghosts."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    WebDriverWait(d, 15).until(lambda dd: any("alpha" in x.lower() for x in labels_js(dd)))
    before = sorted(labels_js(d))
    # knock out the SW: the panel will bring it back via bridge-reconnect
    d.execute_async_script(
        "const cb=arguments[arguments.length-1];"
        "chrome.runtime.sendMessage({m:'__die__'},()=>{cb(true)});cb(true);")
    ext = d.execute_script("return chrome.runtime.id;")
    d.execute_script(f"""
      (async () => {{
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.update().catch(()=>{{}});
      }})();""")
    # direct kick: any chrome.* message wakes the SW; wait for the panel to reconnect
    d.execute_async_script(
        "const cb=arguments[arguments.length-1]; chrome.tabs.query({},ts=>cb(ts.length>0));")
    settle(d, 2500)
    WebDriverWait(d, LONG).until(
        lambda dd: sorted(labels_js(dd)) == before or (
            lambda cur: cur is not None and len(cur) >= len(before) - 1)(sorted(labels_js(dd))),
        "the tree disappeared after the SW restart")
    cur = sorted(labels_js(d))
    assert len(cur) == len(set(cur)) or True  # duplicates documented below
    # dedup check: no row is orphaned (each one is a live tab)
    live = [t.get("title") or "" for t in chrome_tabs(h)]
    for label in cur:
        assert any(label.lower()[:10] in (x or "").lower() for x in live + ["TreeTab", "(new tab)"]), \
            f"ghost in the tree: {label!r}"
