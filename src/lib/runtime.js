// Per-request runtime: env bindings, background tasks, sleep, outgoing fetch with timeout.
import { AsyncLocalStorage } from "node:async_hooks";

export const als = new AsyncLocalStorage();
let _env = null;
export function setEnv(e) { _env = e; }
export function env() { return _env; }

/** Run work after the response was sent (Cloudflare waitUntil). Replaces Python threads. */
export function background(promise) {
  const store = als.getStore();
  const p = Promise.resolve(promise).catch((e) => console.error("background task failed:", e && e.stack || e));
  if (store && store.ctx && store.ctx.waitUntil) store.ctx.waitUntil(p);
  return p;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with timeout (seconds) — replaces requests.get/post(timeout=..). */
export async function fetchT(url, opts = {}, timeoutSec = 20) {
  const o = { ...opts };
  if (timeoutSec) o.signal = AbortSignal.timeout(timeoutSec * 1000);
  return fetch(url, o);
}
