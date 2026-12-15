#!/usr/bin/env python3
"""Live user-side QA of TreeTab in real Helium (CDP, no screenshots).

Method: panel.html is opened as a tab through the extension -> a full CDP target
with the live panel DOM; then REAL clicks and state checks, just like a user.
The fact that the side panel opens at all was verified earlier (sidePanel permission + user click).

Run: python3 scripts/live_qa.py [--debug-port 9333]
EXIT: 0 = all green.
"""
import argparse
import json
import sys
import time

sys.path.insert(0, __file__.rsplit("/", 1)[0])
from cdpmini import CDP, targets  # noqa: E402
from extctl import wake_sw  # noqa: E402

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok)))
    print(f"{'[ok]' if ok else '[FAIL]'} {name}" + (f" :: {detail}" if detail else ""))
    return bool(ok)


def wait_panel(port, tries=40):
    for _ in range(tries):
        for t in targets(f"http://127.0.0.1:{port}"):
            if "panel/panel.html" in t.get("url", "") and t.get("type") == "page":
                return t
        time.sleep(0.25)
    return None


STATE_JS = """(() => {
  const rows=[...document.querySelectorAll('#tree .row')];
  const act=rows.find(r=>r.classList.contains('active'));
  return {
    firstrun: !!document.getElementById('firstrun'),
    rows: rows.length,
    labels: rows.map(r=>r.querySelector('.label').textContent.trim()),
    active: act ? act.querySelector('.label').textContent.trim() : null,
    ctxItems: [...document.querySelectorAll('#ctxmenu .item')].map(b=>b.textContent.trim()),
    ctxVisible: !document.getElementById('ctxmenu').hidden,
    notice: !document.getElementById('notice').hidden,
    noticeUndo: !document.getElementById('notice-undo').hidden,
    filterVisible: !document.getElementById('topbar').hidden,
    tabsApi: typeof chrome?.tabs?.update,
  };
})()"""


def dom(c, expr, gesture=True):
    r = c.evaluate(expr, user_gesture=gesture)
    return r.get("value") if "error" not in r else {"__err": r["error"]}


