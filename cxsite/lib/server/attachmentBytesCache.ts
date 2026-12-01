/**
 * In-process cache for attachment bytes served by /api/attachments/proxy.
 *
 * - Byte budget (not entry count): category icons are 2–3 MB originals, so the
 *   old "80 entries, skip anything > 2 MB" cache never held the images that
 *   were actually hot, and every page view re-pulled them from R2.
 * - LRU: a hit moves the entry to the newest position; eviction drops the oldest.
 * - Coalescing: N concurrent visitors asking for the same key share ONE
 *   upstream load instead of opening N R2 sockets.
 */
export type CachedAttachment = { body: Buffer; contentType: string }

type Entry = CachedAttachment & { exp: number }

export type AttachmentBytesCacheOptions = {
  budgetBytes: number
  maxEntryBytes: number
  ttlMs: number
  now?: () => number
}

export function createAttachmentBytesCache(opts: AttachmentBytesCacheOptions) {
  const now = opts.now ?? Date.now
  const entries = new Map<string, Entry>()
  const inFlight = new Map<string, Promise<CachedAttachment | null>>()
  let usedBytes = 0

  function drop(key: string) {
    const e = entries.get(key)
    if (!e) return
    entries.delete(key)
    usedBytes -= e.body.length
  }

  function get(key: string): CachedAttachment | null {
    const e = entries.get(key)
    if (!e) return null
    if (e.exp <= now()) {
      drop(key)
      return null
    }
    entries.delete(key)
    entries.set(key, e)
    return { body: e.body, contentType: e.contentType }
  }

  function set(key: string, value: CachedAttachment) {
    const size = value.body.length
    if (size > opts.maxEntryBytes || size > opts.budgetBytes) return
    drop(key)
    while (entries.size > 0 && usedBytes + size > opts.budgetBytes) {
      const oldest = entries.keys().next().value as string
      drop(oldest)
    }
    entries.set(key, { ...value, exp: now() + opts.ttlMs })
    usedBytes += size
  }

  /** Cached value, or run `loader` once for all concurrent callers of `key`. */
  async function load(
    key: string,
    loader: () => Promise<CachedAttachment | null>
  ): Promise<CachedAttachment | null> {
    const hit = get(key)
    if (hit) return hit
    const pending = inFlight.get(key)
    if (pending) return pending
    const task = (async () => {
      try {
        const loaded = await loader()
        if (loaded) set(key, loaded)
        return loaded
      } finally {
        inFlight.delete(key)
      }
    })()
    inFlight.set(key, task)
    return task
  }

  return {
    get,
    set,
    load,
    stats: () => ({ entries: entries.size, usedBytes, inFlight: inFlight.size }),
  }
}
