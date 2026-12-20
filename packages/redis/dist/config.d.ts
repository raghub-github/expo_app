/**
 * Runtime configuration for @gatimitra/redis, read from the environment.
 *
 * Every knob has a default that keeps today's production behaviour unless the
 * value is a pure safety bound (timeouts, keepalive, breaker). Flags are read
 * on each call so tests and operators can flip them without a restart of the
 * module graph; client options are read once when a connection is created.
 *
 *   REDIS_COMMAND_TIMEOUT_MS   cmd-connection reply deadline        (default 1000)
 *   REDIS_CONNECT_TIMEOUT_MS   TCP/TLS connect + first ready bound  (default 2000)
 *   REDIS_KEEPALIVE_MS         TCP keepalive initial delay          (default 30000)
 *   REDIS_CACHE_ENABLED        false → every cache call bypasses Redis (default true)
 *   REDIS_REALTIME_ENABLED     false → publish() is a no-op            (default true)
 *   REDIS_LOCK_FALLBACK        local | none — see lock.ts            (default local)
 *   REDIS_KEY_PREFIX           prepended to every key this package builds (default "")
 *   REDIS_KEY_HMAC_SECRET      enables hashed identifiers in keys    (default unset)
 *   REDIS_BREAKER_FAILURES     failures inside the window that open the breaker (5)
 *   REDIS_BREAKER_WINDOW_MS    failure counting window             (10000)
 *   REDIS_BREAKER_OPEN_MS      time before a half-open probe        (5000)
 *   REDIS_L1_MAX_ENTRIES       in-process cache bound for getOrLoad (5000)
 */
export declare function commandTimeoutMs(): number;
export declare function connectTimeoutMs(): number;
export declare function keepAliveMs(): number;
export declare function isRedisCacheEnabled(): boolean;
export declare function isRedisRealtimeEnabled(): boolean;
export type LockFallbackMode = "local" | "none";
export declare function lockFallbackMode(): LockFallbackMode;
/** Environment prefix for every key this package builds. Must end with ":" when set. */
export declare function keyPrefix(): string;
export declare function keyHmacSecret(): string | null;
export declare function breakerSettings(): {
    failures: number;
    windowMs: number;
    openMs: number;
};
export declare function l1MaxEntries(): number;
//# sourceMappingURL=config.d.ts.map