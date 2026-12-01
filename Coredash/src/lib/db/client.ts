import "server-only";

import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import {
  DB_QUERY_DEADLINE_MS,
  DbTimeoutError,
  isDbTimeoutError,
  withQueryDeadline,
} from "@/lib/db/deadline";

import { createPoolWatchdog } from "@/lib/db/pool-watchdog";

export { DB_QUERY_DEADLINE_MS, DbTimeoutError, isDbTimeoutError, withQueryDeadline };

let _db: ReturnType<typeof drizzle> | null = null;
let _sql: ReturnType<typeof postgres> | null = null;

/**
 * Replace a wedged pool (see pool-watchdog.ts — prod had all 12/12 sockets
 * stuck for days). The deadline in withQueryDeadline only bounds the REQUEST;
 * its `.cancel()` cannot free a slot whose session is stuck behind the
 * transaction pooler. `end({ timeout: 1 })` force-closes those sockets, and
 * the next getDb()/getSql() builds a fresh pool.
 */
function rebuildPool(): void {
  const old = _sql;
  _sql = null;
  _db = null;
  if (old) void old.end({ timeout: 1 }).catch(() => undefined);
}

const poolWatchdog = createPoolWatchdog({
  probe: async () => {
    const sql = _sql;
    if (!sql) return false; // no pool yet → nothing to heal, don't open one
    await sql`select 1`;
    return true;
  },
  rebuild: rebuildPool,
  probeTimeoutMs: 10_000,
  failuresBeforeRebuild: 2,
  minRebuildGapMs: 60_000,
});

export function getDb() {
  if (_db) return _db;
  poolWatchdog.start(15_000);
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  const sql = postgres(databaseUrl, {
    max: 12,
    idle_timeout: 20,
    connect_timeout: 8,
    max_lifetime: 60 * 10,
    prepare: false,
    ...({ max_pipeline: 1 } as Record<string, number>),
    types: {
      date: {
        to: 1184,
        from: [1082, 1114, 1184],
        serialize: (value: Date | string) =>
          value instanceof Date ? value.toISOString() : String(value),
        parse: (value: string) => value,
      },
    },
    connection: {
      // NOTE: these are startup parameters, and Supavisor (the Supabase
      // transaction pooler we connect through on :6543) SILENTLY DROPS them.
      // Verified against production: with both set here, the server still
      // reports statement_timeout = 2min and
      // idle_in_transaction_session_timeout = 0, and a 25s query ran to
      // completion. They are kept because they DO apply on a direct :5432
      // connection, but nothing may depend on them — the real guard is the
      // client-side deadline in @/lib/db/deadline.
      statement_timeout: 20_000,
      idle_in_transaction_session_timeout: 20_000,
    },
  });

  _sql = sql;
  _db = drizzle(sql);
  return _db;
}

export function getSql() {
  if (!_sql) getDb();
  return _sql!;
}

const RETRYABLE_PG_CODES = new Set([
  "08P01",
  "08006",
  "08003",
  "57P01",
  "57P02",
  "57P03",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
]);

export function isRetryablePgError(error: unknown): boolean {
  if (error == null || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && RETRYABLE_PG_CODES.has(code)) return true;
  const message = String((error as { message?: unknown }).message ?? "").toLowerCase();
  return (
    message.includes("bind message supplies") ||
    message.includes("econnreset") ||
    message.includes("connection terminated") ||
    message.includes("connection reset") ||
    message.includes("aborted")
  );
}

export async function withPgRetry<T>(run: () => Promise<T>, label: string, attempts = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await withQueryDeadline(run, label);
    } catch (error) {
      lastError = error;
      // A deadline must never be retried: that would double the wait that the
      // deadline exists to bound. It is, however, the earliest sign of a
      // wedged pool — probe now instead of waiting for the next interval.
      if (isDbTimeoutError(error)) {
        void poolWatchdog.tick();
        throw error;
      }
      if (attempt === attempts || !isRetryablePgError(error)) throw error;
      console.warn(`[coredash:db] ${label}: retry ${attempt}`);
      await new Promise((r) => setTimeout(r, 250 * attempt));
    }
  }
  throw lastError;
}

export async function safeQuery<T>(label: string, run: () => Promise<T>, fallback: unknown): Promise<T> {
  try {
    return await withPgRetry(run, label);
  } catch (error) {
    console.error(`[coredash:db] ${label}`, error);
    return fallback as T;
  }
}

/** List queries must not swallow errors — empty fallback looks like “users missing”. */
export async function requiredQuery<T>(label: string, run: () => Promise<T>): Promise<T> {
  return withPgRetry(run, label);
}

export function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function str(value: unknown): string {
  return value == null ? "" : String(value);
}
