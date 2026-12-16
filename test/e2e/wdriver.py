"""WebDriver wrapper for e2e: Helium + dist/ via chromedriver 152.

Reliable path to the panel: panel.html is opened AS A TAB (an extension page with
full chrome.*), WebDriver switches to it and clicks for real.
The side panel and the panel tab render the same app.js/DOM — checks are valid for both.

Two modes (config: e2e.config.yaml, run: scripts/docker-e2e.sh):
  local  — /opt/helium/chromedriver drives Helium on the host (headless,
      --headless=new; --load-extension works here);
  remote — TT_GRID=http://127.0.0.1:PORT: session on selenium-grid in Docker.
      Chrome 137+ dropped --load-extension from stable, so the extension
      loads via the Extensions.loadUnpacked CDP command through the grid's se:cdp proxy;
      the id comes from the response. Test pages are served by a local http server on
      the host, reachable inside the container via the bridge gateway (TT_HOST_IP, e.g. 172.17.0.1).
"""
import base64
import hashlib
import os
import sys
import socket
import tempfile
import time

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DIST = os.path.join(HERE, "dist")
DRIVER_BIN = "/opt/helium/chromedriver"
HELIUM_BIN = "/opt/helium/helium"
W = 20  # standard wait timeout (seconds)


def unpacked_ext_id(path: str) -> str:
    """Chrome id of an unpacked extension = hex->a-z of sha256(absolute path)."""
    return "".join(chr(ord("a") + int(c, 16))
                   for c in hashlib.sha256(path.rstrip("/").encode()).hexdigest()[:32])


def free_port(prefer=None):
    cand = [prefer] if prefer else []
    cand.append(0)
    for p in cand:
        s = socket.socket()
        try:
            s.bind(("127.0.0.1", p))
            port = s.getsockname()[1]
            s.close()
            return port
        except OSError:
            continue
    raise RuntimeError("no free port")


