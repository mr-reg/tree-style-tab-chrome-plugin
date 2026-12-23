# GUI Helium demo with WORKING network, launched via chromedriver (the only
# reliable way for a GUI Helium from an agent session — direct exec gives
# about:blank/no network). Keeps the session alive so the user can test by hand.
import sys, time, json, urllib.request
sys.path.insert(0, "/home/re9/dev/tree-style-tab-chrome-plugin/test/e2e")
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service

DIST = "/home/re9/dev/tree-style-tab-chrome-plugin/dist"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 14596

# Chrome keeps the service worker script cached in the profile when an unpacked
# extension is re-supplied via --load-extension: pages reload fresh bytes from
# disk but the SW can keep serving OLD code (panel new + SW old = user-visible
# "the fix doesn't take"). Wipe the SW storage so the worker always comes from
# the current dist. (2026-12-18: this stale SW ate the reparent fix twice.)
import glob, shutil
prof = "/tmp/tt-wave"
for d in glob.glob(prof + "/*/Service Worker") + glob.glob(prof + "/*/blob_storage"):
    shutil.rmtree(d, ignore_errors=True)

o = Options()
o.binary_location = "/opt/helium/helium"
o.add_argument(f"--remote-debugging-port={PORT}")
o.add_argument("--remote-allow-origins=*")
o.add_argument("--user-data-dir=/tmp/tt-wave")
o.add_argument(f"--load-extension={DIST}")
o.add_argument("--no-first-run")
o.add_argument("--no-default-browser-check")
o.add_argument("--disable-sync")
o.add_argument("--window-size=1280,900")
o.add_argument("--window-position=100,80")
o.add_experimental_option("excludeSwitches", ["enable-automation"])

svc = Service(executable_path="/opt/helium/chromedriver", log_output="/tmp/tt-cd.log")
d = webdriver.Chrome(service=svc, options=o)
d.set_page_load_timeout(30)
d.get("https://example.com/")
time.sleep(2)
print("network check:", d.current_url[:50], "|", d.title[:40], flush=True)
d.get("https://duckduckgo.com/?q=tree+tabs")
time.sleep(3)
print("ddg:", d.title[:60], flush=True)
# park on a neutral page so the user starts clean
d.get("https://duckduckgo.com/")
print("READY on port", PORT, flush=True)
while True:  # keep the driver (and thus the window) alive
    time.sleep(5)
