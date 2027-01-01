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
 * snapshot / assignment / orders_core.rider_earning). When nothing was recorded (the
 * engine never posted, so there was no payout to record) it is what the backend's pay
 * rules give for the order, reported with the exception event (payload.computedEarning,
 * previewRiderOrderEarning); expectedSource says which. The customer's delivery fee is
 * NOT the rider's earning (rider pay is the leg-slab engine), so it is never used;
 * when neither amount exists, expected is unknown.
 *
 * Expected decides the manual statuses: less than expected is "partially credited" with
 * the amount still due, expected or more is "fully settled manually", with any excess
 * reported separately. Only credits linked to this order count towards it.
 */

export type RiderOrderSettlementStatus =
  | "credited"
  | "debited"
  /** The automatic earning was posted and then taken back in full. */
  | "reversed"
  /** Linked manual credits cover the expected earning. */
  | "manual_settled"
  /** Linked manual credits exist, but the expected earning is unknown. */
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
  /** What the pay rules give for the order (₹), when the backend reported it. */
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
  /** Taken back later by a reversal entry (ref reverse_credit_req_<id>), ₹. */
  reversedAmount?: number;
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
  /** Approved credit requests linked to this order, net of reversals. */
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
  /** Where expectedAmount comes from: the recorded payout, or the pay rules. */
  expectedSource: "recorded" | "pay_rule" | null;
  creditedAmount: number;
  automaticAmount: number;
  /** Taken from the wallet for this order (cash platform share, penalty), ₹. */
  debitedAmount: number;
  manualAmount: number;
  manualPendingAmount: number;
  /** expected − credited, when expected is known; null otherwise. */
  remainingAmount: number | null;
  /** Linked manual credits above the expected earning (0 when not above, or unknown). */
  excessAmount: number;
  /**
   * An automatic credit below the payout recorded for the order, ₹ (0 when not below, or
   * within RIDER_EARNING_SHORTFALL_TOLERANCE: a finished trip is re-priced on its real
   * distance and time, so small differences are normal). Informs; the status stays credited.
   */
  belowRecordedAmount: number;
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

/** Re-pricing and rounding differences up to this many ₹ are not worth flagging. */
export const RIDER_EARNING_SHORTFALL_TOLERANCE = 5;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const EVENT_REASON: Record<string, string> = {
  RIDER_EARNING_NO_PAY_RULE: "No active rider pay rule matched this trip's distances",
  RIDER_EARNING_MANUAL_CREDIT_EXISTS: "A manual credit is linked to this order, so the automatic credit was skipped",
  RIDER_EARNING_CREDIT_FAILED: "The automatic credit attempt failed",
  RIDER_EARNING_NOT_ELIGIBLE: "The order was not eligible for an automatic credit",
  RIDER_EARNING_LEDGER_REF_CONFLICT:
    "An older order used the same internal number, so the automatic credit was held for review",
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

function positive(n: number | null | undefined): number | null {
  return n != null && Number.isFinite(Number(n)) && Number(n) > 0 ? round2(Number(n)) : null;
}

export function resolveRiderOrderSettlement(input: RiderOrderSettlementInput): RiderOrderSettlement {
  const recorded = positive(input.expectedAmount);
  const rule = positive(input.ruleAmount ?? input.failureEvent?.computedEarning);
  const expected = recorded ?? rule;
  const automaticNet = input.automaticNet;
  const automaticAmount = automaticNet != null && automaticNet > 0 ? round2(automaticNet) : 0;
  const manualAmount = round2(Math.max(0, input.manualApproved));
  const manualPendingAmount = round2(Math.max(0, input.manualPending));
  const failureReason = describeRiderEarningFailure(input.failureEvent);

  const base = {
    expectedAmount: expected,
    expectedSource: recorded != null ? ("recorded" as const) : rule != null ? ("pay_rule" as const) : null,
    automaticAmount,
    debitedAmount: automaticNet != null && automaticNet < 0 ? round2(-automaticNet) : 0,
    manualAmount,
    manualPendingAmount,
    excessAmount: 0,
    belowRecordedAmount: 0,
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
    const shortfall = recorded != null ? round2(recorded - automaticAmount - manualAmount) : 0;
    return {
      ...base,
      status: "credited",
      label: manualAmount > 0 ? "Credited automatically + manual extra" : "Credited automatically",
      creditedAmount: round2(automaticAmount + manualAmount),
      remainingAmount: 0,
      excessAmount: manualAmount,
      belowRecordedAmount: shortfall > RIDER_EARNING_SHORTFALL_TOLERANCE ? shortfall : 0,
      manual: false,
      creditedAt: input.automaticCreditedAt,
      failureReason: null,
    };
  }

  // Rows exist and cancel out: the earning was posted, then taken back.
  if (automaticNet === 0 && input.automaticRefs.length > 0 && manualAmount <= 0) {
    return {
      ...base,
      status: "reversed",
      label: "Reversed",
      creditedAmount: 0,
      remainingAmount: null,
      manual: false,
      creditedAt: input.automaticCreditedAt,
      failureReason,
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

  // Delivered, and the engine has not posted a credit: linked manual credits settle it.
  if (manualAmount > 0) {
    const partial = expected != null && manualAmount + 0.005 < expected;
    return {
      ...base,
      status: expected == null ? "manual_adjustment" : partial ? "partially_credited" : "manual_settled",
      label: expected == null ? "Manual credit" : partial ? "Partially credited" : "Fully settled manually",
      creditedAmount: manualAmount,
      remainingAmount: remaining(expected, manualAmount),
      excessAmount: expected == null ? 0 : round2(Math.max(0, manualAmount - expected)),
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