class Helium:
    """A Helium session with the extension. Temp profile — clean start every run.

    Remote mode (TT_GRID=http://...): the browser lives in selenium-grid (Docker),
    the extension loads via Extensions.loadUnpacked (Chrome 137+ removed
    --load-extension from stable; it is alive in local Helium 152)."""

    def __init__(self, headless=True):
        self.remote = bool(os.environ.get("TT_GRID"))
        self.profile = tempfile.mkdtemp(prefix="treetab-wd-")
        # local test pages (unique <title>) over http — file://
        # runs into window.open policies
        import http.server
        import threading
        pages_dir = os.path.join(HERE, "test", "e2e", "pages")
        handler = lambda *a, **k: http.server.SimpleHTTPRequestHandler(*a, directory=pages_dir, **k)  # noqa: E731
        self.httpd = http.server.ThreadingHTTPServer(("0.0.0.0", 0), handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        host_ip = os.environ.get("TT_HOST_IP", "127.0.0.1")  # for grid: host.docker.internal
        self.base = f"http://{host_ip}:{self.httpd.server_address[1]}"
        if self.remote:
            self._init_remote()
        else:
            self._init_local(headless)
        self.driver.set_page_load_timeout(30)
        self.main = self.driver.current_window_handle
        WebDriverWait(self.driver, W).until(lambda d: len(d.window_handles) >= 1)
        time.sleep(1.2)  # SW initialization (storage/recovery)

    def _init_remote(self):
        from selenium.webdriver.chromium.options import ChromiumOptions
        o = ChromiumOptions()
        args = ["--no-sandbox", "--disable-dev-shm-usage", "--no-first-run",
                "--no-default-browser-check", "--disable-sync",
                "--window-size=1400,1000"]
        if os.environ.get("TT_HEADED") != "1":
            args.insert(0, "--headless=new")
        for a in args:
            o.add_argument(a)
        o.add_experimental_option("excludeSwitches", ["enable-automation"])
        self.driver = webdriver.Remote(command_executor=os.environ["TT_GRID"], options=o)
        # extension: CDP Extensions.loadUnpacked via the grid's se:cdp proxy.
        # The path = the same absolute path as on the host (docker -v $PWD:$PWD) => same id.
        se_cdp = self.driver.capabilities.get("se:cdp")
        if not se_cdp:
            raise RuntimeError("grid did not return se:cdp (needs selenium >=4)")
        # ws://172.17.0.2:4444/... -> ws://<host mapping>/... (same port as in TT_GRID)
        grid = os.environ["TT_GRID"].split("//", 1)[1]
        ws = "ws://" + grid + "/" + se_cdp.split("//", 1)[1].split("/", 1)[1]
        if os.path.join(HERE, "scripts") not in sys.path:
            sys.path.insert(0, os.path.join(HERE, "scripts"))
        from cdpmini import CDP
        cdp = CDP(ws, timeout=30)
        r = cdp.cmd("Extensions.loadUnpacked", path=os.environ.get("TT_EXT_PATH", DIST))
        if "error" in r:
            raise RuntimeError(f"loadUnpacked: {r['error']}")
        self.ext_id = r["result"]["id"]
        cdp.sock.close()
        # CDP port for v8 coverage in remote mode: per-session se:cdp, CovSession is
        # not applicable; coverage is off in docker mode (honestly: see docker-e2e.sh)
        self.debug_port = None

    def _init_local(self, headless):
        self.ext_id = unpacked_ext_id(DIST)
        o = Options()
        o.binary_location = HELIUM_BIN
        # CDP port: for both v8 coverage (e2e_cov) and diagnostics
        self.debug_port = free_port(9411)
        args = [
            f"--user-data-dir={self.profile}",
            f"--load-extension={DIST}",
            f"--disable-extensions-except={DIST}",
            "--no-first-run", "--no-default-browser-check", "--disable-sync",
            "--disable-features=Translate", "--window-size=1400,1000",
            "--password-store=basic", "--disable-gpu",
            f"--remote-debugging-port={self.debug_port}",
        ]
        if headless:
            # Helium 152: old headless removed; new --headless=chrome not required
            args.append("--headless=new")
        for a in args:
            o.add_argument(a)
        o.add_experimental_option("excludeSwitches", ["enable-automation"])
        self.driver = webdriver.Chrome(service=Service(DRIVER_BIN), options=o)

    # ---------- low level ----------
    def wait(self, timeout=W):
        return WebDriverWait(self.driver, timeout)

    def url_of(self, handle):
        cur = self.driver.current_window_handle
        try:
            self.driver.switch_to.window(handle)
            return self.driver.current_url
        finally:
            self.driver.switch_to.window(cur)

    def tab_handle_by_url(self, needle, timeout=W):
        def find(d):
            for h in d.window_handles:
                if needle in self.url_of(h):
                    return h
            return False
        return self.wait(timeout).until(find)

    def count_tabs(self, url_glob):
        """Number of Chrome tabs matching a url glob — via chrome.tabs from an extension page."""
        js = ("const cb=arguments[arguments.length-1];"
              "chrome.tabs.query({url:arguments[0]},ts=>cb(ts.length))")
        return self.driver.execute_async_script(js, url_glob)

    def list_tab_ids(self, url_glob):
        js = ("const cb=arguments[arguments.length-1];"
              "chrome.tabs.query({url:arguments[0]},ts=>cb(ts.map(t=>t.id)))")
        return self.driver.execute_async_script(js, url_glob)

    # ---------- pages ----------
    def open_tab(self, url, title_part=None, timeout=W):
        """New tab via window.open (headless-safe: chrome.tabs.create from
        an extension page sometimes doesn't finish loading).

        UX-rev 2026-12: retry a single `window.open` + clear messages —
        the headless popup blocker sometimes silently eats the first call (flaky on
        chromium-159: an empty TimeoutException gave no hint where it stalled)."""
        d = self.driver
        before = set(d.window_handles)
        d.switch_to.window(self.main)
        new = None
        for attempt in (1, 2):
            d.execute_script(f"window.open({url!r}, '_blank')")
            try:
                self.wait(timeout).until(lambda dd: set(dd.window_handles) - before)
                new = list(set(d.window_handles) - before)[0]
                break
            except Exception:
                if attempt == 2:
                    raise AssertionError(f"window.open did not open a tab: {url[:60]}")
        d.switch_to.window(new)
        if title_part:
            try:
                self.wait(timeout).until(EC.title_contains(title_part))
            except Exception:
                raise AssertionError(f"tab opened without title {title_part!r}: {d.current_url[:60]}")
        return new

    def open_tab_api(self, url, timeout=W):
        """Tab via chrome.tabs.create (the true product path). Returns the Chrome
        tab id; the handle is found by url. Requires an active extension page."""
        d = self.driver
        tab_id = d.execute_async_script(
            "const cb=arguments[arguments.length-1];"
            "chrome.tabs.create({url:arguments[0],active:true},t=>cb(t.id))", url)
        def find(_):
            for h in d.window_handles:
                if url.rstrip("/") in self.url_of(h).rstrip("/"):
                    return h
            return False
        self.wait(timeout).until(find)
        return tab_id

    def handle_of_tab(self, tab_id, timeout=W):
        """CDP handle of a Chrome tab by its tab id (mapping from the extension page)."""
        d = self.driver
        def find(_):
            pairs = d.execute_async_script(
                "const cb=arguments[arguments.length-1];"
                "chrome.tabs.query({},ts=>cb(ts.map(t=>[t.id,t.url||''])))")
            want_url = None
            for tid, u in pairs:
                if tid == tab_id:
                    want_url = u
                    break
            if want_url is None:
                return False
            if not want_url:
                return False  # hasn't loaded yet
            for h in d.window_handles:
                if self.url_of(h).rstrip("/") == want_url.rstrip("/"):
                    return h
            return False
        return self.wait(timeout).until(find)

    def open_extension_tab(self, path, title_part, timeout=W):
        """Extension page — via DIRECT navigation of the main tab: more reliable
        than duplicate tabs (same app.js, same DOM, full chrome.*).
        UX-rev 2026-12: message with URL on timeout (an empty TimeoutException
        gave no clue which navigation stalled)."""
        d = self.driver
        d.switch_to.window(self.main)
        d.get(f"chrome-extension://{self.ext_id}/{path}")
        if title_part:
            try:
                self.wait(timeout).until(EC.title_contains(title_part))
            except Exception:
                raise AssertionError(f"extension page did not load: {path} "
                                     f"(title={d.title[:40]!r}, url={d.current_url[:70]})")
        return self.main

    def panel(self, timeout=W):
        """The panel in the main tab (live panel DOM)."""
        return self.open_extension_tab("panel/panel.html", "TreeTab", timeout=timeout)

    def close_extra_tabs(self):
        cur = self.driver.current_window_handle
        for h in list(self.driver.window_handles):
            if h == self.main:
                continue
            try:
                self.driver.switch_to.window(h)
                self.driver.close()
            except Exception:
                pass
        self.driver.switch_to.window(cur if cur in self.driver.window_handles else self.main)

    def close(self):
        try:
            self.driver.quit()
        except Exception:
            pass


# ---------- panel helpers (work when the active window is the panel) ----------
def rows(d):
    return d.find_elements(By.CSS_SELECTOR, "#tree .row")


def row_ids(d):
    return [int(r.get_attribute("data-id")) for r in rows(d)]


def labels(d):
    out = []
    for r in rows(d):
        lab = r.find_element(By.CSS_SELECTOR, ".label")
        out.append(lab.text.strip())
    return out


def wait_label(d, part, timeout=W):
    """Wait for a row whose title contains part to appear."""
    def find(_):
        for l in labels(d):
            if part.lower() in l.lower():
                return True
        return False
    WebDriverWait(d, timeout).until(find)
    for r in rows(d):
        if part.lower() in r.find_element(By.CSS_SELECTOR, ".label").text.lower():
            return r
    raise AssertionError(f"no row {part!r}")


def wait_no_label(d, part, timeout=W):
    def gone(_):
        return not any(part.lower() in l.lower() for l in labels(d))
    WebDriverWait(d, timeout).until(gone)


def wait_row_count(d, n, timeout=W):
    def eq(_):
        return len(rows(d))
    WebDriverWait(d, timeout).until(lambda dd: len(rows(dd)) == n)
    return n


def labels_js(d):
    """Atomically (one JS tick): titles of all rows. Selenium elements go stale
    after fullRender — here the DOM is read wholly in one go."""
    return d.execute_script(
        "return [...document.querySelectorAll('#tree .row .label')].map(x=>x.textContent.trim());")


def count_rows_js(d):
    return d.execute_script("return document.querySelectorAll('#tree .row').length;")


def row_state_js(d, row_id):
    """Atomically (one JS tick): row by data-id -> {aria, visible}. Selenium
    references go stale after a full tree rebuild, so we read via JS."""
    sel = '#tree .row[data-id="%s"]' % row_id
    return d.execute_script(
        "var el=document.querySelector(arguments[0]);"
        "if(!el) return null;"
        "var cs=getComputedStyle(el);"
        "return {aria: el.getAttribute('aria-expanded'),"
        " cls: el.className,"
        " visible: cs.display!=='none' && cs.visibility!=='hidden'};", sel)


def click_row_child(d, row_id, child_sel):
    """Click a row's child by data-id in one JS tick."""
    sel = '#tree .row[data-id="%s"] %s' % (row_id, child_sel)
    ok = d.execute_script(
        "var el=document.querySelector(arguments[0]);"
        "if(!el) return false;"
        "el.scrollIntoView({block:'center'}); el.click(); return true;", sel)
    if not ok:
        raise AssertionError("no %s on row %s" % (child_sel, row_id))


def row_id_of(d, label_part):
    """data-id of a row by title substring (JS tick, no element references)."""
    return d.execute_script(
        "var rs=[].slice.call(document.querySelectorAll('#tree .row'));"
        "var r=rs.find(function(x){return x.querySelector('.label')"
        ".textContent.toLowerCase().indexOf(arguments[0].toLowerCase())>=0;});"
        "return r ? r.getAttribute('data-id') : null;", label_part)


def click_text_js(d, label_part, child=""):
    """Atomically: find a row by title substring and click it (ITSELF or a child)."""
    ok = d.execute_script(
        "const rows=[...document.querySelectorAll('#tree .row')];"
        "const row=rows.find(r=>(r.querySelector('.label').textContent||'').toLowerCase()"
        ".includes(arguments[0].toLowerCase()));"
        "if(!row) return false;"
        "const el=arguments[1]?row.querySelector(arguments[1]):row;"
        "if(!el) return false;"
        "el.scrollIntoView({block:'center'}); el.click(); return true;",
        label_part, child)
    if not ok:
        raise AssertionError(f"click failed: {label_part!r} child={child!r}")


def context_click_js(d, label_part):
    """Row context menu — synthetic event in a single JS tick."""
    ok = d.execute_script(
        "const rows=[...document.querySelectorAll('#tree .row')];"
        "const row=rows.find(r=>(r.querySelector('.label').textContent||'').toLowerCase()"
        ".includes(arguments[0].toLowerCase()));"
        "if(!row) return false;"
        "const b=row.querySelector('.label').getBoundingClientRect();"
        "row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,"
        "view:window,clientX:b.left+30,clientY:b.top+b.height/2,button:2})); return true;",
        label_part)
    if not ok:
        raise AssertionError(f"contextmenu: no row {label_part!r}")
    WebDriverWait(d, 5).until(
        lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))


