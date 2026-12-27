/**
 * Database-backed cache version counters (table `cache_versions`, migration
 * 0661+). Triggers bump a scope's counter on every statement that changes the
 * data behind it, whichever app made the change — so the dashboard and other
 * apps without Redis still invalidate backend caches.
 *
 *   readCacheVersion(scope)      one indexed single-row read; money paths use it
 *                                to verify a cached value before charging.
 *   startCacheVersionPoller()    each instance re-reads its scopes every few
 *                                seconds and runs the registered listeners when
 *                                a counter changes (display-cache freshness).
 *
 * Versions are compared for equality only (a rollback + re-apply may reset a
 * counter). `null` means versioning is unavailable (table not migrated yet):
 * callers must then treat every cached value as unverified.
 */
import { getSql } from "../db/client.js";

export type CacheVersionScope = "commission";

const known = new Map<string, string>();
const listeners = new Map<string, Set<(version: string) => void>>();
const MISSING_TABLE_RECHECK_MS = 60_000;
let tableMissingUntil = 0;

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

function note(scope: string, version: string): void {
  const prev = known.get(scope);
  known.set(scope, version);
  if (prev === undefined || prev === version) return;
  for (const fn of listeners.get(scope) ?? []) {
    try {
      fn(version);
    } catch {
      /* a listener must not break the poller */
    }
  }
}

/** Current counter from the database, or null when versioning is unavailable. Throws on DB errors. */
export async function readCacheVersion(scope: CacheVersionScope): Promise<string | null> {
  if (Date.now() < tableMissingUntil) return null;
  try {
    const rows = await getSql()<Array<{ v: string }>>`
      SELECT version::text AS v FROM cache_versions WHERE scope = ${scope}
    `;
    const v = rows[0]?.v ?? null;
    if (v != null) note(scope, v);
    return v;
  } catch (err) {
    if (isMissingTable(err)) {
      tableMissingUntil = Date.now() + MISSING_TABLE_RECHECK_MS;
      return null;
    }
    throw err;
  }
}

/** The last counter this instance has seen (poller or a read); null if none yet. No I/O. */
export function lastKnownCacheVersion(scope: CacheVersionScope): string | null {
  return known.get(scope) ?? null;
}

/** Run `fn` whenever this instance observes a new counter for `scope`. */
export function onCacheVersionChange(scope: CacheVersionScope, fn: (version: string) => void): () => void {
  let set = listeners.get(scope);
  if (!set) {
    set = new Set();
    listeners.set(scope, set);
  }
  set.add(fn);
  return () => set!.delete(fn);
}

/** One poll of every scope (exported for tests and for an immediate refresh). */
export async function pollCacheVersionsOnce(scopes: readonly CacheVersionScope[]): Promise<void> {
  if (scopes.length === 0 || Date.now() < tableMissingUntil) return;
  try {
    const sql = getSql();
    const rows = await sql<Array<{ scope: string; v: string }>>`
      SELECT scope, version::text AS v FROM cache_versions WHERE scope IN ${sql(scopes as string[])}
    `;
    for (const r of rows) note(r.scope, r.v);
  } catch (err) {
    if (isMissingTable(err)) {
      tableMissingUntil = Date.now() + MISSING_TABLE_RECHECK_MS;
      return;
    }
    throw err;
  }
}

export function cacheVersionPollMs(): number {
  const raw = Number(process.env.CACHE_VERSION_POLL_MS);
  if (!Number.isFinite(raw) || raw <= 0) return 5_000;
  return Math.min(60_000, Math.max(1_000, Math.floor(raw)));
}

let pollTimer: NodeJS.Timeout | null = null;

/**
 * Poll `scopes` every CACHE_VERSION_POLL_MS (default 5 s; one tiny query per
 * period per instance). Errors are logged once per failure streak and never
 * stop the poller. Idempotent; returns a stop function.
 */
export function startCacheVersionPoller(
  scopes: readonly CacheVersionScope[],
  log: { warn: (obj: unknown, msg?: string) => void } = { warn: () => undefined },
): () => void {
  if (pollTimer) return stopCacheVersionPoller;
  let failing = false;
  const tick = async () => {
    try {
      await pollCacheVersionsOnce(scopes);
      failing = false;
    } catch (err) {
      if (!failing) log.warn({ err }, "[cache-versions] poll failed; display caches fall back to their TTL");
      failing = true;
    }
  };
  void tick();
  pollTimer = setInterval(() => void tick(), cacheVersionPollMs());
  if (pollTimer.unref) pollTimer.unref();
  return stopCacheVersionPoller;
}

export function stopCacheVersionPoller(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/** Test helper. */
export function __resetCacheVersionsForTests(): void {
  known.clear();
  listeners.clear();
  tableMissingUntil = 0;
  stopCacheVersionPoller();
}
