/**
 * Golden bills: a characterisation of `executeBillingPipeline` on a fixed matrix of
 * synthetic carts × synthetic rule sets (discounts, delivery slabs, platform, small
 * order, surge, packaging, convenience fees, taxes on each base, coupons, a time
 * window crossing midnight).
 *
 * The expected outputs in `__fixtures__/golden-bills.json` are what the code produced
 * when they were recorded. They are NOT business rules and were not chosen by hand:
 * the test only says "a bill changed". When a change is intended, re-record and
 * review the JSON diff line by line before committing it:
 *
 *   GOLDEN_BILLS_UPDATE=1 node --import tsx/esm --test src/modules/billing/billing.golden.test.ts
 *
 * Every rule, slab, tax, coupon and cart here is synthetic (no production data).
 * Times are fixed instants; time windows are evaluated in the business time zone,
 * so the result must not depend on the server's TZ (CI runs this under three zones).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { executeBillingPipeline } from "./executeBillingPipeline.js";
import type {
  BillContext,
  BillingDataset,
  ConditionRow,
  DiscountRow,
  PackagingSlabRow,
  RuleRow,
  SlabRow,
  TaxConfigRow,
} from "./types.js";

const FIXTURE = new URL("./__fixtures__/golden-bills.json", import.meta.url);
const UPDATE = process.env.GOLDEN_BILLS_UPDATE === "1";

// 12:00 and 23:00 in India (UTC+05:30).
const NOON_IST = new Date("2026-12-23T06:30:00.000Z");
const NIGHT_IST = new Date("2026-12-23T17:30:00.000Z");

function rule(r: Partial<RuleRow> & Pick<RuleRow, "id" | "type" | "calculationType">): RuleRow {
  const priority = r.priority ?? 10;
  return {
    name: null,
    valueNumeric: null,
    valueJson: null,
    stackable: true,
    appliesTo: "ORDER",
    offerOwner: "GATIMITRA",
    isHidden: false,
    metadata: null,
    conditions: [],
    serviceType: "FOOD",
    discountAppliesOn: "ITEMS_TOTAL",
    chargeSubtype: null,
    ...r,
    priority,
    chargeOrderKey: r.chargeOrderKey ?? priority,
  };
}
const cond = (c: Partial<ConditionRow> & Pick<ConditionRow, "conditionType" | "operator">): ConditionRow => ({
  valueMin: null,
  valueMax: null,
  valueText: null,
  valueJson: null,
  ...c,
});
const slab = (s: Partial<SlabRow> & Pick<SlabRow, "id" | "feeFixed" | "feePerKm">): SlabRow => ({
  name: null,
  minKm: null,
  maxKm: null,
  scopeType: "global",
  scopeId: null,
  priority: 0,
  ...s,
});
const packaging = (
  s: Partial<PackagingSlabRow> & Pick<PackagingSlabRow, "id" | "feeFixed" | "feePerAddonQty">
): PackagingSlabRow => ({ name: null, minCart: null, maxCart: null, scopeType: "global", scopeId: null, priority: 0, ...s });
const tax = (t: Partial<TaxConfigRow> & Pick<TaxConfigRow, "id" | "name" | "rate" | "applicableBase">): TaxConfigRow => ({
  taxGroup: null,
  priority: 0,
  chargeOrderKey: 100,
  isHidden: false,
  serviceType: "FOOD",
  ...t,
});
const coupon = (c: Partial<DiscountRow> & Pick<DiscountRow, "id" | "code" | "discountType" | "valueNumeric">): DiscountRow => ({
  maxDiscountCap: null,
  usageLimit: null,
  usedCount: 0,
  validFrom: null,
  validUntil: null,
  isActive: true,
  isHidden: false,
  serviceType: "FOOD",
  offerAudience: "CUSTOMER",
  perUserUsageLimit: null,
  metadata: null,
  couponConfig: null,
  ...c,
});

const emptyDataset = (): BillingDataset => ({
  rulesetVersion: 1,
  rules: [],
  deliverySlabs: [],
  packagingSlabs: [],
  deliveryRateCards: [],
  platformOffers: [],
  merchantOffers: [],
  taxConfigs: [],
  merchantOverrides: null,
  coupon: null,
});

/** `__fixtures__/sample_ruleset.json`: 10 % off, delivery slab, platform 3 %, GST 5 % on the grand total. */
const sampleDataset = (): BillingDataset => ({
  ...emptyDataset(),
  rules: [
    rule({ id: 1, name: "Cart 10% off", type: "DISCOUNT", calculationType: "PERCENTAGE", valueNumeric: 10, priority: 10 }),
    rule({ id: 2, name: "Delivery slab", type: "DELIVERY", calculationType: "FORMULA_KEY", valueJson: { key: "DELIVERY_SLAB" }, priority: 20 }),
    rule({ id: 3, name: "Platform 3%", type: "PLATFORM_FEE", calculationType: "PERCENTAGE", valueNumeric: 3, priority: 30 }),
  ],
  deliverySlabs: [slab({ id: 1, name: "0-5 km", minKm: 0, maxKm: 5, feeFixed: 25, feePerKm: 5 })],
  taxConfigs: [tax({ id: 1, name: "GST 5%", rate: 0.05, applicableBase: "GRAND_BEFORE_TAX" })],
});