def click_el(d, el):
    d.execute_script("arguments[0].scrollIntoView({block:'center'});", el)
    el.click()


def close_btn_of(d, row):
    return row.find_element(By.CSS_SELECTOR, ".close")


def twisty_of(d, row):
    return row.find_element(By.CSS_SELECTOR, ".twisty")


def open_context(d, row):
    # The tree repaints on every background broadcast (other tests keep tabs open,
    # mute timers fire, ...), so a caller-held element can go stale between find and
    # click. Retry the whole context-click cycle on StaleElementReference.
    from selenium.common.exceptions import StaleElementReferenceException
    for _ in range(3):
        try:
            ActionChains(d).context_click(row.find_element(By.CSS_SELECTOR, ".label")).perform()
            WebDriverWait(d, 5).until(
                lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))
            return
        except StaleElementReferenceException:
            time.sleep(0.2)
    raise AssertionError("context menu: row kept going stale")


def menu(d):
    return d.find_element(By.ID, "ctxmenu")


def menu_labels(d):
    return [i.text.strip() for i in d.find_elements(By.CSS_SELECTOR, "#ctxmenu .item")
            if i.is_displayed()]


def menu_click(d, pattern):
    import re
    rx = re.compile(pattern, re.I)
    WebDriverWait(d, 5).until(lambda dd: not dd.find_element(By.ID, "ctxmenu").get_attribute("hidden"))
    for it in d.find_elements(By.CSS_SELECTOR, "#ctxmenu .item"):
        if it.is_displayed() and rx.search(it.text):
            it.click()
            return True
    raise AssertionError(f"no item {pattern} in {menu_labels(d)}")


