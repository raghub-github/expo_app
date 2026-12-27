/**
 * Per-phone OTP SEND guard — the universal safety net against SMS-bombing / billing runaway.
 *
 * BOTH OTP send chokepoints (the Supabase "Send SMS" hook and the direct /otp/request path)
 * call this BEFORE spending an MSG91 SMS. It enforces, per phone number:
 *   1. a minimum interval between two SMS (cooldown),
 *   2. a rolling 15-minute cap,
 *   3. a rolling 1-hour cap, and
 *   4. a rolling 24h cap.
 *
 * So no client bug, retry loop, or auto-resend — from ANY app — can trigger repeated real
 * SMS to a number.
 *
 * Redis-backed so the limit holds across replicas: ONE atomic Lua round trip
 * (checkAndRecordLimits) instead of up to seven separate commands, so a crash can no
 * longer leave a counter without an expiry (and such counters self-heal).
 *
 * When Redis is configured but fails (outage, circuit open), the limit is never
 * dropped and sends are never all refused:
 *   - OTP_GUARD_DB_LEDGER unset/off (default, the production behaviour before
 *     U-11): the same caps are enforced by the in-process limiter (per replica).
 *   - OTP_GUARD_DB_LEDGER=on (only after migration 0671 is applied and
 *     REDIS_KEY_HMAC_SECRET is set): the same caps are served from the
 *     PostgreSQL ledger (otpSendDbLimiter.ts, HMAC-identified phone), shared by
 *     every replica. If the ledger fails too (table missing, database error, no
 *     HMAC secret), the in-process limiter decides.
 * Each fallback is logged once per failure streak (without the phone). A process
 * with no Redis configured at all (local development, tests) uses the in-process
 * limiter. Limits are configurable via env; defaults are conservative for
 * billing safety while allowing normal login / resend.
 *
 * Keys: while REDIS_KEY_HMAC_SECRET is unset, the legacy key names are used (the
 * dashboard, partnersite and cxsite guards share them for the same phone). With the
 * secret set, the phone never appears in a key: `rl:otp:{hmac}:…`.
 *
 * Web apps (cxsite, partnersite, dashboard) call this same guard through the
 * internal endpoint POST /v1/auth/internal/otp-send-guard (otpGuardInternal.routes.ts),
 * so one phone has one budget across every app. Cut-over to hashed keys (U-11):
 *   1. deploy this backend; 2. point every web app at the endpoint
 *   (OTP_GUARD_BACKEND_URL + OTP_GUARD_INTERNAL_SECRET); 3. set
 *   REDIS_KEY_HMAC_SECRET on the backend. For 24 h after step 3 (the longest
 *   window) the guard also READS the legacy keys and counts them against the
 *   same caps, so sends recorded before the switch — or by a web app not yet
 *   moved — still count. Turn that off with OTP_GUARD_LEGACY_KEYS=off afterwards.
 */
import { checkAndRecordLimits, fullKey, hashIdentifier, isRedisConfigured, runCommand } from "@gatimitra/redis";
import { checkAndRecordOtpSendDb } from "./otpSendDbLimiter.js";

const NS = "otp:send:";

type OtpKeys = { cooldown: string; w15: string; w1h: string; day: string };

/** Redis keys for one phone key (last 10 digits). Exported for tests. */
export function otpLimitKeys(key: string, now: Date = new Date()): OtpKeys {
  const date = now.toISOString().slice(0, 10);
  const hashed = hashIdentifier("otp-send-phone", key);
  if (hashed) {
    const base = `rl:otp:{${hashed}}`;
    return {
      cooldown: fullKey(`${base}:cd`),
      w15: fullKey(`${base}:15m`),
      w1h: fullKey(`${base}:1h`),
      day: fullKey(`${base}:1d:${date}`),
    };
  }
  return {
    cooldown: fullKey(`${NS}cd:${key}`),
    w15: fullKey(`${NS}w15:${key}`),
    w1h: fullKey(`${NS}w1h:${key}`),
    day: fullKey(`${NS}day:${key}:${date}`),
  };
}

