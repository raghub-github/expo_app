/**
 * Bounded in-process LRU used as L1 in front of Redis by getOrLoad.
 *
 * Map insertion order is the recency order: a hit re-inserts the entry, and
 * the oldest entry is evicted when the bound (REDIS_L1_MAX_ENTRIES) is hit.
 * Every entry carries its own expiry, so L1 never serves a value longer than
 * the caller allowed even when nothing invalidates it.
 */
import { l1MaxEntries } from "./config.js";

type Entry = { value: unknown; negative: boolean; expiresAt: number };

const store = new Map<string, Entry>();

export type L1Hit = { hit: true; negative: boolean; value: unknown } | { hit: false };

export function l1Get(key: string, now: number = Date.now()): L1Hit {
  const e = store.get(key);
  if (!e) return { hit: false };
  if (e.expiresAt <= now) {
    store.delete(key);
    return { hit: false };
  }
  store.delete(key);
  store.set(key, e);
  return { hit: true, negative: e.negative, value: e.value };
}

export function l1Set(key: string, value: unknown, negative: boolean, ttlMs: number, now: number = Date.now()): void {
  const max = l1MaxEntries();
  if (max <= 0 || ttlMs <= 0) return;
  store.delete(key);
  store.set(key, { value, negative, expiresAt: now + ttlMs });
  while (store.size > max) {
    const oldest = store.keys().next();
    if (oldest.done) break;
    store.delete(oldest.value);
  }
}

export function l1Delete(key: string): boolean {
  return store.delete(key);
}

/** Drop every entry whose key starts with `prefix` (used for family-wide invalidation). */
export function l1DeletePrefix(prefix: string): number {
  let n = 0;
  for (const k of store.keys()) {
    if (k.startsWith(prefix)) {
      store.delete(k);
      n += 1;
    }
  }
  return n;
}

export function l1Size(): number {
  return store.size;
}

export function __resetL1ForTests(): void {
  store.clear();
}
