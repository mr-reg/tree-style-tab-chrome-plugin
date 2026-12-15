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
