import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolveRiderEarningFromOrderFields,
  resolveRiderEarningWithSource,
} from "./rider-order-earnings";

describe("resolveRiderEarningWithSource", () => {
  it("engine-recorded amounts are 'recorded'", () => {
    assert.deepEqual(resolveRiderEarningWithSource({ riderEarning: "22.00" }), {
      amount: 22,
      source: "recorded",
    });
    assert.deepEqual(
      resolveRiderEarningWithSource({ assignmentRiderEarning: 20, assignmentTipAmount: 5 }),
      { amount: 25, source: "recorded" }
    );
  });

  it("the customer's delivery fee is only an estimate, never the rider's recorded earning", () => {
    const r = resolveRiderEarningWithSource({
      billingSnapshot: { delivery_fee_gross: 24.72 },
    });
    assert.equal(r.source, "customer_fee_estimate");
    assert.equal(r.amount, 24.72);
  });

  it("fare fallback is a fare estimate", () => {
    const r = resolveRiderEarningWithSource({ fareAmount: 150 });
    assert.equal(r.source, "fare_estimate");
  });

  it("nothing at all is 'none'", () => {
    assert.deepEqual(resolveRiderEarningWithSource({}), { amount: 0, source: "none" });
  });

  it("the legacy amount-only form is unchanged", () => {
    assert.equal(
      resolveRiderEarningFromOrderFields({ billingSnapshot: { delivery_fee_gross: 24.72 } }),
      24.72
    );
    assert.equal(resolveRiderEarningFromOrderFields({ riderEarning: 22 }), 22);
    assert.equal(resolveRiderEarningFromOrderFields({}), 0);
  });
});
