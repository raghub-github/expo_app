/**
 * Rider earning review: delivered orders whose rider was not paid by the engine, and why.
 *
 * Read-only. It lists the same settlement answer as the rider pages (ledger rows, linked
 * credit requests, the backend's rider-earning events) and never posts or changes money;
 * a correction is a separate, approved wallet credit.
 */
import type { RiderOrderSettlement, RiderOrderSettlementStatus } from "./rider-order-settlement-status";

export type RiderEarningReviewGroup = "action" | "manual" | "waiting" | "ok";

const GROUP: Record<RiderOrderSettlementStatus, RiderEarningReviewGroup> = {
  failed: "action",
  needs_review: "action",
  partially_credited: "action",
  reversed: "action",
  manual_adjustment: "manual",
  manual_settled: "manual",
  pending: "waiting",
  credited: "ok",
  debited: "ok",
  not_applicable: "ok",
};

export function riderEarningReviewGroup(s: RiderOrderSettlement | null | undefined): RiderEarningReviewGroup {
  return s ? GROUP[s.status] : "action";
}

export type RiderEarningReviewRow = {
  orderCoreId: number;
  orderId: string;
  service: string;
  riderId: number;
  deliveredAt: string | null;
  group: RiderEarningReviewGroup;
  settlement: RiderOrderSettlement;
};

export type RiderEarningReviewSummary = {
  action: number;
  manual: number;
  waiting: number;
  /** Still owed on the "action" rows whose expected earning is known, ₹. */
  outstanding: number;
  /** "action" rows whose expected earning is unknown, so not in `outstanding`. */
  unknownExpected: number;
  /** Paid by hand above the expected earning, ₹. */
  aboveExpected: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function summariseRiderEarningReview(rows: RiderEarningReviewRow[]): RiderEarningReviewSummary {
  const out: RiderEarningReviewSummary = {
    action: 0,
    manual: 0,
    waiting: 0,
    outstanding: 0,
    unknownExpected: 0,
    aboveExpected: 0,
  };
  for (const r of rows) {
    if (r.group === "ok") continue;
    out[r.group] += 1;
    if (r.group === "action") {
      if (r.settlement.remainingAmount == null) out.unknownExpected += 1;
      else out.outstanding = round2(out.outstanding + r.settlement.remainingAmount);
    }
    if (r.group === "manual") out.aboveExpected = round2(out.aboveExpected + r.settlement.excessAmount);
  }
  return out;
}

export const RIDER_EARNING_REVIEW_DAYS = [7, 30, 90, 365] as const;
export const RIDER_EARNING_REVIEW_MAX_ORDERS = 300;

export function parseReviewDays(raw: string | null): number {
  const n = Number(raw);
  return (RIDER_EARNING_REVIEW_DAYS as readonly number[]).includes(n) ? n : 30;
}
