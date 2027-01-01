import assert from "node:assert/strict";
import { test } from "node:test";
import { describeManualSettlement, formatRupeesExact } from "./rider-manual-settlement";

const base = {
  status: "partially_credited" as const,
  expectedAmount: 44,
  manualAmount: 29.72,
  remainingAmount: 14.28,
  excessAmount: 0,
  manualCredits: [
    { ref: "credit_req_901", amount: 24.72, creditedAt: "2026-12-30T14:05:00.000Z" },
    { ref: "credit_req_903", amount: 5, creditedAt: null },
  ],
};

test("a partly hand-paid order shows expected, each credit, and what remains", () => {
  const v = describeManualSettlement(base, undefined, () => "30 Dec")!;
  assert.equal(v.expected, "₹44");
  assert.equal(v.statusLabel, "Partially credited");
  assert.deepEqual(v.balance, { text: "₹14.28 remaining", tone: "due" });
  assert.deepEqual(
    v.credits.map((c) => [c.amount, c.detail]),
    [["+₹24.72", "credit_req_901 · 30 Dec"], ["+₹5", "credit_req_903"]]
  );
});

test("over-paid, exactly paid and unknown expected", () => {
  const over = describeManualSettlement({ ...base, status: "manual_settled", expectedAmount: 22, remainingAmount: 0, excessAmount: 7.72 })!;
  assert.deepEqual([over.statusLabel, over.balance?.text, over.balance?.tone], ["Fully settled manually", "₹7.72 above expected", "extra"]);
  const exact = describeManualSettlement({ ...base, status: "manual_settled", remainingAmount: 0, excessAmount: 0 })!;
  assert.deepEqual([exact.balance?.text, exact.balance?.tone], ["₹0 remaining", "settled"]);
  const unknown = describeManualSettlement({ ...base, status: "manual_credit", expectedAmount: null, remainingAmount: null })!;
  assert.deepEqual([unknown.expected, unknown.balance, unknown.statusLabel], [null, null, "Manual credit"]);
});

test("nothing for an order without a manual settlement; paise are kept", () => {
  assert.equal(describeManualSettlement(null), null);
  assert.equal(formatRupeesExact(33.57), "₹33.57");
  assert.equal(formatRupeesExact(22), "₹22");
});
