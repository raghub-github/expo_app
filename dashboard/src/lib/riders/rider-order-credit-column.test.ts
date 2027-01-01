import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  RIDER_EARNING_NEEDS_REVIEW_AFTER_MS,
  resolveRiderOrderSettlement,
  type RiderOrderSettlementInput,
} from "./rider-order-settlement-status";
import {
  CREDIT_LINE_MAX,
  RIDER_ORDER_MONEY_CSV_HEADER,
  describeRiderOrderAmount,
  describeRiderOrderCreditColumn,
  formatCreditTime,
  riderOrderCreditColumnText,
  riderOrderMoneyCsvCells,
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

const RULE_22 = { ...SKIPPED, computedEarning: 22 };

/** Two hand-paid orders: one short by ₹2, one above by ₹7.72. */
const SHORT = () =>
  settle({
    manualApproved: 20,
    manualApprovedAt: LONG_AGO,
    manualRefs: ["credit_req_904"],
    manualItems: [
      { ref: "credit_req_904", amount: 20, status: "approved", reason: "DELIVERRD SUCCESSFULLY", at: LONG_AGO },
    ],
    failureEvent: RULE_22,
  });
const OVER = () =>
  settle({
    manualApproved: 29.72,
    manualApprovedAt: LONG_AGO,
    manualRefs: ["credit_req_901", "credit_req_903"],
    manualItems: [
      { ref: "credit_req_901", amount: 24.72, status: "approved", reason: "Order delivered", at: LONG_AGO },
      { ref: "credit_req_903", amount: 5, status: "approved", reason: "Test", at: LONG_AGO },
    ],
    failureEvent: RULE_22,
  });

const texts = (c: ReturnType<typeof describeRiderOrderCreditColumn>) => c.lines.map((l) => l.text);

describe("describeRiderOrderCreditColumn", () => {
  it("two linked manual credits are listed one by one with reference, time and reason, never Pending", () => {
    const c = describeRiderOrderCreditColumn(OVER(), "Pending");
    assert.equal(c.badge, "Fully settled manually");
    assert.equal(c.tone, "emerald");
    assert.deepEqual(texts(c), ["Manual +₹24.72 · credit_req_901", "Manual +₹5.00 · credit_req_903"]);
    const at = formatCreditTime(LONG_AGO);
    assert.ok(at);
    assert.deepEqual(
      c.lines.map((l) => l.sub),
      [`${at} · Order delivered`, `${at} · Test`]
    );
    // The agents' reasons and the skip reason are kept in full, in the tooltip / CSV.
    assert.ok(c.detail.includes(`Manual credit ₹24.72 · credited ${at} · credit_req_901 · "Order delivered"`));
    assert.ok(c.detail.includes(`Manual credit ₹5.00 · credited ${at} · credit_req_903 · "Test"`));
    assert.ok(c.detail.includes("Expected earning ₹22.00 (from the pay rules)"));
    assert.ok(c.detail.includes("₹7.72 above the expected earning"));
    assert.ok(c.detail.some((d) => /manual credit is linked/i.test(d)));
    assert.ok(!riderOrderCreditColumnText(c).includes("Pending"));
  });

  it("a manual credit below the expected earning is Partially credited, with the rest due", () => {
    const c = describeRiderOrderCreditColumn(SHORT(), "Pending");
    assert.equal(c.badge, "Partially credited");
    assert.equal(c.tone, "amber");
    assert.deepEqual(texts(c), ["Manual +₹20.00 · credit_req_904"]);
    assert.ok(c.detail.includes("Remaining ₹2.00"));
  });

  it("with no expected earning on record it stays Manual credit and says so", () => {
    const c = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 20,
        manualItems: [{ ref: "credit_req_4", amount: 20, status: "approved", reason: null, at: LONG_AGO }],
        failureEvent: SKIPPED,
      }),
      "Pending"
    );
    assert.equal(c.badge, "Manual credit");
    assert.equal(c.tone, "sky");
    assert.equal(c.lines[0].sub, formatCreditTime(LONG_AGO));
    assert.ok(c.detail.includes("Expected earning not recorded for this order"));
  });

  it("long agent reasons are shortened in the cell and kept whole in the tooltip and CSV", () => {
    const reason = "Order delivered successfully but the automatic credit did not arrive, paid by hand after rider call";
    const c = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 20,
        manualItems: [{ ref: "credit_req_77", amount: 20, status: "approved", reason, at: LONG_AGO }],
        failureEvent: SKIPPED,
      }),
      "Pending"
    );
    for (const l of c.lines) {
      assert.ok(l.text.length <= CREDIT_LINE_MAX, l.text);
      assert.ok((l.sub ?? "").length <= CREDIT_LINE_MAX, l.sub ?? "");
      assert.equal(l.title, reason);
    }
    assert.ok(riderOrderCreditColumnText(c).includes(reason));
  });

  it("a reversed manual credit is marked reversed and its take-back is in the detail", () => {
    const c = describeRiderOrderCreditColumn(
      settle({
        manualApproved: 22,
        expectedAmount: 22,
        manualItems: [
          { ref: "credit_req_5", amount: 5, status: "approved", reason: "Test", at: LONG_AGO, reversedAmount: 5 },
          { ref: "credit_req_6", amount: 22, status: "approved", reason: null, at: LONG_AGO },
        ],
      }),
      "Pending"
    );
    assert.equal(c.badge, "Fully settled manually");
    assert.deepEqual(texts(c), ["Manual +₹5.00 · reversed", "Manual +₹22.00 · credit_req_6"]);
    assert.ok(c.detail.some((d) => d.includes("₹5.00 taken back (reverse_credit_req_5)")));
  });

  it("an automatic earning shows its ledger ref, and a manual amount on top is an extra", () => {
    const plain = describeRiderOrderCreditColumn(
      settle({ automaticNet: 22, automaticRefs: ["rider_earn:delivery:9"] }),
      "Credit"
    );
    assert.equal(plain.badge, "Credited automatically");
    assert.deepEqual(texts(plain), ["rider_earn:delivery:9"]);
    assert.ok(plain.detail.includes("Earning ₹22.00 credited automatically"));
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
    assert.equal(extra.badge, "Credited automatically");
    assert.ok(texts(extra).includes("Extra +₹10.00 · credit_req_8"));
    assert.ok(extra.detail.some((d) => d.startsWith("Manual extra ₹10.00 · credited") && d.includes('"Rain"')));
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
    assert.deepEqual(texts(c), ["Manual +₹15.00 · awaiting approval"]);
    assert.equal(c.detail[0], "Manual credit awaiting approval");
    assert.ok(c.detail.some((d) => d.startsWith("Manual credit ₹15.00 · awaiting approval") && d.includes('"Late pay"')));
  });

  it("an unpaid ride, a failed attempt and an unexplained miss each get their own badge", () => {
    const ride = describeRiderOrderCreditColumn(settle({ ridePaymentBlocked: true }), "Pending");
    assert.equal(ride.badge, "Pending");
    assert.deepEqual(texts(ride), ["Waiting for the ride payment"]);

    const failed = describeRiderOrderCreditColumn(
      settle({ failureEvent: { eventType: "RIDER_EARNING_CREDIT_FAILED", message: "lock timeout", at: LONG_AGO } }),
      "Pending"
    );
    assert.equal(failed.badge, "Credit failed");
    assert.equal(failed.tone, "red");
    assert.ok(failed.detail.some((d) => /lock timeout/.test(d)));

    const review = describeRiderOrderCreditColumn(settle(), "Pending");
    assert.equal(review.badge, "Not credited — needs review");
  });

  it("debits, reversals, cancelled orders and a missing settlement each keep their own answer", () => {
    assert.equal(describeRiderOrderCreditColumn(settle({ automaticNet: -12 }), "Debit").badge, "Debit");
    assert.equal(
      describeRiderOrderCreditColumn(settle({ automaticNet: 0, automaticRefs: ["rider_earn:delivery:9"] }), "Pending")
        .badge,
      "Reversed"
    );
    assert.equal(
      describeRiderOrderCreditColumn(settle({ delivered: false, terminalNoPayout: true }), "—").badge,
      "—"
    );
    for (const legacy of ["Credit", "Debit", "Pending", "—"] as const) {
      assert.deepEqual(describeRiderOrderCreditColumn(null, legacy).badge, legacy);
    }
  });
});

