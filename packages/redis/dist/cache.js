/**
 * Cache helpers over Redis.
 *
 * Two layers live here:
 *
 * 1. Legacy key/value helpers — cacheGet / cacheSet / cacheDel / cacheGetOrSet.
 *    Plain JSON under the `cache:` namespace, exactly the format older
 *    deployments read and write (both run side by side during a rolling deploy).
 *    Some callers use them as short-lived workflow STATE (force assignment,
 *    dispatch re-alert), so REDIS_CACHE_ENABLED does not switch them off; they
 *    degrade to "miss / no-op" only when Redis itself is unreachable.
 *
 * 2. getOrLoad — the cache-aside layer for new caches:
 *      L1 (bounded in-process LRU) → Redis L2 (codec: schema tag + brotli) → loader
 *    with in-process single-flight (N concurrent misses → 1 loader call),
 *    ±10 % TTL jitter, optional negative caching, and the REDIS_CACHE_ENABLED
 *    kill switch (false → L1 + loader only).
 *
 * Every Redis call goes through runCommand: bounded by the command deadline and
 * the circuit breaker, so a Redis stall costs at most one deadline before the
 * breaker makes further calls fail fast to the loader.
 *
 * Values returned from L1 are shared between callers: treat them as read-only
 * (pass `clone: true` when a caller must mutate the result).
 */
import { isRedisConfigured, runCommand } from "./client.js";
import { decodeValue, encodeValue, NEGATIVE } from "./codec.js";
import { isRedisCacheEnabled, keyPrefix } from "./config.js";
import { fullKey } from "./keys.js";
import { l1Get, l1Set } from "./l1.js";
import { familyOf, reportCache } from "./metrics.js";
const NS = "cache:";
/** Legacy keys: environment prefix + `cache:` + caller key, no character rules (format unchanged). */
function legacyKey(key) {
    return keyPrefix() + NS + key;
}
/* ─── Legacy helpers (format unchanged) ─────────────────────────────────── */
export async function cacheGet(key) {
    try {
        const raw = await runCommand("get", familyOf(key), (r) => r.get(legacyKey(key)));
        if (raw == null)
            return null;
        try {
            return JSON.parse(raw);
        }
        catch {
            return null;
        }
    }
    catch {
        return null;
    }
}
export async function cacheSet(key, value, ttlSec) {
    if (ttlSec <= 0)
        throw new Error("cacheSet: ttlSec must be > 0");
    try {
        await cacheSetStrict(key, value, ttlSec);
    }
    catch {
        /* Redis optional / unavailable — caller falls back to compute path. */
    }
}
/**
 * Like cacheSet, but throws when the value could not be stored. For callers
 * that keep workflow state in Redis and must not report success without it.
 */
export async function cacheSetStrict(key, value, ttlSec) {
    if (ttlSec <= 0)
        throw new Error("cacheSet: ttlSec must be > 0");
    const payload = JSON.stringify(value);
    await runCommand("set", familyOf(key), (r) => r.set(legacyKey(key), payload, "EX", Math.ceil(ttlSec)));
}
export async function cacheDel(key) {
    try {
        await runCommand("del", familyOf(key), (r) => r.del(legacyKey(key)));
    }
    catch {
        /* tolerated */
    }
}
const legacyFlights = new Map();
/**
 * Stampede-safe get-or-compute on the legacy format. Concurrent callers in
 * this process share one compute; on Redis trouble the compute runs directly,
 * so the caller never blocks on Redis.
 */
