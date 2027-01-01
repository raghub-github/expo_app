import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveRiderOrderSettlement, type RiderOrderSettlementInput } from "./rider-order-settlement-status";
import {
  parseReviewDays,
  riderEarningReviewGroup,
  summariseRiderEarningReview,
  type RiderEarningReviewRow,
} from "./rider-earning-review";

const NOW = new Date("2027-01-01T10:00:00.000Z");
function settle(over: Partial<RiderOrderSettlementInput>) {
  return resolveRiderOrderSettlement({
    delivered: true,
    terminalNoPayout: false,
    automaticNet: null,
    automaticCreditedAt: null,
    automaticRefs: [],
    manualApproved: 0,
    manualApprovedAt: null,
    manualRefs: [],
    manualPending: 0,
    expectedAmount: null,
    deliveredAt: "2026-12-30T10:00:00.000Z",
    now: NOW,
    ridePaymentBlocked: false,
    failureEvent: null,
    ...over,
  });
}
const row = (over: Partial<RiderOrderSettlementInput>): RiderEarningReviewRow => {
  const settlement = settle(over);
  return {
    orderCoreId: 1,
    orderId: "GMFX1",
    service: "food",
    riderId: 900000001,
    deliveredAt: null,
    settlement,
    group: riderEarningReviewGroup(settlement),
  };
};

describe("rider earning review", () => {
  it("puts unpaid, failed, short and taken-back earnings under 'needs action'", () => {
    assert.equal(row({ expectedAmount: 61 }).group, "action");
    assert.equal(
      row({ failureEvent: { eventType: "RIDER_EARNING_CREDIT_FAILED", message: null, at: null } }).group,
      "action"
    );
    assert.equal(row({ expectedAmount: 22, manualApproved: 20 }).group, "action");
    assert.equal(row({ automaticNet: 0, automaticRefs: ["rider_earn:delivery:1"] }).group, "action");
  });

  it("an order settled by hand is not listed as unpaid, and an engine-paid one is not listed at all", () => {
    assert.equal(row({ expectedAmount: 22, manualApproved: 22 }).group, "manual");
    assert.equal(row({ automaticNet: 22, automaticRefs: ["rider_earn:delivery:1"] }).group, "ok");
    assert.equal(row({ automaticNet: -12, automaticRefs: ["ride_cash_settle:1"] }).group, "ok");
  });

  it("totals what is still owed, counts unknown amounts separately, and never nets overpayments against it", () => {
    const s = summariseRiderEarningReview([
      row({ expectedAmount: 61 }),
      row({ expectedAmount: 22, manualApproved: 20 }),
      row({}),
      row({ expectedAmount: 22, manualApproved: 29.72 }),
      row({ ridePaymentBlocked: true }),
      row({ automaticNet: 22, automaticRefs: ["rider_earn:delivery:1"] }),
    ]);
    assert.deepEqual(s, {
      action: 3,
      manual: 1,
      waiting: 1,
      outstanding: 63,
      unknownExpected: 1,
      aboveExpected: 7.72,
    });
  });

  it("accepts only the offered windows", () => {
    assert.equal(parseReviewDays("90"), 90);
    assert.equal(parseReviewDays("100000"), 30);
    assert.equal(parseReviewDays(null), 30);
  });
});