describe("describeRiderOrderAmount", () => {
  it("₹22 expected, ₹20 paid by hand: expected struck through, ₹20 in green, ₹2 remaining", () => {
    assert.deepEqual(describeRiderOrderAmount(SHORT()), {
      expected: { text: "₹22.00", strike: true, note: "expected" },
      paid: { text: "+₹20.00", tone: "emerald", note: "manual credit" },
      notes: [{ text: "₹2.00 remaining", tone: "amber" }],
    });
  });

  it("₹22 expected, ₹24.72 + ₹5 paid by hand: total ₹29.72, ₹7.72 above shown on its own", () => {
    assert.deepEqual(describeRiderOrderAmount(OVER()), {
      expected: { text: "₹22.00", strike: true, note: "expected" },
      paid: { text: "+₹29.72", tone: "emerald", note: "manual credit" },
      notes: [{ text: "₹7.72 above expected", tone: "sky" }],
    });
  });

  it("paid exactly by hand: ₹0 remaining", () => {
    const v = describeRiderOrderAmount(settle({ manualApproved: 22, expectedAmount: 22 }));
    assert.deepEqual(v.notes, [{ text: "₹0.00 remaining", tone: "gray" }]);
  });

  it("paid by the engine: the real amount and no strikethrough", () => {
    const v = describeRiderOrderAmount(
      settle({ automaticNet: 33.57, automaticRefs: ["rider_earn:delivery:9"], expectedAmount: 33.57 })
    );
    assert.deepEqual(v, { expected: null, paid: { text: "₹33.57", tone: "emerald", note: null }, notes: [] });
  });

  it("an automatic credit well below the recorded payout says so; a small re-pricing difference does not", () => {
    const short = settle({ automaticNet: 32, automaticRefs: ["rider_earn:delivery:9"], expectedAmount: 61 });
    assert.equal(short.status, "credited");
    assert.equal(short.belowRecordedAmount, 29);
    assert.deepEqual(describeRiderOrderAmount(short).notes, [{ text: "₹29.00 below recorded payout", tone: "amber" }]);
    assert.ok(
      describeRiderOrderCreditColumn(short, "Credit").detail.includes(
        "Recorded payout was ₹61.00: ₹29.00 more than was credited"
      )
    );
    // Topped up by a linked manual credit: nothing is short any more.
    assert.equal(
      settle({ automaticNet: 32, automaticRefs: ["rider_earn:delivery:9"], expectedAmount: 61, manualApproved: 29 })
        .belowRecordedAmount,
      0
    );
    assert.equal(settle({ automaticNet: 59, expectedAmount: 61 }).belowRecordedAmount, 0);
  });

  it("a cash order keeps its earning un-struck: the rider has the cash, the wallet only lost the share", () => {
    const v = describeRiderOrderAmount(
      settle({ automaticNet: -12.5, automaticRefs: ["ride_cash_settle:9"], expectedAmount: 60 })
    );
    assert.deepEqual(v.expected, { text: "₹60.00", strike: false, note: "earned in cash" });
    assert.deepEqual(v.paid, { text: "−₹12.50", tone: "red", note: null });
  });

  it("nothing paid: the expected earning is struck through and the cell says not credited", () => {
    const v = describeRiderOrderAmount(settle({ expectedAmount: 61 }));
    assert.deepEqual(v, {
      expected: { text: "₹61.00", strike: true, note: "expected" },
      paid: null,
      notes: [{ text: "not credited", tone: "red" }],
    });
  });

  it("a general wallet adjustment is not an input, so it can never make an order look paid", () => {
    // Unlinked credit requests are not passed to the resolver (it has no field for them);
    // the order stays uncredited.
    const v = describeRiderOrderAmount(settle({ expectedAmount: 22 }));
    assert.equal(v.paid, null);
  });
});

