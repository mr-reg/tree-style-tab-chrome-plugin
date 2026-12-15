// panel/group-tab.html — parent tab (TST A7/FR-121): shows a group as a tab
// and its children; a click activates a child; renaming — RenameGroup.
import { createBridge, PORT_NAME } from "../shared/bridge.js";

const nodeId = Number(decodeURIComponent(location.hash.slice(1)));
const titleEl = document.getElementById("title");
const listEl = document.getElementById("list");
const countEl = document.getElementById("count");

let state = { tree: null, tabs: [], windowId: null };
let nodeById = new Map(), kidsOf = new Map();

const bridge = createBridge(() => chrome.runtime.connect({ name: PORT_NAME }), (msg) => {
  if (msg.m === "Snapshot" || msg.m === "Diff") {
    state.tree = msg.tree; state.tabs = msg.tabs; state.windowId = msg.windowId ?? state.windowId;
    rebuild(); render();
  }
});
bridge.connect();
(async () => {
  let windowId = null;
  try { windowId = (await chrome.windows.getCurrent()).id; } catch {}
  bridge.send({ m: "Hello", v: 1, windowId, panelId: "grouptab" + nodeId });
})();

function req(m) { return bridge.request({ ...m }); }

function rebuild() {
  nodeById = new Map(state.tree.nodes.map((n) => [n.id, n]));
  kidsOf = new Map();
  for (const n of state.tree.nodes) {
    const k = n.parentId ?? null;
    if (!kidsOf.has(k)) kidsOf.set(k, []);
    kidsOf.get(k).push(n.id);
  }
  for (const arr of kidsOf.values()) arr.sort((a, b) => (nodeById.get(a).ordinal ?? 0) - (nodeById.get(b).ordinal ?? 0));
}

function render() {
  const node = nodeById.get(nodeId);
  const tab = state.tabs.find((t) => t.id === nodeId);
  if (!node) { document.body.textContent = "This group no longer exists."; return; }
  const kids = (kidsOf.get(nodeId) || []).filter((id) => nodeById.get(id)?.kind === "tab");
  const title = node.title || tab?.title?.replace(/^Group:\s*/, "") || "Group";
  if (document.activeElement !== titleEl) titleEl.value = title;
  document.title = title;
  countEl.textContent = `${kids.length} tab${kids.length === 1 ? "" : "s"}`;
  listEl.textContent = "";
  for (const id of kids) {
    const t = state.tabs.find((x) => x.id === id);
    if (!t) continue;
    const li = document.createElement("li");
    const img = document.createElement("img");
    img.draggable = false;
    if (t.favIconUrl) img.src = t.favIconUrl; else img.style.visibility = "hidden";
    const span = document.createElement("span");
    span.textContent = t.title || t.url;
    span.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
    li.append(img, span);
    li.onclick = () => req({ m: "Activate", tabId: id, windowId: state.windowId }).catch(() => {});
    listEl.appendChild(li);
  }
}

titleEl.addEventListener("change", () => {
  req({ m: "RenameGroup", groupId: nodeId, title: titleEl.value.trim() || "Group" }).catch(() => {});
});
titleEl.addEventListener("keydown", (e) => { if (e.key === "Enter") titleEl.blur(); });
