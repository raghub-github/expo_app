import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RIDER_EARNING_NEEDS_REVIEW_AFTER_MS,
  resolveRiderOrderSettlement,
  type RiderOrderSettlementInput,
} from "./rider-order-settlement-status";
import {
  CREDIT_LINE_MAX,
  describeRiderOrderCreditColumn,
  riderOrderCreditColumnText,
} from "./rider-order-credit-column";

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
    assert.deepEqual(c.lines, [
      "Order earning: not recorded",
      "Manual ₹24.72 · credit_req_1",
      "Manual ₹5.00 · credit_req_3",
    ]);
    // The agents' reasons and the skip reason are kept in full, in the tooltip / CSV.
    assert.ok(c.detail.includes('Manual credit ₹24.72 · credited · credit_req_1 · "Order delivered"'));
    assert.ok(c.detail.includes('Manual credit ₹5.00 · credited · credit_req_3 · "Test"'));
    assert.ok(c.detail.some((d) => /manual credit is linked/i.test(d)));
    assert.ok(!riderOrderCreditColumnText(c).includes("Pending"));
  });

  it("the pay-rule amount the backend reported is shown as the order's earning, with what is still due", () => {
    const ruleEvent = { ...SKIPPED, computedEarning: 22 };
    const short = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 20,
        manualRefs: ["credit_req_24"],
        manualItems: [
          { ref: "credit_req_24", amount: 20, status: "approved", reason: "DELIVERRD SUCCESSFULLY", at: LONG_AGO },
        ],
        failureEvent: ruleEvent,
      }),
      "Pending"
    );
    // A rule amount informs; it never turns a manual credit into "Partially credited".
    assert.equal(short.badge, "Manual credit");
    assert.deepEqual(short.lines, ["Order earning ₹22.00 (pay rule)", "Manual ₹20.00 · credit_req_24", "₹2.00 still due"]);

    const over = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 29.72,
        manualItems: [
          { ref: "credit_req_21", amount: 24.72, status: "approved", reason: "delivered", at: LONG_AGO },
          { ref: "credit_req_23", amount: 5, status: "approved", reason: "Test", at: LONG_AGO },
        ],
        failureEvent: ruleEvent,
      }),
      "Pending"
    );
    assert.equal(over.lines.at(-1), "₹7.72 above order earning");
  });

  it("long agent reasons never reach the table cell", () => {
    const reason = "Order delivered successfully but the automatic credit did not arrive, paid by hand after rider call";
    const c = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 20,
        manualItems: [{ ref: "credit_req_77", amount: 20, status: "approved", reason, at: LONG_AGO }],
        failureEvent: SKIPPED,
      }),
      "Pending"
    );
    for (const line of c.lines) assert.ok(line.length <= CREDIT_LINE_MAX, line);
    assert.ok(!c.lines.some((l) => l.includes("paid by hand")));
    assert.ok(riderOrderCreditColumnText(c).includes(reason));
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
    assert.deepEqual(c.lines, ["Order earning ₹22.00 (recorded)", "Manual ₹20.00 · credit_req_4", "₹2.00 still due"]);
  });

  it("an automatic earning is Credit, and a manual amount on top is shown as an extra", () => {
    const plain = describeRiderOrderCreditColumn(
      settle({ automaticNet: 22, automaticRefs: ["rider_earn:delivery:9"] }),
      "Credit"
    );
    assert.equal(plain.badge, "Credit");
    assert.deepEqual(plain.lines, ["Order earning ₹22.00 · auto"]);
    assert.ok(plain.detail.includes("Ref rider_earn:delivery:9"));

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
    assert.ok(extra.lines.includes("Manual extra ₹10.00 · credit_req_8"));
    assert.ok(extra.detail.includes('Manual extra ₹10.00 · credited · credit_req_8 · "Rain"'));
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
    assert.equal(c.lines[0], "Not posted automatically");
    assert.ok(c.lines.includes("Manual ₹15.00 · awaiting approval"));
    assert.ok(c.detail.includes('Manual credit ₹15.00 · awaiting approval · credit_req_9 · "Late pay"'));
  });

  it("an unpaid ride, a failed attempt and an unexplained miss each get their own badge", () => {
    const ride = describeRiderOrderCreditColumn(settle({ ridePaymentBlocked: true }), "Pending");
    assert.equal(ride.badge, "Pending");
    assert.equal(ride.lines[0], "Waiting for the ride payment");

    const failed = describeRiderOrderCreditColumn(
      settle({ failureEvent: { eventType: "RIDER_EARNING_CREDIT_FAILED", message: "lock timeout", at: LONG_AGO } }),
      "Pending"
    );
    assert.equal(failed.badge, "Credit failed");
    assert.equal(failed.lines[0], "Automatic credit failed");
    assert.ok(failed.detail.some((d) => /lock timeout/.test(d)));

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
