/**
 * Durable record of a delivered order whose rider earning was NOT posted.
 *
 * Before this, a ₹0 computed earning, an order already paid by hand, or a
 * failure in the credit path returned quietly: nothing was written, nothing
 * was logged, and the dashboard showed "Pending" forever (two food orders on
 * 2026-12-30). Every such outcome now writes a payment_events row
 * (source 'rider_earning') so it can be listed, alerted on and reconciled, and
 * the reconciler can tell "already reported" from "never seen".
 */
import { recordReconcilerFailure } from "./reconciler-guard.js";

export const RIDER_EARNING_EVENT_SOURCE = "rider_earning";

export const RIDER_EARNING_EVENT = {
  /** The pay rules produced ₹0 for a delivered order (no slab covers its distances). */
  NO_PAY_RULE: "RIDER_EARNING_NO_PAY_RULE",
  /** An admin credit request already names this order; automatic posting skipped. */
  MANUAL_CREDIT_EXISTS: "RIDER_EARNING_MANUAL_CREDIT_EXISTS",
  /** The credit path threw (database, pricing lookup...). Retried by the reconciler. */
  CREDIT_FAILED: "RIDER_EARNING_CREDIT_FAILED",
  /** Delivered, but the rider is not eligible (unassigned, assignment not completed...). */
  NOT_ELIGIBLE: "RIDER_EARNING_NOT_ELIGIBLE",
  /** An older order's ledger row already uses this order's reference (reused internal number). */
  LEDGER_REF_CONFLICT: "RIDER_EARNING_LEDGER_REF_CONFLICT",
} as const;

export type RiderEarningEventType = (typeof RIDER_EARNING_EVENT)[keyof typeof RIDER_EARNING_EVENT];

/**
 * Outcomes that do not change by retrying a few minutes later: they need a rule
 * change or a person. The reconciler waits before looking at such an order again.
 */
export const RIDER_EARNING_QUIET_EVENTS: readonly RiderEarningEventType[] = [
  RIDER_EARNING_EVENT.NO_PAY_RULE,
  RIDER_EARNING_EVENT.MANUAL_CREDIT_EXISTS,
  RIDER_EARNING_EVENT.NOT_ELIGIBLE,
  RIDER_EARNING_EVENT.LEDGER_REF_CONFLICT,
];

export async function recordRiderEarningException(args: {
  eventType: RiderEarningEventType;
  orderIdText: string | null;
  orderCoreId: number;
  riderId: number;
  message: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  console.warn(
    `[rider-earning] ${args.eventType}`,
    JSON.stringify({ orderCoreId: args.orderCoreId, riderId: args.riderId, message: args.message })
  );
  await recordReconcilerFailure({
    eventType: args.eventType,
    orderId: args.orderIdText,
    message: args.message,
    source: RIDER_EARNING_EVENT_SOURCE,
    payload: { orderCoreId: args.orderCoreId, riderId: args.riderId, ...(args.payload ?? {}) },
  });
}
