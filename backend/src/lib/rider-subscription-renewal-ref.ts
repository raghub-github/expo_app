/**
 * Idempotency helpers for rider subscription renewal charges.
 *
 * A renewal charge is identified by the subscription and the due time it pays
 * for, so every run that sees the same due period builds the same reference.
 * Migration 0663 adds a partial unique index on wallet_ledger (rider_id, ref)
 * for exactly this pattern; without it the pre-charge lookup still makes
 * sequential retries safe.
 */

/** Must match the WHERE clause of wallet_ledger_rider_sub_renew_ref_uidx (0663). */
export const RENEWAL_REF_PATTERN = /^rider_sub_renew:[0-9]+:due:[0-9]+$/;

/**
 * @param subscriptionId rider_subscriptions.id
 * @param dueEpochMs     next_deduction_at of the period being charged, in whole
 *                       epoch milliseconds, as text (read from SQL so no client
 *                       time-zone or precision conversion is involved)
 */
export function renewalPeriodRef(subscriptionId: number, dueEpochMs: string): string | null {
  if (!Number.isSafeInteger(subscriptionId) || subscriptionId <= 0) return null;
  const due = String(dueEpochMs ?? "").trim();
  if (!/^[0-9]{1,16}$/.test(due)) return null;
  const ref = `rider_sub_renew:${subscriptionId}:due:${due}`;
  return RENEWAL_REF_PATTERN.test(ref) ? ref : null;
}

/** Unique violation, whether raised by postgres.js directly or wrapped by drizzle. */
export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null | undefined;
  return e?.code === "23505" || e?.cause?.code === "23505";
}
