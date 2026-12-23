// core/store.js — FR-101: our own tree (parent per tab), not just openerTabId. — TreeStore: single source of truth about the tree (invariant I-1).
// Pure data: no chrome.* — testable without a browser (NFR-07).
//
// Structure:
//   nodes: Map<id, Node>            Node = {id, kind:'tab'|'group', parentId|null,
//                                           collapsed:bool, windowId, ordinal}
//   byWindow: Map<windowId, Set<id>>
//   seq: number of the last mutation (for the delta protocol, D4)
import { isGroupId, newGroupId } from "./ids.js";

export class TreeStore {
  constructor() {
    this.nodes = new Map();
    this.seq = 0;
    this._cacheSeq = -1;
    this._childCache = new Map();
  }

  // ---- queries -------------------------------------------------------------
  get(id) { return this.nodes.get(id) ?? null; }
  has(id) { return this.nodes.has(id); }
  get size() { return this.nodes.size; }

  childrenOf(id) {
    if (id === null || id === undefined) id = null;
    else if (Array.isArray(id)) id = id.map((x) => (x && typeof x === "object" ? x.id : x));
    else if (typeof id === "object") id = id.id;
    if (this._cacheSeq !== this.seq) {
      this._cacheSeq = this.seq;
      this._childCache = new Map([[null, []]]);
      for (const n of this.nodes.values()) {
        const k = n.parentId === null || n.parentId === undefined ? null : n.parentId;
        if (!this._childCache.has(k)) this._childCache.set(k, []);
        this._childCache.get(k).push(n.id);
      }
      for (const [k, arr] of this._childCache) this._childCache.set(k, this.sortSiblings(arr));
    }
    if (Array.isArray(id)) {
      const out = [];
      for (const k of id) out.push(...(this._childCache.get(k) ?? []));
      return this.sortSiblings(out);
    }
    return this._childCache.get(id) ?? [];
  }
  roots(windowId = null) {
    const out = [];
    for (const n of this.nodes.values())
      if (n.parentId === null && (windowId === null || n.windowId === windowId)) out.push(n.id);
    return this.sortSiblings(out);
  }
  /** Traversal order: DFS top-down, respecting collapse (for the panel and the mirror). */
  visibleList(windowId, collapsedSet = null) {
    const out = [];
    const walk = (id, depth) => {
      const n = this.nodes.get(id);
      if (!n) return;
      out.push({ id, depth, node: n });
      const collapsed = collapsedSet ? collapsedSet.has(id) : n.collapsed;
      if (!collapsed) for (const c of this.childrenOf(id)) walk(c, depth + 1);
    };
    for (const r of this.roots(windowId)) walk(r, 0);
    return out;
  }
  /** Full DFS (ignoring collapse) — for close-tree etc. Node ids are included. */
  descendants(id) {
    const out = [];
    const stack = [...this.childrenOf(id)];
    while (stack.length) {
      const cur = stack.pop();
      out.push(cur);
      stack.push(...this.childrenOf(cur));
    }
    return out;
  }
  isDescendant(candidateId, ancestorId) {
    if (candidateId === ancestorId) return false;
    let n = this.nodes.get(candidateId);
    while (n && n.parentId !== null) {
      if (n.parentId === ancestorId) return true;
      n = this.nodes.get(n.parentId);
    }
    return false;
  }
  depthOf(id) {
    let d = 0, n = this.nodes.get(id);
    while (n && n.parentId !== null) { d++; n = this.nodes.get(n.parentId); }
    return d;
  }

  // ---- sibling ordering ----------------------------------------------------
  // Sibling order is stored explicitly (no childOrder array on the group parent and no
  // virtual order: the order is given by ordinal = a hint for the native index).
  sortSiblings(ids) {
    return ids.sort((a, b) => {
      const na = this.nodes.get(a), nb = this.nodes.get(b);
      const oa = na?.ordinal ?? 1e9, ob = nb?.ordinal ?? 1e9;
      if (oa !== ob) return oa - ob;
      return a < b ? -1 : 1; // deterministic tie-break
    });
  }

  // ---- mutations -----------------------------------------------------------
  /** Add a tab node (idempotent by id). */
  addTab(id, { parentId = null, windowId = -1, ordinal = 0, collapsed = false } = {}) {
    const existing = this.nodes.get(id);
    if (existing) {
      let changed = false;
      if (existing.windowId !== windowId) { existing.windowId = windowId; changed = true; }
      if (existing.ordinal !== ordinal) { existing.ordinal = ordinal; changed = true; }
      if (parentId !== null && parentId !== existing.parentId && this.canReparent(id, parentId)) {
        existing.parentId = parentId; changed = true;
      }
      if (changed) this.seq++;
      return existing;
    }
    const node = { id, kind: "tab", parentId: this.canReparent(id, parentId) ? parentId : null,
                   windowId, ordinal, collapsed };
    this.nodes.set(id, node); this.seq++;
    return node;
  }

  /** Create a group node (virtual parent tab). Returns the id. */
  createGroup({ windowId = -1, ordinal = 0, title = "" } = {}) {
    const id = newGroupId(this.nodes);
    this.nodes.set(id, { id, kind: "group", parentId: null, windowId, ordinal,
                         collapsed: false, title });
    this.seq++;
    return id;
  }

