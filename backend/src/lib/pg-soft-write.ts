/**
 * Tolerated ("soft") writes that cannot poison the caller's transaction.
 *
 * PostgreSQL aborts a transaction on the first error: every later statement fails with
 * 25P02 ("current transaction is aborted") until ROLLBACK, whether or not the error was
 * caught in JavaScript. A `try { await tx.execute(...) } catch {}` that "tolerates" a
 * missing table therefore only moves the failure to the next statement of the order.
 *
 * Two tools:
 * - `runTolerating` runs a write in a savepoint (inside a transaction) or a short
 *   transaction of its own (plain database), so a tolerated error is rolled back on its
 *   own and the caller's transaction stays usable. Costs one SAVEPOINT per write.
 * - `createSchemaProbe` checks once per process (cached `ttlMs`, default 60 s) whether the
 *   tables and columns a writer needs exist, so the normal case costs nothing extra:
 *     present  -> the write runs directly, no savepoint; an error propagates with its own
 *                 SQLSTATE (and a tolerated one makes the next call probe again);
 *     missing  -> the write is skipped (deploy ahead of its migration);
 *     unknown  -> the probe itself failed: the write runs through `runTolerating`.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";

type Db = PostgresJsDatabase<Record<string, unknown>>;

const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * SQLSTATE of a PostgreSQL error. drizzle 0.45 wraps driver errors in a DrizzleQueryError
 * whose own `code` is unset and whose `cause` is the postgres.js error, so `err.code` alone
 * never matches; this follows `cause` a few levels. Node/network codes (ECONNRESET, ...)
 * are not SQLSTATEs and give undefined.
 */
export function pgErrorCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let depth = 0; depth < 4 && e != null && typeof e === "object"; depth += 1) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && SQLSTATE.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

export type ToleratedResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; error: unknown };

/**
 * Run `fn` in a savepoint (inside a transaction) or its own transaction (plain database).
 * `fn` must issue its statements on the `scope` it is given, not on `db`.
 *
 * - success: kept with the caller's transaction, `{ ok: true }`;
 * - error with a code in `tolerated`: rolled back to the savepoint, `{ ok: false, code }`;
 * - any other error: rolled back to the savepoint and rethrown.
 */
export async function runTolerating<T>(
  db: Db,
  tolerated: readonly string[],
  fn: (scope: Db) => Promise<T>
): Promise<ToleratedResult<T>> {
  try {
    const value = await db.transaction(async (scope) => fn(scope as unknown as Db));
    return { ok: true, value };
  } catch (error) {
    const code = pgErrorCode(error);
    if (code !== undefined && tolerated.includes(code)) return { ok: false, code, error };
    throw error;
  }
}

export type SchemaState = "present" | "missing" | "unknown";

/** A table (resolved through the search path, as the writer's unqualified SQL is) and columns. */
export type SchemaRequirement = { table: string; columns?: readonly string[] };

export type GuardedWrite<T> =
  | { ok: true; value: T; mode: "direct" | "savepoint" }
  | { ok: false; mode: "skipped" }
  | { ok: false; mode: "savepoint"; code: string; error: unknown };

export interface SchemaProbe<K extends string> {
  /** Cached state of every requirement; probes at most once per TTL. Never throws. */
  states(db: Db): Promise<Readonly<Record<K, SchemaState>>>;
  /**
   * Run `fn` as the state of `key` allows (see the file header). `tolerated` are the
   * SQLSTATEs that mean "this object is missing" (42P01, 42703).
   */
  write<T>(
    db: Db,
    key: K,
    tolerated: readonly string[],
    fn: (scope: Db) => Promise<T>
  ): Promise<GuardedWrite<T>>;
  /** Forget the cached result: the next call probes again. */
  invalidate(): void;
  /** Tests: forget the cache and counters. */
  resetForTests(): void;
  /** Tests: the next probe runs a statement that fails on the database. */
  failNextProbeForTests(): void;
  /** Tests: probes run since the last reset. */
  probeCountForTests(): number;
}

function rowsOf(r: unknown): Record<string, unknown>[] {
  return (Array.isArray(r) ? r : ((r as { rows?: unknown[] })?.rows ?? [])) as Record<string, unknown>[];
}

