"""Third wave of WebDriver regressions: controls not yet covered by live
clicks (the list comes from the V8 profiler, scripts/v8_cov.py).

Run: .venv-e2e/bin/python -m pytest test/e2e/test_panel_controls_third.py -q
"""
import os
import sys

import pytest
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_panel_webdriver import (LONG, TITLES, chrome_tabs, h, open_child,  # noqa: F401,E402
                                  open_page, settle, stored_settings, to_panel,
                                  wait_options_ready, wait_tabs_with)
from wdriver import (click_text_js, context_click_js, count_rows_js, labels_js,  # noqa: E402
                     menu_click, menu_labels)
from test_panel_controls_more import root_menu  # noqa: E402


def selected_count(d):
    return d.execute_script("return document.querySelectorAll('#tree .row.selected').length;")


def row_id_of(d, part):
    return d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>(r.querySelector('.label').textContent||'').toLowerCase()"
        f".includes({part.lower()!r}));"
        "return r ? Number(r.dataset.id) : null;")


def key(d, k, ctrl=False, shift=False):
    """Synthetic keydown. IMPORTANT: chromedriver 152 on this host breaks the
    modifier layout in send_keys (Ctrl+'=' arrives as Ctrl+']'), so hotkeys are
    checked with exactly the event a keyboard would deliver."""
    d.execute_script(
        "document.dispatchEvent(new KeyboardEvent('keydown',{key:arguments[0],"
        "ctrlKey:arguments[1],shiftKey:arguments[2],bubbles:true,cancelable:true}));",
        k, ctrl, shift)


def zoom_css(d):
    return d.execute_script(
        "return parseFloat(getComputedStyle(document.getElementById('tree'))"
        ".getPropertyValue('--row-zoom'));")


# ---------------------------------------------------------------- selection

def test_ctrl_click_selects_row(h):
    """FR-116: Ctrl+Click on a row adds it to the selection (class .selected)."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "alpha", 1)
    rid = row_id_of(d, "alpha")
    assert rid
    d.execute_script(
        "const r=document.querySelector(`#tree .row[data-id='${arguments[0]}']`);"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,ctrlKey:true}));", rid)
    WebDriverWait(d, 10).until(lambda dd: selected_count(dd) >= 1,
                               "Ctrl+Click did not select the row")
    assert "selected" in d.execute_script(
        "return document.querySelector(`#tree .row[data-id='${arguments[0]}']`).className;", rid)
    # repeated Ctrl+Click — deselects
    d.execute_script(
        "const r=document.querySelector(`#tree .row[data-id='${arguments[0]}']`);"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,ctrlKey:true}));", rid)
    WebDriverWait(d, 10).until(lambda dd: selected_count(dd) == 0,
                               "repeated Ctrl+Click did not clear the selection")


def test_shift_click_range_select(h):
    """FR-116: Shift+Click selects a range of rows (at least 2 out of 3 tabs)."""
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    d = h.driver
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) >= 3)
    assert "Alpha" in " ".join(labels_js(d)) and "Bravo" in " ".join(labels_js(d))
    rows_js = d.execute_script(
        "return [...document.querySelectorAll('#tree .row')].map(r=>Number(r.dataset.id));")
    first, last = rows_js[0], rows_js[-1]
    d.execute_script(
        "const r=document.querySelector(`#tree .row[data-id='${arguments[0]}']`);"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,ctrlKey:true}));", first)
    WebDriverWait(d, 10).until(lambda dd: selected_count(dd) >= 1)
    d.execute_script(
        "const r=document.querySelector(`#tree .row[data-id='${arguments[0]}']`);"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,shiftKey:true}));", last)
    WebDriverWait(d, 10).until(lambda dd: selected_count(dd) >= 3,
                               lambda dd: f"Shift+range: selected {selected_count(dd)} "
                                          f"of {count_rows_js(dd)}")


def test_ctrl_a_selects_all(h):
    """FR-303: Ctrl+A on the tree selects all visible rows."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) >= 2)
    total = count_rows_js(d)
    key(d, "a", ctrl=True)
    WebDriverWait(d, 10).until(lambda dd: selected_count(dd) >= total,
                               lambda dd: f"Ctrl+A: selected {selected_count(dd)} of {total}")


