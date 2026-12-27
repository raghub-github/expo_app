/**
 * Durable fallback for the per-phone OTP send limit (U-11).
 *
 * Used only when OTP_GUARD_DB_LEDGER is on (default off) and Redis is configured
 * but a check fails (outage, circuit open): the limit is then served from
 * PostgreSQL instead of a per-process memory map, so it still holds across
 * backend replicas and restarts. If this fallback is unavailable too (no HMAC
 * secret, migration 0671 not applied, database error), the caller falls back to
 * the in-process limiter with the same caps: never unlimited, never a refusal
 * of every send.
 *
 * Storage: public.otp_send_ledger (0671), one row per allowed send, identified
 * by an HMAC of the phone (REDIS_KEY_HMAC_SECRET, domain "otp-send-phone-db"):
 * the phone number is never stored. Rolling windows (cooldown, 15 min, 1 h,
 * 24 h) with the same caps as the Redis limiter. One short transaction per
 * check, serialised per phone with a transaction-scoped advisory lock, so
 * concurrent sends for one phone cannot both pass. Rows older than two days are
 * purged in small batches.
 */
import { hashIdentifier } from "@gatimitra/redis";

export type OtpDbLimits = { minIntervalSec: number; window15mCap: number; window1hCap: number; dailyCap: number };

export type OtpDbDecision =
  | { allowed: true }
  | { allowed: false; reason: "cooldown" | "window_15m" | "window_1h" | "daily_cap"; retryAfterSec: number };

/** Ages in milliseconds relative to the check time; null when there is no such send. */
export type OtpLedgerStats = {
  lastAgeMs: number | null;
  w15: number;
  w15OldestAgeMs: number | null;
  w1h: number;
  w1hOldestAgeMs: number | null;
  day: number;
  dayOldestAgeMs: number | null;
};

const MIN_15 = 15 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function retryAfter(windowMs: number, oldestAgeMs: number | null): number {
  const left = windowMs - (oldestAgeMs ?? 0);
  return Math.max(1, Math.ceil(left / 1000));
}

/** Pure decision from the ledger counts (same order as the Redis limiter: cooldown, 15 min, 1 h, day). */
export function decideFromLedger(s: OtpLedgerStats, l: OtpDbLimits): OtpDbDecision {
  const minMs = l.minIntervalSec * 1000;
  if (s.lastAgeMs != null && s.lastAgeMs < minMs) {
    return { allowed: false, reason: "cooldown", retryAfterSec: retryAfter(minMs, s.lastAgeMs) };
  }
  if (s.w15 >= l.window15mCap) return { allowed: false, reason: "window_15m", retryAfterSec: retryAfter(MIN_15, s.w15OldestAgeMs) };
  if (s.w1h >= l.window1hCap) return { allowed: false, reason: "window_1h", retryAfterSec: retryAfter(HOUR, s.w1hOldestAgeMs) };
  if (s.day >= l.dailyCap) return { allowed: false, reason: "daily_cap", retryAfterSec: retryAfter(DAY, s.dayOldestAgeMs) };
  return { allowed: true };
}

/** HMAC of the phone key for the ledger, or null when no server secret is configured. */
export function otpLedgerPhoneHash(phoneKey: string): string | null {
  return hashIdentifier("otp-send-phone-db", phoneKey);
}

type Row = {
  last_age_ms: number | null;
  w15: number;
  w15_oldest_age_ms: number | null;
  w1h: number;
  w1h_oldest_age_ms: number | null;
  d: number;
  d_oldest_age_ms: number | null;
};

type TxLike = <T>(strings: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
type SqlLike = { begin: <T>(fn: (tx: TxLike) => Promise<T>) => Promise<T> } & TxLike;

const num = (v: unknown): number | null => (v == null ? null : Number(v));

let purgeCounter = 0;

/**
 * Check and record one send in the database ledger. Throws when the fallback
 * cannot decide (no HMAC secret, no table, database error): the caller then
 * uses the in-process limiter with the same caps.
 */
export async function checkAndRecordOtpSendDb(phoneKey: string, limits: OtpDbLimits, sqlOverride?: SqlLike): Promise<OtpDbDecision> {
  const hash = otpLedgerPhoneHash(phoneKey);
  if (!hash) throw new Error("otp ledger: REDIS_KEY_HMAC_SECRET is not configured");
  const sql: SqlLike = sqlOverride ?? ((await import("../../db/client.js")).getSql() as unknown as SqlLike);

  const decision = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`otp-send-db:${hash}`}, 0))`;
    // One clock for the whole check, read after the lock: a send committed by
    // the previous holder is always in the past.
    const rows = await tx<Row[]>`
      SELECT
        (extract(epoch FROM (t.ts - max(l.sent_at))) * 1000)::float8 AS last_age_ms,
        count(l.id) FILTER (WHERE l.sent_at > t.ts - interval '15 minutes')::int AS w15,
        (extract(epoch FROM (t.ts - min(l.sent_at) FILTER (WHERE l.sent_at > t.ts - interval '15 minutes'))) * 1000)::float8 AS w15_oldest_age_ms,
        count(l.id) FILTER (WHERE l.sent_at > t.ts - interval '1 hour')::int AS w1h,
        (extract(epoch FROM (t.ts - min(l.sent_at) FILTER (WHERE l.sent_at > t.ts - interval '1 hour'))) * 1000)::float8 AS w1h_oldest_age_ms,
        count(l.id)::int AS d,
        (extract(epoch FROM (t.ts - min(l.sent_at))) * 1000)::float8 AS d_oldest_age_ms
      FROM (SELECT clock_timestamp() AS ts) t
      LEFT JOIN public.otp_send_ledger l
        ON l.phone_hash = ${hash} AND l.sent_at > t.ts - interval '24 hours'
      GROUP BY t.ts
    `;
    const r = rows[0];
    const d = decideFromLedger(
      {
        lastAgeMs: num(r?.last_age_ms),
        w15: Number(r?.w15 ?? 0),
        w15OldestAgeMs: num(r?.w15_oldest_age_ms),
        w1h: Number(r?.w1h ?? 0),
        w1hOldestAgeMs: num(r?.w1h_oldest_age_ms),
        day: Number(r?.d ?? 0),
        dayOldestAgeMs: num(r?.d_oldest_age_ms),
      },
      limits,
    );
    if (d.allowed) {
      await tx`INSERT INTO public.otp_send_ledger (phone_hash, sent_at) VALUES (${hash}, clock_timestamp())`;
    }
    return d;
  });

  if (decision.allowed && ++purgeCounter % 50 === 0) {
    void sql`
      DELETE FROM public.otp_send_ledger
      WHERE id IN (SELECT id FROM public.otp_send_ledger WHERE sent_at < now() - interval '2 days' LIMIT 500)
    `.catch(() => undefined);
  }
  return decision;
}