  /** Re-parent; cycles and re-parenting under a descendant are forbidden. */
  canReparent(id, newParentId) {
    if (newParentId === null || newParentId === undefined) return true;
    if (!this.nodes.has(newParentId)) return false;
    if (newParentId === id) return false;
    return !this.isDescendant(newParentId, id);
  }
  reparent(id, newParentId) {
    const n = this.nodes.get(id);
    if (!n || !this.canReparent(id, newParentId)) return false;
    n.parentId = newParentId ?? null;
    this.seq++;
    return true;
  }
  setCollapsed(id, collapsed) {
    const n = this.nodes.get(id);
    if (!n || n.collapsed === collapsed) return false;
    n.collapsed = collapsed; this.seq++; return true;
  }
  setOrdinal(id, ordinal) {
    const n = this.nodes.get(id);
    if (!n || n.ordinal === ordinal) return false;
    n.ordinal = ordinal; this.seq++; return true;
  }
  setWindow(id, windowId) {
    const n = this.nodes.get(id);
    if (!n || n.windowId === windowId) return false;
    n.windowId = windowId; this.seq++; return true;
  }
  expandAll(windowId = null) {
    let changed = false;
    for (const n of this.nodes.values())
      if ((windowId === null || n.windowId === windowId) && n.collapsed) { n.collapsed = false; changed = true; }
    if (changed) this.seq++;
    return changed;
  }

  /**
   * Remove a node. Children follow a policy (core/policies.js calls this with a ready plan):
   *   mode='cascade'  — remove all descendants too (returns ids to delete from the browser)
   *   mode='liberate' — children become roots (ordinal heritage is preserved)
   *   mode='reparent' — children join the node's OWN parent, in the node's place
   *                     (plain close of a parent: nothing is hidden, nothing is
   *                     scattered to the window level — user decision 2026-12-17)
   *   mode='promote'  — the first child takes the node's place, the rest become children of the new
   *                     parent (TST promote-first); the remaining ones are freed
   */
  remove(id, mode = "liberate") {
    const n = this.nodes.get(id);
    if (!n) return { removed: [], reparented: [], promoted: null };
    const kids = this.childrenOf(id);
    const removed = [id];
    const reparented = [];
    let promoted = null;
    const parentOf = n.parentId;

    if (mode === "cascade") {
      for (const d of this.descendants(id)) { removed.push(d); this.nodes.delete(d); }
      this.nodes.delete(id); this.seq++;
      return { removed, reparented, promoted };
    }
    if (mode === "promote" && kids.length) {
      const [first, ...rest] = kids;
      this.nodes.get(first).parentId = parentOf;
      this.nodes.get(first).ordinal = n.ordinal;
      reparented.push(first);
      promoted = first;
      for (const r of rest) { this.nodes.get(r).parentId = null; reparented.push(r); }
    } else if (mode === "reparent") { // plain close: children take the node's place
      const newParent = parentOf ?? null;
      // splice: surviving siblings, kids as one block at the closed node's slot
      const sibsAll = this.childrenOf(newParent); // still contains the closed node
      const idx = sibsAll.indexOf(id);
      const order = idx < 0
        ? [...sibsAll.filter((x) => x !== id), ...kids]
        : [...sibsAll.slice(0, idx), ...kids, ...sibsAll.slice(idx + 1)];
      for (const k of kids) { this.nodes.get(k).parentId = newParent; reparented.push(k); }
      // dense renumber over the spliced order: raw inherited ordinals can tie
      // with a sibling's (kids get reindexed by native index on open, FR-100),
      // and ties scramble the block (user report 2026-12-23: "random order")
      order.forEach((x, i) => { const nx = this.nodes.get(x); if (nx) nx.ordinal = (i + 1) * 10; });
    } else { // liberate (+ promote with no children == liberate)
      for (const k of kids) { this.nodes.get(k).parentId = null; reparented.push(k); }
    }
    this.nodes.delete(id); this.seq++;
    return { removed, reparented, promoted };
  }

  /** Remove nodes matching a predicate; their children are freed (liberation, not cascade). */
  prune(pred) {
    const doomed = new Set();
    for (const [id, node] of this.nodes) if (pred(node)) doomed.add(id);
    if (!doomed.size) return 0;
    for (const id of doomed) this.nodes.delete(id);
    for (const n of this.nodes.values())
      if (n.parentId !== null && doomed.has(n.parentId)) n.parentId = null;
    this.seq++;
    return doomed.size;
  }

  // ---- (de)serialization ---------------------------------------------------
  toJSON() {
    return { seq: this.seq, nodes: [...this.nodes.values()].map((n) => ({ ...n })) };
  }
  static fromJSON(obj) {
    const s = new TreeStore();
    if (!obj || !Array.isArray(obj.nodes)) return s;
    for (const n of obj.nodes) if (n && typeof n.id === "number")
      s.nodes.set(n.id, { collapsed: false, kind: "tab", parentId: null, windowId: -1,
                          ordinal: 0, ...n });
    // dangling parentId -> null
    for (const n of s.nodes.values())
      if (n.parentId !== null && !s.nodes.has(n.parentId)) n.parentId = null;
    return s;
  }
}
