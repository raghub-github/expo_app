/**
 * Bounded in-process LRU used as L1 in front of Redis by getOrLoad.
 *
 * Map insertion order is the recency order: a hit re-inserts the entry, and
 * the oldest entry is evicted when the bound (REDIS_L1_MAX_ENTRIES) is hit.
 * Every entry carries its own expiry, so L1 never serves a value longer than
 * the caller allowed even when nothing invalidates it.
 */
import { l1MaxEntries } from "./config.js";
const store = new Map();
export function l1Get(key, now = Date.now()) {
    const e = store.get(key);
    if (!e)
        return { hit: false };
    if (e.expiresAt <= now) {
        store.delete(key);
        return { hit: false };
    }
    store.delete(key);
    store.set(key, e);
    return { hit: true, negative: e.negative, value: e.value };
}
export function l1Set(key, value, negative, ttlMs, now = Date.now()) {
    const max = l1MaxEntries();
    if (max <= 0 || ttlMs <= 0)
        return;
    store.delete(key);
    store.set(key, { value, negative, expiresAt: now + ttlMs });
    while (store.size > max) {
        const oldest = store.keys().next();
        if (oldest.done)
            break;
        store.delete(oldest.value);
    }
}
export function l1Delete(key) {
    return store.delete(key);
}
/** Drop every entry whose key starts with `prefix` (used for family-wide invalidation). */
export function l1DeletePrefix(prefix) {
    let n = 0;
    for (const k of store.keys()) {
        if (k.startsWith(prefix)) {
            store.delete(k);
            n += 1;
        }
    }
    return n;
}
export function l1Size() {
    return store.size;
}
export function __resetL1ForTests() {
    store.clear();
}
//# sourceMappingURL=l1.js.map