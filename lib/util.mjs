/** Small async helpers shared by the server and the poller. */

export class TimeoutError extends Error {
  constructor(ms, label = 'operation') {
    super(`${label} timed out after ${Math.round(ms / 1000)}s`);
    this.name = 'TimeoutError';
  }
}

/**
 * Reject if `promise` doesn't settle in time. Prevents a single unreachable
 * listing (or a browser that won't launch) from stalling a whole poll cycle.
 */
export function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(ms, label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** How long we wait for a service that accepts the connection and never answers. */
export const limits = {
  telegramMs: 10_000,
  // Per API GET. Short enough that, with source 'auto', the browser fallback
  // still fits inside the poller's per-item limit.
  apiMs: 15_000,
  // How long callers wait for an OAuth refresh. The request itself is not aborted.
  refreshWaitMs: 15_000,
  // How long bin/check.mjs stays alive for a refresh that is still pending.
  refreshExitMs: 75_000,
  // How long a browser that won't close, or a pending refresh, may hold up Ctrl-C.
  stopBrowserMs: 2_000,
  stopRefreshMs: 3_000,
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Random integer between min and max, inclusive. */
export const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));
