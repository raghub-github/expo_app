/**
 * One payment-reconcile sweep, shared by BOTH schedulers:
 *
 *   - the in-process legacy tick (backend, RECONCILER_LEGACY_TICK_ENABLED), and
 *   - the payment-worker's repeatable BullMQ job, which calls
 *     POST /v1/internal/payments/reconcile.
 *
 * Production runs both. They now take the SAME lock, so at most one sweep runs
 * at a time across schedulers and backend instances; the other trigger skips
 * that interval. Each flow's own writes stay idempotent / compare-and-set — the
 * lock only prevents duplicate work, it is not the money guard.
 *
 * While Redis is unavailable the lock cannot be taken and the sweep is skipped
 * (no local fallback: this is a money path). Webhooks keep finalising payments;
 * the next sweep after recovery catches up.
 */
import { withLockOutcome, type LockRun } from "@gatimitra/redis";
import { getDb } from "../../db/client.js";
import { reconcilePendingPayments } from "../../modules/orders/order.placement.service.js";
import { reconcileOnboardingPayments } from "../rider-onboarding-payment.service.js";
import { reconcileMerchantSubscriptionPayments } from "../merchant-subscription-payment-reconcile.service.js";
import { reconcileRideFarePayments } from "../ride-fare-payment-reconcile.service.js";
import { reconcileParcelFarePayments } from "../parcel-fare-payment-reconcile.service.js";
import { reconcileAnchoredPayments } from "./anchored-payment-recovery.js";
import { reconcileWalletTopups } from "../wallet-topup-payment.service.js";
import { reconcileMerchantOnboardingPayments } from "../merchant-onboarding-payment-reconcile.service.js";

export const PAYMENT_RECONCILER_LOCK = "tick:payment-reconciler";

type Log = { error: (obj: unknown, msg?: string) => void };

/** Lock TTL: two intervals, at least 60 s (unchanged from the legacy tick). */
export function paymentReconcilerLockTtlMs(intervalSec: number): number {
  return Math.max(intervalSec * 1000 * 2, 60_000);
}

export type ReconcileSweep = readonly [label: string, run: () => Promise<unknown>];

/** The production flows, in their historical order (unchanged from the legacy tick). */
export function defaultPaymentReconcileSweeps(): ReconcileSweep[] {
  const db = getDb();
  return [
    ["reconcile_customer_pending", () => reconcilePendingPayments(db)],
    ["reconcile_onboarding", () => reconcileOnboardingPayments(db)],
    ["reconcile_merchant_subscription", () => reconcileMerchantSubscriptionPayments()],
    ["reconcile_ride_fare", () => reconcileRideFarePayments()],
    ["reconcile_parcel_fare", () => reconcileParcelFarePayments()],
    ["reconcile_anchored_payments", () => reconcileAnchoredPayments()],
    ["reconcile_wallet_topups", () => reconcileWalletTopups()],
    ["reconcile_merchant_onboarding", () => reconcileMerchantOnboardingPayments()],
  ];
}

/** All reconcile flows, sequentially, each isolated so one failure never blocks the others. */
export async function runAllPaymentReconcilers(
  log: Log,
  sweeps: readonly ReconcileSweep[] = defaultPaymentReconcileSweeps(),
): Promise<void> {
  for (const [label, run] of sweeps) {
    await run().catch((err) => log.error({ err }, label));
  }
}

/** Run one sweep under the shared lock. `ran: false` → another trigger holds it, or Redis is unavailable. */
export async function runAllPaymentReconcilersLocked(
  log: Log,
  intervalSec: number,
  sweeps?: readonly ReconcileSweep[],
): Promise<LockRun<void>> {
  // Money work: never run without Redis, even in optional (development) mode.
  return withLockOutcome(
    PAYMENT_RECONCILER_LOCK,
    paymentReconcilerLockTtlMs(intervalSec),
    () => runAllPaymentReconcilers(log, sweeps ?? defaultPaymentReconcileSweeps()),
    { fallback: "skip" },
  );
}
