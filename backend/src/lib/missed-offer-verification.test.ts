import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isFairGatiCashUnlockPaise,
  isMerchantPrecisionOfferBlockedFromGatiCash,
  parseCheckoutFinancialMetadata,
  resolveServerMissedOfferCompensation,
  type MissedOfferProbe,
  type MissedOfferRequest,
} from "./missed-offer-verification.js";
import { parseCheckoutGatiCashAdjustments } from "./checkout-gaticash-adjustments.js";

/** Exactly what the current app sends (app/checkout/index.tsx, missedOfferCompensation). */
function appPayload(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    amountInr: 20,
    offerKey: "platform:7:STORE1",
    offerId: 7,
    offerSource: "platform",
    offerKind: "DISCOUNT",
    offerTitle: "Flat ₹50 off",
    discountInr: 50,
    ...over,
  };
}

function probe(over: Partial<Extract<MissedOfferProbe, { found: true }>> = {}): MissedOfferProbe {
  return {
    found: true,
    source: "platform",
    offerId: 7,
    offerKind: "DISCOUNT",
    title: "Flat ₹50 off",
    lockedOnlyByMinCart: true,
    blockedReason: null,
    shortfallInr: 20,
    estimatedSavingsInr: 50,
    deliveryCutInr: null,
    ...over,
  };
}

function request(over: Partial<Record<string, unknown>> = {}): MissedOfferRequest {
  const parsed = parseCheckoutFinancialMetadata({ missedOfferCompensation: appPayload(over) });
  assert.equal(parsed.ok, true);
  if (!parsed.ok || !parsed.missedOffer) throw new Error("request did not parse");
  return parsed.missedOffer;
}

describe("parseCheckoutFinancialMetadata", () => {
  it("accepts the payload shape installed app versions send", () => {
    const parsed = parseCheckoutFinancialMetadata({
      gatiCashAmount: 12.5,
      addressLabel: "HOME",
      missedOfferCompensation: appPayload(),
    });
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.metadata.addressLabel, "HOME", "non-money keys pass through");
    assert.equal(parsed.missedOffer?.offerId, 7);
    assert.equal(parsed.missedOffer?.offerSource, "platform");
  });

  it("treats a missing or null unlock as no unlock", () => {
    for (const meta of [undefined, null, {}, { missedOfferCompensation: null }]) {
      const parsed = parseCheckoutFinancialMetadata(meta);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(parsed.missedOffer, null);
        assert.equal("missedOfferCompensation" in parsed.metadata, false);
      }
    }
  });

  it("rejects malformed money fields", () => {
    const bad: unknown[] = [
      { gatiCashAmount: -5 },
      { gatiCashAmount: "abc" },
      { gatiCashAmount: Number.POSITIVE_INFINITY },
      { missedOfferCompensation: appPayload({ offerId: undefined }) },
      { missedOfferCompensation: appPayload({ offerId: -3 }) },
      { missedOfferCompensation: appPayload({ offerSource: "anything" }) },
      { missedOfferCompensation: appPayload({ offerKey: "" }) },
      { missedOfferCompensation: appPayload({ discountInr: -10 }) },
      { missedOfferCompensation: "not-an-object" },
      [1, 2, 3],
    ];
    for (const meta of bad) {
      const parsed = parseCheckoutFinancialMetadata(meta);
      assert.equal(parsed.ok, false, `should reject ${JSON.stringify(meta)}`);
    }
  });

  it("drops a client-sent serverVerified flag", () => {
    const parsed = parseCheckoutFinancialMetadata({
      missedOfferCompensation: appPayload({ serverVerified: true }),
    });
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal((parsed.missedOffer as Record<string, unknown>).serverVerified, undefined);
    }
  });
});

