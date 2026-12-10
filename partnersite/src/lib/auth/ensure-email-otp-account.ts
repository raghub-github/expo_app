/**
 * Partner registration: make a brand-new email receive the 8-digit OTP email.
 *
 * Why this exists: the shared Supabase project has email auto-confirm OFF. For an
 * email with no account (or an unconfirmed one), `signInWithOtp` creates the user
 * and sends Supabase's "Confirm signup" template, which only carries a confirmation
 * link, so new merchants never got a code. An already-confirmed account gets the
 * "Magic Link" template instead, which carries the code; that is why existing users
 * always received their OTP.
 *
 * Before requesting the OTP, the server makes sure the account exists and is
 * confirmed, so every registration takes the same Magic Link path as an existing
 * user. Safe: confirming here grants nothing. A session is only issued by
 * verifyOtp with the code that Supabase mails to that inbox.
 *
 * Kept free of `@/` imports so it runs under plain `node --import tsx --test`.
 */

export type EmailAuthAccount = { id: string; confirmed: boolean };

export type CreateConfirmedResult =
  | { ok: true }
  | { ok: false; alreadyExists: boolean; message: string };

export type EnsureEmailOtpAccountDeps = {
  /** Non-SSO, non-deleted auth account for this (lower-cased) email, or null. */
  findByEmail(email: string): Promise<EmailAuthAccount | null>;
  /** Create the account already confirmed. Report "already exists" rather than throw. */
  createConfirmed(email: string): Promise<CreateConfirmedResult>;
  /** Mark an existing account's email as confirmed. Throws on failure. */
  confirm(id: string): Promise<void>;
};

export type EnsureEmailOtpAccountAction = "already_confirmed" | "created" | "confirmed_existing";

export async function ensureEmailOtpAccount(
  email: string,
  deps: EnsureEmailOtpAccountDeps
): Promise<EnsureEmailOtpAccountAction> {
  const existing = await deps.findByEmail(email);
  if (existing?.confirmed) return "already_confirmed";
  if (existing) {
    // Includes merchants who already hit the bug: their account sits unconfirmed,
    // and every retry would send the link-only mail again.
    await deps.confirm(existing.id);
    return "confirmed_existing";
  }

  const created = await deps.createConfirmed(email);
  if (created.ok) return "created";
  if (!created.alreadyExists) throw new Error(created.message || "Could not create account");

  // Lost a race with a concurrent request: settle whatever exists now.
  const now = await deps.findByEmail(email);
  if (!now) throw new Error("Account exists but could not be read back");
  if (now.confirmed) return "already_confirmed";
  await deps.confirm(now.id);
  return "confirmed_existing";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lower-cased, trimmed email, or null when it is not a plausible address. */
export function normalizeRegistrationEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** "rahul@gmail.com" → "r***@gmail.com" for logs. */
export function maskEmail(email: string): string {
  return email.replace(/^(.)[^@]*(@.*)$/, "$1***$2");
}

/**
 * Small in-process sliding-window limiter. It only gates account preparation;
 * the OTP email itself is still rate-limited by Supabase.
 */
export function createSlidingWindowLimiter(opts: { max: number; windowMs: number; maxKeys?: number }) {
  const hits = new Map<string, number[]>();
  const maxKeys = opts.maxKeys ?? 10_000;
  return {
    /** Records the attempt when allowed. Returns seconds to wait when not. */
    check(key: string, nowMs: number = Date.now()): { allowed: true } | { allowed: false; retryAfterSec: number } {
      if (!key) return { allowed: true };
      if (hits.size > maxKeys) {
        for (const [k, stamps] of hits) {
          if (!stamps.length || nowMs - stamps[stamps.length - 1]! > opts.windowMs) hits.delete(k);
        }
      }
      const recent = (hits.get(key) ?? []).filter((t) => nowMs - t < opts.windowMs);
      if (recent.length >= opts.max) {
        hits.set(key, recent);
        const retryAfterMs = opts.windowMs - (nowMs - recent[0]!);
        return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }
      recent.push(nowMs);
      hits.set(key, recent);
      return { allowed: true };
    },
  };
}
