import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RIDER_EARNING_NEEDS_REVIEW_AFTER_MS,
  describeRiderEarningFailure,
  resolveRiderOrderSettlement,
  type RiderOrderSettlementInput,
} from "./rider-order-settlement-status";

const NOW = new Date("2026-12-31T10:00:00.000Z");
const LONG_AGO = new Date(NOW.getTime() - 2 * RIDER_EARNING_NEEDS_REVIEW_AFTER_MS).toISOString();
const JUST_NOW = new Date(NOW.getTime() - 60_000).toISOString();

function input(over: Partial<RiderOrderSettlementInput> = {}): RiderOrderSettlementInput {
  return {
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
    deliveredAt: LONG_AGO,
    now: NOW,
    ridePaymentBlocked: false,
    failureEvent: null,
    ...over,
  };
}

describe("resolveRiderOrderSettlement", () => {
  it("automatic ledger credit on a delivered order is Credited with its refs and time", () => {
    const s = resolveRiderOrderSettlement(
      input({
        automaticNet: 30,
        automaticCreditedAt: "2026-12-31T09:00:00.000Z",
        automaticRefs: ["rider_earn:delivery:9", "rider_earn:tip:9"],
        expectedAmount: 30,
      })
    );
    assert.equal(s.status, "credited");
    assert.equal(s.label, "Credited");
    assert.equal(s.creditedAmount, 30);
    assert.equal(s.automaticAmount, 30);
    assert.equal(s.remainingAmount, 0);
    assert.equal(s.manual, false);
    assert.deepEqual(s.ledgerRefs, ["rider_earn:delivery:9", "rider_earn:tip:9"]);
    assert.equal(s.creditedAt, "2026-12-31T09:00:00.000Z");
  });

  it("a linked manual amount on top of an automatic credit is reported as extra, not as the earning", () => {
    const s = resolveRiderOrderSettlement(
      input({ automaticNet: 22, manualApproved: 5, manualRefs: ["credit_req_3"] })
    );
    assert.equal(s.status, "credited");
    assert.equal(s.label, "Credited + manual extra");
    assert.equal(s.automaticAmount, 22);
    assert.equal(s.manualAmount, 5);
    assert.equal(s.creditedAmount, 27);
    assert.equal(s.manual, false);
  });

  it("net debit (cash platform share / penalty) is Debit", () => {
    const s = resolveRiderOrderSettlement(input({ automaticNet: -12.5 }));
    assert.equal(s.status, "debited");
    assert.equal(s.creditedAmount, 0);
  });

  it("delivered, no automatic credit, manual credit at least the expected amount → Manual credit", () => {
    const s = resolveRiderOrderSettlement(
      input({ manualApproved: 24.72, manualRefs: ["credit_req_7"], expectedAmount: 22 })
    );
    assert.equal(s.status, "manual_adjustment");
    assert.equal(s.label, "Manual credit");
    assert.equal(s.manual, true);
    assert.equal(s.creditedAmount, 24.72);
    assert.equal(s.remainingAmount, 0);
    assert.deepEqual(s.ledgerRefs, ["credit_req_7"]);
  });

  it("manual credit with unknown expected amount is Manual credit with unknown remaining", () => {
    const s = resolveRiderOrderSettlement(input({ manualApproved: 20 }));
    assert.equal(s.status, "manual_adjustment");
    assert.equal(s.remainingAmount, null);
  });

  it("manual credit below the recorded expected amount → Partially credited with the remainder", () => {
    const s = resolveRiderOrderSettlement(input({ manualApproved: 5, expectedAmount: 22 }));
    assert.equal(s.status, "partially_credited");
    assert.equal(s.label, "Partially credited (manual)");
    assert.equal(s.remainingAmount, 17);
    assert.equal(s.manual, true);
  });

  it("a pending (unapproved) manual request does not count as credited", () => {
    const s = resolveRiderOrderSettlement(input({ manualPending: 20, expectedAmount: 22 }));
    assert.equal(s.status, "pending");
    assert.equal(s.label, "Manual credit awaiting approval");
    assert.equal(s.creditedAmount, 0);
    assert.equal(s.manualPendingAmount, 20);
    assert.equal(s.remainingAmount, 22);
  });

  it("recently delivered and not yet credited is Pending", () => {
    const s = resolveRiderOrderSettlement(input({ deliveredAt: JUST_NOW, expectedAmount: 22 }));
    assert.equal(s.status, "pending");
    assert.equal(s.label, "Pending");
    assert.equal(s.remainingAmount, 22);
  });

  it("delivered long ago with no credit of any kind needs review, with the recorded reason", () => {
    const s = resolveRiderOrderSettlement(
      input({
        failureEvent: { eventType: "RIDER_EARNING_NO_PAY_RULE", message: null, at: LONG_AGO },
      })
    );
    assert.equal(s.status, "needs_review");
    assert.equal(s.label, "Not credited — needs review");
    assert.match(s.failureReason ?? "", /No active rider pay rule/);
  });

  it("a recorded failure shows even before the review delay", () => {
    const s = resolveRiderOrderSettlement(
      input({
        deliveredAt: JUST_NOW,
        failureEvent: { eventType: "RIDER_EARNING_CREDIT_FAILED", message: "timeout", at: JUST_NOW },
      })
    );
    assert.equal(s.status, "failed");
    assert.equal(s.label, "Credit failed");
    assert.match(s.failureReason ?? "", /failed \(timeout\)/);
  });

  it("delivered with no delivery time and no credit needs review (never silently Pending forever)", () => {
    const s = resolveRiderOrderSettlement(input({ deliveredAt: null }));
    assert.equal(s.status, "needs_review");
  });

  it("not delivered yet is Pending, even with a recorded expected amount", () => {
    const s = resolveRiderOrderSettlement(input({ delivered: false, expectedAmount: 30 }));
    assert.equal(s.status, "pending");
    assert.equal(s.creditedAmount, 0);
  });

  it("a ledger credit before delivery is not shown as Credited", () => {
    const s = resolveRiderOrderSettlement(input({ delivered: false, automaticNet: 30 }));
    assert.equal(s.status, "pending");
  });

  it("ride awaiting customer payment says so", () => {
    const s = resolveRiderOrderSettlement(input({ ridePaymentBlocked: true }));
    assert.equal(s.status, "pending");
    assert.equal(s.label, "Pending (awaiting ride payment)");
  });

  it("cancelled order with no ledger is not applicable", () => {
    const s = resolveRiderOrderSettlement(input({ delivered: false, terminalNoPayout: true }));
    assert.equal(s.status, "not_applicable");
  });
});

describe("describeRiderEarningFailure", () => {
  it("maps known event types and keeps the message", () => {
    assert.equal(describeRiderEarningFailure(null), null);
    assert.match(
      describeRiderEarningFailure({ eventType: "RIDER_EARNING_MANUAL_CREDIT_EXISTS", message: null, at: null }) ?? "",
      /manual credit is linked/i
    );
    assert.equal(
      describeRiderEarningFailure({ eventType: "SOMETHING_ELSE", message: "x", at: null }),
      "SOMETHING_ELSE (x)"
    );
  });
});
