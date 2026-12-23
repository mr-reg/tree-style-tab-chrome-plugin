// FR-212 wave 8 (user 2026-12-17: "a long tree always scrolls to the bottom,
// no matter which tab is selected") + FR-118 wave 8 (user: "closing a tree with
// children silently is surprising — Firefox asks").
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until, tick, menuLabels, menuClick } from "./harness.js";

// 12 roots: tab 15 is active (row 5, mid-list); everything fits, nothing scrolls.
async function panel(settings = {}, confirms = []) {
  const h = await makePanel(async (chrome) => {
    for (let id = 10; id <= 21; id++) {
      chrome.__tabs.set(id, { id, windowId: 1, index: id - 10, url: `https://t${id}.test/`,
        title: `t${id}`, active: id === 15, pinned: false, audible: false, muted: false,
        groupId: -1, status: "complete", favIconUrl: "" });
    }
  }, { settings });
  const answers = [...confirms];
  const log = [];
  h.win.confirm = (msg) => { log.push(msg); return answers.length ? answers.shift() : true; };
  // jsdom has no layout: fake a 12-row list, 20px rows, a 60px viewport. Row N
  // starts at N*20 in the row array; the ACTIVE row follows data-order, so row 5
  // (tab 15) sits at y=100 — always below the 60px fold. The scroll recorder
  // treats "scrollTop stays pinned just above the active row" as "followed".
  h.win.getComputedStyle = (el) => el === h.treeEl ? { opacity: "1" } : {};
  // fake a SHORT viewport: the tree shows y in [0, 60]; a 20px row at rank r is
  // visible iff r*20 < 60. scrollIntoView behaves like the browser: bring the
  // element fully into the 60px window (block: nearest).
  h.treeEl.getBoundingClientRect = () => ({ top: 0, left: 0, right: 200, bottom: 60, height: 60, width: 200 });
  h.win.HTMLElement.prototype.scrollIntoView = function () {
    const rows = [...h.treeEl.querySelectorAll(".row")];
    const rank = rows.indexOf(this);
    if (rank < 0) return;
    const top = rank * 20, bottom = top + 20;
    const st = h.treeEl.scrollTop || 0;
    if (bottom > st + 60) h.treeEl.scrollTop = bottom - 60;
    else if (top < st) h.treeEl.scrollTop = top;
  };
  const followState = () => {
    const active = h.treeEl.querySelector(".row.active");
    const rows = [...h.treeEl.querySelectorAll(".row")];
    const rank = active ? rows.indexOf(active) : -1;
    return { st: h.treeEl.scrollTop || 0, rank, vh: 60 };
  };
  return { h, log, followState };
}
const menu = async (h, id) => {
  h.rowOf(id).dispatchEvent(new h.win.MouseEvent("contextmenu", h.mouseEv(30, 30)));
  await h.tick(20);
};

test("FR-212: a repaint with an UNCHANGED active row must not touch scrollTop (the 'scrolls to the bottom' yank)", async () => {
  const { h, followState } = await panel();
  try {
    h.win.__layoutRows();
    await tick(20);
    h.treeEl.scrollTop = 0;
    const before = followState();
    assert.ok(before.rank > 0 && before.rank * 20 + 20 > before.vh,
      "precondition: the active row must be out of the fake viewport (else the test proves nothing)");
    // an unrelated update repaints: collapse some OTHER tab (a real backend
    // mutation -> Diff -> panel repaint; nothing about activation changed)
    h.svc.cmdToggleCollapse({ tabId: 19, collapsed: true });
    await until(() => h.rows().length >= 10 && JSON.stringify(h.svc.store.get(19)) .includes("collapsed"), 1500, "collapse repaint");
    await tick(30);
    assert.equal(h.treeEl.scrollTop, 0,
      "the viewport was dragged away by a repaint that changed nothing about activation");
    // and the yank must still happen when activation CHANGES (Ctrl+Tab case)
    h.svc.live.tabs.get(15).active = false;
    h.svc.live.tabs.get(21).active = true;
    h.broadcast();
    await until(() => !!h.rowOf(21)?.classList.contains("active"), 1500, "activation repaint");
    const s = followState();
    assert.ok(s.st > 0, `switching to an out-of-view row must scroll it into view, scrollTop=${s.st}`);
  } finally { h.cleanup(); }
});

