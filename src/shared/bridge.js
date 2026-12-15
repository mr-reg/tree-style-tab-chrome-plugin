// shared/bridge.ts — the SW↔panel bridge over a chrome.runtime port (FR-700).
//
// Lifecycle: the panel connects (port "treetab.panel"), sends Hello, receives
// a Snapshot. Then — a Diff stream by seq. On a break (SW asleep): auto-reconnect with
// exponential backoff up to RECONNECT_MAX; on recovery the panel
// re-renders from a fresh Snapshot (05-architecture §3.2 "Break").
//
// Extraction (for the unit test): Bridge is pure code over an injected port object.
import { RECONNECT_MS } from "./protocol.js";

export const PORT_NAME = "treetab.panel";
export const RECONNECT_MAX_MS = 5000;

/** @param portFactory ()=>port (chrome.runtime.connect) @param onMsg (msg)=>void */
export function createBridge(portFactory, onMsg, { now = () => Date.now(), setTimeoutFn = setTimeout, log = () => {} } = {}) {
  let port = null;
  let outSeq = 0;
  const pending = new Map(); // id -> {resolve, reject, timer}
  let reconnectDelay = RECONNECT_MS;
  let closed = false;
  let helloSent = false;
  let onStatus = () => {};
  let reconnectTimer = null;

  function send(msg) {
    if (!port) return false;
    try { port.postMessage(msg); return true; }
    catch (e) { log("send failed", e); dropPort(); return false; }
  }

  function request(msg) {
    const id = ++outSeq;
    const full = { ...msg, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeoutFn(() => {
        if (pending.delete(id)) reject(new Error("timeout: " + msg.m));
      }, 10_000);
      pending.set(id, { resolve, reject, timer });
      if (!send(full)) {
        clearTimeoutSafe(timer);
        pending.delete(id);
        reject(new Error("bridge down"));
      }
    });
  }
  function clearTimeoutSafe(t) { if (typeof clearTimeout !== "undefined") clearTimeout(t); }

  function dropPort() {
    if (port) { try { port.onMessage.removeListener(onPortMessage); port.onDisconnect.removeListener(onDisconnect); port.disconnect(); } catch {} }
    port = null;
    helloSent = false;
    const err = new Error("bridge down");
    for (const { reject, timer } of pending.values()) { clearTimeoutSafe(timer); reject(err); }
    pending.clear();
  }

  function onPortMessage(msg) {
    if (msg && msg.m === "Result" && pending.has(msg.id)) {
      const e = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeoutSafe(e.timer);
      if (msg.ok) e.resolve(msg.data); else e.reject(new Error(msg.error || "error"));
      return; // Result is bridge internals; it does not touch the panel's message stream
    }
    onMsg(msg);
  }

  function onDisconnect() {
    dropPort();
    onStatus("down");
    if (closed) return;
    reconnectTimer = setTimeoutFn(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  }

  function connect() {
    if (closed || port) return;
    try { port = portFactory(); }
    catch (e) { log("connect failed", e);
      if (!closed) reconnectTimer = setTimeoutFn(connect, reconnectDelay);
      return; }
    reconnectDelay = RECONNECT_MS; // a successful connection resets the backoff
    port.onMessage.addListener(onPortMessage);
    port.onDisconnect.addListener(onDisconnect);
    helloSent = false;
    onStatus("up");
  }

  function close() { closed = true; if (reconnectTimer) clearTimeoutSafe(reconnectTimer); dropPort(); }

  return { connect, request, send, close,
    get connected() { return !!port; },
    onStatus(fn) { onStatus = fn; },
    _isHelloSent: () => helloSent };
}
