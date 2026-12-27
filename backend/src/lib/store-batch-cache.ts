/**
 * In-process cache for per-store display values that are loaded in batches: one
 * query for all the stores a request is missing, never one query per store.
 *
 * - Each entry expires after `ttlMs`; a store the loader returned nothing for is
 *   cached as "none" too, so stores without (say) ratings are not reloaded on every
 *   request.
 * - Bounded: at most `maxEntries` stores, least recently used evicted first.
 * - Single flight: concurrent requests that miss the same store share one load.
 * - A load that fails is not cached (the caller sees the error, as without a cache).
 * - `clear()` (or a store-specific `forget`) wins over a load already running: its
 *   result is returned to its callers but not stored.
 *
 * Not shared between instances: each instance may show a value up to `ttlMs` old.
 * Use only for display values where that staleness is acceptable, never for money,
 * eligibility or open/closed state.
 */

export type StoreBatchCacheStats = {
  name: string;
  entries: number;
  hits: number;
  misses: number;
  loads: number;
  evictions: number;
};

export type StoreBatchCache<V> = {
  get(storeIds: readonly number[]): Promise<Map<number, V>>;
  /** Drop one store (e.g. after a change to it). */
  forget(storeId: number): void;
  clear(): void;
  stats(): StoreBatchCacheStats;
};

type Entry<V> = { value: V | undefined; expiresAt: number };

export function createStoreBatchCache<V>(opts: {
  name: string;
  ttlMs: number;
  maxEntries: number;
  load: (storeIds: number[]) => Promise<Map<number, V>>;
  /** Re-read on every call; false sends every call straight to `load`. */
  enabled?: () => boolean;
  now?: () => number;
}): StoreBatchCache<V> {
  const now = opts.now ?? Date.now;
  const enabled = opts.enabled ?? (() => true);
  const maxEntries = Math.max(1, Math.floor(opts.maxEntries));
  const entries = new Map<number, Entry<V>>();
  const inflight = new Map<number, Promise<Map<number, V>>>();
  let generation = 0; // bumped by clear()
  let seq = 0; // bumped by forget()
  const forgottenAt = new Map<number, number>(); // store id -> seq of its last forget()
  const counters = { hits: 0, misses: 0, loads: 0, evictions: 0 };

  const store = (id: number, value: V | undefined, at: number): void => {
    entries.delete(id);
    entries.set(id, { value, expiresAt: at + opts.ttlMs });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value as number;
      entries.delete(oldest);
      counters.evictions++;
    }
  };

  return {
    async get(storeIds) {
      const ids = [...new Set(storeIds.filter((id) => Number.isFinite(id) && id > 0))];
      if (!enabled()) return opts.load(ids);
      const out = new Map<number, V>();
      if (ids.length === 0) return out;

      const t = now();
      const missing: number[] = [];
      const waits = new Set<Promise<Map<number, V>>>();
      const waitIds: number[] = [];
      for (const id of ids) {
        const e = entries.get(id);
        if (e && e.expiresAt > t) {
          counters.hits++;
          entries.delete(id); // refresh LRU position
          entries.set(id, e);
          if (e.value !== undefined) out.set(id, e.value);
          continue;
        }
        const running = inflight.get(id);
        if (running) {
          counters.hits++;
          waits.add(running);
          waitIds.push(id);
          continue;
        }
        counters.misses++;
        missing.push(id);
      }

      if (missing.length > 0) {
        counters.loads++;
        const startedGen = generation;
        const startedSeq = seq;
        const startedAt = t;
        const p = opts.load(missing).then((result) => {
          for (const id of missing) {
            if (generation !== startedGen || (forgottenAt.get(id) ?? 0) > startedSeq) continue;
            store(id, result.get(id), startedAt);
          }
          return result;
        });
        for (const id of missing) inflight.set(id, p);
        const cleanup = () => {
          for (const id of missing) if (inflight.get(id) === p) inflight.delete(id);
        };
        p.then(cleanup, cleanup);
        const result = await p;
        for (const id of missing) {
          const v = result.get(id);
          if (v !== undefined) out.set(id, v);
        }
      }

      if (waits.size > 0) {
        const results = await Promise.all([...waits]);
        for (const id of waitIds) {
          for (const r of results) {
            const v = r.get(id);
            if (v !== undefined) {
              out.set(id, v);
              break;
            }
          }
        }
      }
      return out;
    },
    forget(storeId) {
      entries.delete(storeId);
      seq++;
      forgottenAt.delete(storeId);
      forgottenAt.set(storeId, seq);
      if (forgottenAt.size > maxEntries) forgottenAt.delete(forgottenAt.keys().next().value as number);
    },
    clear() {
      generation++;
      entries.clear();
      forgottenAt.clear();
    },
    stats() {
      return { name: opts.name, entries: entries.size, ...counters };
    },
  };
}