# ---------------------------------------------------------------- zoom

def test_ctrl_zoom_hotkeys(h):
    """FR-303: Ctrl+=/Ctrl+-/Ctrl+0 change and reset the panel row zoom."""
    h.panel()
    d = h.driver
    base = zoom_css(d)
    key(d, "=", ctrl=True)
    WebDriverWait(d, 10).until(lambda dd: zoom_css(dd) > base,
                               "Ctrl+= did not increase zoom")
    up = zoom_css(d)
    key(d, "-", ctrl=True)
    WebDriverWait(d, 10).until(lambda dd: zoom_css(dd) < up, "Ctrl+- did not decrease zoom")
    key(d, "0", ctrl=True)
    WebDriverWait(d, 10).until(lambda dd: abs(zoom_css(dd) - 1) < 0.001,
                               "Ctrl+0 did not reset zoom")


# ---------------------------------------------------------------- tree menu

def test_root_menu_reopen_closed_entry(h):
    """FR-405: the root menu has Undo/Reopen — clicking runs without a crash and
    responds (a notice or quieter, but not an error)."""
    open_page(h, "b")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "bravo", 1)
    # close bravo from the panel (dblclick) — undo history appears
    d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('bravo'));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,detail:1}));"
        "r.dispatchEvent(new MouseEvent('click',{bubbles:true,view:window,detail:2}));")
    wait_tabs_with(h, "bravo", 0)
    root_menu(d)
    items = menu_labels(d)
    assert any("Undo" in i or "Reopen" in i for i in items), \
        f"no undo/reopen in the root menu: {items}"
    menu_click(d, r"Undo recently closed|Reopen closed")
    # after undo the tab returns (or a notice reports) — the tree is alive
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) >= 1)
    settle(d, 600)
    assert any("bravo" in x.lower() for x in labels_js(d)), \
        f"undo did not return the tab: {labels_js(d)}"


