import sys, time
sys.path.insert(0, 'test/e2e')
from wdriver import Helium

h = Helium(headless=True)
d = h.driver
d.get(f"{h.base}/alpha.html")
time.sleep(0.8)
d.get(f"chrome-extension://{h.ext_id}/panel/panel.html")
time.sleep(1.5)
b_id = d.execute_async_script(
    "const cb=arguments[arguments.length-1];chrome.tabs.query({},ts=>cb(ts.find(t=>t.url.includes('alpha')).id))")
c_id = d.execute_async_script(
    "const cb=arguments[arguments.length-1];"
    "chrome.tabs.create({url:arguments[0],openerTabId:arguments[1],active:false},t=>cb(t.id))",
    f"{h.base}/bravo.html", b_id)
time.sleep(2)
print('tabs:', d.execute_async_script(
    "const cb=arguments[arguments.length-1];chrome.tabs.query({},ts=>cb(ts.map(t=>({id:t.id,u:t.url.slice(0,40),opener:t.openerTabId||null}))))"))
# store: parentId of the new tab
snap = d.execute_async_script(
    "const cb=arguments[arguments.length-1];chrome.runtime.sendMessage({m:'ExportSession'},r=>cb(r.data))")
import json
j = json.loads(snap)
nodes = [n for w in j.get("windows", []) for n in w.get("nodes", [])]
for n in nodes:
    print('node', n.get("id"), (n.get("url") or "")[-14:], 'parent=', n.get("parentId"))
print('settings treatOpenedTabsAsChildren:', d.execute_async_script(
    "const cb=arguments[arguments.length-1];chrome.storage.sync.get('settings.v1',o=>cb((o['settings.v1']||{}).treatOpenedTabsAsChildren))"))
h.close()
