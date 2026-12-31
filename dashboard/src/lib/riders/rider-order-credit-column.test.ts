import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RIDER_EARNING_NEEDS_REVIEW_AFTER_MS,
  resolveRiderOrderSettlement,
  type RiderOrderSettlementInput,
} from "./rider-order-settlement-status";
import { describeRiderOrderCreditColumn, riderOrderCreditColumnText } from "./rider-order-credit-column";

const NOW = new Date("2026-12-31T10:00:00.000Z");
const LONG_AGO = new Date(NOW.getTime() - 2 * RIDER_EARNING_NEEDS_REVIEW_AFTER_MS).toISOString();

function settle(over: Partial<RiderOrderSettlementInput> = {}) {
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
    deliveredAt: LONG_AGO,
    now: NOW,
    ridePaymentBlocked: false,
    failureEvent: null,
    ...over,
  });
}

const SKIPPED = {
  eventType: "RIDER_EARNING_MANUAL_CREDIT_EXISTS",
  message: null,
  at: LONG_AGO,
};

describe("describeRiderOrderCreditColumn", () => {
  it("an order paid by two linked manual credits says Manual credit, never Pending, and lists each credit", () => {
    const s = settle({
      manualApproved: 29.72,
      manualApprovedAt: LONG_AGO,
      manualRefs: ["credit_req_1", "credit_req_3"],
      manualItems: [
        { ref: "credit_req_1", amount: 24.72, status: "approved", reason: "Order delivered", at: LONG_AGO },
        { ref: "credit_req_3", amount: 5, status: "approved", reason: "Test", at: LONG_AGO },
      ],
      failureEvent: SKIPPED,
    });
    const c = describeRiderOrderCreditColumn(s, "Pending");
    assert.equal(c.badge, "Manual credit");
    assert.equal(c.tone, "sky");
    assert.equal(c.lines[0], "Order earning: not posted automatically");
    assert.match(c.lines[1], /manual credit is linked/i);
    assert.ok(c.lines.includes('Manual credit ₹24.72 · credited · credit_req_1 · "Order delivered"'));
    assert.ok(c.lines.includes('Manual credit ₹5.00 · credited · credit_req_3 · "Test"'));
    assert.equal(c.lines.at(-1), "Expected earning: not recorded for this order");
    assert.ok(!riderOrderCreditColumnText(c).includes("Pending"));
  });

  it("a linked manual credit below the recorded earning is Partially credited with the outstanding amount", () => {
    const s = settle({
      manualApproved: 20,
      manualRefs: ["credit_req_4"],
      manualItems: [{ ref: "credit_req_4", amount: 20, status: "approved", reason: null, at: LONG_AGO }],
      expectedAmount: 22,
    });
    const c = describeRiderOrderCreditColumn(s, "Pending");
    assert.equal(c.badge, "Partially credited");
    assert.ok(c.lines.includes("Manual credit ₹20.00 · credited · credit_req_4"));
    assert.equal(c.lines.at(-1), "Expected ₹22.00 · outstanding ₹2.00");
  });

  it("an automatic earning is Credit, and a manual amount on top is shown as an extra", () => {
    const plain = describeRiderOrderCreditColumn(
      settle({ automaticNet: 22, automaticRefs: ["rider_earn:delivery:9"] }),
      "Credit"
    );
    assert.equal(plain.badge, "Credit");
    assert.deepEqual(plain.lines, ["Order earning ₹22.00 · credited automatically", "Ref rider_earn:delivery:9"]);

    const extra = describeRiderOrderCreditColumn(
      settle({
        automaticNet: 22,
        automaticRefs: ["rider_earn:delivery:9"],
        manualApproved: 10,
        manualRefs: ["credit_req_8"],
        manualItems: [{ ref: "credit_req_8", amount: 10, status: "approved", reason: "Rain", at: LONG_AGO }],
      }),
      "Credit"
    );
    assert.equal(extra.badge, "Credit");
    assert.ok(extra.lines.includes('Manual extra ₹10.00 · credited · credit_req_8 · "Rain"'));
  });

  it("a manual credit awaiting approval stays Pending and says so", () => {
    const c = describeRiderOrderCreditColumn(
      settle({
        manualPending: 15,
        manualItems: [{ ref: "credit_req_9", amount: 15, status: "pending", reason: "Late pay", at: LONG_AGO }],
      }),
      "Pending"
    );
    assert.equal(c.badge, "Pending");
    assert.equal(c.lines[0], "Order earning: not posted automatically");
    assert.ok(c.lines.includes('Manual credit ₹15.00 · awaiting approval · credit_req_9 · "Late pay"'));
  });

  it("an unpaid ride, a failed attempt and an unexplained miss each get their own badge", () => {
    const ride = describeRiderOrderCreditColumn(settle({ ridePaymentBlocked: true }), "Pending");
    assert.equal(ride.badge, "Pending");
    assert.equal(ride.lines[0], "Order earning: waiting for the ride payment");

    const failed = describeRiderOrderCreditColumn(
      settle({ failureEvent: { eventType: "RIDER_EARNING_CREDIT_FAILED", message: "lock timeout", at: LONG_AGO } }),
      "Pending"
    );
    assert.equal(failed.badge, "Credit failed");
    assert.match(failed.lines[0], /lock timeout/);

    const review = describeRiderOrderCreditColumn(settle(), "Pending");
    assert.equal(review.badge, "Needs review");
    assert.equal(review.lines[0], "Not credited — needs review");
  });

  it("debits, cancelled orders and a missing settlement keep the old answer", () => {
    assert.equal(describeRiderOrderCreditColumn(settle({ automaticNet: -12 }), "Debit").badge, "Debit");
    assert.equal(
      describeRiderOrderCreditColumn(settle({ delivered: false, terminalNoPayout: true }), "—").badge,
      "—"
    );
    for (const legacy of ["Credit", "Debit", "Pending", "—"] as const) {
      assert.deepEqual(describeRiderOrderCreditColumn(null, legacy).badge, legacy);
    }
  });
});