export function createSchemaProbe<K extends string>(
  name: string,
  requirements: Readonly<Record<K, SchemaRequirement>>,
  opts: { ttlMs?: number; now?: () => number } = {}
): SchemaProbe<K> {
  const ttlMs = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const keys = Object.keys(requirements) as K[];
  const tables = [...new Set(keys.map((k) => requirements[k].table))];
  let cached: { states: Record<K, SchemaState>; until: number } | null = null;
  let inflight: Promise<Record<K, SchemaState>> | null = null;
  let failNext = false;
  let probes = 0;
  let failureLoggedAt = Number.NEGATIVE_INFINITY;

  const every = (state: SchemaState) =>
    Object.fromEntries(keys.map((k) => [k, state])) as Record<K, SchemaState>;

  // One catalog read for every table: existence through the search path and its columns.
  // Inside a transaction it runs in a savepoint, so a failure cannot abort the caller's
  // transaction; it runs once per TTL per process, not per write.
  async function probe(db: Db): Promise<Record<K, SchemaState>> {
    probes += 1;
    const fail = failNext;
    failNext = false;
    try {
      const rows = await db.transaction(async (scope) =>
        rowsOf(
          await scope.execute(
            fail
              ? sql`SELECT 1 / 0 AS schema_probe_failure_for_tests`
              : sql`
                SELECT t.name AS tbl,
                       to_regclass(t.name) IS NOT NULL AS present,
                       COALESCE((
                         SELECT json_agg(a.attname)::text
                         FROM pg_attribute a
                         WHERE a.attrelid = to_regclass(t.name) AND a.attnum > 0 AND NOT a.attisdropped
                       ), '[]') AS cols
                FROM jsonb_array_elements_text(${JSON.stringify(tables)}::text::jsonb) AS t(name)
              `
          )
        )
      );
      const byTable = new Map<string, Set<string> | null>();
      for (const r of rows) {
        const cols = r.present === true ? new Set<string>(JSON.parse(String(r.cols ?? "[]")) as string[]) : null;
        byTable.set(String(r.tbl), cols);
      }
      const out = every("missing");
      for (const k of keys) {
        const cols = byTable.get(requirements[k].table);
        if (cols === undefined) {
          out[k] = "unknown";
        } else if (cols !== null && (requirements[k].columns ?? []).every((c) => cols.has(c))) {
          out[k] = "present";
        }
      }
      return out;
    } catch (err) {
      if (now() - failureLoggedAt >= ttlMs) {
        failureLoggedAt = now();
        console.warn(
          `[schema-probe] ${name}: probe failed (${pgErrorCode(err) ?? (err instanceof Error ? err.message : "error")}); writes use savepoints until the next probe`
        );
      }
      return every("unknown");
    }
  }

  async function states(db: Db): Promise<Record<K, SchemaState>> {
    if (cached && now() < cached.until) return cached.states;
    if (!inflight) {
      inflight = probe(db)
        .then((s) => {
          cached = { states: s, until: now() + ttlMs };
          return s;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  async function write<T>(
    db: Db,
    key: K,
    tolerated: readonly string[],
    fn: (scope: Db) => Promise<T>
  ): Promise<GuardedWrite<T>> {
    const state = (await states(db))[key];
    if (state === "missing") return { ok: false, mode: "skipped" };
    if (state === "present") {
      try {
        return { ok: true, value: await fn(db), mode: "direct" };
      } catch (err) {
        // The object went missing after the probe (a rollback migration): this write fails
        // with its own code, and the next one probes again instead of failing too.
        const code = pgErrorCode(err);
        if (code !== undefined && tolerated.includes(code)) cached = null;
        throw err;
      }
    }
    const r = await runTolerating(db, tolerated, fn);
    if (r.ok) return { ok: true, value: r.value, mode: "savepoint" };
    if (cached) cached.states[key] = "missing";
    return { ok: false, mode: "savepoint", code: r.code, error: r.error };
  }

  return {
    states,
    write,
    invalidate: () => {
      cached = null;
    },
    resetForTests: () => {
      cached = null;
      inflight = null;
      failNext = false;
      probes = 0;
      failureLoggedAt = Number.NEGATIVE_INFINITY;
    },
    failNextProbeForTests: () => {
      failNext = true;
    },
    probeCountForTests: () => probes,
  };
}