def click_css(c, css):
    return dom(c, f"""(() => {{ const e=document.querySelector({json.dumps(css)});
      if(!e) return 'no element'; e.click(); return 'ok'; }})()""")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--debug-port", type=int, default=9333)
    a = ap.parse_args()
    port = a.debug_port
    print("=== TreeTab live QA ===")

    import urllib.request
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=3).read()
    except Exception as e:
        print(f"no CDP on {port}: {e}")
        return 1

    sw = wake_sw(port)
    if not check("extension service worker alive", sw is not None):
        return 1

    meta = json.loads(sw.evaluate("(async()=>JSON.stringify({open: typeof chrome.sidePanel?.open}))()")["value"])
    check("sidePanel.open available (icon click = user path)", meta["open"] == "function")

    created = sw.evaluate("(async()=>{const t=await chrome.tabs.create("
                          "{url:chrome.runtime.getURL('panel/panel.html'),active:true});return t.id})()")
    tab_id = created.get("value")
    if not check("panel document opened", isinstance(tab_id, int), str(tab_id)):
        return 1
    t = wait_panel(port)
    if not check("panel reachable via CDP", t is not None):
        return 1
    c = CDP(t["webSocketDebuggerUrl"], timeout=25)
    time.sleep(1.0)
    st = dom(c, STATE_JS, gesture=False)
    if isinstance(st, dict) and "__err" in st:
        check("reading panel DOM", False, str(st["__err"])[:150])
        return 1

    # FR-701 v1.1: no dialog, tree alive immediately
    check("no welcome dialog", not st["firstrun"])
    check("tree rendered immediately", st["rows"] >= 3, f"{st['rows']} rows")
    check("chrome.tabs available in panel", st["tabsApi"] == "function")
    check("there is an active row", bool(st["active"]), repr(st["active"]))

    # filter (while the panel is active: Chrome throttles rAF/timers for background tabs)
    click_css(c, "#bottombar #filter-toggle")
    time.sleep(0.4)
    st9 = dom(c, STATE_JS, gesture=False)
    if st9["filterVisible"]:
        # filter: find a substring present in some rows; check both narrowing and content
        probe = dom(c, """(() => { const ls=[...document.querySelectorAll('#tree .row .label')]
          .map(x=>x.textContent.trim());
          for (const l of ls) { const w=l.split(/[^A-Za-z]+/).find(t=>t.length>=4);
            if (w && ls.filter(y=>y.toLowerCase().includes(w.toLowerCase())).length < ls.length)
              return w; }
          return ls.length ? 'zznotfoundzz' : ''; })()""", gesture=False)
        check("distinguishing substring found for filter test", bool(probe) and probe != "zznotfoundzz", repr(probe))
        dom(c, f"""(() => {{ const i=document.getElementById('filter'); i.value={json.dumps(probe)};
          i.dispatchEvent(new Event('input',{{bubbles:true}})); return 1; }})()""")
        time.sleep(1.5)
        st10 = dom(c, STATE_JS, gesture=False)
        low = probe.lower()
        all_match = all(low in l.lower() or l == "(new tab)" for l in st10["labels"])
        narrowed = st9["rows"] > 0 and st10["rows"] < st9["rows"]
        check("filter narrows the tree", narrowed and all_match,
              f"{st9['rows']} -> {st10['rows']} by {probe!r}: {st10['labels'][:3]}")
        dom(c, """(() => { const i=document.getElementById('filter'); i.value='';
          i.dispatchEvent(new Event('input',{bubbles:true}));
          document.getElementById('filter-toggle').click(); return 1; })()""")
        time.sleep(0.5)
    else:
        check("filter opens", False)

    # click a row -> Activate
    dom(c, """(() => { const rows=[...document.querySelectorAll('#tree .row')];
      const r=rows[2]||rows[1];
      r.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:1}));
      return 1; })()""")
    time.sleep(1.2)
    st2 = dom(c, STATE_JS, gesture=False)
    want = st2["labels"][2] if len(st2["labels"]) > 2 else st2["labels"][1]
    check("clicking a row activates the tab", st2["active"] == want,
          f"expected {want!r}, active {st2['active']!r}")

    # context menu -> New Tab
    dom(c, """(() => { const r=document.querySelectorAll('#tree .row')[1];
      r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,
        clientX:80, clientY:60, button:2})); return 1; })()""")
    time.sleep(0.6)
    st3 = dom(c, STATE_JS, gesture=False)
    menu_ok = check("context menu opens", st3["ctxVisible"] and len(st3["ctxItems"]) > 8,
                    f"{len(st3['ctxItems'])} items")
    if menu_ok:
        dom(c, """(() => { const b=[...document.querySelectorAll('#ctxmenu .item')]
          .find(x=>x.textContent.trim()==='New Tab'); if(b) b.click(); return 1; })()""")
        time.sleep(1.5)
        st4 = dom(c, STATE_JS, gesture=False)
        check('menu item "New Tab" creates a child tab', st4["rows"] > st3["rows"],
              f"rows {st3['rows']} -> {st4['rows']}")
        dom(c, "document.getElementById('ctxmenu').hidden = true")
    else:
        st4 = st3

    # twisty: after a click the row must get aria-expanded=false
    before = dom(c, STATE_JS, gesture=False)
    dom(c, """(() => { const rows=[...document.querySelectorAll('#tree .row[aria-expanded="true"]')];
      for (const row of rows) { const w=row.querySelector('.twisty:not(.blank)');
        if (w) { w.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window,detail:1}));
                 return row.dataset.id; } } return null; })()""")
    time.sleep(0.9)
    collapsed = dom(c, """(() => [...document.querySelectorAll('#tree .row[aria-expanded="false"]')].length)()""", gesture=False)
    check("clicking the twisty collapses the branch", collapsed >= 1, f"collapsed rows: {collapsed}")
    # expand ALL collapsed rows (otherwise we later hide our own matches)
    dom(c, """(() => { let n=0;
      for (const row of document.querySelectorAll('#tree .row[aria-expanded="false"]'))
        { row.querySelector('.twisty').click(); n++; } return n; })()""")
    time.sleep(0.9)

    # bottom New Tab button
    n0 = dom(c, STATE_JS, gesture=False)["rows"]
    click_css(c, "#bottombar #newtab")
    time.sleep(1.5)
    st6 = dom(c, STATE_JS, gesture=False)
    check('bottom "New Tab" button creates a tab', st6["rows"] > n0, f"{n0} -> {st6['rows']}")

    # cross button + Undo
    n0 = st6["rows"]
    # don't close the active tab or the panel host tab (it would tear down the panel's CDP end)
    dom(c, """(() => { const rows=[...document.querySelectorAll('#tree .row:not(.active)')];
      const r=rows.find(x=>!x.querySelector('.label').textContent.includes('chrome-extension'))
           || rows[rows.length-1];
      r.querySelector('.close').click(); return r.dataset.id; })()""")
    time.sleep(1.3)
    st7 = dom(c, STATE_JS, gesture=False)
    closed = st7["rows"] < n0
    check("cross button closes the tab", closed, f"{n0} -> {st7['rows']}")
    if closed and st7["noticeUndo"]:
        # Undo: the tab must come back (2.5s for recreate + re-render; retry on a race)
        ok_undo = False
        for _ in range(2):
            click_css(c, "#notice-undo")
            time.sleep(2.5)
            st8 = dom(c, STATE_JS, gesture=False)
            if st8["rows"] >= n0:
                ok_undo = True
                break
        check("Undo returns the closed tab", ok_undo, f"{st7['rows']} -> {st8['rows']} (expected >= {n0})")
    else:
        check("Undo available after close", bool(st7["noticeUndo"]), str(st7["notice"]))

    # gear -> options
    click_css(c, "#bottombar #settings")
    time.sleep(1.5)
    opts = [t for t in targets(f"http://127.0.0.1:{port}") if "options" in t.get("url", "")]
    check("gear opens the settings page", len(opts) > 0)
    sw.evaluate(f"(async()=>{{try{{await chrome.tabs.remove({tab_id})}}catch(e){{}}}})()")
    for o in opts:
        try:
            CDP(o["webSocketDebuggerUrl"], timeout=10).evaluate("window.close()")
        except Exception:
            pass

    fails = [r for r in RESULTS if not r[1]]
    print(f"=== TOTAL: {len(RESULTS) - len(fails)}/{len(RESULTS)} green ===")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
