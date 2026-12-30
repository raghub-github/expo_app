/**
 * Per-user, per-store request budget for the Partner Site → backend KOT proxy.
 *
 * The backend sees every Partner Site request as coming from this server, so its own per-IP limit
 * cannot tell one merchant from another. This budget can. Normal use is ~25 requests a minute per
 * open printing page (the print agent polls every 5 s, the page refreshes every 15 s), so 120 a
 * minute leaves room for printing bursts and a few open tabs, while one runaway or abusive client
 * cannot flood the backend for everyone.
 *
 * In memory, per server process: a guard against floods, not an exact quota. Fixed one-minute
 * windows; the map is pruned so it cannot grow without bound.
 */
export const KOT_PROXY_WINDOW_MS = 60_000
export const KOT_PROXY_MAX_PER_WINDOW = 120
const MAX_KEYS = 10_000

type Bucket = { start: number; count: number }

export function createKotProxyLimiter(opts: { windowMs?: number; max?: number; maxKeys?: number } = {}) {
  const windowMs = opts.windowMs ?? KOT_PROXY_WINDOW_MS
  const max = opts.max ?? KOT_PROXY_MAX_PER_WINDOW
  const maxKeys = opts.maxKeys ?? MAX_KEYS
  const buckets = new Map<string, Bucket>()

  const prune = (now: number) => {
    for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k)
    // Still too many live keys: drop the oldest windows first (Map keeps insertion order).
    while (buckets.size >= maxKeys) {
      const oldest = buckets.keys().next().value
      if (oldest === undefined) break
      buckets.delete(oldest)
    }
  }

  return {
    /** Counts one request for `key`; `ok: false` once the window's budget is spent. */
    take(key: string, now = Date.now()): { ok: true } | { ok: false; retryAfterSec: number } {
      let b = buckets.get(key)
      if (!b || now - b.start >= windowMs) {
        if (!b && buckets.size >= maxKeys) prune(now)
        b = { start: now, count: 0 }
        buckets.delete(key)
        buckets.set(key, b)
      }
      if (b.count >= max) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((b.start + windowMs - now) / 1000)) }
      b.count += 1
      return { ok: true }
    },
    size: () => buckets.size,
  }
}

/** The proxy's shared limiter (one per server process). */
export const kotProxyLimiter = createKotProxyLimiter()
