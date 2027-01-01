import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";

/**
 * The read-only preview of an order's rider earning (previewRiderOrderEarning), and the
 * manual-credit report that now carries it.
 *
 * Orders 214/215 (2026-12-30) were paid by hand while the automatic credit computed ₹0.
 * The dashboard could only show the manual amount. The MANUAL_CREDIT_EXISTS event now
 * includes `computedEarning` — what the pay rules give — from the same code path as the
 * credit, stopped before its first write.
 *
 * Every SQL statement is recorded: the preview and the manual-credit path must not issue a
 * single INSERT / UPDATE, nor post ledger lines, settle a parcel or persist a breakdown.
 */

type Ctx = {
  statements: string[];
  events: Array<{ eventType: string; payload?: Record<string, unknown> }>;
  forbidden: string[];
};

async function setup(t: TestContext, opts: { manual: boolean; postLeg?: number; preLeg?: number }): Promise<Ctx> {
  const ctx: Ctx = { statements: [], events: [], forbidden: [] };
  const orderRow = {
    order_id: "GMF100079",
    formatted_order_id: "GMF100079",
    order_type: "food",
    rider_earning: null,
    rider_pre_pickup_allowance: 0,
    rider_pre_pickup_funding: null,
    rider_pickup_distance_meters: 600,
    rider_post_pickup_amount: null,
    rider_post_pickup_funding: null,
    fare_amount: 24.72,
    tip_amount: 0,
    billing_snapshot: {},
    pickup_lat: 24.9,
    pickup_lon: 85.5,
    drop_lat: 24.91,
    drop_lon: 85.51,
    distance_km: 1.4,
    checkout_metadata: {},
    ride_type: null,
    pickup_wait_seconds: null,
    food_pickup_wait_seconds: null,
    parcel_pickup_wait_seconds: null,
    estimated_fare: null,
    final_fare: null,
    parcel_weight_kg: null,
    parcel_vehicle_category: null,
  };
  const sqlFn = (first: unknown, ...values: unknown[]) => {
    if (!Array.isArray(first) || !("raw" in (first as object))) return { __list: first };
    const text = (first as unknown as string[]).join("?").replace(/\s+/g, " ").trim();
    ctx.statements.push(text);
    if (/^(INSERT|UPDATE|DELETE)\b/i.test(text)) ctx.forbidden.push(text);
    if (text.includes("FROM wallet_ledger")) return Promise.resolve([]);
    if (text.includes("FROM orders_core c")) return Promise.resolve([orderRow]);
    return Promise.resolve([]);
  };
  const db = await import("../db/client.js");
  t.mock.module("../db/client.js", { namedExports: { ...db, getSql: () => sqlFn, getDb: () => ({}) } });
  const eligibility = await import("./rider-delivery-wallet-eligibility.js");
  t.mock.module("./rider-delivery-wallet-eligibility.js", {
    namedExports: {
      ...eligibility,
      isRiderEligibleForDeliveryWalletCredit: async () => ({ eligible: true }),
    },
  });
  const legs = await import("./resolve-rider-legs-for-order.js");
  t.mock.module("./resolve-rider-legs-for-order.js", {
    namedExports: {
      ...legs,
      resolveRiderLegsForOrder: async () => ({
        pre: { amount: opts.preLeg ?? 0, funding: "company", ruleId: 11, matched: true, distanceKm: 0.6, ratePerKm: 0 },
        post: { amount: opts.postLeg ?? 22, funding: "customer", ruleId: 12, matched: true, distanceKm: 1.4, ratePerKm: 0 },
      }),
    },
  });
  const payout = await import("./resolve-order-rider-payout.js");
  t.mock.module("./resolve-order-rider-payout.js", {
    namedExports: { ...payout, resolveOrderRiderPayoutAmount: async () => null },
  });
  const pricing = await import("../modules/rider-payout-pricing/riderPayoutPricing.repository.js");
  t.mock.module("../modules/rider-payout-pricing/riderPayoutPricing.repository.js", {
    namedExports: { ...pricing, riderHasActiveGmitraMax: async () => false },
  });
  const parcel = await import("./parcel-postpaid-settlement.js");
  t.mock.module("./parcel-postpaid-settlement.js", {
    namedExports: {
      ...parcel,
      loadParcelPaymentContext: async () => null,
      settleParcelOnDelivery: async () => {
        ctx.forbidden.push("settleParcelOnDelivery");
        throw new Error("must not settle");
      },
    },
  });
  const posting = await import("./rider-order-earning-posting.js");
  t.mock.module("./rider-order-earning-posting.js", {
    namedExports: {
      ...posting,
      readOrderLinkedManualCredits: async () =>
        opts.manual
          ? { pendingCount: 0, approvedCount: 1, approvedTotal: 20, pendingTotal: 0, ledgerRefs: ["credit_req_24"] }
          : { pendingCount: 0, approvedCount: 0, approvedTotal: 0, pendingTotal: 0, ledgerRefs: [] },
      postRiderOrderEarningLines: async () => {
        ctx.forbidden.push("postRiderOrderEarningLines");
        throw new Error("must not post");
      },
    },
  });
  const exceptions = await import("./rider-earning-exceptions.js");
  t.mock.module("./rider-earning-exceptions.js", {
    namedExports: {
      ...exceptions,
      recordRiderEarningException: async (args: { eventType: string; payload?: Record<string, unknown> }) => {
        ctx.events.push({ eventType: args.eventType, payload: args.payload });
      },
    },
  });
  const breakdown = await import("./rider-settlement-breakdown.js");
  t.mock.module("./rider-settlement-breakdown.js", {
    namedExports: {
      ...breakdown,
      persistRiderSettlementBreakdown: async () => {
        ctx.forbidden.push("persistRiderSettlementBreakdown");
      },
    },
  });
  return ctx;
}

