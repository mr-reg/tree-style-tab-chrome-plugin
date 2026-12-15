// core/policies.js — pure TST policies (FR-105, FR-113), no chrome calls.
// They return a "plan": what to remove from the browser, what to re-attach, who gets focus.
import { isGroupId } from "./ids.js";

export const CLOSE_MODES = ["none", "cascade", "liberate", "promote", "promoteAll", "groupify"];

/**
 * Plan for closing node id.
 *  store: TreeStore (NOT mutated!)
 *  mode:  CLOSE_MODES
 *  returns {closeTabIds:number[], storePlan:[{id,mode}...], promoteFirst?:id}
 *  closeTabIds — tabs (kind==='tab') that must actually be closed.
 */
export function planClose(store, ids, mode, { groupifyThreshold = 0 } = {}) {
  const closeTabIds = [];
  const storePlan = [];

  for (const id of ids) {
    const n = store.get(id);
    if (!n) continue;
    if (n.kind === "group") {
      // group node: closes together with its subtree (it is our virtual object)
      storePlan.push({ id, mode: "cascade" });
      for (const d of [id, ...store.descendants(id)]) {
        const dn = store.get(d);
        if (dn?.kind === "tab") closeTabIds.push(d);
      }
      continue;
    }
    const kids = store.childrenOf(id).filter((k) => store.get(k)?.kind === "tab");
    switch (mode) {
      case "none":
        storePlan.push({ id, mode: "liberate" });
        closeTabIds.push(id);
        break;
      case "cascade": {
        storePlan.push({ id, mode: "cascade" });
        for (const d of [id, ...store.descendants(id)])
          if (store.get(d)?.kind === "tab") closeTabIds.push(d);
        break;
      }
      case "liberate":
        storePlan.push({ id, mode: "liberate" });
        closeTabIds.push(id);
        break;
      case "promote":
        storePlan.push({ id, mode: kids.length ? "promote" : "liberate" });
        closeTabIds.push(id);
        break;
      case "promoteAll": {
        storePlan.push({ id, mode: "liberate" });
        closeTabIds.push(id);
        break; // children are freed — this is exactly promote-all
      }
      case "groupify": {
        if (kids.length >= Math.max(1, groupifyThreshold)) {
          storePlan.push({ id, mode: "liberate", groupify: true });
          closeTabIds.push(id);
        } else {
          storePlan.push({ id, mode: "liberate" });
          closeTabIds.push(id);
        }
        break;
      }
      default:
        storePlan.push({ id, mode: "liberate" });
        closeTabIds.push(id);
    }
  }
  // unique, order preserved
  return { closeTabIds: [...new Set(closeTabIds)], storePlan };
}

/**
 * Successor focus (FR-113): which tab takes focus after active tabs close.
 * strategy: parent | next | prev | none
 * allTabs: [{id, windowId, index, highlighted}] — snapshot of native tabs (no store)
 */
export function planSuccessor(store, closedIds, activeTabId, allTabs, strategy = "parent") {
  if (strategy === "none") return null;
  const closed = new Set(closedIds);
  const win = allTabs.find((t) => t.id === activeTabId)?.windowId;
  const rest = allTabs.filter((t) => !closed.has(t.id) && (win === undefined || t.windowId === win));
  if (!rest.length) return null;
  const anchorIndex = allTabs.find((t) => t.id === activeTabId)?.index ?? 0;

  if (strategy === "parent") {
    const parent = store.get(activeTabId)?.parentId;
    if (parent !== null && parent !== undefined && !isGroupId(parent) && !closed.has(parent))
      return parent;
    // otherwise — the nearest by index
  }
  const after = rest.filter((t) => t.index > anchorIndex).sort((a, b) => a.index - b.index);
  const before = rest.filter((t) => t.index < anchorIndex).sort((a, b) => b.index - a.index);
  if (strategy === "prev") return before[0]?.id ?? after[0]?.id ?? null;
  return after[0]?.id ?? before[0]?.id ?? null;
}

/**
 * Bulk-close warning (FR-114): how many tabs will be affected.
 */
export function closeImpact(store, ids) {
  const set = new Set();
  for (const id of ids) {
    const n = store.get(id);
    if (!n) continue;
    if (n.kind === "tab") set.add(id);
    for (const d of store.descendants(id)) if (store.get(d)?.kind === "tab") set.add(d);
  }
  return set.size;
}