/** Fees with conditions, two slabs, taxes on item and fee bases. */
const feesDataset = (): BillingDataset => ({
  ...emptyDataset(),
  rules: [
    rule({
      id: 11,
      name: "15% off above 200",
      type: "DISCOUNT",
      calculationType: "PERCENTAGE",
      valueNumeric: 15,
      priority: 10,
      conditions: [cond({ conditionType: "ORDER_VALUE", operator: "GTE", valueMin: 200 })],
    }),
    rule({ id: 12, name: "Delivery", type: "DELIVERY", calculationType: "FORMULA_KEY", valueJson: { key: "DELIVERY_SLAB" }, priority: 20 }),
    rule({ id: 13, name: "Platform", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 5, priority: 30 }),
    rule({
      id: 14,
      name: "Small order",
      type: "SMALL_ORDER_FEE",
      calculationType: "FIXED",
      valueNumeric: 15,
      priority: 40,
      conditions: [cond({ conditionType: "ORDER_VALUE", operator: "LT", valueMin: 150 })],
    }),
    rule({
      id: 15,
      name: "Late night",
      type: "SURGE",
      calculationType: "FIXED",
      valueNumeric: 10,
      priority: 50,
      conditions: [cond({ conditionType: "TIME_WINDOW", operator: "BETWEEN", valueJson: { startHour: 22, endHour: 2 } })],
    }),
    rule({
      id: 16,
      name: "Long distance",
      type: "CONVENIENCE_FEE",
      calculationType: "FIXED",
      valueNumeric: 8,
      priority: 60,
      conditions: [cond({ conditionType: "DISTANCE_KM", operator: "GT", valueMin: 5 })],
    }),
  ],
  deliverySlabs: [
    slab({ id: 11, name: "0-3 km", minKm: 0, maxKm: 3, feeFixed: 20, feePerKm: 0 }),
    slab({ id: 12, name: "3-8 km", minKm: 3, maxKm: 8, feeFixed: 20, feePerKm: 6 }),
  ],
  taxConfigs: [
    tax({ id: 11, name: "GST food 5%", rate: 0.05, applicableBase: "ITEM_AFTER_DISCOUNT", taxGroup: "GST_FOOD" }),
    tax({ id: 12, name: "GST delivery 18%", rate: 0.18, applicableBase: "DELIVERY_FEE", taxGroup: "GST_FEES", priority: 1 }),
    tax({ id: 13, name: "GST platform 18%", rate: 0.18, applicableBase: "PLATFORM_FEE", taxGroup: "GST_FEES", priority: 2 }),
    tax({ id: 14, name: "GST surge 18%", rate: 0.18, applicableBase: "SURGE_FEE", taxGroup: "GST_FEES", priority: 3 }),
  ],
});

/** Packaging slab by cart band plus per add-on quantity; fixed discount; tax on the item subtotal. */
const packagingDataset = (): BillingDataset => ({
  ...emptyDataset(),
  rules: [
    rule({ id: 21, name: "₹30 off", type: "DISCOUNT", calculationType: "FIXED", valueNumeric: 30, priority: 10 }),
    rule({ id: 22, name: "Packaging", type: "PACKAGING", calculationType: "FORMULA_KEY", valueJson: { key: "PACKAGING_SLAB" }, priority: 20 }),
    rule({ id: 23, name: "Delivery", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 29, priority: 30 }),
  ],
  packagingSlabs: [
    packaging({ id: 21, name: "Small cart", minCart: 0, maxCart: 300, feeFixed: 10, feePerAddonQty: 2 }),
    packaging({ id: 22, name: "Large cart", minCart: 300, maxCart: null, feeFixed: 20, feePerAddonQty: 1 }),
  ],
  taxConfigs: [tax({ id: 21, name: "GST 5% items", rate: 0.05, applicableBase: "ITEM_SUBTOTAL" })],
});

const couponFixedDataset = (): BillingDataset => ({
  ...sampleDataset(),
  coupon: coupon({ id: 901, code: "GOLDEN40", discountType: "FIXED", valueNumeric: 40 }),
});
const couponPercentDataset = (): BillingDataset => ({
  ...sampleDataset(),
  coupon: coupon({ id: 902, code: "GOLDEN20", discountType: "PERCENTAGE", valueNumeric: 20, maxDiscountCap: 60 }),
});

