// Integration harness for the panel: jsdom + a live TreeService behind a fake runtime port.
// No mock responses: the panel talks through the real bridge protocol to the real
// TreeService on top of fakeChrome — like in the SW, only in a single process.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { TreeService } from "../../src/bg/treeService.js";
import { fakeChrome } from "../unit/fakes.js";
import { PORT_NAME } from "../../src/shared/protocol.js";
import { bundle as mkBundle, PANEL as PANEL_MODS, recordBundleManifest } from "../tool/bundle.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PANEL_HTML = readFileSync(join(HERE, "../../src/panel/panel.html"), "utf8");

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 2000, label = "condition") {
  const t0 = Date.now();
  for (;;) {
    let v; try { v = await fn(); } catch { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + label);
    await tick(10);
  }
}
const keyEv = (k, opts = {}) => Object.assign(
  { key: k, code: "Key" + String(k).toUpperCase(), bubbles: true, cancelable: true }, opts);
const mouseEv = (x, y, opts = {}) => Object.assign(
  { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }, opts);

/**
 * Row keyboard tests need a real "active" tab: the fake chrome.tabs.update does not
 * switch activation, and the panel resolves the current row through tabs.active.
 * Flip the flag, push a Diff and wait for .active to reach the row.
 */
export async function setActive(h, id) {
  for (const t of h.chrome.__tabs.values()) t.active = t.id === id;
  h.svc.live.onActivated(id, 1); // the Diff renders from the service's live cache
  h.broadcast();
  await until(() => h.doc.querySelector("#tree .row.active")?.dataset.id === String(id),
    1500, "row " + id + " active");
}

/**
 * Boots the panel in jsdom with a live backend.
 * @param seed  async (chrome) => creates tabs before the panel starts
 * @param opts  { settings: {...additions to settings.v1}, treeOpts }
 * @returns { win, doc, $, $$, rows, rowOf, svc, chrome, requests, requestsOf,
 *            cleanup, tick, until, keyEv, mouseEv, activateRow, clickEl }
 */
