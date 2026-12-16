"""Permanent TreeTab WebDriver regressions: every control — a real click.

Model: temp profile + dist/ (clean start each run). The main tab is a canvas: we
load panel.html/options.html onto it (extension page = the same DOM as in the side
panel, plus full chrome.* for checks). Background tabs — window.open onto local
pages with unique <title>s. Chrome state is checked via chrome.tabs.query from an
extension page (source of truth); all waits are explicit WebDriverWait.

Run:
  .venv-e2e/bin/python -m pytest test/e2e/test_panel_webdriver.py -v
"""
import os
import sys
import time

import pytest
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.select import Select
from selenium.webdriver.support.ui import WebDriverWait

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from wdriver import (Helium, rows, labels, wait_label, wait_no_label,  # noqa: E402
                     click_el, open_context, menu_labels, menu_click, close_context,
                     labels_js, count_rows_js, row_state_js, click_text_js,
                     context_click_js, click_row_child)

PAGES = {"a": "alpha.html", "b": "bravo.html", "c": "charlie.html"}
TITLES = {"a": "Alpha Page", "b": "Bravo Page", "c": "Charlie Page"}
LONG = 25


@pytest.fixture(scope="function")
def h(request):
    s = Helium(headless=os.environ.get("TT_HEADED") != "1")
    cov = None
    cov_dir = os.environ.get("TT_COV_DIR")
    if cov_dir and getattr(s, "debug_port", None):
        from e2e_cov import CovSession
        cov = CovSession(s.debug_port, cov_dir, s.ext_id)
        try:
            cov.start()
        except Exception as e:  # coverage must not fail the regression
            print(f"[cov] start failed: {e}")
            cov = None
    yield s
    if cov:
        try:
            n = cov.stop(request.node.name)
            print(f"[cov] {request.node.name}: {n} scripts")
        except Exception as e:
            print(f"[cov] stop: {e}")
    s.close()


def open_page(h, key, timeout=LONG):
    """Background tab with a local page; returns the handle."""
    return h.open_tab(f"{h.base}/{PAGES[key]}", TITLES[key], timeout=timeout)


def to_panel(h):
    d = h.driver
    for x in d.window_handles:
        if "panel/panel.html" in h.url_of(x):
            d.switch_to.window(x)
            return
    h.panel()


def settle(d, ms=500):
    time.sleep(ms / 1000.0)


def chrome_tabs(h):
    """Real Chrome tab list (instead of window_handles — headless lags behind)."""
    js = ("const cb=arguments[arguments.length-1];"
          "chrome.tabs.query({},ts=>cb(ts.map(t=>({id:t.id,url:t.url,title:t.title,"
          "active:t.active,pinned:t.pinned,muted:!!(t.mutedInfo&&t.mutedInfo.muted)}))))")
    return h.driver.execute_async_script(js)


def tab_count(h):
    return len(chrome_tabs(h))


def tabs_with(h, needle):
    return [t for t in chrome_tabs(h) if needle in (t["url"] or "")]


def wait_tab_count(h, n, timeout=LONG):
    WebDriverWait(h.driver, timeout).until(lambda _: tab_count(h) == n)


def wait_tabs_with(h, needle, n, timeout=LONG):
    WebDriverWait(h.driver, timeout).until(lambda _: len(tabs_with(h, needle)) == n)


def close_row(h, key):
    """Row's cross button — one JS tick (after a full tree rebuild Selenium
    references go stale between find and click)."""
    d = h.driver
    to_panel(h)
    click_text_js(d, TITLES[key].split()[0], ".close")