const input = { ordersCoreId: 215, riderId: 1038, orderType: "food" as const, deliveryFee: 0, orderIdText: "GMF100079" };

test("preview: returns the pay-rule amount and writes nothing", async (t) => {
  const ctx = await setup(t, { manual: false, postLeg: 22 });
  const { previewRiderOrderEarning } = await import(`./credit-rider-order-on-delivered.js?p=${Math.random()}`);
  const preview = await previewRiderOrderEarning(input);
  assert.deepEqual(preview, { total: 22, delivery: 22, tip: 0, dynamicIncentive: 0 });
  assert.deepEqual(ctx.forbidden, []);
  assert.deepEqual(ctx.events, [], "no exception event from a preview");
  // The manual-credit check is a credit-path guard; the preview skips it.
  assert.ok(!ctx.statements.some((q) => q.includes("FROM wallet_ledger")));
});

test("preview of an order the rules pay ₹0 for: 0, and no NO_PAY_RULE event", async (t) => {
  const ctx = await setup(t, { manual: false, postLeg: 0, preLeg: 0 });
  const { previewRiderOrderEarning } = await import(`./credit-rider-order-on-delivered.js?z=${Math.random()}`);
  assert.deepEqual(await previewRiderOrderEarning(input), { total: 0, delivery: 0, tip: 0, dynamicIncentive: 0 });
  assert.deepEqual(ctx.events, []);
  assert.deepEqual(ctx.forbidden, []);
});

test("manual credit exists: not posted, and the report carries the rule amount", async (t) => {
  const ctx = await setup(t, { manual: true, postLeg: 22 });
  const { creditRiderOrderEarningOnDelivered } = await import(`./credit-rider-order-on-delivered.js?m=${Math.random()}`);
  const r = await creditRiderOrderEarningOnDelivered(input);
  assert.equal(r.credited, false);
  assert.equal(r.error, "manual_credit_exists");
  assert.deepEqual(ctx.forbidden, [], "no ledger line, settlement or write of any kind");
  assert.equal(ctx.events.length, 1);
  assert.equal(ctx.events[0]!.eventType, "RIDER_EARNING_MANUAL_CREDIT_EXISTS");
  assert.equal(ctx.events[0]!.payload?.computedEarning, 22);
  assert.equal(ctx.events[0]!.payload?.approvedManualTotal, 20);
});
