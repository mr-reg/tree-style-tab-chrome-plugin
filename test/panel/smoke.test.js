// Smoke harness: the panel renders via a live TreeService on top of fakeChrome.
import test from "node:test";
import assert from "node:assert/strict";
import { makePanel, until } from "./harness.js";

async function seed3(chrome) {
  for (const [i, u] of ["https://a.ru", "https://b.ru", "https://c.ru"].entries())
    chrome.__tabs.set(10 + i, { id: 10 + i, windowId: 1, index: i, url: u,
      title: "T" + i, active: i === 2, pinned: false, audible: false, muted: false,
      groupId: -1, status: "complete", favIconUrl: "https://x/f.ico" });
}

test("smoke: the panel received a snapshot and rendered 3 rows", async () => {
  const h = await makePanel(seed3);
  try {
    assert.equal(h.rows().length, 3);
    assert.equal(h.$$("#tree .row.active").length, 1);
    assert.ok(h.$$(`.row[data-id="12"] .label`)[0].textContent === "T2");
    assert.ok(h.requestsOf("Hello").length === 1);
  } finally { h.cleanup(); }
});

test("FR-801 (Chromium 145 field bug): after a port break the panel re-sends Hello and pings to keep the SW alive", async () => {
  const h = await makePanel(seed3);
  try {
    assert.equal(h.requestsOf("Hello").length, 1, "one Hello at boot");
    // traffic keep-alive exists: the panel pings through the port (this is what
    // resets the SW idle timer — an open port alone does NOT since Chrome 114)
    h.win.__ttKeepAlive();
    await until(() => h.requestsOf("Ping").length >= 1, 1500, "Ping traffic");
    // simulate the SW dying and the port breaking: the bridge reconnects, and the
    // NEW port must re-announce itself (Hello) — otherwise the woken SW has no
    // port registered and live broadcasts are lost forever (the "tree freezes" bug)
    h.killPort();
    await until(() => h.requestsOf("Hello").length >= 2, 3000, "Hello after reconnect");
    // and the fresh port must render again (Snapshot flows after Hello)
    await until(() => h.treeEl.querySelectorAll(".row").length > 0, 2000, "rows after reconnect");
  } finally { h.cleanup(); }
});