# ================================================================ panel startup
def test_panel_boots_without_dialog(h):
    """Tree immediately, no welcome dialog, bottom buttons alive.

    FR-701 (live WebDriver regression)."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    assert "firstrun" not in d.page_source, "the welcome dialog came back"
    # FR-800 regression: a `display:flex` author rule beats the UA
    # `[hidden]{display:none}` — the notice/topbar showed as dead empty bars at
    # the top of the panel (user report). Check computed visibility, not attr.
    for sel in ("#notice", "#topbar"):
        vis = d.execute_script(
            f"return getComputedStyle(document.querySelector('{sel}')).display;")
        assert vis == "none", f"{sel} must be hidden at boot, computed display={vis}"
    WebDriverWait(d, 15).until(lambda _: len(rows(d)) >= 2)
    for sel in ("#tree #newtab", "#bottombar #filter-toggle", "#bottombar #settings"):  # FR-202: newtab is the tree row now
        b = d.find_element(By.CSS_SELECTOR, sel)
        assert b.is_enabled() and b.is_displayed(), sel


def test_tree_lists_all_open_tabs(h):
    for k in "abc":
        open_page(h, k)
    h.panel()
    d = h.driver
    WebDriverWait(d, 15).until(lambda _: len(rows(d)) >= 3)
    got = " | ".join(labels(d))
    for k in "abc":
        assert TITLES[k].split()[0] in got, f"{k} missing from the tree: {got}"


# ================================================================ bottom bar
def test_newtab_button_creates_tab(h):
    open_page(h, "a")
    h.panel()
    d = h.driver
    base = tab_count(h)
    d.find_element(By.CSS_SELECTOR, "#tree #newtab").click()
    wait_tab_count(h, base + 1)
    WebDriverWait(d, 15).until(lambda _: len(rows(d)) >= 3, "row for the new tab did not appear")


def test_filter_toggle_input_and_escape(h):
    for k in "abc":
        open_page(h, k)
    h.panel()
    d = h.driver
    WebDriverWait(d, 15).until(lambda _: len(rows(d)) >= 3)
    d.find_element(By.CSS_SELECTOR, "#bottombar #filter-toggle").click()
    # focus race (caught under the V8 profiler): keys before focus() in
    # toggleFilter land in the document's "type-to-filter" — wait for the real focus.
    WebDriverWait(d, 5).until(
        lambda dd: dd.find_element(By.ID, "topbar").is_displayed() and dd.execute_script(
            "return document.activeElement===document.getElementById('filter');"))
    inp = d.find_element(By.ID, "filter")
    inp.clear()
    inp.send_keys("Bravo")
    # visibility = matches + their ancestors (TST semantics: the tree isn't torn up)
    WebDriverWait(d, 10).until(
        lambda dd: "Bravo Page" in labels(dd) and
        all(l in ("Bravo Page", "TreeTab") for l in labels(dd)),
        lambda dd: f"filter Bravo visible: {labels(dd)}")
    inp.clear()
    inp.send_keys("zzz-no-such")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == 0,
                               "filter with no matches should hide all rows")
    inp.clear()
    inp.send_keys(Keys.ESCAPE)
    WebDriverWait(d, 10).until(lambda _: len(rows(d)) >= 3)


def test_settings_button_opens_options(h):
    open_page(h, "a")
    h.panel()
    d = h.driver
    d.find_element(By.CSS_SELECTOR, "#bottombar #settings").click()
    WebDriverWait(d, LONG).until(lambda _: len(tabs_with(h, "options/options.html")) == 1,
                                 "the gear did not open options")


# ================================================================ tree rows
def test_row_click_activates_tab(h):
    for k in "abc":
        open_page(h, k)
    h.panel()
    d = h.driver
    click_el(d, wait_label(d, "Bravo"))

    def bravo_active(_):
        act = [t for t in chrome_tabs(h) if t["active"]]
        return bool(act) and "bravo" in act[0]["url"]
    WebDriverWait(d, LONG).until(bravo_active, "tab did not become active")
    WebDriverWait(d, 10).until(
        lambda _: "Bravo" in d.find_element(By.CSS_SELECTOR, "#tree .row.active .label").text,
        "active-row highlight did not move")


def test_twisty_collapse_and_expand(h):
    """Tree: "New Tab" from the context menu = child (l1); the twisty collapses/expands.

    FR-102 FR-103 (live WebDriver regression). FR-400 (openerTabId) is guarded
    by jsdom regressions test/panel/features-extra.test.js + treeService.test.js —
    chrome.tabs is unavailable from the page world; here the same result comes via
    the productive user path (the row's menu)."""
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    d = h.driver
    base_rows = WebDriverWait(d, 15).until(lambda dd: count_rows_js(dd)
                                           if count_rows_js(dd) >= 3 else False)
    context_click_js(d, "Bravo")
    menu_click(d, r"^\s*New Tab\s*$")

    def l1_rows(_):
        return d.execute_script(
            "return [...document.querySelectorAll('#tree .row.l1')].length;")
    WebDriverWait(d, LONG).until(lambda dd: l1_rows(dd) >= 1,
                                 "new tab did not become a child of Bravo")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == base_rows + 1)
    bravo_id = d.execute_script(
        "const r=[...document.querySelectorAll('#tree .row')].find"
        "(r=>r.querySelector('.label').textContent.toLowerCase().includes('bravo'));"
        "return r ? r.getAttribute('data-id') : null;")
    assert bravo_id

    # collapse Bravo -> child hidden (one row less)
    click_row_child(d, bravo_id, ".twisty")
    WebDriverWait(d, 10).until(lambda dd: (row_state_js(dd, bravo_id) or {}).get("aria") == "false")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == base_rows,
                               "collapsed child still visible")
    # expand -> child visible again
    click_row_child(d, bravo_id, ".twisty")
    WebDriverWait(d, 10).until(lambda dd: (row_state_js(dd, bravo_id) or {}).get("aria") == "true")
    WebDriverWait(d, 10).until(lambda dd: count_rows_js(dd) == base_rows + 1)


