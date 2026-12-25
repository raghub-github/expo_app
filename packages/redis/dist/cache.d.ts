export declare function cacheGet<T>(key: string): Promise<T | null>;
export declare function cacheSet<T>(key: string, value: T, ttlSec: number): Promise<void>;
/**
 * Like cacheSet, but throws when the value could not be stored. For callers
 * that keep workflow state in Redis and must not report success without it.
 */
export declare function cacheSetStrict<T>(key: string, value: T, ttlSec: number): Promise<void>;
export declare function cacheDel(key: string): Promise<void>;
/**
 * Stampede-safe get-or-compute on the legacy format. Concurrent callers in
 * this process share one compute; on Redis trouble the compute runs directly,
 * so the caller never blocks on Redis.
 */
export declare function cacheGetOrSet<T>(key: string, ttlSec: number, compute: () => Promise<T>, _opts?: {
    maxWaitMs?: number;
}): Promise<T>;
export type GetOrLoadOptions<T = unknown> = {
    /** Redis TTL in seconds (jittered ±jitter). Required, > 0. */
    ttlSec: number;
    /** L1 TTL in ms. Default min(ttlSec·1000, 30 s). 0 disables L1 for this key. */
    l1TtlMs?: number;
    /** Bump when the value's shape changes: older entries become misses. Default 1. */
    schema?: number;
    /** Metrics label; default = first key segment. */
    family?: string;
    /** Cache "loader returned null/undefined" for this long. Default 0 (off). */
    negativeTtlSec?: number;
    /** TTL jitter fraction (0–0.5). Default 0.1. */
    jitter?: number;
    /** false → L1 + loader only for this call. Default true. */
    redis?: boolean;
    /** Return a structured clone so the caller may mutate it. Default false. */
    clone?: boolean;
    /**
     * Upper bound, in ms from now, on how long THIS value may be cached — e.g.
     * until the rule it describes stops being valid. null/undefined → no cap.
     * ≤ 0 → the value is returned but not cached. Applied to L1 and L2.
     */
    maxAgeMs?: (value: T) => number | null | undefined;
};
/**
 * Wait for this instance's in-progress write-behind SETs of these Redis keys,
 * so a DEL issued afterwards cannot be overtaken by them. Never throws.
 */
export declare function settlePendingWrites(redisKeys: readonly string[]): Promise<void>;
/** Of these Redis keys, the ones this instance is writing or wrote in the last 10 s. */
export declare function keysWrittenRecently(redisKeys: readonly string[]): string[];
/**
 * An invalidation that arrives while a load is in flight marks that load
 * stale: its result still answers the callers already waiting, but it is not
 * written to L1 or Redis (it may predate the change that caused the
 * invalidation). Bounded by the number of in-flight loads.
 */
export declare function markInFlightStale(key: string): void;
export declare function markInFlightStaleByPrefix(prefix: string): void;
/** Test/shutdown helper: wait for write-behind SETs to settle. */
export declare function flushCacheWrites(): Promise<void>;
/**
 * Cache-aside read. Returns the cached or freshly loaded value, or null when
 * the loader returned null/undefined. A loader error is thrown to the caller
 * and never cached. Redis problems never fail the call: they fall through to
 * the loader.
 */
export declare function getOrLoad<T>(key: string, loader: () => Promise<T | null | undefined>, opts: GetOrLoadOptions<T>): Promise<T | null>;
//# sourceMappingURL=cache.d.ts.map