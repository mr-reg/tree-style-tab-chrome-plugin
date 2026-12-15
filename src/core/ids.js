// core/ids.js — stable ids for group tabs (virtual nodes).
// Chrome tabIds are integers; our group nodes get negative ids so they
// can never collide (G-01: the tree is wider than Tab.id).
let counter = 0;

export function newGroupId(existing) {
  let id;
  do { id = -(++counter) - 1_000_000; } while (existing && existing.has(id));
  return id;
}

export function isGroupId(id) { return typeof id === "number" && id < 0; }
export function isTabId(id) { return typeof id === "number" && id >= 0; }