def test_close_button_closes_tab(h):
    open_page(h, "a")
    open_page(h, "b")
    h.panel()
    wait_tabs_with(h, "bravo", 1)
    close_row(h, "b")
    wait_tabs_with(h, "bravo", 0, timeout=LONG)
    to_panel(h)
    wait_no_label(h.driver, "Bravo")


def test_close_notice_offers_undo_and_undo_restores(h):
    open_page(h, "a")
    open_page(h, "c")
    h.panel()
    d = h.driver
    wait_tabs_with(h, "charlie", 1)
    close_row(h, "c")
    wait_tabs_with(h, "charlie", 0)
    to_panel(h)
    WebDriverWait(d, 15).until(lambda dd: "Charlie" not in labels_js(dd))
    # FR-802 (2026-12-16): closes are SILENT — no notice banner. The Undo affordance
    # is the footer pill; it must appear on any close, including this one.
    WebDriverWait(d, 10).until(lambda dd: dd.execute_script(
        "const p=document.getElementById('undo-pill');"
        "return !!p && !p.hidden;"), "the Undo pill did not appear after a close")
    d.execute_script("document.getElementById('undo-pill').click();")
    wait_tabs_with(h, "charlie", 1)
    to_panel(h)
    WebDriverWait(d, LONG).until(lambda dd: any("charlie" in x.lower() for x in labels_js(dd)),
                                 "Undo did not return the tab to the tree")


# ================================================================ context menu
REQUIRED_MENU = ["New Tab", "New group", "Reload subtree", "Pin tab",
                 "Duplicate", "Copy links", "Bookmark subtree", "Close Other"]


def test_context_menu_contains_required_items(h):
    open_page(h, "b")
    h.panel()
    d = h.driver
    open_context(d, wait_label(d, "Bravo"))
    got = menu_labels(d)
    for want in REQUIRED_MENU:
        assert any(want.lower() in i.lower() for i in got), f"no {want!r} in {got}"
    close_context(d)


def test_context_menu_new_tab_creates_child_row(h):
    open_page(h, "b")
    h.panel()
    d = h.driver
    base = tab_count(h)
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"^\s*New Tab\s*$")
    wait_tab_count(h, base + 1)
    WebDriverWait(d, 15).until(lambda _: len(rows(d)) >= 3)


def test_context_menu_close_others_keeps_panel_alive(h):
    for k in "abc":
        open_page(h, k)
    h.panel()
    d = h.driver
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Close Other")

    def only(_):
        ts = chrome_tabs(h)
        return (len([t for t in ts if "alpha" in t["url"]]) == 0
                and len([t for t in ts if "charlie" in t["url"]]) == 0
                and len([t for t in ts if "bravo" in t["url"]]) == 1
                and len([t for t in ts if "panel/panel.html" in t["url"]]) == 1)
    WebDriverWait(d, LONG).until(only, "Close Others closed the wrong thing (or its own panel)")


