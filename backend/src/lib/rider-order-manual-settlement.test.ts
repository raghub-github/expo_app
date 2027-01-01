import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyRiderOrderManualSettlement,
  buildRiderOrderManualSettlement,
} from "./rider-order-manual-settlement.js";
import { ledgerRowBelongsToOrder } from "./rider-ledger-order-match.js";

const credit = (ref: string, amount: number) => ({ ref, amount, creditedAt: "2026-12-30T15:20:00.000Z" });

test("partial, exact and over-paid manual credits against the expected earning", () => {
  const partial = buildRiderOrderManualSettlement({
    recordedExpected: 44,
    ruleExpected: null,
    credits: [credit("credit_req_901", 24.72), credit("credit_req_903", 5)],
  })!;
  assert.deepEqual(
    [partial.status, partial.manualAmount, partial.remainingAmount, partial.excessAmount],
    ["partially_credited", 29.72, 14.28, 0]
  );
  const exact = buildRiderOrderManualSettlement({
    recordedExpected: null,
    ruleExpected: 22,
    credits: [credit("credit_req_1", 22)],
  })!;
  assert.deepEqual([exact.status, exact.expectedAmount, exact.remainingAmount], ["manual_settled", 22, 0]);
  const over = buildRiderOrderManualSettlement({
    recordedExpected: null,
    ruleExpected: 22,
    credits: [credit("credit_req_901", 29.72)],
  })!;
  assert.deepEqual([over.status, over.excessAmount], ["manual_settled", 7.72]);
});

test("the recorded payout wins over the pay-rule amount; unknown expected stays unknown", () => {
  const recorded = buildRiderOrderManualSettlement({
    recordedExpected: 30,
    ruleExpected: 22,
    credits: [credit("credit_req_1", 20)],
  })!;
  assert.equal(recorded.expectedAmount, 30);
  const unknown = buildRiderOrderManualSettlement({
    recordedExpected: null,
    ruleExpected: null,
    credits: [credit("credit_req_1", 20)],
  })!;
  assert.deepEqual([unknown.status, unknown.expectedAmount, unknown.remainingAmount], ["manual_credit", null, null]);
});

test("a fully reversed credit leaves no manual settlement", () => {
  assert.equal(
    buildRiderOrderManualSettlement({ recordedExpected: 22, ruleExpected: null, credits: [credit("credit_req_1", 0)] }),
    null
  );
});

test("the rider's total becomes what was paid by hand, but never for an automatic earning", () => {
  const manual = buildRiderOrderManualSettlement({
    recordedExpected: null,
    ruleExpected: 22,
    credits: [credit("credit_req_901", 29.72)],
  });
  const summary = { totalEarning: 0, estimatedEarning: 0, baseEarning: 0, id: "GM1" };
  const shown = applyRiderOrderManualSettlement(summary, manual, null);
  assert.equal(shown.totalEarning, 29.72);
  assert.equal(shown.manualSettlement?.expectedAmount, 22);
  const auto = applyRiderOrderManualSettlement({ ...summary, totalEarning: 47 }, manual, 47);
  assert.equal(auto.totalEarning, 47);
  assert.equal(auto.manualSettlement, undefined);
});

test("a ledger row belongs to an order unless both public numbers are known and differ", () => {
  assert.equal(ledgerRowBelongsToOrder("GM90000001", "GM90000002"), false);
  assert.equal(ledgerRowBelongsToOrder("GM90000002", "GM90000002"), true);
  assert.equal(ledgerRowBelongsToOrder(null, "GM90000002"), true);
  assert.equal(ledgerRowBelongsToOrder("GM90000002", null), true);
});