describe("resolveServerMissedOfferCompensation", () => {
  it("valid unlock: wallet add = server shortfall, discount = server saving", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request(),
      probe: probe(),
      isSelfPickup: false,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.compensation.amountInr, 20);
    assert.equal(res.compensation.discountInr, 50);
    assert.equal(res.compensation.serverVerified, true);
    assert.equal(res.compensation.offerId, 7);
  });

  it("unauthorised discount far above the server saving is rejected", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ discountInr: 449 }),
      probe: probe(),
      isSelfPickup: false,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, "discount_too_high");
  });

  it("excessive discount (₹10,000) is rejected", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ discountInr: 10_000 }),
      probe: probe(),
      isSelfPickup: false,
    });
    assert.equal(res.ok, false);
  });

  it("a top-up smaller than the real shortfall is rejected", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ amountInr: 1 }),
      probe: probe({ shortfallInr: 20 }),
      isSelfPickup: false,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, "wallet_add_too_low");
  });

  it("rupee rounding between screen and server is tolerated (₹1)", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ amountInr: 19, discountInr: 51 }),
      probe: probe({ shortfallInr: 20, estimatedSavingsInr: 50 }),
      isSelfPickup: false,
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.compensation.amountInr, 20, "server shortfall wins");
      assert.equal(res.compensation.discountInr, 50, "never above the server saving");
    }
  });

  it("a lower client discount is kept (payable matches the screen)", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ discountInr: 40 }),
      probe: probe({ estimatedSavingsInr: 50 }),
      isSelfPickup: false,
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.compensation.discountInr, 40);
  });

  it("wallet add is capped at ₹500", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ amountInr: 500, discountInr: 600 }),
      probe: probe({ shortfallInr: 700, estimatedSavingsInr: 600 }),
      isSelfPickup: false,
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.compensation.amountInr, 500);
  });

  it("unknown, mismatched, expired or otherwise-blocked offers are rejected", () => {
    const cases: Array<[MissedOfferProbe, string]> = [
      [{ found: false, source: "platform", offerId: 7 }, "offer_not_found"],
      [probe({ offerId: 8 }), "offer_mismatch"],
      [probe({ source: "merchant" }), "offer_mismatch"],
      [probe({ lockedOnlyByMinCart: false, blockedReason: "time_window" }), "time_window"],
      [probe({ lockedOnlyByMinCart: false, blockedReason: "other_gate" }), "other_gate"],
      [probe({ shortfallInr: 0 }), "not_locked_by_min_cart"],
      [probe({ estimatedSavingsInr: null }), "no_saving"],
      [probe({ estimatedSavingsInr: 0 }), "no_saving"],
    ];
    for (const [p, reason] of cases) {
      const res = resolveServerMissedOfferCompensation({
        request: request(),
        probe: p,
        isSelfPickup: false,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, "CHECKOUT_OFFER_CHANGED");
        assert.equal(res.reason, reason);
      }
    }
  });

  it("takeaway orders cannot use the unlock", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request(),
      probe: probe(),
      isSelfPickup: true,
    });
    assert.equal(res.ok, false);
  });

  it("unfair unlocks (add far above save) are rejected", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ amountInr: 300, discountInr: 50 }),
      probe: probe({ shortfallInr: 300, estimatedSavingsInr: 50 }),
      isSelfPickup: false,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, "unfair_unlock");
  });

  it("FREE_DELIVERY saving is the delivery cut on the quoted fee", () => {
    const ok = resolveServerMissedOfferCompensation({
      request: request({ offerKind: "FREE_DELIVERY", discountInr: 35, amountInr: 30 }),
      probe: probe({ offerKind: "FREE_DELIVERY", shortfallInr: 30, estimatedSavingsInr: null, deliveryCutInr: 35 }),
      isSelfPickup: false,
    });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.compensation.discountInr, 35);

    const tooHigh = resolveServerMissedOfferCompensation({
      request: request({ offerKind: "FREE_DELIVERY", discountInr: 80, amountInr: 30 }),
      probe: probe({ offerKind: "FREE_DELIVERY", shortfallInr: 30, estimatedSavingsInr: null, deliveryCutInr: 35 }),
      isSelfPickup: false,
    });
    assert.equal(tooHigh.ok, false);

    const noFee = resolveServerMissedOfferCompensation({
      request: request({ offerKind: "FREE_DELIVERY", discountInr: 35, amountInr: 30 }),
      probe: probe({ offerKind: "FREE_DELIVERY", shortfallInr: 30, estimatedSavingsInr: null, deliveryCutInr: null }),
      isSelfPickup: false,
    });
    assert.equal(noFee.ok, false);
  });

  it("same input → same output (duplicate requests are deterministic)", () => {
    const a = resolveServerMissedOfferCompensation({ request: request(), probe: probe(), isSelfPickup: false });
    const b = resolveServerMissedOfferCompensation({ request: request(), probe: probe(), isSelfPickup: false });
    assert.deepEqual(a, b);
  });
});