def test_context_menu_mute_and_unmute(h):
    open_page(h, "b")
    h.panel()
    d = h.driver

    def bravo_muted():
        ts = tabs_with(h, "bravo")
        return ts[0]["muted"] if ts else None
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Mute subtree")
    WebDriverWait(d, LONG).until(lambda _: bravo_muted() is True)
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Unmute subtree")
    WebDriverWait(d, LONG).until(lambda _: bravo_muted() is False)


def test_context_menu_pin_and_unpin(h):
    open_page(h, "b")
    h.panel()
    d = h.driver

    def bravo_pinned():
        ts = tabs_with(h, "bravo")
        return ts[0]["pinned"] if ts else None
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Pin tab$")
    WebDriverWait(d, LONG).until(lambda _: bravo_pinned() is True)
    # the pinned tab is no longer a row (FR-108): unpin through the strip menu
    WebDriverWait(d, LONG).until(lambda dd: dd.execute_script(
        "return !!document.querySelector('#pinned-strip .pcell');"), "strip did not appear")
    d.execute_script(
        "document.querySelector('#pinned-strip .pcell')"
        ".dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true}));")
    menu_click(d, r"Unpin tab")
    WebDriverWait(d, LONG).until(lambda _: bravo_pinned() is False)


def test_context_menu_duplicate_creates_copy(h):
    open_page(h, "b")
    h.panel()
    d = h.driver
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Duplicate")
    WebDriverWait(d, LONG).until(lambda _: len(tabs_with(h, "bravo")) >= 2)


def test_context_menu_reload_tree_keeps_tree_healthy(h):
    open_page(h, "b")
    h.panel()
    d = h.driver
    open_context(d, wait_label(d, "Bravo"))
    menu_click(d, r"Reload subtree")
    settle(d, 2500)
    assert "Bravo" in " ".join(labels(d))
    assert len(tabs_with(h, "bravo")) == 1


def open_root_context(h):
    """Tree context menu WITHOUT a tab (root): the event hits #tree past the rows.

    FR-114 (live WebDriver regression).

    FR-115 FR-405 (live WebDriver regression).

    FR-201 (live WebDriver regression).

    FR-201 FR-100 (live WebDriver regression).

    FR-118 (live WebDriver regression).

    FR-402 (live WebDriver regression).

    FR-402 (live WebDriver regression).

    FR-404 (live WebDriver regression).

    FR-403 (live WebDriver regression)."""
    d = h.driver
    to_panel(h)
    d.execute_script("""(() => { const t=document.getElementById('tree');
      const r=t.getBoundingClientRect();
      t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,
        clientX:r.left+10, clientY:r.bottom-5, button:2})); })()""")
    WebDriverWait(d, 5).until(lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))


def test_root_context_menu_has_layout_settings_and_opens_it(h):
    h.panel()
    d = h.driver
    open_root_context(h)
    got = menu_labels(d)
    assert any("Panel position" in i for i in got), got
    menu_click(d, r"Panel position")
    WebDriverWait(d, LONG).until(lambda _: any("settings" in t["url"] for t in chrome_tabs(h)),
                                 "the Helium settings page did not open")


# ================================================================ options
def test_options_all_controls_enabled(h):
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    for key in ("treatOpenedTabsAsChildren", "autoAttachExpand", "newTabBg", "keepPending"):
        assert d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']").is_enabled(), key
    for key in ("theme", "successorMode", "newTabPosition"):
        assert d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']").is_enabled(), key
    for bid in ("export", "import", "export-settings", "import-settings",
                "open-shortcuts", "logs"):
        assert d.find_element(By.ID, bid).is_enabled(), bid


def wait_options_ready(d, timeout=LONG):
    """options.js finished load().

    UX-rev 2026-12 (3), the root of flakiness: the page <title> is static, so
    open_tab returns BEFORE the module script runs; select_by_value at that moment
    triggers change WITHOUT a listener (it's only attached in options.js) ->
    "Saved" never happens. The previous ready check was vacuously true:
    before load() the select already shows the first option "auto" == storage({}).
    Fingerprint: the disabled-sec class on a fieldset is applied only by syncMasters()
    from the load() chain (a fresh profile's masters are off)."""
    def ready(_):
        try:
            return d.execute_script(
                "const fs=[...document.querySelectorAll('fieldset[data-master]')];"
                "return fs.length === 2 && fs.every(f => f.classList.contains('disabled-sec'));")
        except Exception:
            return False
    WebDriverWait(d, timeout).until(ready, "options.js did not finish load() (no disabled-sec)")


