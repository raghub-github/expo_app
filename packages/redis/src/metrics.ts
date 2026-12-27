/**
 * Observer hook for Redis activity. The package has no metrics dependency of
 * its own: a service registers an observer (the backend forwards events to its
 * Prometheus counters) and the package reports through it.
 *
 * Labels are low-cardinality by construction: a key FAMILY (the first key
 * segment, or a name the caller passes), never a full key, phone, id or value.
 */

export type RedisCommandOutcome = "ok" | "error" | "timeout" | "unavailable" | "breaker_open" | "disabled";
export type RedisCacheResult = "l1_hit" | "hit" | "miss" | "negative_hit" | "error" | "bypass" | "decode_miss";
export type RedisLockOutcome = "acquired" | "acquired_local" | "held" | "unavailable";
export type RedisBreakerState = "closed" | "open" | "half_open";

export type RedisObserver = {
  command?: (e: { op: string; family: string; outcome: RedisCommandOutcome; ms: number }) => void;
  cache?: (e: { family: string; result: RedisCacheResult }) => void;
  lock?: (e: { family: string; outcome: RedisLockOutcome }) => void;
  breaker?: (e: { from: RedisBreakerState; to: RedisBreakerState }) => void;
  published?: (e: { family: string; ok: boolean }) => void;
};

let observer: RedisObserver = {};

/** Counters kept in-process for the health endpoint (no labels, bounded). */
const stats = {
  commands: { ok: 0, error: 0, timeout: 0, unavailable: 0, breaker_open: 0, disabled: 0 } as Record<RedisCommandOutcome, number>,
  cache: { l1_hit: 0, hit: 0, miss: 0, negative_hit: 0, error: 0, bypass: 0, decode_miss: 0 } as Record<RedisCacheResult, number>,
  locks: { acquired: 0, acquired_local: 0, held: 0, unavailable: 0 } as Record<RedisLockOutcome, number>,
  breakerTransitions: 0,
};

export function setRedisObserver(next: RedisObserver | null): void {
  observer = next ?? {};
}

/** Family label: caller-provided, else the first segment of the key. */
export function familyOf(key: string, explicit?: string): string {
  if (explicit) return explicit.slice(0, 40);
  const seg = String(key).split(":")[0] ?? "";
  return /^[a-z0-9_-]{1,40}$/i.test(seg) ? seg : "other";
}

function safe(fn: () => void): void {
  try {
    fn();
  } catch {
    /* an observer must never break a Redis call */
  }
}

export function reportCommand(op: string, family: string, outcome: RedisCommandOutcome, ms: number): void {
  stats.commands[outcome] += 1;
  const cb = observer.command;
  if (cb) safe(() => cb({ op, family, outcome, ms }));
}

export function reportCache(family: string, result: RedisCacheResult): void {
  stats.cache[result] += 1;
  const cb = observer.cache;
  if (cb) safe(() => cb({ family, result }));
}

export function reportLock(family: string, outcome: RedisLockOutcome): void {
  stats.locks[outcome] += 1;
  const cb = observer.lock;
  if (cb) safe(() => cb({ family, outcome }));
}

export function reportBreaker(from: RedisBreakerState, to: RedisBreakerState): void {
  stats.breakerTransitions += 1;
  const cb = observer.breaker;
  if (cb) safe(() => cb({ from, to }));
}

export function reportPublished(family: string, ok: boolean): void {
  const cb = observer.published;
  if (cb) safe(() => cb({ family, ok }));
}

export function getRedisStats(): {
  commands: Record<RedisCommandOutcome, number>;
  cache: Record<RedisCacheResult, number>;
  locks: Record<RedisLockOutcome, number>;
  breakerTransitions: number;
} {
  return {
    commands: { ...stats.commands },
    cache: { ...stats.cache },
    locks: { ...stats.locks },
    breakerTransitions: stats.breakerTransitions,
  };
}

/** Test helper. */
export function __resetRedisStatsForTests(): void {
  for (const k of Object.keys(stats.commands) as RedisCommandOutcome[]) stats.commands[k] = 0;
  for (const k of Object.keys(stats.cache) as RedisCacheResult[]) stats.cache[k] = 0;
  for (const k of Object.keys(stats.locks) as RedisLockOutcome[]) stats.locks[k] = 0;
  stats.breakerTransitions = 0;
}