describe("payable with a server-verified unlock (end to end through the parser)", () => {
  it("₹450 bill + ₹20 top-up − ₹50 saving = ₹420, never ₹1", () => {
    const res = resolveServerMissedOfferCompensation({
      request: request({ discountInr: 50 }),
      probe: probe(),
      isSelfPickup: false,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const adj = parseCheckoutGatiCashAdjustments({ missedOfferCompensation: res.compensation }, 450);
    assert.equal(adj.adjustedGrandTotal, 420);
    assert.equal(adj.missedOfferWalletAdd, 20);
    assert.equal(adj.missedOfferDiscount, 50);
    assert.equal(adj.missedOfferCompensation?.serverVerified, true);
  });

  it("finalize re-parse of the stored copy reproduces the same adjustments", () => {
    const res = resolveServerMissedOfferCompensation({ request: request(), probe: probe(), isSelfPickup: false });
    assert.equal(res.ok, true);
    if (!res.ok) return;
    const stored = { gatiCashAmount: 30, missedOfferCompensation: res.compensation };
    const atPending = parseCheckoutGatiCashAdjustments(stored, 450);
    // Finalize reconstructs the base from the stored pending columns.
    const base =
      atPending.adjustedGrandTotal +
      atPending.gatiCashApplied +
      atPending.missedOfferDiscount -
      atPending.missedOfferWalletAdd;
    const atFinalize = parseCheckoutGatiCashAdjustments(stored, base);
    assert.deepEqual(atFinalize, atPending);
  });

  it("a merchant unlock verified by the server is not dropped by the legacy kind heuristic", () => {
    const adj = parseCheckoutGatiCashAdjustments(
      {
        missedOfferCompensation: {
          amountInr: 20,
          discountInr: 40,
          offerKey: "merchant:3:S",
          offerId: 3,
          offerSource: "merchant",
          offerKind: "PERCENTAGE",
          offerTitle: "Boost 10%",
          serverVerified: true,
        },
      },
      300
    );
    assert.equal(adj.missedOfferDiscount, 40);
    assert.equal(adj.adjustedGrandTotal, 280);
  });
});

describe("GatiCash cap and zero-payable orders", () => {
  it("never applies more GatiCash than the amount due", () => {
    const adj = parseCheckoutGatiCashAdjustments({ gatiCashAmount: 5000 }, 450);
    assert.equal(adj.gatiCashApplied, 450);
    assert.equal(adj.adjustedGrandTotal, 0);
  });

  it("a wallet-covered order is a true ₹0 payable", () => {
    const adj = parseCheckoutGatiCashAdjustments({ gatiCashAmount: 450 }, 450);
    assert.equal(adj.adjustedGrandTotal, 0);
    assert.equal(adj.gatiCashApplied, 450);
  });

  it("partial GatiCash leaves the remainder payable", () => {
    const adj = parseCheckoutGatiCashAdjustments({ gatiCashAmount: 100.25 }, 450);
    assert.equal(adj.gatiCashApplied, 100.25);
    assert.equal(adj.adjustedGrandTotal, 349.75);
  });
});

describe("shared rules mirrored from the app", () => {
  it("fairness rule matches the app card (save ≥ add, or add − save ≤ ₹20)", () => {
    assert.equal(isFairGatiCashUnlockPaise(2000, 5000), true);
    assert.equal(isFairGatiCashUnlockPaise(7000, 5000), true);
    assert.equal(isFairGatiCashUnlockPaise(7001, 5000), false);
    assert.equal(isFairGatiCashUnlockPaise(0, 5000), false);
    assert.equal(isFairGatiCashUnlockPaise(2000, 0), false);
  });

  it("store precision offers are blocked, Boost/BOGO/free delivery are not", () => {
    assert.equal(isMerchantPrecisionOfferBlockedFromGatiCash({ conditionsMode: "precision" }), true);
    assert.equal(isMerchantPrecisionOfferBlockedFromGatiCash({ offerType: "CART_FLAT" }), true);
    assert.equal(
      isMerchantPrecisionOfferBlockedFromGatiCash({ offerType: "PERCENTAGE", displaySurface: "sheet" }),
      true
    );
    assert.equal(isMerchantPrecisionOfferBlockedFromGatiCash({ conditionsMode: "boost" }), false);
    assert.equal(isMerchantPrecisionOfferBlockedFromGatiCash({ offerType: "BOGO" }), false);
    assert.equal(isMerchantPrecisionOfferBlockedFromGatiCash({ offerType: "FREE_DELIVERY" }), false);
  });
});