export async function cacheGetOrSet(key, ttlSec, compute, _opts) {
    if (isRedisCacheEnabled()) {
        const cached = await cacheGet(key);
        if (cached != null)
            return cached;
    }
    const existing = legacyFlights.get(key);
    if (existing)
        return existing;
    const flight = (async () => {
        const fresh = await compute();
        if (isRedisCacheEnabled() && fresh != null)
            await cacheSet(key, fresh, ttlSec);
        return fresh;
    })();
    legacyFlights.set(key, flight);
    try {
        return await flight;
    }
    finally {
        if (legacyFlights.get(key) === flight)
            legacyFlights.delete(key);
    }
}
const flights = new Map();
const pendingWrites = new Set();
function jittered(ttlSec, jitter) {
    const j = Math.min(0.5, Math.max(0, jitter));
    const factor = 1 + (Math.random() * 2 - 1) * j;
    return Math.max(1, Math.round(ttlSec * factor));
}
function writeBehind(redisKey, family, value, schema, ttlSec) {
    const p = (async () => {
        const buf = await encodeValue(value, schema);
        await runCommand("set", family, (r) => r.set(redisKey, buf, "EX", ttlSec));
    })().catch(() => undefined);
    pendingWrites.add(p);
    void p.finally(() => pendingWrites.delete(p));
}
/** Test/shutdown helper: wait for write-behind SETs to settle. */
export async function flushCacheWrites() {
    await Promise.all(Array.from(pendingWrites));
}
/**
 * Cache-aside read. Returns the cached or freshly loaded value, or null when
 * the loader returned null/undefined. A loader error is thrown to the caller
 * and never cached. Redis problems never fail the call: they fall through to
 * the loader.
 */
export async function getOrLoad(key, loader, opts) {
    if (!(opts.ttlSec > 0))
        throw new Error("getOrLoad: ttlSec must be > 0");
    const family = familyOf(key, opts.family);
    const schema = opts.schema ?? 1;
    const l1Ttl = Math.max(0, opts.l1TtlMs ?? Math.min(opts.ttlSec * 1000, 30_000));
    const negTtlSec = Math.max(0, opts.negativeTtlSec ?? 0);
    const out = (v) => (opts.clone && v != null ? structuredClone(v) : v);
    const h = l1Get(key);
    if (h.hit) {
        reportCache(family, h.negative ? "negative_hit" : "l1_hit");
        return h.negative ? null : out(h.value);
    }
    const existing = flights.get(key);
    if (existing)
        return out((await existing));
    const flight = (async () => {
        let redisKey = null;
        if (opts.redis !== false && isRedisCacheEnabled() && isRedisConfigured()) {
            try {
                redisKey = fullKey(key); // validation errors are caller bugs, not Redis failures
            }
            catch {
                redisKey = null;
            }
        }
        if (redisKey != null) {
            const rk = redisKey;
            try {
                const raw = await runCommand("get", family, (r) => r.getBuffer(rk));
                if (raw) {
                    const decoded = await decodeValue(raw, schema);
                    if (decoded.ok) {
                        if (decoded.negative) {
                            reportCache(family, "negative_hit");
                            l1Set(key, null, true, Math.min(l1Ttl, negTtlSec * 1000 || l1Ttl));
                            return null;
                        }
                        reportCache(family, "hit");
                        l1Set(key, decoded.value, false, l1Ttl);
                        return decoded.value;
                    }
                    reportCache(family, "decode_miss");
                }
                else {
                    reportCache(family, "miss");
                }
            }
            catch {
                reportCache(family, "error");
            }
        }
        else {
            reportCache(family, "bypass");
        }
        const value = await loader();
        if (value == null) {
            if (negTtlSec > 0) {
                l1Set(key, null, true, Math.min(l1Ttl, negTtlSec * 1000));
                if (redisKey != null)
                    writeBehind(redisKey, family, NEGATIVE, schema, Math.max(1, Math.round(negTtlSec)));
            }
            return null;
        }
        l1Set(key, value, false, l1Ttl);
        if (redisKey != null)
            writeBehind(redisKey, family, value, schema, jittered(opts.ttlSec, opts.jitter ?? 0.1));
        return value;
    })();
    flights.set(key, flight);
    try {
        return out(await flight);
    }
    finally {
        if (flights.get(key) === flight)
            flights.delete(key);
    }
}
//# sourceMappingURL=cache.js.map