def test_row_menu_copy_links_notice_when_empty(h):
    """FR-501: Copy links on an empty subtree gives a clear notice, not silence."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "alpha", 1)
    # TreeTab panel: it has no http links in its subtree -> "No http(s) links" notice
    context_click_js(d, "TreeTab")
    WebDriverWait(d, 5).until(lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))
    if not any("Copy links" in i for i in menu_labels(d)):
        pytest.skip("this row has no Copy links")
    menu_click(d, r"Copy links")

    def replied(dd):
        n = dd.find_element(By.ID, "notice")
        if not n.get_attribute("hidden") and "copied" in n.text.lower():
            return True
        if dd.find_elements(By.CSS_SELECTOR, ".modal"):
            return True
        if not n.get_attribute("hidden") and "no http" in n.text.lower():
            return True
        return False
    WebDriverWait(d, 8).until(replied, "Copy links did not react (neither copying nor a notice)")


def test_ctrl_f_opens_filter_and_enter_focuses_back(h):
    """FR-203: Ctrl+F opens the filter; Enter activates the match and returns focus to the tree."""
    open_page(h, "c")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "charlie", 1)
    key(d, "f", ctrl=True)
    WebDriverWait(d, 5).until(lambda dd: dd.execute_script(
        "return document.activeElement===document.getElementById('filter')"
        "&& !document.getElementById('topbar').hidden;"), "Ctrl+F did not open the filter")
    inp = d.find_element(By.ID, "filter")
    inp.send_keys("Charlie")
    settle(d, 400)
    inp.send_keys(Keys.ENTER)
    WebDriverWait(d, 10).until(lambda dd: dd.execute_script(
        "return document.getElementById('topbar').hidden"
        " && document.activeElement !== document.getElementById('filter');"),
        "Enter did not close the filter")
    WebDriverWait(d, LONG).until(lambda dd: any(
        t.get("active") and "charlie" in t["url"] for t in chrome_tabs(h)),
        "Enter did not activate the match")


def test_arrow_keys_move_active_tab(h):
    """FR-301: arrows on the tree activate the neighbouring Chrome tab."""
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    d = h.driver
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) >= 3)
    key(d, "ArrowDown")
    first_active = None

    def active_changed(_):
        nonlocal first_active
        act = [t for t in chrome_tabs(h) if t.get("active")]
        first_active = act[0]["url"] if act else ""
        return "alpha" in first_active or "bravo" in first_active
    WebDriverWait(d, LONG).until(active_changed, f"ArrowDown did not activate a row: {first_active}")


def test_footer_button_captions_visible(h):
    """UX-rev 2026-12: the glyph buttons in the bottom panel have visible captions."""
    h.panel()
    d = h.driver
    for bid, cap in (("#filter-toggle", "Filter"), ("#settings", "Settings")):
        el = d.find_element(By.CSS_SELECTOR, f"#bottombar {bid} .btn-cap")
        assert el.is_displayed() and el.text.strip() == cap, f"{bid}: caption not visible"
    # FR-202 (FF model): New tab is the last tree row with its own caption+title
    nt = d.find_element(By.CSS_SELECTOR, "#tree #newtab")
    assert "New tab" in nt.text, nt.text
    title = nt.get_attribute("title")
    assert "Alt+T" in title, title


def test_close_tabs_opened_from_this_one_keeps_children(h):
    """UX-rev: "Close tabs opened from this one" — the parent dies, the child lives."""
    open_child(h, "a")   # alpha is a child of the main tab
    # charlie is a child of alpha: open_child opens FROM THE CURRENT tab (real opener)
    open_child(h, "c")
    settle(h.driver, 800)
    h.driver.switch_to.window(h.driver.window_handles[0])
    h.panel()
    d = h.driver
    wait_tabs_with(h, "alpha", 1)
    wait_tabs_with(h, "charlie", 1)
    context_click_js(d, "Alpha")
    menu_click(d, r"Close tabs opened from this one")
    wait_tabs_with(h, "alpha", 0)
    to_panel(h)
    wait_tabs_with(h, "charlie", 1)
    WebDriverWait(d, LONG).until(lambda dd: any(
        "charlie" in x.lower() for x in labels_js(dd)), "child disappeared from the tree")
    assert not any("alpha" in x.lower() for x in labels_js(d)), "parent remained in the tree"


def test_root_menu_close_duplicate_tabs(h):
    """UX-rev: the renamed "Close duplicate tabs…" item is alive and leads to duplicates."""
    open_page(h, "b")
    open_page(h, "b")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "bravo", 2)
    root_menu(d)
    items = menu_labels(d)
    assert any("Close duplicate tabs" in i for i in items), items
    menu_click(d, r"Close duplicate tabs")

    def dialog_or_deduped(_):
        ctx = d.find_element(By.ID, "ctxmenu")
        if not ctx.get_attribute("hidden"):
            txt = " ".join(menu_labels(d))
            if "2×" in txt or "2x" in txt:
                return True
        return len([t for t in chrome_tabs(h) if "bravo" in t["url"]]) == 1
    WebDriverWait(d, LONG).until(dialog_or_deduped, "the duplicates dialog did not open")


def test_options_new_controls_persist_and_reset(h):
    """UX-rev: three new checkboxes, csv autoPin.exclude, number clamp, Restore defaults."""
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    # FR-108 (FF model): dropToPin is gone — pin lives on the row/strip, not in settings
    for key in ("autoScrollToActive", "shiftDeleteClosesTree"):
        cb = d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']")
        assert cb.is_selected() is True, f"{key}: default should be on"
        cb.click()
        WebDriverWait(d, 10).until(
            lambda dd: stored_settings(dd).get(key) is False, f"{key}: not written")
        d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']").click()
        WebDriverWait(d, 10).until(
            lambda dd: stored_settings(dd).get(key) is True, f"{key}: write-back")
    # csv field exclude: with the section master off, the fields are deliberately
    # pointer-events:none (UX-rev trap) — WebDriver wins: enable the master, then write
    d.find_element(By.CSS_SELECTOR, "[data-key='autoPin.enabled']").click()
    WebDriverWait(d, 5).until(lambda dd: dd.find_element(By.ID, "auto-pin-exclude")
                              .value_of_css_property("pointer-events") != "none",
                              "the master did not clear disabled-sec")
    ex = d.find_element(By.ID, "auto-pin-exclude")
    ex.clear()
    ex.send_keys("news.example, forum")
    d.find_element(By.TAG_NAME, "h1").click()
    WebDriverWait(d, 10).until(
        lambda dd: stored_settings(dd).get("autoPin", {}).get("exclude")
        == ["news.example", "forum"], "exclude: not written/not trimmed")
    # empty number => clamp to the control's min (1), not 0/NaN
    # (change on blur is dropped in headless — value='' + dispatch, like in the jsdom harness)
    d.execute_script(
        "const el=document.querySelector('[data-key=\\'autoCollapse.timeoutMin\\']');"
        "el.value='';el.dispatchEvent(new Event('change',{bubbles:true}));")
    WebDriverWait(d, 10).until(
        lambda dd: stored_settings(dd).get("autoCollapse", {}).get("timeoutMin") == 1,
        "the clamp of an empty number was not applied")
    # Restore defaults (the confirm is native — we mock it). First set theme=dark
    # via dispatch (a click-select away from the master section won't be cleared),
    # so there is something to verify the reset against.
    d.execute_script(
        "const el=document.querySelector('[data-key=theme]');"
        "el.value='dark';el.dispatchEvent(new Event('change',{bubbles:true}));")
    WebDriverWait(d, 10).until(lambda dd: stored_settings(dd).get("theme") == "dark")
    d.execute_script("window.confirm = () => true")
    d.find_element(By.ID, "restore-defaults").click()
    def reset(_):
        s = stored_settings(d)
        return (s.get("theme") == "auto" and s.get("autoScrollToActive") is True
                and s.get("autoPin", {}).get("enabled") is False)
    WebDriverWait(d, 10).until(reset, "defaults were not reset")


def test_tab_close_key_deletes_row(h):
    """FR-301/Delete: Delete on the active row closes its tab (no confirmation).

    User path: click the row (Activate), then Delete. A programmatic
    tabs.update(active) with a callback hits the headless background-throttle."""
    open_page(h, "b")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "bravo", 1)
    click_text_js(d, "Bravo")  # it already verifies the click internally
    WebDriverWait(d, LONG).until(
        lambda dd: dd.execute_script(
            "const r=[...document.querySelectorAll('#tree .row.active')][0];"
            "return !!r && r.querySelector('.label').textContent.toLowerCase().includes('bravo');"),
        "clicking bravo did not make it active in the panel")
    settle(d, 400)
    key(d, "Delete")
    wait_tabs_with(h, "bravo", 0)
    to_panel(h)
    WebDriverWait(d, LONG).until(lambda dd: not any(
        "bravo" in x.lower() for x in labels_js(dd)), "row bravo remained after Delete")


def test_options_about_version_and_changelog(h):
    """FR-705: About shows the manifest version; the changelog loads from the package."""
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    ver = d.find_element(By.ID, "version")
    WebDriverWait(d, 10).until(lambda dd: dd.find_element(By.ID, "version").text.startswith("v"),
                               "version still placeholder")
    assert ver.text[1:].count(".") == 2, "version should be vX.Y.Z, got " + ver.text
    box = d.find_element(By.ID, "changelog-box")
    assert box.get_attribute("hidden") is not None or not box.is_displayed(), "changelog should start hidden"
    d.find_element(By.ID, "changelog-link").click()
    WebDriverWait(d, 10).until(lambda dd: "Changelog" in dd.find_element(By.ID, "changelog-box").text,
                               "the changelog text did not load")
    assert ("[" + ver.text[1:] + "]") in d.find_element(By.ID, "changelog-box").text, \
        "the shipped changelog must document the shipped version"
    d.find_element(By.ID, "changelog-link").click()  # toggle back
    assert not d.find_element(By.ID, "changelog-box").is_displayed(), "toggle-close failed"
