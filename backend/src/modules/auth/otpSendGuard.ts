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
 * longer leave a counter without an expiry (and such counters self-heal). If Redis is
 * unavailable, an in-process memory fallback still enforces the same limits (fail closed
 * for SMS spend). Limits are configurable via env; defaults are conservative for billing
 * safety while allowing normal login / resend.
 *
 * Keys: while REDIS_KEY_HMAC_SECRET is unset, the legacy key names are used (the
 * dashboard, partnersite and cxsite guards share them for the same phone). With the
 * secret set, the phone never appears in a key: `rl:otp:{hmac}:…`. Set the secret on
 * all four apps at the same time so they keep sharing one limit per phone.
 */
import { checkAndRecordLimits, fullKey, hashIdentifier, isRedisConfigured } from "@gatimitra/redis";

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
    const keys = otpLimitKeys(key);
    const r = await checkAndRecordLimits(
      {
        cooldownKey: keys.cooldown,
        cooldownSec: minInterval,
        windows: [
          { key: keys.w15, ttlSec: 15 * 60, cap: window15mCap },
          { key: keys.w1h, ttlSec: 60 * 60, cap: window1hCap },
          { key: keys.day, ttlSec: 24 * 3600, cap: dailyCap },
        ],
      },
      "otp",
    );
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
    // Redis error → in-memory fallback (still protect billing; never unlimited SMS).
    return checkMemory(key, Date.now(), limits);
  }
}

/** Test-only reset for in-memory fallback. */
export function __resetOtpSendGuardMemoryForTests(): void {
  memorySends.clear();
}