def close_context(d):
    m = menu(d)
    if not m.get_attribute("hidden"):
        # Escape is the trusted, geometry-free dismissal: when the menu is tall it
        # can overlap the tree's own centre, and a real click then hits a menu item
        d.find_element(By.ID, "tree").send_keys(Keys.ESCAPE)
        try:
            WebDriverWait(d, 3).until(lambda dd: menu(dd).get_attribute("hidden"))
            return
        except Exception:
            pass
        d.find_element(By.ID, "tree").click()
        WebDriverWait(d, 5).until(lambda dd: menu(dd).get_attribute("hidden"))


def drag_panel_row(d, src_id, dst_id, mode="into"):
    """Drag a tree row onto another using trusted CDP mouse events (the pointer
    engine). mode: into (centre) | before (top edge) | after (bottom edge)."""
    pos = d.execute_script(
        """
        const s = document.querySelector('#tree .row[data-id="' + arguments[0] + '"]');
        const t = document.querySelector('#tree .row[data-id="' + arguments[1] + '"]');
        if (!s || !t) return null;
        const a = s.getBoundingClientRect(), b = t.getBoundingClientRect();
        const f = arguments[2] === 'before' ? 0.1 : arguments[2] === 'after' ? 0.9 : 0.5;
        return {x0: a.x + a.width / 2, y0: a.y + a.height / 2,
                x1: b.x + b.width / 2, y1: b.y + b.height * f};
        """, str(src_id), str(dst_id), mode)
    if pos is None:
        raise AssertionError(f"drag: rows {src_id}->{dst_id} not found")
    # same-tab drag needs no dragstart: press, move (past 6px), release
    cdp_mouse(d, "mousePressed", pos["x0"], pos["y0"])
    for i in range(1, 11):
        cdp_mouse(d, "mouseMoved",
                  pos["x0"] + (pos["x1"] - pos["x0"]) * i / 10,
                  pos["y0"] + (pos["y1"] - pos["y0"]) * i / 10)
    cdp_mouse(d, "mouseReleased", pos["x1"], pos["y1"])


