// The group-tab page (FR-121): a separate tab that shows a group as a tab parent.
// Harness: jsdom over panel/group-tab.html + a live TreeService behind the bridge
// (same trick as the panel harness, but with the GROUP_TAB bundle).
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { TreeService } from "../../src/bg/treeService.js";
import { fakeChrome } from "../unit/fakes.js";
import { PORT_NAME } from "../../src/shared/protocol.js";
import { bundle, GROUP_TAB, recordBundleManifest } from "../tool/bundle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000, label = "cond") {
  const t0 = Date.now();
  for (;;) { let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout: " + label); await tick(10); }
}

async function makeGroupTab(pre, seed = async () => {}) {
  const chrome = fakeChrome();
  await seed(chrome);
  const svc = new TreeService(chrome, { log: () => {} });
  await svc.ready();
  const groupId = await pre(svc); // the group is created BEFORE the inject: nodeId is read from the hash
  const html = readFileSync(join(HERE, "../../src/panel/group-tab.html"), "utf8");
  const dom = new JSDOM(html, { url: `https://treetab.invalid/panel/group-tab.html#${groupId}`,
    runScripts: "dangerously", pretendToBeVisual: true });
  const win = dom.window;
  if (!win.structuredClone) win.structuredClone = (x) => JSON.parse(JSON.stringify(x));
  const requests = [];
  win.chrome = {
    runtime: { connect: () => makePort() },
    windows: { getCurrent: async () => ({ id: 1 }) },
  };
  function makePort() {
    const listeners = [], dlisteners = [];
    const port = { name: PORT_NAME,
      onMessage: { addListener: (f) => listeners.push(f), removeListener: (f) => {} },
      onDisconnect: { addListener: (f) => dlisteners.push(f), removeListener: () => {} },
      postMessage: async (msg) => {
        requests.push(msg);
        await tick(1);
        let resp;
        try {
          if (msg.m === "Hello") resp = { m: "Snapshot", v: 1, ...svc.snapshot(1) };
          else resp = { m: "Result", id: msg.id, ok: true, data: await svc.handle(msg) };
        } catch (e) { resp = { m: "Result", id: msg.id, ok: false, error: String(e.message) }; }
        if (msg.m !== "Hello") for (const f of [...listeners]) f(resp);
        for (const f of [...listeners]) f(resp);
      },
      disconnect: () => {} };
    svc.onChange = () => {
      const d = { m: "Diff", seq: svc.seq, tree: svc.windowTree(1),
        tabs: svc.live.listForWindow(1), groups: [...svc.live.nativeGroups.values()], windowId: 1 };
      for (const f of [...listeners]) f(d);
    };
    return port;
  }
  const { code, segments } = bundle(GROUP_TAB);
  const URL_ = "treetab-gt://group-tab-bundle.js";
  recordBundleManifest(URL_, segments, { kind: "group-tab" });
  const err = [];
  win.addEventListener("error", (e) => err.push(String(e.message)));
  const s = win.document.createElement("script");
  s.textContent = code + "\n//# sourceURL=" + URL_;
  win.document.body.appendChild(s);
  if (err.length) throw new Error("group-tab script error: " + err.join("; "));
  return { win, doc: win.document, dom, svc, chrome, requests, tick, until,
    cleanup() { svc.onChange = null; dom.window.close(); } };
}

const seed = async (chrome) => {
  for (const [id, url, title] of [[10, "https://a.test/", "A"], [11, "https://b.test/", "B"], [12, "https://c.test/", "C"]])
    chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url, title, active: id === 10,
      pinned: false, audible: false, groupId: -1, status: "complete" });
};

test("FR-121: group-tab renders the title, the counter and the children", async () => {
  const h = await makeGroupTab(async (svc) => {
    const gid = svc.cmdNewGroup({ windowId: 1 });
    svc.cmdSetParent({ tabId: 11, parentId: gid, windowId: 1 });
    svc.cmdSetParent({ tabId: 12, parentId: gid, windowId: 1 });
    return gid;
  }, seed);
  try {
    await until(() => h.doc.querySelectorAll("#list li").length === 2, 2000, "2 children");
    assert.ok(h.doc.querySelector("#title"), "title input exists");
    assert.match(h.doc.querySelector("#count").textContent, /2 tabs/);
    const texts = [...h.doc.querySelectorAll("#list li span")].map((x) => x.textContent);
    assert.deepEqual(texts.sort(), ["B", "C"], "children by titles");
  } finally { h.cleanup(); }
});

test("FR-121: clicking a child -> Activate; renaming -> RenameGroup", async () => {
  const gidRef = {};
  const h = await makeGroupTab(async (svc) => {
    const gid = svc.cmdNewGroup({ windowId: 1 });
    svc.cmdSetParent({ tabId: 11, parentId: gid, windowId: 1 });
    gidRef.v = gid;
    return gid;
  }, seed);
  try {
    await until(() => h.doc.querySelectorAll("#list li").length === 1, 2000, "child rendered");
    h.doc.querySelector("#list li").dispatchEvent(new h.win.MouseEvent("click", { bubbles: true }));
    await until(() => h.requests.some((r) => r.m === "Activate" && r.tabId === 11), 1500, "Activate sent");
    const t = h.doc.querySelector("#title");
    t.value = "Renamed";
    t.dispatchEvent(new h.win.Event("change", { bubbles: true }));
    await until(() => h.requests.some((r) => r.m === "RenameGroup" && r.title === "Renamed" && r.groupId === gidRef.v), 1500, "RenameGroup sent");
  } finally { h.cleanup(); }
});
