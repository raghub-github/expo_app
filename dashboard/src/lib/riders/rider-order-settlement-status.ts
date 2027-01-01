/**
 * Settlement status of one rider order's earning, for the control dashboard.
 *
 * Built only from durable records:
 *   - automatic ledger rows the backend posts for the order
 *     (rider_earn:delivery|tip|dyn:<id>, parcel_cash_settle:<id>, ride_cash_settle:<id>),
 *   - manual credit requests an agent linked to this order (wallet_credit_requests.order_id),
 *   - the latest rider-earning exception the backend recorded for the order
 *     (payment_events, source 'rider_earning').
 *
 * A general wallet adjustment (credit request with no order) never settles an
 * order's earning, so it is not an input here.
 *
 * The expected amount is the payout the engine recorded for the order (accept
 * snapshot / assignment / orders_core.rider_earning). The customer's delivery fee
 * is NOT the rider's earning (rider pay is the leg-slab engine), so it is never
 * used as an expected amount; when nothing was recorded, expected is unknown.
 *
 * The rule amount is what the backend's pay rules give for the order, reported with the
 * "manual credit exists" event (payload.computedEarning, previewRiderOrderEarning). It is
 * shown next to a manual credit so the order's own earning is visible, but it never
 * changes the status: only a recorded payout decides "partially credited".
 */

export type RiderOrderSettlementStatus =
  | "credited"
  | "debited"
  | "manual_adjustment"
  | "partially_credited"
  | "pending"
  | "failed"
  | "needs_review"
  | "not_applicable";

export type RiderEarningFailureEvent = {
  eventType: string;
  message: string | null;
  at: string | null;
  /** MANUAL_CREDIT_EXISTS only: what the pay rules give for the order (₹). */
  computedEarning?: number | null;
};

/** One credit request an agent linked to the order (wallet_credit_requests). */
export type RiderOrderManualCreditItem = {
  ref: string;
  amount: number;
  status: "approved" | "pending";
  /** The agent's reason, as entered. */
  reason: string | null;
  at: string | null;
};

export type RiderOrderSettlementInput = {
  delivered: boolean;
  /** Cancelled / failed order. */
  terminalNoPayout: boolean;
  /** Signed net of the automatic ledger rows; null when the order has none. */
  automaticNet: number | null;
  /** Latest created_at of the automatic ledger rows. */
  automaticCreditedAt: string | null;
  automaticRefs: string[];
  /** Approved credit requests linked to this order. */
  manualApproved: number;
  manualApprovedAt: string | null;
  manualRefs: string[];
  /** Pending (unreviewed) credit requests linked to this order. */
  manualPending: number;
  /** Each linked request, so a "Test" credit is never folded silently into a total. */
  manualItems?: RiderOrderManualCreditItem[];
  /** Engine-recorded payout for the order, when one exists. */
  expectedAmount: number | null;
  /** Pay-rule amount the backend reported for the order (failureEvent.computedEarning). */
  ruleAmount?: number | null;
  deliveredAt: string | null;
  now: Date;
  ridePaymentBlocked: boolean;
  failureEvent: RiderEarningFailureEvent | null;
};

export type RiderOrderSettlement = {
  status: RiderOrderSettlementStatus;
  label: string;
  expectedAmount: number | null;
  /** Pay-rule amount for the order when no payout was recorded; display only. */
  ruleAmount: number | null;
  creditedAmount: number;
  automaticAmount: number;
  manualAmount: number;
  manualPendingAmount: number;
  /** expected − credited, when expected is known; null otherwise. */
  remainingAmount: number | null;
  /** True when the order was (partly) paid by a manual credit and not by the engine. */
  manual: boolean;
  ledgerRefs: string[];
  creditedAt: string | null;
  failureReason: string | null;
  /** Automatic (engine) ledger refs only. */
  automaticRefs: string[];
  /** Linked manual credit requests, approved and pending. */
  manualItems: RiderOrderManualCreditItem[];
};

/** After this long without an automatic credit a delivered order needs a look. */
export const RIDER_EARNING_NEEDS_REVIEW_AFTER_MS = 10 * 60 * 1000;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const EVENT_REASON: Record<string, string> = {
  RIDER_EARNING_NO_PAY_RULE: "No active rider pay rule matched this trip's distances",
  RIDER_EARNING_MANUAL_CREDIT_EXISTS: "A manual credit is linked to this order, so the automatic credit was skipped",
  RIDER_EARNING_CREDIT_FAILED: "The automatic credit attempt failed",
  RIDER_EARNING_NOT_ELIGIBLE: "The order was not eligible for an automatic credit",
};

export function describeRiderEarningFailure(event: RiderEarningFailureEvent | null): string | null {
  if (!event) return null;
  const base = EVENT_REASON[event.eventType] ?? event.eventType;
  const msg = event.message?.trim();
  return msg && msg !== base ? `${base} (${msg})` : base;
}