/** Legacy (pre-HMAC) key names, as the backend (prefixed) and the web guards (unprefixed) wrote them. */
export function legacyOtpLimitKeys(key: string, now: Date = new Date()): OtpKeys[] {
  const date = now.toISOString().slice(0, 10);
  const logical = {
    cooldown: `${NS}cd:${key}`,
    w15: `${NS}w15:${key}`,
    w1h: `${NS}w1h:${key}`,
    day: `${NS}day:${key}:${date}`,
  };
  const prefixed: OtpKeys = {
    cooldown: fullKey(logical.cooldown),
    w15: fullKey(logical.w15),
    w1h: fullKey(logical.w1h),
    day: fullKey(logical.day),
  };
  return prefixed.cooldown === logical.cooldown ? [prefixed] : [prefixed, logical];
}

/** Read the legacy keys during the cut-over (only when identifiers are hashed). Default on. */
export function otpLegacyKeyReadEnabled(): boolean {
  const raw = String(process.env.OTP_GUARD_LEGACY_KEYS ?? "").trim().toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

type LegacyUsage = { cooldownTtlSec: number; w15: number; w1h: number; day: number };

/** Usage already recorded under the legacy keys (summed over their variants). */
async function readLegacyUsage(key: string, now: Date): Promise<LegacyUsage> {
  const variants = legacyOtpLimitKeys(key, now);
  const out: LegacyUsage = { cooldownTtlSec: 0, w15: 0, w1h: 0, day: 0 };
  const replies = await runCommand("otp-legacy-read", "otp", async (r) => {
    const p = r.pipeline();
    for (const k of variants) p.ttl(k.cooldown).get(k.w15).get(k.w1h).get(k.day);
    return p.exec();
  });
  const val = (i: number): unknown => {
    const entry = replies?.[i] as [Error | null, unknown] | undefined;
    if (!entry || entry[0]) throw entry?.[0] ?? new Error("legacy read failed");
    return entry[1];
  };
  variants.forEach((_, v) => {
    const base = v * 4;
    const ttl = Number(val(base));
    if (ttl > 0 || ttl === -1) out.cooldownTtlSec = Math.max(out.cooldownTtlSec, ttl > 0 ? ttl : 1);
    out.w15 += Number(val(base + 1) ?? 0) || 0;
    out.w1h += Number(val(base + 2) ?? 0) || 0;
    out.day += Number(val(base + 3) ?? 0) || 0;
  });
  return out;
}

/** Defaults: stop storms without blocking a normal user resend after ~1 minute. */
export const OTP_MIN_INTERVAL_SEC = Number(process.env.OTP_SEND_MIN_INTERVAL_SEC) || 60;
export const OTP_WINDOW_15M_CAP = Number(process.env.OTP_SEND_15M_CAP) || 3;
export const OTP_WINDOW_1H_CAP = Number(process.env.OTP_SEND_1H_CAP) || 5;
export const OTP_DAILY_CAP = Number(process.env.OTP_SEND_DAILY_CAP) || 15;

export type OtpSendGuardReason = "cooldown" | "window_15m" | "window_1h" | "daily_cap";

export type OtpSendGuardResult =
  | { allowed: true }
  | { allowed: false; reason: OtpSendGuardReason; retryAfterSec: number };

type MemRecord = {
  lastSentAtMs: number;
  stamps: number[];
};

const memorySends = new Map<string, MemRecord>();
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_15M_MS = 15 * 60 * 1000;
const WINDOW_1H_MS = 60 * 60 * 1000;

/** Last-10-digit key so +91/0091/leading-zero variants of the same number share a limit. */
export function phoneKey(phone: string): string {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function positiveInt(raw: number | undefined, fallback: number): number {
  return Number.isFinite(raw) && (raw as number) > 0 ? Math.floor(raw as number) : fallback;
}

function checkMemory(
  key: string,
  nowMs: number,
  opts: { minIntervalSec: number; window15mCap: number; window1hCap: number; dailyCap: number },
): OtpSendGuardResult {
  if (memorySends.size > 10_000) {
    for (const [k, r] of memorySends) {
      if (nowMs - r.lastSentAtMs > DAY_MS) memorySends.delete(k);
    }
  }

  const rec = memorySends.get(key);
  const stamps = (rec?.stamps ?? []).filter((t) => nowMs - t < DAY_MS);

  if (rec) {
    const sinceLast = nowMs - rec.lastSentAtMs;
    const minIntervalMs = opts.minIntervalSec * 1000;
    if (sinceLast < minIntervalMs) {
      return {
        allowed: false,
        reason: "cooldown",
        retryAfterSec: Math.ceil((minIntervalMs - sinceLast) / 1000),
      };
    }
  }

  const in15 = stamps.filter((t) => nowMs - t < WINDOW_15M_MS).length;
  if (in15 >= opts.window15mCap) {
    const oldest = stamps.filter((t) => nowMs - t < WINDOW_15M_MS).sort((a, b) => a - b)[0]!;
    return {
      allowed: false,
      reason: "window_15m",
      retryAfterSec: Math.ceil((oldest + WINDOW_15M_MS - nowMs) / 1000),
    };
  }

  const in1h = stamps.filter((t) => nowMs - t < WINDOW_1H_MS).length;
  if (in1h >= opts.window1hCap) {
    const oldest = stamps.filter((t) => nowMs - t < WINDOW_1H_MS).sort((a, b) => a - b)[0]!;
    return {
      allowed: false,
      reason: "window_1h",
      retryAfterSec: Math.ceil((oldest + WINDOW_1H_MS - nowMs) / 1000),
    };
  }

  if (stamps.length >= opts.dailyCap) {
    const oldest = stamps.sort((a, b) => a - b)[0]!;
    return {
      allowed: false,
      reason: "daily_cap",
      retryAfterSec: Math.ceil((oldest + DAY_MS - nowMs) / 1000),
    };
  }

  stamps.push(nowMs);
  memorySends.set(key, { lastSentAtMs: nowMs, stamps });
  return { allowed: true };
}

/**
 * Atomically check the per-phone limits AND record this send. Call immediately before the
 * MSG91 send; if it returns `allowed:false`, DO NOT send — return 429 to the caller.
 */
export async function checkAndRecordOtpSend(
  phone: string,
  opts?: {
    minIntervalSec?: number;
    window15mCap?: number;
    window1hCap?: number;
    dailyCap?: number;
  },
): Promise<OtpSendGuardResult> {
  const key = phoneKey(phone);
  if (!key) return { allowed: true };

  const minInterval = Math.max(1, opts?.minIntervalSec ?? OTP_MIN_INTERVAL_SEC);
  const window15mCap = Math.max(1, positiveInt(opts?.window15mCap, OTP_WINDOW_15M_CAP));
  const window1hCap = Math.max(1, positiveInt(opts?.window1hCap, OTP_WINDOW_1H_CAP));
  const dailyCap = Math.max(1, opts?.dailyCap ?? OTP_DAILY_CAP);
  const limits = { minIntervalSec: minInterval, window15mCap, window1hCap, dailyCap };

  if (!isRedisConfigured()) {
    return checkMemory(key, Date.now(), limits);
  }

  try {
    const now = new Date();
    const keys = otpLimitKeys(key, now);
    // Cut-over: uses recorded under the legacy keys count against the same caps
    // (cap reduced by them: new + legacy > cap ⇔ new > cap − legacy).
    let legacy: LegacyUsage = { cooldownTtlSec: 0, w15: 0, w1h: 0, day: 0 };
    if (keys.cooldown !== legacyOtpLimitKeys(key, now)[0]!.cooldown && otpLegacyKeyReadEnabled()) {
      try {
        legacy = await readLegacyUsage(key, now);
      } catch {
        /* legacy keys are advisory during the cut-over; the hashed limit still applies */
      }
      if (legacy.cooldownTtlSec > 0) {
        return { allowed: false, reason: "cooldown", retryAfterSec: legacy.cooldownTtlSec };
      }
    }
    const r = await checkAndRecordLimits(
      {
        cooldownKey: keys.cooldown,
        cooldownSec: minInterval,
        windows: [
          { key: keys.w15, ttlSec: 15 * 60, cap: Math.max(0, window15mCap - legacy.w15) },
          { key: keys.w1h, ttlSec: 60 * 60, cap: Math.max(0, window1hCap - legacy.w1h) },
          { key: keys.day, ttlSec: 24 * 3600, cap: Math.max(0, dailyCap - legacy.day) },
        ],
      },
      "otp",
    );
    fallbackWarned = null;
    if (r.allowed) return { allowed: true };
    switch (r.blockedBy) {
      case 0:
        return { allowed: false, reason: "cooldown", retryAfterSec: r.ttlSec > 0 ? r.ttlSec : minInterval };
      case 1:
        return { allowed: false, reason: "window_15m", retryAfterSec: r.ttlSec > 0 ? r.ttlSec : 15 * 60 };
      case 2:
        return { allowed: false, reason: "window_1h", retryAfterSec: r.ttlSec > 0 ? r.ttlSec : 60 * 60 };
      default:
        return { allowed: false, reason: "daily_cap", retryAfterSec: r.ttlSec > 0 ? r.ttlSec : 3600 };
    }
  } catch {
    return limitWithoutRedis(key, limits);
  }
}

/**
 * Serve the limit from the database ledger while Redis fails (U-11, migration 0671).
 * Default OFF: the production behaviour before U-11 (in-process limiter). Turn on
 * only after 0671 is applied and REDIS_KEY_HMAC_SECRET is set.
 */
export function otpDbLedgerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env.OTP_GUARD_DB_LEDGER ?? "").trim().toLowerCase();
  return raw === "on" || raw === "true" || raw === "1";
}

