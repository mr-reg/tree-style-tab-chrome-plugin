// shared/protocol.js — the SW ↔ panel contract (05-architecture §3.2).
// Strict: unknown m.type values are ignored by the receiver (version compatibility).
// JSDoc typedefs: no TS toolchain in the build (M1); the types are the source of truth for edits.

export const PROTOCOL_VERSION = 1;
export const RECONNECT_MS = 200;
export const RECONNECT_MAX_MS = 5000;
export const HEARTBEAT_MS = 20_000;
export const PORT_NAME = "treetab.panel";

/**
 * @typedef {Object} Msg Panel → SW (requests carry an id; the reply is a Result with the same id).
 * Full list of variants — 05-architecture §3.2; runtime check — by m.name.
 */

/**
 * @typedef {Object} LiveTab Snapshot of chrome.tabs.Tab + lastAccessed (tracked by us — G-02).
 * @property {number} id @property {number} windowId @property {number} index
 * @property {string} title @property {string} url @property {boolean} active
 * @property {boolean} pinned @property {boolean} audible
 * @property {boolean} muted @property {string} [favIconUrl] @property {number} [nativeGroupId]
 * @property {number} [lastAccessed]
 */

/**
 * @typedef {Object} StoreChange One store mutation (for the Diff stream).
 * @property {"add"|"remove"|"move"|"collapse"|"rename"|"reorder"|"group"} op
 * @property {number} [id] @property {number|null} [parentId] @property {number} [windowId]
 * @property {number[]} [ids] @property {unknown} [value]
 */

/**
 * @typedef {Object} Result
 * @property {boolean} ok @property {unknown} [data] @property {string} [error]
 */

/** @param {unknown} error @returns {Result} */
export function errorResult(error) {
  const message = error instanceof Error ? error.message : String(error);
  return { ok: false, error: message };
}