export async function makePanel(seed = async () => {}, opts = {}) {
  const chrome = fakeChrome();
  await seed(chrome);
  if (opts.settings) await chrome.storage.sync.set({ "settings.v1": { ...opts.settings } });
  const svc = new TreeService(chrome, { log: () => {}, ...opts.treeOpts });
  await svc.ready();

  const dom = new JSDOM(PANEL_HTML, {
    url: "https://treetab.invalid/panel/panel.html", // chrome-extension:// = opaque origin for jsdom
    runScripts: "dangerously",
    resources: undefined, // external resources (css) are not loaded
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;
  const treeEl = doc.getElementById("tree");
  treeEl.scrollIntoView = () => {}; // jsdom: no layout

  const requests = []; // {m, ...msg} — every request from the panel to the backend

  // --- chrome API for the panel (port -> svc.handle directly) ---
  const makePort = () => {
    const port = {
      name: PORT_NAME,
      onMessage: { _l: [], addListener(f) { this._l.push(f); }, removeListener(f) { this._l = this._l.filter((x) => x !== f); } },
      onDisconnect: { _l: [], addListener(f) { this._l.push(f); }, removeListener(f) { this._l = this._l.filter((x) => x !== f); } },
      postMessage: () => {},
      disconnect() { livePorts.delete(port); port.onDisconnect._l.forEach((f) => f()); },
    };
    port.postMessage = (msg) => {
      if (msg?.m) requests.push(msg);
      setTimeout(async () => {
        try {
          if (msg.m === "Hello") {
            livePorts.add(port);
            port.onMessage._l.forEach((f) => f({ m: "Snapshot", v: 1, ...svc.snapshot(msg.windowId ?? 1) }));
            return;
          }
          const data = await svc.handle(msg);
          port.onMessage._l.forEach((f) => f({ m: "Result", id: msg.id, ok: true, data }));
        } catch (e) {
          port.onMessage._l.forEach((f) => f({ m: "Result", id: msg.id, ok: false, error: String(e.message || e) }));
        }
      }, 0);
    };
    return port;
  };

  // Diff stream: backend mutations must reach the DOM (like broadcast in sw.js)
  const livePorts = new Set();
  const broadcast = (notification) => {
    const wid = 1;
    for (const port of livePorts) {
      if (notification) { port.onMessage._l.forEach((f) => f({ m: "Notification", ...notification })); continue; }
      port.onMessage._l.forEach((f) => f({ m: "Diff", seq: svc.seq, tree: svc.windowTree(wid),
        tabs: svc.live.listForWindow(wid),
        groups: [...svc.live.nativeGroups.values()].filter((g) => g.windowId === wid),
        settings: svc.settings, windowId: wid }));
    }
  };
  svc.onChange = (windowId, seq, changes, notification) => {
    if (windowId !== undefined && windowId !== 1) return;
    broadcast(notification ? { kind: notification.kind, text: notification.text } : null);
  };

  let connectHook = () => makePort();
  win.chrome = {
    runtime: {
      connect: () => connectHook(),
      openOptionsPage: () => { win.__optionsOpened = (win.__optionsOpened || 0) + 1; },
      getURL: (p) => "https://treetab.invalid/" + p,
    },
    windows: { getCurrent: async () => ({ id: 1 }) },
    tabs: { create: async (props) => { (win.__tabsCreated ||= []).push(props); return { id: 900 + win.__tabsCreated.length, ...props }; } },
    sidePanel: { open: async () => { win.__panelOpened = (win.__panelOpened || 0) + 1; } },
  };
  // environment stubs
  win.HTMLElement.prototype.scrollIntoView = () => {};
  // jsdom knows no DataTransfer/DragEvent — minimal polyfills for HTML5 DnD
  class FDt {
    constructor() { this._m = new Map(); this.effectAllowed = "none"; this.dropEffect = "none"; }
    setData(t, v) { this._m.set(t, String(v)); }
    getData(t) { return this._m.get(t) || ""; }
    get types() { return [...this._m.keys()]; }
    clearData(t) { t ? this._m.delete(t) : this._m.clear(); }
  }
  class FDragEvent extends win.MouseEvent {
    constructor(type, init = {}) { super(type, init); this.dataTransfer = init.dataTransfer || new FDt(); }
  }
  win.DataTransfer = FDt;
  win.DragEvent = FDragEvent;
  // Pointer events (the panel's primary drag engine) + hit testing for jsdom:
  // rows have synthetic geometry y = 10 + 20*i, x in [0,200] — hit-test that.
  doc.elementFromPoint = (x, y) => {
    const rs = [...doc.querySelectorAll("#tree .row")];
    for (let i = 0; i < rs.length; i++) {
      const top = 10 + i * 20;
      if (y >= top && y < top + 20 && x >= 0 && x <= 200) return rs[i];
    }
    return null;
  };
  if (!win.PointerEvent) {
    win.PointerEvent = class FPointerEvent extends win.MouseEvent {
      constructor(type, init = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; this.pointerType = init.pointerType || "mouse"; }
    };
  }
  // jsdom without layout: all rects are zero → drop-mode would compute from clientY dividing by 0.
  // Give rows a deterministic geometry: y = 10 + 20*i, h = 20.
  win.__layoutRows = () => {};
  const proto = win.Element.prototype;
  const origRect = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function () {
    if (this.id === "tree") {
      // the tree container: tall enough for any test list, x in [0,200]
      return { x: 0, y: 0, top: 0, left: 0, right: 200, bottom: 10000, width: 200, height: 10000,
        toJSON() { return this; } };
    }
    if (this.classList && this.classList.contains("row") && this.parentNode) {
      // row i: top = 10 + 20*i (i — ordinal position among .row siblings)
      const sibs = [...this.parentNode.children].filter((c) => c.classList.contains("row"));
      const top = 10 + sibs.indexOf(this) * 20;
      return { x: 0, y: top, top, left: 0, right: 200, bottom: top + 20, width: 200, height: 20,
        toJSON() { return this; } };
    }
    return origRect.call(this);
  };
  // click coordinates: mouseEv itself sets clientY to the center of the target row when a row is passed
  win.__rowRect = (el) => rowY.has(el) ? { top: rowY.get(el), height: 20 } : { top: 5, height: 20 };
  const clip = { _v: "", async readText() { return clip._v; }, async writeText(t) { clip._v = t; } };
  Object.defineProperty(win.navigator, "clipboard", { value: clip, configurable: true });

  // --- inject the panel sources: shared deterministic bundler test/tool/bundle.js.
  //     scripts/coverage.mjs rebuilds the same code with the same maps, so
  //     V8 coverage is attributed to src/* line by line. SELFCHK is false in jsdom
  //     (document.url has no query) — the panel's selfcheck code does not run here. ---
  const PANEL_URL = "https://treetab.invalid/panel-bundle.js";
  const { code: bundleCode, segments } = mkBundle(PANEL_MODS);
  const src = bundleCode
    + "\n;window.__tt = { state, render: () => { rafPending = true; renderNow(); },"
    + " mf: (r) => matchesFilter(r), vr: () => visibleRows(), hm: (r) => hasMatchingDescendant(r) };"
    + "\n//# sourceURL=" + PANEL_URL;
  recordBundleManifest(PANEL_URL, segments, { kind: "panel" });
  const err = [];
  win.addEventListener("error", (e) => err.push(String(e.message)));
  const s2 = doc.createElement("script");
  s2.textContent = src;
  doc.body.appendChild(s2);
  if (err.length) throw new Error("panel script error: " + err.join("; "));

  await until(() => doc.querySelectorAll("#tree .row").length > 0, 3000, "first render");

  const $ = (sel) => doc.querySelector(sel);
  const $$ = (sel) => [...doc.querySelectorAll(sel)];
  const rows = () => $$("#tree .row");
  const rowOf = (id) => $(`#tree .row[data-id="${id}"]`);
  const requestsOf = (m) => requests.filter((r) => r.m === m);
  // return an element that is alive in #tree (after re-renders old nodes are detached —
  // clicking them bubbles nowhere)
  const fresh = (sel) => until(() => {
    const e = doc.querySelector(sel);
    return e && treeEl.contains(e) ? e : false;
  }, 1500, "attached " + sel);
  const clickPart = async (id, sel) => {
    const q = sel ? `.row[data-id="${id}"] ${sel}` : `.row[data-id="${id}"]`;
    await fresh(q);
    for (let i = 0; i < 5; i++) {
      const el = treeEl.querySelector(q);
      if (el && treeEl.contains(el)) { await clickEl(el); return el; }
      await tick(20); // node died between check and click (re-render) — re-read
    }
    throw new Error("element keeps detaching: " + q);
  };
  const clickEl = async (el) => {
    el.dispatchEvent(new win.MouseEvent("pointerdown", mouseEv(10, 10)));
    el.dispatchEvent(new win.MouseEvent("click", mouseEv(10, 10)));
    await tick(0);
  };
  const activateRow = async (id) => {
    await clickEl(rowOf(id));
    await until(() => requestsOf("Activate").some((r) => r.tabId === id), 1000, "Activate " + id);
  };

  return {
    win, doc, $, $$, rows, rowOf, svc, chrome, clip,
    requests, requestsOf, treeEl, injectErrors: () => err, broadcast, fresh, clickPart,
    // deliver an arbitrary backend message (e.g. {m:"ConfirmCloseTree",...}) to the
    // panel exactly like a port message would
    sendToPanel(msg) { for (const port of livePorts) port.onMessage._l.forEach((f) => f(msg)); },
    setConnectHook(fn) { connectHook = fn; },
    killPort() { for (const port of livePorts) { livePorts.delete(port); port.onDisconnect._l.forEach((f) => f()); } },
    cleanup() { dom.window.close(); },
    tick, until, keyEv, mouseEv, clickEl, activateRow,
  };
}

// Synthetic DnD (DragEvent + DataTransfer — jsdom 29 has both).
export async function dnd(h, srcId, dstId, { mode = "into", dt = null } = {}) {
  const { win, rowOf, tick } = h;
  win.__layoutRows();
  let src = rowOf(srcId), dst = rowOf(dstId);
  const dataTransfer = dt || new win.DataTransfer();
  const r = dst.getBoundingClientRect();
  const frac = mode === "into" ? 0.5 : mode === "before" ? 0.1 : 0.9;
  const y = r.top + r.height * frac;
  const mk = (type) => new win.DragEvent(type, {
    bubbles: true, cancelable: true, dataTransfer, clientX: 20, clientY: y,
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    win.__layoutRows();
    src.dispatchEvent(mk("dragstart"));
    await tick(0);
    if (src.classList.contains("dragging")) break;
    // dragstart on a detached row did not reach the container — re-fetch the nodes
    await tick(25);
    src = rowOf(srcId); dst = rowOf(dstId);
    if (attempt === 4) return { mode: "dragstart-lost" };
  }
  dst.dispatchEvent(mk("dragover"));
  await tick(0);
  dst.dispatchEvent(mk("drop"));
  await tick(60); // let the Diff stream repaint the DOM (rAF ~16ms x2), otherwise the next
                 // dnd/click would see stale rows (twisty blank etc.)
  return { mode: dst.dataset.dropmode };
}

// Pointer-engine drag: press on src row, move to the chosen point of dst, release.
// mode: into (centre) | before (top edge) | after (bottom edge).
export async function pdnd(h, srcId, dstId, { mode = "into" } = {}) {
  const { win, rowOf, tick } = h;
  const frac = mode === "into" ? 0.5 : mode === "before" ? 0.1 : 0.9;
  const rowY = (el) => {
    const sibs = [...el.parentNode.children].filter((c) => c.classList.contains("row"));
    return 10 + sibs.indexOf(el) * 20;
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const src = rowOf(srcId), dst = rowOf(dstId);
    const y0 = rowY(src) + 10;
    const y1 = rowY(dst) + 20 * frac;
    const P = (type, x, y) => win.document.dispatchEvent(new win.PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 0, clientX: x, clientY: y }));
    src.dispatchEvent(new win.PointerEvent("pointerdown", {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", button: 0, clientX: 100, clientY: y0 }));
    await tick(0);
    P("pointermove", 100, y0 + 8); // past the 6px threshold
    await tick(0);
    P("pointermove", 100, y1);
    await tick(0);
    const marked = dst.dataset.dropmode;
    P("pointerup", 100, y1);
    await tick(60);
    if (marked) return { mode: marked };
    await tick(25);
  }
  return { mode: "no-drop" };
}

// Drag with an external link (G-07b): text/uri-list without internal dragIds.
export async function dndLink(h, dstId, url, type = "text/uri-list") {
  const { win, rowOf, tick } = h;
  win.__layoutRows();
  const dst = rowOf(dstId);
  const dt = new win.DataTransfer();
  try { dt.setData(type, url); } catch { /* ignore */ }
  if (!dt.types.includes(type)) {
    if (type === "text/plain") return { skipped: true };
    return dndLink(h, dstId, url, "text/plain");
  }
  const r = dst.getBoundingClientRect();
  const y = r.top + r.height * 0.5;
  const mk = (t) => new win.DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 20, clientY: y });
  dst.dispatchEvent(mk("dragover"));
  await tick(0);
  const mode = dst.dataset.dropmode;
  dst.dispatchEvent(mk("drop"));
  await tick(0);
  return { mode };
}

// Context menu: return the item labels.
export function menuLabels(h) {
  return [...h.doc.getElementById("ctxmenu").querySelectorAll(".item")].map((e) => e.textContent);
}
export async function menuClick(h, labelRe) {
  const items = [...h.doc.getElementById("ctxmenu").querySelectorAll(".item")];
  const el = items.find((e) => labelRe.test(e.textContent));
  if (!el) throw new Error("menu item not found: " + labelRe + " in " + items.map((e) => e.textContent));
  await h.clickEl(el);
  return true;
}