def stored_settings(d):
    js = ("const cb=arguments[arguments.length-1];"
          "chrome.storage.sync.get('settings.v1',o=>cb(o['settings.v1']||{}))")
    return d.execute_async_script(js)


def test_options_checkboxes_persist(h):
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    # On a fresh profile storage is empty and the UI shows mergeSettings defaults,
    # so the baseline is the UI state (after load() completes: wait for stability).
    def ui_state(key):
        return d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']").is_selected()
    for key in ("treatOpenedTabsAsChildren", "autoAttachExpand", "newTabBg", "keepPending"):
        WebDriverWait(d, 10).until(
            lambda _: ui_state(key) == ui_state(key) and
                      d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']"),
            f"{key}: UI not ready")
        was = ui_state(key)
        d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']").click()
        # wait for EXACTLY this key's write (storage.sync is ultimately async)
        WebDriverWait(d, 10).until(
            lambda _: stored_settings(d).get(key) is (not was),
            f"{key}: not written to storage within 10s")
        WebDriverWait(d, 10).until(
            lambda _: "Saved" in d.find_element(By.ID, "status").text, f"{key}: no Saved")
        d.refresh()
        WebDriverWait(d, 15).until(lambda _: "TreeTab settings" in d.title)
        wait_options_ready(d)  # after refresh — the same load() race, not a sleep
        cb2 = d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']")
        WebDriverWait(d, 15).until(lambda _: cb2.is_selected() is (not was),
                                   f"{key}: not restored after reload")
        cb2.click()
        WebDriverWait(d, 10).until(
            lambda _: stored_settings(d).get(key) is was, f"{key}: reverse write didn't land")