function remaining(expected: number | null, credited: number): number | null {
  if (expected == null) return null;
  return round2(Math.max(0, expected - credited));
}

export function resolveRiderOrderSettlement(input: RiderOrderSettlementInput): RiderOrderSettlement {
  const expected =
    input.expectedAmount != null && Number.isFinite(input.expectedAmount) && input.expectedAmount > 0
      ? round2(input.expectedAmount)
      : null;
  const automaticNet = input.automaticNet;
  const automaticAmount = automaticNet != null && automaticNet > 0 ? round2(automaticNet) : 0;
  const manualAmount = round2(Math.max(0, input.manualApproved));
  const manualPendingAmount = round2(Math.max(0, input.manualPending));
  const failureReason = describeRiderEarningFailure(input.failureEvent);
  const ruleRaw = input.ruleAmount ?? input.failureEvent?.computedEarning ?? null;
  const ruleAmount =
    expected == null && ruleRaw != null && Number.isFinite(Number(ruleRaw)) && Number(ruleRaw) > 0
      ? round2(Number(ruleRaw))
      : null;

  const base = {
    expectedAmount: expected,
    ruleAmount,
    automaticAmount,
    manualAmount,
    manualPendingAmount,
    ledgerRefs: [...input.automaticRefs, ...input.manualRefs],
    automaticRefs: [...input.automaticRefs],
    manualItems: (input.manualItems ?? []).map((m) => ({ ...m })),
  };

  if (automaticNet != null && automaticNet < 0) {
    return {
      ...base,
      status: "debited",
      label: "Debit",
      creditedAmount: 0,
      remainingAmount: null,
      manual: false,
      creditedAt: input.automaticCreditedAt,
      failureReason: null,
    };
  }

  if (automaticNet != null && automaticNet > 0 && input.delivered) {
    // The engine's posting is the order's earning; a linked manual amount on top is extra.
    return {
      ...base,
      status: "credited",
      label: manualAmount > 0 ? "Credited + manual extra" : "Credited",
      creditedAmount: round2(automaticAmount + manualAmount),
      remainingAmount: 0,
      manual: false,
      creditedAt: input.automaticCreditedAt,
      failureReason: null,
    };
  }

  if (input.terminalNoPayout && automaticNet == null && manualAmount <= 0) {
    return {
      ...base,
      status: "not_applicable",
      label: "—",
      creditedAmount: 0,
      remainingAmount: null,
      manual: false,
      creditedAt: null,
      failureReason: null,
    };
  }

  if (!input.delivered) {
    return {
      ...base,
      status: "pending",
      label: input.ridePaymentBlocked ? "Pending (awaiting ride payment)" : "Pending",
      creditedAmount: manualAmount,
      remainingAmount: remaining(expected, manualAmount),
      manual: manualAmount > 0,
      creditedAt: input.manualApprovedAt,
      failureReason: null,
    };
  }

  // Delivered, and the engine has not posted a credit.
  if (manualAmount > 0) {
    const partial = expected != null && manualAmount + 0.005 < expected;
    return {
      ...base,
      status: partial ? "partially_credited" : "manual_adjustment",
      label: partial ? "Partially credited (manual)" : "Manual credit",
      creditedAmount: manualAmount,
      remainingAmount: remaining(expected, manualAmount),
      manual: true,
      creditedAt: input.manualApprovedAt,
      failureReason,
    };
  }

  if (manualPendingAmount > 0) {
    return {
      ...base,
      status: "pending",
      label: "Manual credit awaiting approval",
      creditedAmount: 0,
      remainingAmount: expected,
      manual: true,
      creditedAt: null,
      failureReason,
    };
  }

  if (input.ridePaymentBlocked) {
    return {
      ...base,
      status: "pending",
      label: "Pending (awaiting ride payment)",
      creditedAmount: 0,
      remainingAmount: expected,
      manual: false,
      creditedAt: null,
      failureReason: null,
    };
  }

  const deliveredMs = input.deliveredAt ? Date.parse(input.deliveredAt) : NaN;
  const recent =
    Number.isFinite(deliveredMs) &&
    input.now.getTime() - deliveredMs < RIDER_EARNING_NEEDS_REVIEW_AFTER_MS;
  if (recent && !input.failureEvent) {
    return {
      ...base,
      status: "pending",
      label: "Pending",
      creditedAmount: 0,
      remainingAmount: expected,
      manual: false,
      creditedAt: null,
      failureReason: null,
    };
  }

  const failed = input.failureEvent?.eventType === "RIDER_EARNING_CREDIT_FAILED";
  return {
    ...base,
    status: failed ? "failed" : "needs_review",
    label: failed ? "Credit failed" : "Not credited — needs review",
    creditedAmount: 0,
    remainingAmount: expected,
    manual: false,
    creditedAt: null,
    failureReason,
  };
}
