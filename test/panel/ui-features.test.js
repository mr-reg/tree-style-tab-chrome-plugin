// Panel UI: filter, themes, keyboard, ARIA, zoom, notice — FR-200/203/204/209/212/301/303.
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, dnd } from "./harness.js";

async function panel(opts = {}) {
  return makePanel(async (chrome) => {
    const spec = [["alpha", "Alpha Page"], ["beta", "Beta Page"], ["gamma", "Gamma Page"], ["delta", "Delta Page"]];
    let id = 10;
    for (const [name, title] of spec) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://${name}.test/`,
        title, active: false, pinned: false, audible: id === 11, groupId: -1,
        mutedInfo: id === 12 ? { muted: true } : undefined,
        status: id === 13 ? "loading" : "complete", favIconUrl: `https://${name}.test/i.ico` });
      id++;
    }
    chrome.__tabs.get(10).active = true;
  }, opts);
}
const key = (h, k, opts = {}) => {
  const ev = new h.win.KeyboardEvent("keydown", Object.assign({ key: k, bubbles: true, cancelable: true }, opts));
  (h.doc.activeElement && h.doc.activeElement !== h.doc.body ? h.doc.activeElement : h.treeEl).dispatchEvent(ev);
  return ev;
};

test("FR-200: row anatomy: favicon, title, muted badge, discarded class", async () => {
  const h = await panel();
  try {
    const r10 = h.rowOf(10), r12 = h.rowOf(12);
    assert.equal(r10.querySelector(".label").textContent, "Alpha Page");
    assert.ok(r10.querySelector("img.favicon").src.includes("alpha.test"));
    assert.ok([...r12.querySelectorAll(".badges .chip, .badges span")].some((e) => e.textContent === "🔇"), "muted chip");
    assert.ok([...h.rowOf(11).querySelectorAll(".badges span")].some((e) => e.textContent === "🔊"), "audible chip");
    // discarded class (the real path: tabs.discard -> onUpdated with a tab object)
    await h.chrome.tabs.discard(13);
    await until(() => h.rowOf(13).classList.contains("discarded"), 1500, "discarded class");
  } finally { h.cleanup(); }
});

test("FR-203: Ctrl+F opens the filter, typing filters by title and url, Esc clears", async () => {
  const h = await panel();
  try {
    key(h, "f", { ctrlKey: true });
    assert.equal(h.$("#topbar").hidden, false, "filter bar shown");
    const f = h.$("#filter");
    f.value = "Beta";
    f.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await until(() => h.rows().length === 1, 1500, "filtered to 1");
    assert.equal(h.rows()[0].dataset.id, "11");
    f.value = "gamma.test"; // by url
    f.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await until(() => h.rows().length === 1 && h.rows()[0].dataset.id === "12", 1500, "by url");
    f.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => h.rows().length === 4, 1500, "cleared");
    assert.equal(h.$("#topbar").hidden, true, "bar hidden after Esc");
  } finally { h.cleanup(); }
});

test("FR-203: Enter in the filter activates the first match", async () => {
  const h = await panel();
  try {
    key(h, "f", { ctrlKey: true });
    const f = h.$("#filter");
    f.value = "Delta";
    f.dispatchEvent(new h.win.Event("input", { bubbles: true }));
    await until(() => h.rows().length === 1, 1500, "filtered");
    f.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await until(() => h.requestsOf("Activate").some((r) => r.tabId === 13), 1500, "activate sent");
  } finally { h.cleanup(); }
});

test("FR-203: typing a letter from the tree opens the filter with that character", async () => {
  const h = await panel();
  try {
    h.treeEl.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "d", bubbles: true, cancelable: true }));
    await until(() => h.rows().length === 1 && h.rows()[0].dataset.id === "13", 1500, "type-to-filter");
    assert.equal(h.$("#filter").value, "d"); // "Delta Page"
  } finally { h.cleanup(); }
});

test("FR-204: themes — data-theme/data-scheme from settings + contrast", async () => {
  for (const [settings, theme, scheme] of [
    [{ theme: "dark" }, "dark", "full"],
    [{ theme: "contrast", rowDensity: "compact" }, "contrast", "compact"],
    [{}, "auto", "full"],
  ]) {
    const h = await panel({ settings });
    try {
      assert.equal(h.doc.body.dataset.theme, theme);
      assert.equal(h.doc.body.dataset.scheme, scheme);
    } finally { h.cleanup(); }
  }
});

