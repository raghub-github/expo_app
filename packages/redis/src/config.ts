/**
 * Runtime configuration for @gatimitra/redis, read from the environment.
 *
 * Every knob has a default that keeps today's production behaviour unless the
 * value is a pure safety bound (timeouts, keepalive, breaker). Flags are read
 * on each call so tests and operators can flip them without a restart of the
 * module graph; client options are read once when a connection is created.
 *
 *   REDIS_COMMAND_TIMEOUT_MS   cmd-connection reply ceiling (locks, limiter, publish) (default 500)
 *   REDIS_CACHE_TIMEOUT_MS     deadline for cache reads/writes, connect included (default 250)
 *   REDIS_CONNECT_TIMEOUT_MS   TCP/TLS connect + first ready bound  (default 2000)
 *   REDIS_KEEPALIVE_MS         TCP keepalive initial delay          (default 30000)
 *   REDIS_CACHE_ENABLED        true → getOrLoad also uses Redis as a shared L2 (default
 *                              false: L1 only). Off by default because the production
 *                              database is a 30 MB / 100 ops/s free plan that also holds
 *                              BullMQ, locks and pub/sub; enable only with capacity.
 *   REDIS_REALTIME_ENABLED     false → publish() is a no-op            (default true)
 *   REDIS_LOCK_FALLBACK        local | none — see lock.ts            (default local)
 *   REDIS_KEY_PREFIX           prepended to every key this package builds (default "")
 *   REDIS_KEY_HMAC_SECRET      enables hashed identifiers in keys    (default unset)
 *   REDIS_BREAKER_FAILURES     failures inside the window that open the breaker (5)
 *   REDIS_BREAKER_WINDOW_MS    failure counting window             (10000)
 *   REDIS_BREAKER_OPEN_MS      time before a half-open probe        (5000)
 *   REDIS_L1_MAX_ENTRIES       in-process cache bound for getOrLoad (5000)
 */

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function boolEnv(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (raw === "") return fallback;
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") return false;
  if (raw === "true" || raw === "1" || raw === "on" || raw === "yes") return true;
  return fallback;
}

/**
 * Defaults come from the production round trip measured from the backend
 * container on 2026-12-20 (50 PINGs: p50 2.52 ms, p95 3.33 ms, max 3.87 ms):
 * 250 ms is ~75× p95 for cache calls, 500 ms leaves room for Lua scripts and
 * lock calls. Both stay configurable.
 */
export function commandTimeoutMs(): number {
  return intEnv("REDIS_COMMAND_TIMEOUT_MS", 500, 50, 30_000);
}

export function cacheTimeoutMs(): number {
  return intEnv("REDIS_CACHE_TIMEOUT_MS", 250, 20, 30_000);
}

export function connectTimeoutMs(): number {
  return intEnv("REDIS_CONNECT_TIMEOUT_MS", 2_000, 100, 60_000);
}

export function keepAliveMs(): number {
  return intEnv("REDIS_KEEPALIVE_MS", 30_000, 1_000, 600_000);
}

export function isRedisCacheEnabled(): boolean {
  return boolEnv("REDIS_CACHE_ENABLED", false);
}

export function isRedisRealtimeEnabled(): boolean {
  return boolEnv("REDIS_REALTIME_ENABLED", true);
}

export type LockFallbackMode = "local" | "none";

export function lockFallbackMode(): LockFallbackMode {
  const raw = (process.env.REDIS_LOCK_FALLBACK ?? "").trim().toLowerCase();
  return raw === "none" || raw === "off" || raw === "false" ? "none" : "local";
}

/** Environment prefix for every key this package builds. Must end with ":" when set. */
export function keyPrefix(): string {
  const raw = (process.env.REDIS_KEY_PREFIX ?? "").trim();
  if (!raw) return "";
  if (!/^[A-Za-z0-9:_.-]{1,64}$/.test(raw)) {
    throw new Error("@gatimitra/redis: REDIS_KEY_PREFIX may contain only letters, digits, ':', '_', '.', '-'");
  }
  return raw.endsWith(":") ? raw : `${raw}:`;
}

export function keyHmacSecret(): string | null {
  const raw = process.env.REDIS_KEY_HMAC_SECRET?.trim();
  return raw && raw.length >= 16 ? raw : null;
}

export function breakerSettings(): { failures: number; windowMs: number; openMs: number } {
  return {
    failures: intEnv("REDIS_BREAKER_FAILURES", 5, 1, 1_000),
    windowMs: intEnv("REDIS_BREAKER_WINDOW_MS", 10_000, 100, 600_000),
    openMs: intEnv("REDIS_BREAKER_OPEN_MS", 5_000, 100, 600_000),
  };
}

export function l1MaxEntries(): number {
  return intEnv("REDIS_L1_MAX_ENTRIES", 5_000, 0, 1_000_000);
}
