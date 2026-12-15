// Probe panel: prints the API-probe result and offers a retry button.
import { report, probe } from "./probe.js";

const out = document.getElementById("out");
const btn = document.getElementById("again");
function show(r) { out.textContent = JSON.stringify(r, null, 1); }
async function run() {
  out.textContent = "probing…";
  show(await report("panel"));
}
btn.addEventListener("click", run);
(async () => {
  const stored = (await chrome.storage.local.get("probeResults")).probeResults;
  show(stored || (await probe()));
  if (!stored) run();
})();