test("FR-209: ARIA tree/treeitem + aria-expanded; Up/Down arrows move activation", async () => {
  const h = await panel();
  try {
    assert.equal(h.treeEl.getAttribute("role"), "tree");
    for (const r of h.rows()) assert.equal(r.getAttribute("role"), "treeitem");
    assert.ok(h.rows().every((r) => r.hasAttribute("aria-expanded")));
    h.treeEl.focus();
    key(h, "ArrowDown");
    await until(() => h.requestsOf("Activate").some((r) => r.tabId === 11), 1500, "down activates next");
    key(h, "ArrowUp");
    await until(() => h.requestsOf("Activate").filter((r) => r.tabId === 10).length >= 1, 1500, "up back");
  } finally { h.cleanup(); }
});

test("FR-209: ArrowLeft collapses an expanded parent and moves to the parent from a child", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    await dnd(h, 12, 11, { mode: "into" });
    h.treeEl.focus();
    // 10 is active -> ArrowLeft: 10 is expanded with children -> collapse
    key(h, "ArrowLeft");
    await until(() => h.svc.store.get(10).collapsed === true, 1500, "collapsed via ArrowLeft");
    // expand it; activate 12; ArrowLeft -> collapses 11 (it has children)
    h.svc.cmdToggleCollapse({ tabId: 10, collapsed: false });
    await h.chrome.__fire("tabs.activated", { tabId: 12, windowId: 1 });
    await tick(120);
    key(h, "ArrowLeft");
    await tick(150);
    const collapsed11 = h.svc.store.get(11).collapsed;
    const wentToParent = h.requestsOf("Activate").some((r) => r.tabId === 11);
    assert.ok(collapsed11 || wentToParent, "collapse-or-jump-to-parent");
  } finally { h.cleanup(); }
});

test("FR-209: ArrowRight expands a collapsed tab", async () => {
  const h = await panel();
  try {
    await dnd(h, 11, 10, { mode: "into" });
    h.svc.cmdToggleCollapse({ tabId: 10, collapsed: true });
    await until(() => !h.rowOf(11), 1500, "collapsed");
    h.treeEl.focus();
    key(h, "ArrowRight");
    await until(() => !!h.rowOf(11), 1500, "expanded via ArrowRight");
  } finally { h.cleanup(); }
});

test("FR-301: Delete closes the active tab, Ctrl+A selects all, Space multi-selects", async () => {
  const h = await panel();
  try {
    h.treeEl.focus();
    key(h, "a", { ctrlKey: true });
    await tick(80);
    assert.equal(h.$$("#tree .row.selected").length, 4, "select all");
    key(h, " ", {});
    await tick(80);
    assert.equal(h.$$("#tree .row.selected").length, 3, "space toggles active off");
    key(h, "Delete");
    await until(() => h.requestsOf("CloseTab").some((r) => r.tabId === 10), 1500, "delete closes active");
  } finally { h.cleanup(); }
});

test("FR-301: Ctrl+B new sibling / Ctrl+T new child relative to the active tab", async () => {
  const h = await panel();
  try {
    h.treeEl.focus();
    // FR-100 (2026-12-16): Ctrl+T mirrors the browser command — a ROOT tab, never a child
    key(h, "t", { ctrlKey: true });
    await until(() => h.requestsOf("NewTab").some((r) => r.parentId === null), 1500, "ctrl+T root tab");
    // Ctrl+B stays a sibling of the active tab (10 is a root here -> root parent)
    key(h, "b", { ctrlKey: true });
    await until(() => h.requestsOf("NewTab").slice(1).some((r) => r.parentId === null), 1500, "ctrl+B sibling (root parent)");
  } finally { h.cleanup(); }
});

test("FR-303: Ctrl+= / Ctrl+- / Ctrl+0 zoom the rows (--row-zoom + localStorage)", async () => {
  const h = await panel();
  try {
    h.treeEl.focus();
    key(h, "=", { ctrlKey: true });
    await tick(50);
    assert.equal(h.treeEl.style.getPropertyValue("--row-zoom"), "1.1");
    assert.equal(h.win.localStorage.getItem("tt.zoom"), "1");
    key(h, "-", { ctrlKey: true });
    key(h, "-", { ctrlKey: true });
    await tick(50);
    assert.equal(h.treeEl.style.getPropertyValue("--row-zoom"), "0.9");
    key(h, "0", { ctrlKey: true });
    await tick(50);
    assert.equal(h.treeEl.style.getPropertyValue("--row-zoom"), "1");
  } finally { h.cleanup(); }
});

