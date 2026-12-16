// options/options.js — direct work with storage.sync (settings pattern: 05 §5.5).
import { mergeSettings, DEFAULTS } from "../shared/config.js";

const els = [...document.querySelectorAll("[data-key]")];
const status = document.getElementById("status");

async function load() {
  const raw = await chrome.storage.sync.get("settings.v1");
  const s = mergeSettings(raw["settings.v1"]);
  for (const el of els) bind(el, getIn(s, el.dataset.key), el.type === "checkbox" ? "checked" : "value");
  // UX-rev: autoPin.exclude — an array, wired manually
  const ex = document.getElementById("auto-pin-exclude");
  if (ex) ex.value = (s.autoPin?.exclude || []).join(", ");
  syncMasters();
}
function getIn(obj, path) { return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj); }
function setIn(obj, path, v) {
  const keys = path.split("."); const last = keys.pop();
  let o = obj; for (const k of keys) { o[k] ??= {}; o = o[k]; }
  o[last] = v;
}
function bind(el, v, prop) { if (v !== undefined) el[prop] = v; }

// UX-rev 2026-12: empty number ≠ "collapse everything" — we clamp to the control's minimum
function readValue(el) {
  if (el.type === "checkbox") return el.checked;
  if (el.type === "number") {
    const n = Number(el.value);
    const min = Number(el.min);
    const val = Number.isFinite(n) ? n : Number.isFinite(min) ? min : 0;
    return Number.isFinite(min) ? Math.max(min, val) : val;
  }
  return el.value;
}

for (const el of els) {
  el.addEventListener("change", async () => {
    const raw = await chrome.storage.sync.get("settings.v1");
    const s = mergeSettings(raw["settings.v1"]);
    setIn(s, el.dataset.key, readValue(el));
    await chrome.storage.sync.set({ "settings.v1": s });
    if (el.type === "number") await load(); // a clamp may have applied
    syncMasters();
    flash("Saved");
  });
}

// UX-rev 2026-12: a disabled master toggle dims its section's child fields —
// you shouldn't spend half an hour configuring something that affects nothing
function syncMasters() {
  for (const fs of document.querySelectorAll("fieldset[data-master]")) {
    const cb = document.querySelector(`[data-key="${fs.dataset.master}"]`);
    if (!cb) continue;
    fs.classList.toggle("disabled-sec", !cb.checked);
    for (const inner of fs.querySelectorAll("input,select")) {
      if (inner !== cb) inner.tabIndex = cb.checked ? 0 : -1;
    }
  }
}
document.addEventListener("change", (e) => { if (e.target?.dataset?.key) syncMasters(); });

document.getElementById("auto-pin-exclude")?.addEventListener("change", async (e) => {
  const raw = await chrome.storage.sync.get("settings.v1");
  const s = mergeSettings(raw["settings.v1"]);
  s.autoPin.exclude = e.target.value.split(",").map((x) => x.trim()).filter(Boolean);
  await chrome.storage.sync.set({ "settings.v1": s });
  flash("Saved");
});

document.getElementById("export").addEventListener("click", async () => {
  const resp = await chrome.runtime.sendMessage({ m: "ExportSession" });
  const blob = new Blob([resp.data], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `treetab-session-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  flash("Exported");
});
document.getElementById("import").addEventListener("click", () => document.getElementById("file").click());
document.getElementById("file").addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const text = await f.text();
  const merge = document.getElementById("import-merge")?.checked === true;
  const resp = await chrome.runtime.sendMessage({ m: "ImportSession", json: text, merge });
  flash(resp.ok ? (merge ? "Merged into current tree" : "Imported — restart browser to apply")
                : "Import failed: " + resp.error);
});

// ——— shortcuts view (FR-304) ———
// UX-rev 2026-12: human-readable command names instead of raw manifest descriptions
const CMD_NAMES = {
  "toggle-collapse": "Collapse/expand the subtree of the active tab",
  "new-tree-tab": "New tab inside the selected group",
  "undo-close": "Undo closing a subtree",
  "_execute_action": "Open/close the side panel",
  "collapse-others": "Collapse all other branches",
  "close-tree": "Close the subtree of the active tab",
  "detach-tree": "Move the active tab (with its subtree) to a new window",
  "detach-subtree": "Release the subtree to the top level of a new window",
  "cycle-native-group": "Collapse/expand the native group of the active tab",
};
(async () => {
  const tb = document.querySelector("#shortcuts tbody");
  if (!chrome.commands?.getAll || !tb) return;
  const cmds = await chrome.commands.getAll();
  for (const c of cmds) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td style="padding:3px 14px 3px 0">${CMD_NAMES[c.name] || c.description || c.name}</td>` +
      `<td style="padding:3px 0"><code>${c.shortcut || "— not assigned —"}</code></td>`;
    tb.appendChild(tr);
  }
})();
document.getElementById("open-shortcuts")?.addEventListener("click", () => {
  chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
});

// ——— settings export/import/restore (FR-304) ———
document.getElementById("export-settings")?.addEventListener("click", async () => {
  const raw = await chrome.storage.sync.get("settings.v1");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(raw["settings.v1"], null, 1)], { type: "application/json" }));
  a.download = `treetab-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click(); flash("Settings exported");
});
document.getElementById("import-settings")?.addEventListener("click", () => document.getElementById("file-settings").click());
document.getElementById("file-settings")?.addEventListener("change", async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const obj = JSON.parse(await f.text());
    const merged = mergeSettings(obj); // invalid keys are dropped
    await chrome.storage.sync.set({ "settings.v1": merged });
    flash("Settings imported"); await load();
  } catch { flash("Bad settings file"); }
});
document.getElementById("restore-defaults")?.addEventListener("click", async () => {
  if (!window.confirm("Reset all TreeTab settings to their defaults? Your tabs are not affected.")) return;
  await chrome.storage.sync.set({ "settings.v1": structuredClone(DEFAULTS) });
  flash("Settings reset to defaults"); await load();
});

// ——— debug logs (FR-211) ———
document.getElementById("logs")?.addEventListener("click", async () => {
  const box = document.getElementById("logbox");
  const resp = await chrome.runtime.sendMessage({ m: "GetLogs" });
  box.style.display = box.style.display === "none" ? "block" : "none";
  box.textContent = (resp?.data || []).map((e) =>
    `${new Date(e.t).toISOString().slice(11, 19)} ${e.level} ${e.msg}`).join("\n") || "(no logs yet)";
});

let statusTimer;
function flash(text) {
  status.textContent = text;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => (status.textContent = ""), 3000);
}
load();

// FR-705: About section — version from the manifest, changelog ships in the package
{
  const ver = document.getElementById("version");
  const link = document.getElementById("changelog-link");
  if (ver && chrome.runtime?.getManifest) ver.textContent = "v" + chrome.runtime.getManifest().version;
  link?.addEventListener("click", async (e) => {
    e.preventDefault();
    const box = document.getElementById("changelog-box");
    if (!box.hidden) { box.hidden = true; return; }
    if (!box.textContent) {
      try { box.textContent = await (await fetch(chrome.runtime.getURL("CHANGELOG.md"))).text(); }
      catch { box.textContent = "Changelog unavailable."; }
    }
    box.hidden = false;
    box.scrollIntoView({ block: "nearest" });
  });
}