test("FR-118: closing a subtree with children always asks, and counts the children", async () => {
  const { h, log } = await panel({}, [true]);
  try {
    // make 16 and 17 children of 12
    h.chrome.__tabs.get(16).openerTabId = 12;
    h.chrome.__tabs.get(17).openerTabId = 12;
    h.svc.store.get(16).parentId = 12;
    h.svc.store.get(17).parentId = 12;
    h.broadcast();
    await until(() => h.rowOf(12)?.querySelector(".twisty")?.classList.contains("open") !== undefined, 1000, "repaint");
    await menu(h, 12);
    const labels = menuLabels(h);
    const item = labels.find((l) => /Close subtree/.test(l));
    assert.ok(item, `subtree menu item must show its size: ${labels.join(" | ")}`);
    assert.match(item, /\(3 tabs\)/, "2 children + the tab itself");
    await menuClick(h, /Close subtree/);
    await until(() => h.requestsOf("CloseTree").some((r) => r.confirmed), 1500, "confirmed CloseTree");
    assert.equal(log.length, 1, `expected exactly one confirm, got ${JSON.stringify(log)}`);
    assert.match(log[0], /tab and 2 tabs opened from it/, `confirm text: ${log[0]}`);
  } finally { h.cleanup(); }
});

test("FR-118: declining the subtree question closes NOTHING", async () => {
  const { h } = await panel({}, [false]);
  try {
    h.chrome.__tabs.get(16).openerTabId = 12;
    h.svc.store.get(16).parentId = 12;
    h.broadcast();
    await tick(30);
    await menu(h, 12);
    await menuClick(h, /Close subtree/);
    await tick(120);
    assert.deepEqual(h.requestsOf("CloseTree"), [], "a declined question must send no command");
  } finally { h.cleanup(); }
});

test("FR-118: ConfirmCloseTree from the native tab menu asks the panel; yes -> closes, no -> nothing", async () => {
  const { h, log } = await panel({}, [true, false]);
  try {
    h.sendToPanel({ m: "ConfirmCloseTree", tabId: 12, kids: 3 });
    await until(() => h.requestsOf("CloseTree").some((r) => r.confirmed), 1500, "confirmed close via native-menu question");
    assert.match(log[0], /tab and 3 tabs opened from it/, `question text: ${log[0]}`);
    // the second delivered question is answered NO: no further command may leave
    h.sendToPanel({ m: "ConfirmCloseTree", tabId: 13, kids: 1 });
    await tick(120);
    assert.equal(log.length, 2, "the declined question must still have been asked");
    assert.equal(h.requestsOf("CloseTree").length, 1, "a declined native-menu question sends nothing");
  } finally { h.cleanup(); }
});

// FR-118 wave 8 (user, second refinement): the X follows VISIBILITY.
test("FR-118: X on an EXPANDED row with children closes only that tab, silently (children re-parent)", async () => {
  const { h, log } = await panel();
  try {
    h.svc.store.get(11).parentId = 10;
    h.svc.store.get(12).parentId = 10; // two visible children of 10
    h.broadcast();
    await until(() => { const tw = h.rowOf(10)?.querySelector(".twisty");
      return tw && !tw.classList.contains("blank") && tw.textContent === "\u25bc"; }, 1500, "expanded row 10");
    h.treeEl.querySelector('[data-id="10"] .close').dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(5, 5)));
    await until(() => h.requestsOf("CloseTab").some((r) => r.tabId === 10), 1500, "CloseTab 10");
    assert.equal(log.length, 0, "an expanded row must close WITHOUT any question");
    assert.deepEqual(h.requestsOf("CloseTree"), [], "expanded X must not touch the tree");
  } finally { h.cleanup(); }
});

test("FR-118: X on a COLLAPSED row with children asks and closes the whole tree; declining closes nothing", async () => {
  const { h, log } = await panel({}, [true, false]);
  try {
    h.svc.store.get(11).parentId = 10;
    h.svc.store.get(12).parentId = 10;
    h.svc.cmdToggleCollapse({ tabId: 10, collapsed: true });
    h.broadcast();
    await until(() => JSON.stringify(h.svc.store.get(10)).includes("collapsed"), 1500, "collapsed 10");
    const x = () => h.treeEl.querySelector('[data-id="10"] .close').dispatchEvent(new h.win.MouseEvent("click", h.mouseEv(5, 5)));
    x();
    await until(() => h.requestsOf("CloseTree").some((r) => r.confirmed), 1500, "collapsed X -> confirmed CloseTree");
    assert.match(log[0], /collapsed with 2 tabs inside/, `collapsed X question: ${log[0]}`);
    // second attempt: answer NO -> no further command
    x();
    await tick(120);
    assert.equal(log.length, 2, "declining still asked the question");
    assert.equal(h.requestsOf("CloseTree").length, 1, "a declined collapsed-X question sends nothing");
  } finally { h.cleanup(); }
});