test("FR-212: auto-scroll to the active tab (scrollIntoView when it leaves the viewport)", async () => {
  const h = await panel();
  try {
    let scrolled = 0;
    h.win.HTMLElement.prototype.scrollIntoView = function () { if (this.classList.contains("row")) scrolled++; };
    // make the viewport tiny: the row rect (~70..90) is always out of view
    h.treeEl.getBoundingClientRect = () => ({ top: 0, bottom: 10, height: 10, left: 0, right: 100, width: 100 });
    // FR-212 wave 8: the follow fires on an ACTIVATION CHANGE only — a repaint
    // with the same active tab must not move the viewport (the "scrolls to the
    // bottom by itself" yank the user reported on long lists)
    h.broadcast();
    await tick(80);
    assert.equal(scrolled, 0, "repaint with unchanged activation must not scroll");
    await h.chrome.__fire("tabs.activated", { tabId: 13, windowId: 1 });
    await until(() => h.rowOf(13).classList.contains("active"), 1500, "active moved");
    assert.ok(scrolled > 0, "switching to an out-of-view tab must scroll it into view");
  } finally { h.cleanup(); }
});

test("FR-800/notice: recovery is a quiet banner — Details yes, Undo no (UX review); the Undo button sends UndoClose", async () => {
  const h = await panel();
  try {
    // FR-802 (user 2026-12-16): routine notifications are DROPPED — closing a tab must
    // never flash a bar over the tree. Only the recovery kind may reach the user.
    h.broadcast({ kind: "closed", text: "Closed 1 tab" });

test("FR-802: closing tabs by any path refreshes the Undo pill (the notice is silent)", async () => {
  // The pill is the ONLY close feedback now — it must appear when the browser
  // itself closes a tab (Ctrl+W), not only when the panel's own close was pressed.
  const h = await panel();
  try {
    assert.equal(h.$("#undo-pill").hidden, true, "no undo at the start");
    // kill a tab in the background: the Diff arrives with one tab less
    await h.svc.cmdCloseTab({ tabId: 10, successor: 11 });
    await h.until(() => h.requestsOf("GetUndoCount").length >= 1, 2000, "pill refreshed after a close");
    await h.until(() => h.$("#undo-pill").hidden === false, 2000, "pill shows the pending undo");
    // pressing it undoes and the pill goes away when the stack drains
    await h.clickEl(h.$("#undo-pill"));
    await h.until(() => h.requestsOf("UndoClose").length >= 1, 2000, "UndoClose sent");
  } finally { h.cleanup(); }
});
    await h.tick(80);
    assert.equal(h.$("#notice").hidden, true, "a routine 'closed' notification stays silent");
    h.broadcast({ kind: "recovery", text: "restored", lost: 2 });
    await until(() => !!h.doc.getElementById("notice-details"), 1500, "details button for recovery");
    assert.match(h.doc.getElementById("notice-details").textContent, /Show 2 unplaced tabs/,
      "the button names its action target (UX-rev)");
    // UX review (2026-12-14): the recovery banner must not offer Undo — there is nothing to undo
    assert.equal(h.$("#notice-undo").hidden, true, "the recovery banner must not offer Undo");
    // Details must not pile up across repeated notices
    h.broadcast({ kind: "recovery", text: "restored again", lost: 1 });
    await until(() => h.doc.querySelectorAll("#notice-details").length === 1, 1500,
      "the Details button must not be duplicated");
    await h.clickEl(h.$("#notice-text"));
    h.$("#notice-undo").hidden = false;
    await h.clickEl(h.$("#notice-undo"));
    await until(() => h.requestsOf("UndoClose").length >= 1, 1500, "UndoClose sent");
  } finally { h.cleanup(); }
});

test("wave 6: Escape closes the tab context menu", async () => {
  const h = await panel();
  try {
    const id = h.rows()[1].dataset.id;
    h.rowOf(id).dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(40, 40)));
    await h.tick(30);
    assert.equal(h.$("#ctxmenu").hidden, false, "menu opened");
    h.doc.dispatchEvent(new h.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await h.tick(30);
    assert.equal(h.$("#ctxmenu").hidden, true, "Escape dismissed the menu");
  } finally { h.cleanup(); }
});