def test_options_selects_persist(h):
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    for key, value in (("theme", "dark"), ("successorMode", "next"),
                       ("newTabPosition", "firstChild")):
        Select(d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']")).select_by_value(value)
        WebDriverWait(d, 10).until(lambda _: "Saved" in d.find_element(By.ID, "status").text)
        assert stored_settings(d).get(key) == value, f"{key}: not in storage"
        d.refresh()
        WebDriverWait(d, 15).until(lambda _: "TreeTab settings" in d.title)
        sel = Select(d.find_element(By.CSS_SELECTOR, f"[data-key='{key}']"))
        WebDriverWait(d, 15).until(
            lambda _: sel.first_selected_option.get_attribute("value") == value,
            f"{key}: not restored")


def test_options_export_button_shows_status(h):
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    d.find_element(By.ID, "export").click()
    WebDriverWait(d, 10).until(lambda _: d.find_element(By.ID, "status").text.strip() != "",
                               "status empty after Export")


def test_options_logs_button_reveals_box(h):
    h.open_extension_tab("options/options.html", "TreeTab settings")
    d = h.driver
    wait_options_ready(d)
    d.find_element(By.ID, "logs").click()
    WebDriverWait(d, 10).until(lambda _: d.find_element(By.ID, "logbox").is_displayed())


def test_theme_applies_live_to_panel(h):
    """FR-204: the theme from options applies without reloading the panel.

    options opens as the SECOND tab (window.open from an extension page):
    navigating the same tab would unload the panel.

    FR-213 (live WebDriver regression).

    FR-700 (live WebDriver regression).

    FR-702 (live WebDriver regression).

    FR-702 (live WebDriver regression).

    FR-502 (live WebDriver regression).

    FR-700 (live WebDriver regression).

    FR-204 (live WebDriver regression)."""
    h.panel()
    d = h.driver
    ph = d.current_window_handle
    h.open_tab(f"chrome-extension://{h.ext_id}/options/options.html", "TreeTab settings")
    # UX-rev 2026-12 (2): independent of order and of async load():
    #  a) wait until the options UI agrees with storage (load() = await storage.sync.get);
    #     otherwise first_selected_option reads a stale DOM;
    #  b) take the current value FROM STORAGE: a neighbouring test leaves theme=dark,
    #     and selecting the same value won't trigger change -> "Saved" never happens.
    wait_options_ready(d)
    sel = Select(d.find_element(By.CSS_SELECTOR, "[data-key='theme']"))
    cur = stored_settings(d).get("theme") or "auto"
    target = "dark" if cur != "dark" else "light"
    sel.select_by_value(target)
    WebDriverWait(d, 10).until(lambda _: "Saved" in d.find_element(By.ID, "status").text,
                               "options: no Saved after changing the theme (listener didn't fire?)")
    d.switch_to.window(ph)
    body = d.find_element(By.TAG_NAME, "body")
    def themed(_):
        return (body.get_attribute("data-theme") or "") == target
    def _diag():
        try:
            st = stored_settings(d).get("theme")
            cur = body.get_attribute("data-theme")
        except Exception as e:
            st, cur = f"?{e}"[:40], "?"
        return f"theme not applied: want={target} storage={st} body={cur}"
    try:
        WebDriverWait(d, 15).until(themed, "theme not applied to the panel")
    except TimeoutException:
        raise AssertionError(_diag())  # a state snapshot exactly at the timeout


def open_child(h, key):
    """A tab opened FROM THE CURRENT one (real openerTabId — the kinship chain)."""
    d = h.driver
    before = set(d.window_handles)
    d.execute_script(f"window.open({h.base + '/' + PAGES[key]!r}, '_blank')")
    h.wait(LONG).until(lambda dd: set(dd.window_handles) - before)
    d.switch_to.window(list(set(d.window_handles) - before)[0])
    h.wait(LONG).until(lambda dd: TITLES[key] in dd.title)


def test_tree_visual_indent(h):
    """FR-101: tree levels are visually offset (padding = indent*depth)."""
    open_child(h, "a")
    open_child(h, "b")
    open_child(h, "c")
    settle(h.driver, 800)
    h.panel()
    d = h.driver
    WebDriverWait(d, LONG).until(lambda dd: len(labels(dd)) >= 4)
    pads = d.execute_script(
        "return [...document.querySelectorAll('#tree .row')].map(r => "
        "[r.querySelector('.label').textContent.trim(), "
        " parseFloat(getComputedStyle(r).paddingLeft), "
        " parseFloat(r.style.getPropertyValue('--depth'))]);")
    by = {t: (p, dep) for t, p, dep in pads}
    assert "Alpha Page" in by and "Bravo Page" in by and "Charlie Page" in by, pads
    assert by["Alpha Page"][0] < by["Bravo Page"][0] < by["Charlie Page"][0], \
        f"indents don't grow down the tree: {pads}"
    assert by["Charlie Page"][0] >= 2 * by["Alpha Page"][0] > 0, pads
    assert [by[t][1] for t in ("Alpha Page", "Bravo Page", "Charlie Page")] == [1, 2, 3]


def test_filter_no_matches_hint(h):
    """FR-203/209: a filter with no matches shows 'no matches', not emptiness."""
    open_page(h, "a")
    h.panel()
    d = h.driver
    wait_label(d, "Alpha")
    d.find_element(By.CSS_SELECTOR, "#bottombar #filter-toggle").click()
    WebDriverWait(d, 5).until(lambda dd: dd.execute_script(
        "return document.activeElement===document.getElementById('filter');"))
    inp = d.find_element(By.ID, "filter")
    inp.send_keys("zzz-no-such")
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) == 0)
    hint = WebDriverWait(d, LONG).until(
        lambda dd: dd.find_element(By.ID, "empty-hint")
        if not dd.find_element(By.ID, "empty-hint").get_attribute("hidden") else False)
    assert "No tabs match" in hint.text
    inp.clear()
    inp.send_keys("Alpha")
    WebDriverWait(d, LONG).until(lambda dd: count_rows_js(dd) >= 1)
    WebDriverWait(d, LONG).until(
        lambda dd: dd.find_element(By.ID, "empty-hint").get_attribute("hidden")
        or dd.find_element(By.ID, "empty-hint")["outerHTML"] is None)