describe("rider order money in the CSV export", () => {
  const row = (s: Parameters<typeof riderOrderMoneyCsvCells>[0], legacy: "Credit" | "Pending" = "Pending") =>
    Object.fromEntries(RIDER_ORDER_MONEY_CSV_HEADER.map((h, i) => [h, riderOrderMoneyCsvCells(s, legacy, 22)[i]]));

  it("has one value per header and the same numbers as the page", () => {
    assert.equal(riderOrderMoneyCsvCells(OVER(), "Pending", 0).length, RIDER_ORDER_MONEY_CSV_HEADER.length);
    assert.equal(riderOrderMoneyCsvCells(null, "Credit", 22).length, RIDER_ORDER_MONEY_CSV_HEADER.length);
    const r = row(OVER());
    assert.equal(r["Expected earning"], "22.00");
    assert.equal(r["Automatic credit"], "0.00");
    assert.equal(r["Manual credit"], "29.72");
    assert.equal(r["Remaining"], "0.00");
    assert.equal(r["Above expected"], "7.72");
    assert.equal(r["Credit status"], "Fully settled manually");
    assert.match(r["Credit detail"], /credit_req_901/);
    assert.match(r["Credit detail"], /credit_req_903/);
  });

  it("leaves an unknown expected earning empty rather than printing 0", () => {
    const r = row(settle({ manualApproved: 20 }));
    assert.equal(r["Expected earning"], "");
    assert.equal(r["Remaining"], "");
  });
});