def cdp_mouse(d, kind, x, y):
    d.execute_cdp_cmd("Input.dispatchMouseEvent", {
        "type": kind, "x": x, "y": y, "button": "left",
        "clickCount": 1, "buttons": 1 if kind != "mouseReleased" else 0})


def node_parent(d, row_id):
    """parentId of a tree node by tab id — read from the SW store through a real
    bridge port (the extension page has chrome.runtime; the panel DOM does not)."""
    return d.execute_async_script(
        """
        const done = arguments[arguments.length - 1];
        const want = String(arguments[0]);
        const ch = chrome.runtime.connect({name: 'treetab.panel'});
        const timer = setTimeout(() => { ch.disconnect(); done('timeout'); }, 3000);
        ch.onMessage.addListener((m) => {
          if (m.m !== 'Snapshot') return;
          ch.disconnect(); clearTimeout(timer);
          const n = (m.tree && m.tree.nodes || []).find((x) => String(x.id) === want);
          done(n ? (n.parentId === undefined || n.parentId === null ? 'root' : String(n.parentId)) : 'gone');
        });
        ch.postMessage({m: 'Hello', v: 1, panelId: 'e2e'});
        """, str(row_id))


def wait_parent(d, row_id, expect, timeout=W):
    """expect: 'root', a tab id, or a callable(pred)->bool."""
    def chk(_):
        got = node_parent(d, row_id)
        return got if (expect(got) if callable(expect) else got == str(expect)) else False
    return WebDriverWait(d, timeout).until(chk)
