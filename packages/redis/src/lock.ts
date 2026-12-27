/**
 * Distributed locks: Redis SET NX PX + Lua compare-and-delete release, plus a
 * TTL-bound in-process mutex that is always taken first.
 *
 * Why not the `redlock` library: one Redis, one file, zero extra deps. Release
 * is by owner token, so a process whose lock expired cannot release the next
 * owner's lock.
 *
 * Acquire outcomes:
 *   acquired        Redis lock held (and the local mutex).
 *   held            someone holds it (another instance in Redis, or an earlier
 *                   run in this process that is still inside its TTL).
 *   unavailable     Redis could not be asked (down, stalled, breaker open).
 *   acquired_local  Redis was unavailable and the call opted into the local
 *                   fallback: the work runs under the in-process mutex only.
 *
 * Outage policy (REDIS_LOCK_FALLBACK, default `local`):
 *   A call runs locally on `unavailable` only when it passes
 *   `{ fallback: "local" }` AND the env switch is not `none`. That is safe only
 *   for work that tolerates a rare duplicate run: during a rolling deploy two
 *   backend containers exist for a minute, and both would run local fallbacks
 *   if Redis were down at that moment. Work that moves money or is not
 *   idempotent must not opt in — it is skipped while Redis is down, as before.
 *   In optional mode (development) locks fall back locally, as before — except
 *   calls that pass `{ fallback: "skip" }`, which never run without Redis, in
 *   any mode (money and dispatch work: even a mis-set REDIS_OPTIONAL=true in
 *   production cannot make them run on every instance at once).
 *
 * A lock attempt whose reply missed the deadline may still be executed by the
 * server later (a stall, not a refusal). The caller is told "unavailable", and
 * a token-checked release is sent right behind it on the same connection, so a
 * SET NX that lands late is cleared at once instead of blocking the work for a
 * whole TTL.
 *
 * The local mutex has the same TTL as the Redis lock, so a hung run (a query
 * with no server-side deadline) frees the slot when its TTL ends, exactly like
 * the Redis lock does.
 */
import { randomBytes } from "node:crypto";
import { isRedisOptional, runCommand } from "./client.js";
import { keyPrefix, lockFallbackMode } from "./config.js";
import { familyOf, reportLock, type RedisLockOutcome } from "./metrics.js";

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

type LocalEntry = { token: string; expiresAt: number };
const localLocks = new Map<string, LocalEntry>();

function localTryAcquire(key: string, token: string, ttlMs: number): boolean {
  const now = Date.now();
  const cur = localLocks.get(key);
  if (cur && cur.expiresAt > now) return false;
  localLocks.set(key, { token, expiresAt: now + ttlMs });
  if (localLocks.size > 1_000) {
    for (const [k, e] of localLocks) if (e.expiresAt <= now) localLocks.delete(k);
  }
  return true;
}

function localRelease(key: string, token: string): void {
  const cur = localLocks.get(key);
  if (cur && cur.token === token) localLocks.delete(key);
}

function lockKey(key: string): string {
  return `${keyPrefix()}lock:${key}`;
}

export type LockHandle = { release: () => Promise<void> };
export type LockOptions = {
  /**
   * "local": run under the in-process mutex when Redis is unavailable (see header).
   * "skip": never run without Redis, even in optional (development) mode.
   */
  fallback?: "local" | "skip";
};
export type LockAttempt =
  | { outcome: "acquired" | "acquired_local"; handle: LockHandle }
  | { outcome: "held" | "unavailable"; handle: null };

function family(key: string): string {
  // "tick:store-schedule" → "tick"; force_assignment:123 → "force_assignment"
  return familyOf(key);
}

/** Acquire with a detailed outcome. Never throws for Redis problems. */
export async function acquireLock(key: string, ttlMs: number, opts?: LockOptions): Promise<LockAttempt> {
  if (!key || !(ttlMs > 0)) throw new Error("acquireLock: invalid key/ttl");
  const token = randomBytes(16).toString("hex");
  const fam = family(key);

  if (!localTryAcquire(key, token, ttlMs)) {
    reportLock(fam, "held");
    return { outcome: "held", handle: null };
  }

  const full = lockKey(key);
  let redisOutcome: "acquired" | "held" | "unavailable";
  try {
    const ok = await runCommand("lock", "lock", (r) => r.set(full, token, "PX", Math.ceil(ttlMs), "NX"));
    redisOutcome = ok === "OK" ? "acquired" : "held";
  } catch {
    redisOutcome = "unavailable";
  }

  const releaseRedis = async () => {
    try {
      await runCommand("unlock", "lock", (r) => r.eval(RELEASE_SCRIPT, 1, full, token));
    } catch {
      /* best effort: the TTL frees it */
    }
  };

  if (redisOutcome === "acquired") {
    reportLock(fam, "acquired");
    return {
      outcome: "acquired",
      handle: {
        release: async () => {
          localRelease(key, token);
          await releaseRedis();
        },
      },
    };
  }

  if (redisOutcome === "held") {
    localRelease(key, token);
    reportLock(fam, "held");
    return { outcome: "held", handle: null };
  }

  const runLocally =
    opts?.fallback !== "skip" &&
    (isRedisOptional() || (opts?.fallback === "local" && lockFallbackMode() === "local"));
  if (!runLocally) {
    localRelease(key, token);
    // Our SET NX may still land (stalled server): clear it by token, queued
    // behind it on the same connection. Harmless when it never landed.
    void releaseRedis();
    reportLock(fam, "unavailable");
    return { outcome: "unavailable", handle: null };
  }

  reportLock(fam, "acquired_local");
  return {
    outcome: "acquired_local",
    handle: {
      release: async () => {
        localRelease(key, token);
        // A SET whose reply timed out may still have landed: clear it by token.
        // Not awaited — Redis is unavailable, so waiting would only delay the tick.
        void releaseRedis();
      },
    },
  };
}

/**
 * Acquire a lock; returns null if it is held elsewhere or Redis is unavailable
 * (unless the call opted into the local fallback). Caller releases — or use
 * withLock(), which does it.
 */
export async function tryAcquireLock(key: string, ttlMs: number, opts?: LockOptions): Promise<LockHandle | null> {
  if (!key || ttlMs <= 0) throw new Error("tryAcquireLock: invalid key/ttl");
  const attempt = await acquireLock(key, ttlMs, opts);
  return attempt.handle;
}

/**
 * Run `fn` exclusively. Returns `null` when the work did not run (held
 * elsewhere, or Redis unavailable without the local fallback). If `fn`
 * throws, the lock is still released.
 */
export async function withLock<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  opts?: LockOptions,
): Promise<T | null> {
  const r = await withLockOutcome(key, ttlMs, fn, opts);
  return r.ran ? r.value : null;
}

export type LockRun<T> =
  | { ran: true; outcome: "acquired" | "acquired_local"; value: T }
  | { ran: false; outcome: Exclude<RedisLockOutcome, "acquired" | "acquired_local"> };

/** withLock that also says why the work did or did not run (for metrics and errors). */
export async function withLockOutcome<T>(
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
  opts?: LockOptions,
): Promise<LockRun<T>> {
  const attempt = await acquireLock(key, ttlMs, opts);
  if (!attempt.handle) return { ran: false, outcome: attempt.outcome };
  try {
    const value = await fn();
    return { ran: true, outcome: attempt.outcome, value };
  } finally {
    await attempt.handle.release();
  }
}

/** Test helper. */
export function __resetLocalLocksForTests(): void {
  localLocks.clear();
}