const DATASETS: Record<string, () => BillingDataset> = {
  empty: emptyDataset,
  sample: sampleDataset,
  fees: feesDataset,
  packaging: packagingDataset,
  couponFixed: couponFixedDataset,
  couponPercent: couponPercentDataset,
};

type Cart = {
  items: number;
  addons: number;
  addonQty: number;
  km: number | null;
  now: Date;
  tip: number;
  coupon: string | null;
};
const CARTS: Record<string, Cart> = {
  tinyNear: { items: 49, addons: 0, addonQty: 0, km: 0.4, now: NOON_IST, tip: 0, coupon: null },
  hundredMid: { items: 100, addons: 0, addonQty: 0, km: 3.2, now: NOON_IST, tip: 5, coupon: null },
  boundaryNight: { items: 200, addons: 50, addonQty: 2, km: 5, now: NIGHT_IST, tip: 0, coupon: null },
  largeFarNight: { items: 999.5, addons: 30, addonQty: 3, km: 7.5, now: NIGHT_IST, tip: 20, coupon: null },
  noDistance: { items: 320, addons: 0, addonQty: 0, km: null, now: NOON_IST, tip: 0, coupon: null },
};

function context(cart: Cart, dataset: BillingDataset): BillContext {
  const couponCode = dataset.coupon?.code ?? cart.coupon;
  return {
    itemSubtotal: cart.items,
    addonSubtotal: cart.addons,
    addonQtyTotal: cart.addonQty,
    orderLines: [
      { menuItemId: "1", lineTotal: cart.items + cart.addons, quantity: 1, discountEligible: true },
    ],
    distanceKm: cart.km,
    merchantStoreId: 1,
    merchantParentId: null,
    now: cart.now,
    userType: "customer",
    userSegment: "ALL",
    couponCode,
    lineCategories: [],
    itemPackagingTotal: 0,
    packagingChargeAmount: 0,
    deliveryChargePerKm: 5,
    serviceType: "FOOD",
    cityName: null,
    dropPostalCode: null,
    dropGeoRefByLevel: null,
    platformOfferGeoBindingEffectiveIds: new Set(),
    // Coupons apply only where they are geo-bound; bind the synthetic coupons here.
    checkoutCouponGeoBindingEffectiveIds: new Set(dataset.coupon ? [dataset.coupon.id] : []),
    deliveryFeeFromRateCard: 0,
    deliveryFeeFromGeo: null,
    deliveryDefaultBaseInr: 25,
    deliveryDefaultPerKmInr: 5,
    tipAmount: cart.tip,
    donationAmount: 0,
    checkoutAudience: "CUSTOMER",
  } as BillContext;
}

/** JSON-safe, key-sorted copy (Maps, Sets and Dates included). */
function plain(v: unknown): unknown {
  if (v instanceof Map) return plain(Object.fromEntries([...v.entries()].map(([k, x]) => [String(k), x])));
  if (v instanceof Set) return [...v].map(plain);
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = plain(x);
    }
    return out;
  }
  if (typeof v === "number" && !Number.isFinite(v)) return String(v);
  return v;
}

function computeAll(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [dName, make] of Object.entries(DATASETS)) {
    for (const [cName, cart] of Object.entries(CARTS)) {
      const dataset = make();
      out[`${dName}/${cName}`] = plain(executeBillingPipeline(context(cart, dataset), dataset));
    }
  }
  return out;
}

test("golden bills: every synthetic cart × rule set bills exactly as recorded", () => {
  const actual = computeAll();
  if (UPDATE) {
    writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(FIXTURE), "golden-bills.json missing: record it with GOLDEN_BILLS_UPDATE=1");
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), "the case list changed");
  for (const key of Object.keys(expected)) {
    assert.deepEqual(actual[key], expected[key], `bill changed for ${key}`);
  }
});

test("golden bills: the matrix exercises every rule kind it names", () => {
  const all = computeAll() as Record<string, { final_amount: number; small_order_fee: number; surge_fee: number; packaging_fee: number; convenience_fee: number; discount_total: number; tax_total: number }>;
  // Guards against a matrix that silently stops covering a branch (values come from the recording).
  const some = (pred: (b: (typeof all)[string]) => boolean) => Object.values(all).some(pred);
  assert.ok(some((b) => b.small_order_fee > 0), "a small-order fee applies somewhere");
  assert.ok(some((b) => b.surge_fee > 0), "the late-night window applies somewhere");
  assert.ok(some((b) => b.packaging_fee > 0), "a packaging slab applies somewhere");
  assert.ok(some((b) => b.convenience_fee > 0), "the distance condition applies somewhere");
  assert.ok(some((b) => b.discount_total > 0), "a discount applies somewhere");
  assert.ok(some((b) => b.tax_total > 0), "a tax applies somewhere");
});
