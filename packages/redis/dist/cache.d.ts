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
export type GetOrLoadOptions = {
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
};
/** Test/shutdown helper: wait for write-behind SETs to settle. */
export declare function flushCacheWrites(): Promise<void>;
/**
 * Cache-aside read. Returns the cached or freshly loaded value, or null when
 * the loader returned null/undefined. A loader error is thrown to the caller
 * and never cached. Redis problems never fail the call: they fall through to
 * the loader.
 */
export declare function getOrLoad<T>(key: string, loader: () => Promise<T | null | undefined>, opts: GetOrLoadOptions): Promise<T | null>;
//# sourceMappingURL=cache.d.ts.map