let fallbackWarned: "db" | "memory" | "db-failed" | null = null;

/**
 * Redis failed. With OTP_GUARD_DB_LEDGER on, the database ledger decides; when it
 * is off, or the ledger fails too, the in-process limiter enforces the same caps.
 * Never unlimited, never a refusal of every send. Logged once per failure streak,
 * without the phone.
 */
async function limitWithoutRedis(
  key: string,
  limits: { minIntervalSec: number; window15mCap: number; window1hCap: number; dailyCap: number },
): Promise<OtpSendGuardResult> {
  if (!otpDbLedgerEnabled()) {
    if (fallbackWarned !== "memory") {
      console.warn("[otp-guard] Redis unavailable: per-phone send limit enforced in-process (OTP_GUARD_DB_LEDGER off)");
      fallbackWarned = "memory";
    }
    return checkMemory(key, Date.now(), limits);
  }
  try {
    const d = await checkAndRecordOtpSendDb(key, limits);
    if (fallbackWarned !== "db") {
      console.warn("[otp-guard] Redis unavailable: per-phone send limit served by the database ledger");
      fallbackWarned = "db";
    }
    return d;
  } catch (err) {
    if (fallbackWarned !== "db-failed") {
      console.error(
        "[otp-guard] Redis and the database ledger unavailable: per-phone send limit enforced in-process",
        String((err as { code?: unknown })?.code ?? (err as Error)?.message ?? "").slice(0, 120),
      );
      fallbackWarned = "db-failed";
    }
    return checkMemory(key, Date.now(), limits);
  }
}

/** Test-only reset for in-memory fallback. */
export function __resetOtpSendGuardMemoryForTests(): void {
  memorySends.clear();
  fallbackWarned = null;
}
