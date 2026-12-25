/**
 * Golden bills, extended: a characterisation of every money rule the billing code
 * implements today, for food, grocery, ride and parcel bills and the pure
 * post-pipeline adjustments (membership, dynamic surcharges, GatiCash, refunds).
 *
 * Like `billing.golden.test.ts` (whose 30 cases and fixture stay untouched), the
 * expected values in `__fixtures__/golden-bills-extended.json` are what the CURRENT
 * code produced when recorded. They are not business rules and were not chosen by
 * hand; the test only says "a bill changed". Re-record an intended change with
 *
 *   GOLDEN_BILLS_UPDATE=1 node --import tsx/esm --test src/modules/billing/billing.golden.extended.test.ts
 *
 * and review the JSON diff line by line.
 *
 * Coverage: a second test derives, from each recorded result, which rule types
 * actually moved money (a charge, discount, tax or adjustment line with a non-zero
 * amount) and fails when any implemented rule type is no longer exercised. The list
 * of implemented rule types is read from the source (`case "X":` labels, formula
 * keys, offer-kind tables), so a newly added rule type also fails until a case
 * covers it.
 *
 * Everything here is synthetic (no production data). Instants are fixed; recurring
 * schedules are read in the business zone, so CI runs this under three server zones.
 * Platform-offer start/end windows are compared with the wall clock by the code
 * (`nowInWindow(new Date(), …)`), so every synthetic platform offer is open-ended.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { executeBillingPipeline } from "./executeBillingPipeline.js";
import { evaluateCondition } from "./conditions.js";
import { markOrderLinesDiscountEligibility } from "./discountEligibility.js";
import { computeItemPackagingTotal } from "./packagingFromItems.js";
import { quotesForInactiveFeeRules } from "./inactiveFeeQuotes.js";
import { narrowBillingRulesForService, narrowTaxConfigsForService } from "./billingRuleSelection.js";
import { applyFoodFlashSaleOverlayToItems } from "./flashSaleApply.js";
import { enrichRideBillingSnapshot } from "./rideBilling.service.js";
import { enrichParcelBillingSnapshot } from "./parcelBilling.service.js";
import { COUPON_USAGE_MODES, checkoutCouponUsagePasses, sanitizeCheckoutCouponConfig } from "./checkoutCouponConfig.js";
import { resolveItemPricing, bogoQuantitySplit } from "../pricing/canonicalItemPricing.js";
import { applyCustomerSubscriptionToBilling } from "../subscription/customer-subscription-billing.js";
import {
  aggregateDynamicSurcharges,
  applyDynamicSurchargesToBilling,
  isDynamicRuleActiveNow,
  resolveOneDynamicSurcharge,
  type DynamicPricingRule,
} from "../../lib/dynamic-pricing.js";
import {
  enrichBillingSnapshotWithCheckoutAdjustments,
  parseCheckoutGatiCashAdjustments,
} from "../../lib/checkout-gaticash-adjustments.js";
import { buildOrderPaymentBreakdown } from "../../lib/order-payment-breakdown.js";
import { resolveRefundablePaidAmountFromFacts, type RefundPaidAmountFacts } from "../../lib/refund-captured-amount.js";
import { refundFieldsFromEngineResult, resolvePostCancelAutoRefundPolicy } from "@gatimitra/financial-rules";
import type { NormalizedOrderItem } from "../orders/orderNormalizer.js";
import type {
  BillContext,
  BillingDataset,
  BillingResult,
  ConditionRow,
  DiscountRow,
  MerchantOfferRow,
  PlatformOfferRow,
  RuleRow,
  SlabRow,
  TaxConfigRow,
} from "./types.js";

const FIXTURE = new URL("./__fixtures__/golden-bills-extended.json", import.meta.url);
const UPDATE = process.env.GOLDEN_BILLS_UPDATE === "1";

// Fixed instants, read in India time (UTC+05:30).
const MON_2300_IST = new Date("2026-12-21T17:30:00.000Z"); // Monday 23:00
const WED_0100_IST = new Date("2026-12-22T19:30:00.000Z"); // Wednesday 01:00
const WED_NOON_IST = new Date("2026-12-23T06:30:00.000Z"); // Wednesday 12:00
const WED_1800_IST = new Date("2026-12-23T12:30:00.000Z"); // Wednesday 18:00
const SAT_NOON_IST = new Date("2026-12-26T06:30:00.000Z"); // Saturday 12:00

/* -------------------------------------------------------------------------- */
/* Factories (every field the engine reads, defaults neutral)                 */
/* -------------------------------------------------------------------------- */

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
function merchantOffer(o: Partial<MerchantOfferRow> & Pick<MerchantOfferRow, "id" | "offerType">): MerchantOfferRow {
  return {
    offerId: `GOLD-${o.id}`,
    title: `Golden ${o.offerType} ${o.id}`,
    offerSubType: null,
    discountValue: null,
    discountPercentage: null,
    maxDiscountAmount: null,
    minOrderAmount: null,
    maxOrderAmount: null,
    buyQuantity: null,
    getQuantity: null,
    couponCode: null,
    autoApply: true,
    isStackable: false,
    perOrderLimit: 1,
    firstOrderOnly: false,
    newUserOnly: false,
    maxUsesTotal: null,
    maxUsesPerUser: null,
    currentUses: 0,
    applicableOnDays: null,
    applicableTimeStart: null,
    applicableTimeEnd: null,
    maxDiscountPerOrder: null,
    metadata: {},
    displayPriority: 0,
    priority: 0,
    createdSourcePlatform: "MERCHANT_APP",
    createdByRole: "MERCHANT",
    approvalStatus: "AUTO_APPROVED",
    ...o,
  };
}
function platformOffer(o: Partial<PlatformOfferRow> & Pick<PlatformOfferRow, "id" | "offerKind">): PlatformOfferRow {
  return {
    name: `Golden platform ${o.offerKind} ${o.id}`,
    couponCode: `GP${o.id}`,
    promoConfig: {},
    serviceType: "FOOD",
    discountType: "PERCENTAGE",
    valueNumeric: null,
    deliveryDiscountType: null,
    deliveryDiscountValue: null,
    offerAudience: "CUSTOMER",
    fundingMode: "PLATFORM_ONLY",
    platformSharePct: 100,
    merchantSharePct: 0,
    maxPlatformContribution: null,
    maxMerchantContribution: null,
    targetScope: "GLOBAL",
    geoLevel: null,
    geoIds: [],
    merchantIds: [],
    customerSegment: "ALL",
    minOrderAmount: null,
    maxDiscountAmount: null,
    buyQty: null,
    getQty: null,
    isStackable: false,
    exclusionGroup: null,
    startsAt: null,
    endsAt: null,
    budgetTotal: null,
    budgetUsed: null,
    maxUsesTotal: null,
    maxUsesPerUser: null,
    maxUsesPerDay: null,
    maxUsesPerMonth: null,
    consumeMode: "ON_PLACED",
    restoreOnCancel: true,
    restoreOnRefund: true,
    priority: 10,
    isHidden: false,
    conditions: {},
    ...o,
  };
}

function dataset(d: Partial<BillingDataset> = {}): BillingDataset {
  return {
    rulesetVersion: 7,
    rules: [],
    deliverySlabs: [],
    packagingSlabs: [],
    deliveryRateCards: [],
    platformOffers: [],
    merchantOffers: [],
    taxConfigs: [],
    merchantOverrides: null,
    coupon: null,
    ...d,
  };
}

type Line = { id: string; unit: number; qty: number; addon?: number };

/** Food/grocery context shaped like computeBillForOrder's (eligibility marked the same way). */
function foodCtx(lines: Line[], ds: BillingDataset, patch: Partial<BillContext> = {}): BillContext {
  const raw = lines.map((l) => {
    const baseLineTotal = l.unit * l.qty;
    const addonLineTotal = (l.addon ?? 0) * l.qty;
    return {
      menuItemId: l.id,
      lineTotal: baseLineTotal + addonLineTotal,
      quantity: l.qty,
      baseLineTotal,
      addonLineTotal,
      boostAlreadyInPrice: false,
      canonicalPricing: null,
    };
  });
  const now = patch.now ?? WED_NOON_IST;
  const orderLines = markOrderLinesDiscountEligibility(raw, {
    mrpIneligibleIds: new Set(),
    merchantOffers: ds.merchantOffers,
    now,
  });
  const itemSubtotal = lines.reduce((s, l) => s + l.unit * l.qty, 0);
  const addonSubtotal = lines.reduce((s, l) => s + (l.addon ?? 0) * l.qty, 0);
  const allBound = new Set([
    ...ds.platformOffers.map((o) => o.id),
  ]);
  const couponBound = new Set([
    ...(ds.coupon ? [ds.coupon.id] : []),
    ...(ds.autoApplyCoupons ?? []).map((c) => c.id),
  ]);
  return {
    itemSubtotal,
    addonSubtotal,
    addonQtyTotal: lines.reduce((s, l) => s + ((l.addon ?? 0) > 0 ? l.qty : 0), 0),
    orderLines,
    distanceKm: 3.2,
    merchantStoreId: 41,
    merchantParentId: 9,
    now,
    userType: "customer",
    userSegment: "EXISTING",
    couponCode: ds.coupon?.code ?? null,
    lineCategories: lines.map(() => ({ categoryName: "Biryani" })),
    itemPackagingTotal: 0,
    packagingChargeAmount: 0,
    deliveryChargePerKm: 0,
    serviceType: "FOOD",
    cityName: "Golden City",
    dropPostalCode: "999001",
    dropGeoRefByLevel: null,
    platformOfferGeoBindingEffectiveIds: allBound,
    checkoutCouponGeoBindingEffectiveIds: couponBound,
    deliveryFeeFromRateCard: 0,
    deliveryFeeFromGeo: null,
    deliveryDefaultBaseInr: 25,
    deliveryDefaultPerKmInr: 5,
    tipAmount: 0,
    donationAmount: 0,
    checkoutAudience: "CUSTOMER",
    ...patch,
  } as BillContext;
}

/** Ride context: the field values computeBillForRide passes (rideBilling.service.ts). */
function rideCtx(fare: number, km: number, ds: BillingDataset, patch: Partial<BillContext> = {}): BillContext {
  return {
    itemSubtotal: fare,
    addonSubtotal: 0,
    addonQtyTotal: 0,
    orderLines: [{ menuItemId: "ride", lineTotal: fare, quantity: 1, discountEligible: true }],
    distanceKm: km,
    merchantStoreId: 0,
    merchantParentId: null,
    now: WED_NOON_IST,
    userType: "customer",
    userSegment: "ALL",
    couponCode: ds.coupon?.code ?? null,
    lineCategories: [{ categoryName: "ride" }],
    itemPackagingTotal: 0,
    packagingChargeAmount: 0,
    deliveryChargePerKm: 0,
    serviceType: "RIDE",
    cityName: "Golden City",
    dropPostalCode: "999001",
    dropGeoRefByLevel: null,
    platformOfferGeoBindingEffectiveIds: new Set(ds.platformOffers.map((o) => o.id)),
    checkoutCouponGeoBindingEffectiveIds: new Set(ds.coupon ? [ds.coupon.id] : []),
    deliveryFeeFromRateCard: 0,
    deliveryFeeFromSlabsGeoV2: 0,
    deliverySlabsGeoV2Quote: null,
    deliverySlabsGeoV2AppliedGeo: null,
    deliveryFeeFromGeo: null,
    deliveryMinimumInr: 0,
    deliveryDefaultBaseInr: 0,
    deliveryDefaultPerKmInr: 0,
    tipAmount: 0,
    donationAmount: 0,
    subscriptionOptIn: false,
    customerSubscriptionActive: false,
    customerSubscriptionFreeDeliveryEligible: false,
    isSelfPickup: true,
    deliveryPricingEngine: undefined,
    checkoutAudience: "CUSTOMER",
    completedPersonRideCount: 0,
    rideType: "bike",
    vehicleType: "bike",
    paymentMode: "upi",
    selectedPlatformOfferId: null,
    selectedMerchantOfferId: null,
    forceNoAutoOffer: false,
    ...patch,
  } as BillContext;
}

/** Parcel context: the field values computeBillForParcel passes (parcelBilling.service.ts). */
function parcelCtx(fare: number, km: number, ds: BillingDataset, patch: Partial<BillContext> = {}): BillContext {
  return {
    ...rideCtx(fare, km, ds),
    orderLines: [{ menuItemId: "parcel", lineTotal: fare, quantity: 1, discountEligible: true }],
    lineCategories: [{ categoryName: "parcel" }],
    serviceType: "PARCEL",
    isSelfPickup: false,
    completedPersonRideCount: null,
    rideType: null,
    vehicleType: "bike",
    ...patch,
  } as BillContext;
}

/* -------------------------------------------------------------------------- */
/* Evidence: which rule types moved money in a result                         */
/* -------------------------------------------------------------------------- */

const ev = new Map<string, Set<string>>();
function note(caseName: string, tag: string): void {
  const s = ev.get(caseName) ?? new Set<string>();
  s.add(tag);
  ev.set(caseName, s);
}

function billEvidence(caseName: string, bill: BillingResult, ds: BillingDataset): void {
  for (const c of bill.charges) {
    if (!(c.amount > 0)) continue;
    const r = c.ruleId != null ? ds.rules.find((x) => x.id === c.ruleId) : undefined;
    const src = String(c.meta?.source ?? "");
    if (src === "checkout_tipAmount") note(caseName, "tip");
    else if (src === "checkout_donationAmount") note(caseName, "donation");
    else if (r) {
      note(caseName, `charge:${r.type}`);
      note(caseName, `calc:${r.type}:${r.calculationType}`);
      if (r.calculationType === "FORMULA_KEY") note(caseName, `formula:${(r.valueJson as { key?: string })?.key}`);
    } else if (src) note(caseName, `delivery:${src}`);
  }
  for (const d of bill.discounts) {
    if (!(d.amount > 0)) continue;
    const m = d.meta ?? {};
    if (d.ruleId != null) {
      const r = ds.rules.find((x) => x.id === d.ruleId);
      if (r) note(caseName, `discount_rule:${r.type}:${String(m.discountAppliesOn ?? r.discountAppliesOn)}:${r.calculationType}`);
    }
    if (m.merchantOfferId != null) {
      const o = ds.merchantOffers.find((x) => x.id === m.merchantOfferId);
      if (o) note(caseName, `merchant_offer:${o.offerType}`);
    }
    if (m.platformOfferId != null) {
      const o = ds.platformOffers.find((x) => x.id === m.platformOfferId);
      if (o) {
        note(caseName, `platform_offer:${o.offerKind}`);
        const pt = (o.promoConfig as { promo_type?: string } | null)?.promo_type;
        if (pt) note(caseName, `ride_parcel_promo:${pt}`);
        if (o.deliveryDiscountType) note(caseName, `platform_delivery_cut:${o.deliveryDiscountType}`);
      }
    }
    if (m.couponId != null) {
      const cpn = [ds.coupon, ...(ds.autoApplyCoupons ?? [])].find((x) => x?.id === m.couponId);
      if (cpn) note(caseName, `coupon:${cpn.discountType}`);
    }
  }
  for (const t of bill.taxes) {
    if (t.amount > 0 && t.meta?.applicableBase) note(caseName, `tax_base:${t.meta.applicableBase}`);
  }
}

/* -------------------------------------------------------------------------- */
/* Cases                                                                      */
/* -------------------------------------------------------------------------- */

type CaseFn = (name: string) => unknown;
const CASES: Record<string, CaseFn> = {};

function bill(name: string, ctx: BillContext, ds: BillingDataset): BillingResult {
  const b = executeBillingPipeline(ctx, ds);
  billEvidence(name, b, ds);
  return b;
}

const GST5_ITEMS = tax({ id: 501, name: "GST 5% items", rate: 0.05, applicableBase: "ITEM_AFTER_DISCOUNT", taxGroup: "GST_FOOD" });
const PLAIN_CART: Line[] = [
  { id: "101", unit: 180, qty: 2, addon: 20 },
  { id: "102", unit: 95, qty: 1 },
];

// --- Item pricing: base price, variants, add-ons, commission gross-up, menu Boost.
CASES["item/commission-markup-addons"] = (n) => {
  const p = resolveItemPricing({ baseCtmUnit: 89.4, quantity: 2, addonCtmLine: 25, commissionPercent: 15, offers: [], menuItemId: 7001 });
  if (p.commissionAmount > 0) note(n, "item:commission_markup");
  if (p.addonCtmLine > 0) note(n, "item:addon_markup");
  return p;
};
CASES["item/variant-prices"] = (n) => {
  // The variant row's price replaces the item price (serverAuthoritativePricing, a DB lookup);
  // what is characterised here is the gross-up of each variant price.
  const half = resolveItemPricing({ baseCtmUnit: 120, quantity: 1, commissionPercent: 18, offers: [], menuItemId: "7002::half" });
  const full = resolveItemPricing({ baseCtmUnit: 210, quantity: 3, commissionPercent: 18, offers: [], menuItemId: "7002::full" });
  if (half.customerItemPriceUnit !== full.customerItemPriceUnit) note(n, "item:variant_price");
  return { half, full };
};
CASES["item/boost-percentage"] = (n) => {
  const p = resolveItemPricing({
    baseCtmUnit: 150, quantity: 3, commissionPercent: 15, menuItemId: 7003, now: WED_NOON_IST,
    offers: [merchantOffer({ id: 801, offerType: "PERCENTAGE", discountPercentage: 20, maxDiscountAmount: 75, metadata: { menu_item_ids: ["7003"] } })],
  });
  if (p.merchantDiscountAmount > 0) note(n, "item:boost_PERCENTAGE");
  return p;
};
CASES["item/boost-flat"] = (n) => {
  const p = resolveItemPricing({
    baseCtmUnit: 99, quantity: 2, commissionPercent: 12.5, menuItemId: 7004, now: WED_NOON_IST,
    offers: [merchantOffer({ id: 802, offerType: "FLAT", discountValue: 15, metadata: { menu_item_ids: ["7004"] } })],
  });
  if (p.merchantDiscountAmount > 0) note(n, "item:boost_FLAT");
  return p;
};
CASES["item/bogo-quantity-split"] = (n) => {
  const a = bogoQuantitySplit(5, 1, 1);
  const b = bogoQuantitySplit(7, 2, 1);
  if (a.freeQuantity > 0 && b.freeQuantity > 0) note(n, "item:bogo_split");
  return { a, b };
};
CASES["item/packaging-from-items"] = (n) => {
  const items = [
    { menuItemId: 7101, quantity: 2, itemSnapshot: { packaging_enabled: true, packaging_charges: 7.5 } },
    { menuItemId: 7102, quantity: 1, itemSnapshot: null },
    { menuItemId: 7103, quantity: 3, itemSnapshot: null },
    { menuItemId: 7104, quantity: 1, itemSnapshot: null },
  ] as unknown as NormalizedOrderItem[];
  const total = computeItemPackagingTotal({
    items,
    storeDefaultPerUnit: 4,
    db: { perUnitByMenuItemId: new Map([[7102, 6]]), foundMenuItemIds: new Set([7102, 7103]) },
  });
  if (total > 0) note(n, "item:packaging_per_item");
  return { total };
};

// --- Food charges: every charge rule type and calculation.
function chargeDataset(): BillingDataset {
  return dataset({
    rules: [
      rule({ id: 1001, name: "Delivery per km", type: "DELIVERY", calculationType: "FORMULA_KEY", valueJson: { key: "MERCHANT_PER_KM" }, valueNumeric: 10, priority: 10 }),
      rule({ id: 1002, name: "Platform 2.5%", type: "PLATFORM_FEE", calculationType: "PERCENTAGE", valueNumeric: 2.5, priority: 20 }),
      rule({ id: 1003, name: "Packaging (items)", type: "PACKAGING", calculationType: "FORMULA_KEY", valueJson: { key: "MERCHANT_PACKAGING" }, priority: 30 }),
      rule({ id: 1004, name: "Rain surge", type: "SURGE", calculationType: "FIXED", valueNumeric: 12, chargeSubtype: "RAIN", priority: 40 }),
      rule({ id: 1005, name: "Small cart 4%", type: "SMALL_ORDER_FEE", calculationType: "PERCENTAGE", valueNumeric: 4, priority: 50, conditions: [cond({ conditionType: "ORDER_VALUE", operator: "LT", valueMin: 1000 })] }),
      rule({ id: 1006, name: "Convenience 1%", type: "CONVENIENCE_FEE", calculationType: "PERCENTAGE", valueNumeric: 1, priority: 60 }),
      rule({ id: 1007, name: "Service fee", type: "FEE", calculationType: "FIXED", valueNumeric: 3, priority: 70 }),
      rule({ id: 1008, name: "Other 0.5%", type: "OTHER", calculationType: "PERCENTAGE", valueNumeric: 0.5, priority: 80 }),
      rule({ id: 1009, name: "Other flat", type: "OTHER", calculationType: "FIXED", valueNumeric: 2, priority: 81 }),
      rule({ id: 1010, name: "Thank your rider", type: "RIDER_TIP", calculationType: "FIXED", priority: 90 }),
      rule({ id: 1011, name: "Feeding India", type: "DONATION", calculationType: "FIXED", priority: 91 }),
    ],
    taxConfigs: [GST5_ITEMS],
  });
}
CASES["food/charges-all-types"] = (n) => {
  const ds = chargeDataset();
  return bill(n, foodCtx(PLAIN_CART, ds, { deliveryChargePerKm: 7, itemPackagingTotal: 18, tipAmount: 30, donationAmount: 3 }), ds);
};
CASES["food/charges-fixed-variants"] = (n) => {
  const ds = dataset({
    rules: [
      rule({ id: 1101, name: "Delivery flat", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 33, priority: 10 }),
      rule({ id: 1102, name: "Platform ₹6", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 6, priority: 20 }),
      rule({ id: 1103, name: "Packaging ₹9", type: "PACKAGING", calculationType: "FIXED", valueNumeric: 9, priority: 30 }),
      rule({ id: 1104, name: "Small cart ₹15", type: "SMALL_ORDER_FEE", calculationType: "FIXED", valueNumeric: 15, priority: 40 }),
      rule({ id: 1105, name: "Convenience ₹5", type: "CONVENIENCE_FEE", calculationType: "FIXED", valueNumeric: 5, priority: 50 }),
      rule({ id: 1106, name: "Surge as %", type: "SURGE", calculationType: "PERCENTAGE", valueNumeric: 50, priority: 60 }),
    ],
    taxConfigs: [GST5_ITEMS],
  });
  return bill(n, foodCtx([{ id: "103", unit: 79, qty: 1 }], ds), ds);
};
CASES["food/charges-merchant-override-disables"] = (n) => {
  const ds = { ...chargeDataset(), merchantOverrides: { disabledRuleIds: [1002, 1005] } };
  return bill(n, foodCtx(PLAIN_CART, ds, { deliveryChargePerKm: 7, itemPackagingTotal: 0, packagingChargeAmount: 11 }), ds);
};
CASES["food/packaging-slab"] = (n) => {
  const ds = dataset({
    rules: [rule({ id: 1250, name: "Packaging slab", type: "PACKAGING", calculationType: "FORMULA_KEY", valueJson: { key: "PACKAGING_SLAB" } })],
    packagingSlabs: [
      { id: 1251, name: "Parent small", minCart: 0, maxCart: 400, feeFixed: 8, feePerAddonQty: 1.5, scopeType: "merchant_parent", scopeId: 9, priority: 0 },
      { id: 1252, name: "Parent large", minCart: 400, maxCart: null, feeFixed: 14, feePerAddonQty: 1, scopeType: "merchant_parent", scopeId: 9, priority: 1 },
      { id: 1253, name: "Other store", minCart: 0, maxCart: null, feeFixed: 99, feePerAddonQty: 0, scopeType: "merchant_store", scopeId: 77, priority: -1 },
    ],
    taxConfigs: [GST5_ITEMS, tax({ id: 1254, name: "GST packaging", rate: 0.18, applicableBase: "PACKAGING_FEE", priority: 1 })],
  });
  return {
    small: bill(n, foodCtx([{ id: "104", unit: 120, qty: 2, addon: 15 }], ds), ds),
    large: bill(n, foodCtx(PLAIN_CART, ds), ds),
  };
};
CASES["food/packaging-store-default"] = (n) => {
  const ds = chargeDataset();
  const b = bill(n, foodCtx(PLAIN_CART, ds, { deliveryChargePerKm: 7, itemPackagingTotal: 0, packagingChargeAmount: 11 }), ds);
  if (b.charges.some((c) => c.meta?.source === "store_default" && c.amount > 0)) note(n, "packaging:store_default");
  return b;
};
CASES["food/subscription-rule"] = (n) => {
  const ds = dataset({
    rules: [
      rule({ id: 1201, name: "Subscription add-on", type: "SUBSCRIPTION", calculationType: "FIXED", valueNumeric: 99, priority: 10 }),
      rule({ id: 1202, name: "Platform ₹5", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 5, priority: 20 }),
    ],
    taxConfigs: [GST5_ITEMS, tax({ id: 1203, name: "GST subscription 18%", rate: 0.18, applicableBase: "SUBSCRIPTION_FEE", taxGroup: "GST_SUB", priority: 3 })],
  });
  return {
    optedIn: bill(n, foodCtx(PLAIN_CART, ds, { subscriptionOptIn: true }), ds),
    notOptedIn: bill(n, foodCtx(PLAIN_CART, ds, { subscriptionOptIn: false }), ds),
    dbPlanSkipsRule: bill(n, foodCtx(PLAIN_CART, ds, { subscriptionOptIn: true, subscriptionPlanId: 3 }), ds),
  };
};

// --- Delivery: every formula key, the fallback chain, the minimum floor, self-pickup, inactive.
const delivery = (id: number, key: string, extra: Partial<RuleRow> = {}) =>
  rule({ id, name: null, type: "DELIVERY", calculationType: "FORMULA_KEY", valueJson: { key }, priority: 10, ...extra });
CASES["delivery/formula-keys"] = (n) => {
  const out: Record<string, unknown> = {};
  const runKey = (label: string, ds: BillingDataset, patch: Partial<BillContext>) => {
    out[label] = bill(n, foodCtx(PLAIN_CART, ds, patch), ds);
  };
  runKey("DELIVERY_SLAB", dataset({ rules: [delivery(1301, "DELIVERY_SLAB")], deliverySlabs: [
    slab({ id: 1, name: "Store slab", minKm: 0, maxKm: 10, feeFixed: 15, feePerKm: 4, scopeType: "merchant_store", scopeId: 41, priority: 0 }),
    slab({ id: 2, name: "Global slab", minKm: 0, maxKm: 10, feeFixed: 30, feePerKm: 0, priority: 1 }),
  ] }), { distanceKm: 4.4 });
  runKey("DELIVERY_RATE_CARD", dataset({ rules: [delivery(1302, "DELIVERY_RATE_CARD")] }), { deliveryFeeFromRateCard: 41.5 });
  runKey("GEO_LOCATION_DELIVERY/geo", dataset({ rules: [delivery(1303, "GEO_LOCATION_DELIVERY")] }), { deliveryFeeFromGeo: 36, deliveryFeeFromRateCard: 41.5 });
  runKey("GEO_LOCATION_DELIVERY/rate-card", dataset({ rules: [delivery(1304, "GEO_LOCATION_DELIVERY")] }), { deliveryFeeFromGeo: null, deliveryFeeFromRateCard: 41.5 });
  runKey("DELIVERY_SLABS_GEO_V2", dataset({ rules: [delivery(1305, "DELIVERY_SLABS_GEO_V2")] }), { deliveryFeeFromSlabsGeoV2: 38.25, deliveryPricingEngine: "slab_geo", deliverySlabsGeoV2AppliedGeo: { level: "district", refId: "golden-district" } });
  runKey("MERCHANT_PER_KM", dataset({ rules: [delivery(1306, "MERCHANT_PER_KM", { valueNumeric: 5 })] }), { deliveryChargePerKm: 8, distanceKm: 2.5 });
  return out;
};
CASES["delivery/fallback-chain"] = (n) => {
  // A DELIVERY rule that yields nothing (slab formula, no slab rows) lets the fallback chain price delivery.
  const ds = dataset({ rules: [delivery(1401, "DELIVERY_SLAB")] });
  const run = (patch: Partial<BillContext>) => bill(n, foodCtx(PLAIN_CART, ds, patch), ds);
  return {
    slabsGeo: run({ deliveryFeeFromSlabsGeoV2: 44.4, deliveryPricingEngine: "slab_geo", deliveryFeeFromGeo: 31, deliveryFeeFromRateCard: 41.5 }),
    slabsInvalidEngine: run({ deliveryFeeFromSlabsGeoV2: 44.4, deliveryPricingEngine: "slab_invalid" }),
    geo: run({ deliveryFeeFromGeo: 31, deliveryFeeFromRateCard: 41.5 }),
    rateCard: run({ deliveryFeeFromRateCard: 41.5, deliveryChargePerKm: 6 }),
    legacyPerKm: run({ deliveryChargePerKm: 6, distanceKm: 4 }),
    envDefault: run({ distanceKm: 3.2 }),
    envDefaultInvalidSlab: run({ distanceKm: 3.2, deliveryPricingEngine: "slab_invalid" }),
    minimumFloorFromZero: run({ distanceKm: 3.2, deliveryDefaultBaseInr: 0, deliveryDefaultPerKmInr: 0, deliveryMinimumInr: 20 }),
    minimumFloorAdjust: run({ distanceKm: 1, deliveryMinimumInr: 35 }),
    selfPickup: run({ isSelfPickup: true }),
    chargeDisabled: run({ deliveryFeeChargeEnabled: false }),
    noDeliveryRule: bill(n, foodCtx(PLAIN_CART, dataset(), { distanceKm: 3.2 }), dataset()),
  };
};
CASES["delivery/inactive-fee-quotes"] = (n) => {
  const q = quotesForInactiveFeeRules({
    rules: [
      { type: "DELIVERY", serviceType: "FOOD", calculationType: "FORMULA_KEY", valueNumeric: null, valueJson: { key: "DELIVERY_SLABS_GEO_V2" } },
      { type: "PLATFORM_FEE", serviceType: "ALL", calculationType: "PERCENTAGE", valueNumeric: 3, valueJson: null },
      { type: "PLATFORM_FEE", serviceType: "FOOD", calculationType: "FIXED", valueNumeric: 7, valueJson: null },
      { type: "SURGE", serviceType: "FOOD", calculationType: "FIXED", valueNumeric: 15, valueJson: null },
      { type: "PACKAGING", serviceType: "FOOD", calculationType: "FORMULA_KEY", valueNumeric: null, valueJson: { key: "MERCHANT_PACKAGING" } },
      { type: "CONVENIENCE_FEE", serviceType: "FOOD", calculationType: "PERCENTAGE", valueNumeric: 2, valueJson: null },
    ],
    activeTypes: new Set(["SURGE"]),
    serviceType: "FOOD",
    routeDeliveryFeeInr: 42,
    itemPlusAddon: 495,
    itemPackagingTotal: 14,
    packagingChargeAmount: 5,
    isSelfPickup: false,
  });
  if (Object.values(q).some((v) => (v ?? 0) > 0)) note(n, "inactive_fee_quote");
  return q;
};

// --- Discount rules: every applies-on base, FIXED, cap, non-stackable, OFFER owner.
CASES["discount/applies-on-bases"] = (n) => {
  const charges = [
    rule({ id: 1501, name: "Delivery ₹40", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 40, priority: 1 }),
    rule({ id: 1502, name: "Platform ₹10", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 10, priority: 2 }),
    rule({ id: 1503, name: "Packaging ₹12", type: "PACKAGING", calculationType: "FIXED", valueNumeric: 12, priority: 3 }),
  ];
  const disc = (id: number, on: string, calc: string, v: number, extra: Partial<RuleRow> = {}) =>
    rule({ id, name: `Off ${on} ${calc}`, type: "DISCOUNT", calculationType: calc, valueNumeric: v, discountAppliesOn: on, priority: 50, ...extra });
  const run = (label: string, d: RuleRow[]) => {
    const ds = dataset({ rules: [...charges, ...d], taxConfigs: [GST5_ITEMS, tax({ id: 1590, name: "GST fees", rate: 0.18, applicableBase: "AFTER_DISCOUNTS", taxGroup: "X", priority: 9 })] });
    return [label, bill(n, foodCtx(PLAIN_CART, ds), ds)] as const;
  };
  return Object.fromEntries([
    run("items-percent-capped", [disc(1510, "ITEMS_TOTAL", "PERCENTAGE", 25, { metadata: { max_discount_cap: 60 } })]),
    run("items-fixed", [disc(1511, "ITEMS_TOTAL", "FIXED", 35)]),
    run("subtotal-percent", [disc(1512, "SUBTOTAL", "PERCENTAGE", 10)]),
    run("delivery-percent", [disc(1513, "DELIVERY_FEE", "PERCENTAGE", 50)]),
    run("platform-percent", [disc(1514, "PLATFORM_FEE", "PERCENTAGE", 100)]),
    run("packaging-percent", [disc(1515, "PACKAGING_FEE", "PERCENTAGE", 25)]),
    run("non-stackable-blocks-next", [
      disc(1516, "ITEMS_TOTAL", "PERCENTAGE", 10, { stackable: false, priority: 1 }),
      disc(1517, "ITEMS_TOTAL", "FIXED", 20, { stackable: false, priority: 2 }),
    ]),
    run("offer-owner-and-item-tier", [
      disc(1518, "ITEMS_TOTAL", "FIXED", 15, { type: "OFFER", offerOwner: "MERCHANT", appliesTo: "ITEM" }),
      disc(1519, "ITEMS_TOTAL", "PERCENTAGE", 5, { conditions: [cond({ conditionType: "ORDER_VALUE", operator: "GTE", valueMin: 300, valueJson: { use_after_discount: true } })] }),
    ]),
  ]);
};

// --- Conditions: each type passing and failing (rule engine helper, evaluated directly).
CASES["conditions/matrix"] = (n) => {
  const ds = dataset();
  const ctx = foodCtx(PLAIN_CART, ds, { now: WED_1800_IST, distanceKm: 4.5 });
  const rows: Array<[string, ConditionRow, number]> = [
    ["ORDER_VALUE GT pass", cond({ conditionType: "ORDER_VALUE", operator: "GT", valueMin: 400 }), 495],
    ["ORDER_VALUE GTE fail", cond({ conditionType: "ORDER_VALUE", operator: "GTE", valueMin: 500 }), 495],
    ["ORDER_VALUE LT pass", cond({ conditionType: "ORDER_VALUE", operator: "LT", valueMin: 500 }), 495],
    ["ORDER_VALUE LTE fail", cond({ conditionType: "ORDER_VALUE", operator: "LTE", valueMin: 494.99 }), 495],
    ["ORDER_VALUE EQ pass", cond({ conditionType: "ORDER_VALUE", operator: "EQ", valueMin: 495.004 }), 495],
    ["ORDER_VALUE NEQ fail", cond({ conditionType: "ORDER_VALUE", operator: "NEQ", valueMin: 495 }), 495],
    ["ORDER_VALUE BETWEEN pass", cond({ conditionType: "ORDER_VALUE", operator: "BETWEEN", valueMin: 400, valueMax: 500 }), 495],
    ["DISTANCE_KM GT pass", cond({ conditionType: "DISTANCE_KM", operator: "GT", valueMin: 4 }), 0],
    ["DISTANCE_KM BETWEEN fail", cond({ conditionType: "DISTANCE_KM", operator: "BETWEEN", valueMin: 5, valueMax: 9 }), 0],
    ["TIME_WINDOW 17-21 pass", cond({ conditionType: "TIME_WINDOW", operator: "BETWEEN", valueJson: { startHour: 17, endHour: 21 } }), 0],
    ["TIME_WINDOW 22-02 fail", cond({ conditionType: "TIME_WINDOW", operator: "BETWEEN", valueJson: { startHour: 22, endHour: 2 } }), 0],
    ["MERCHANT_ID EQ pass", cond({ conditionType: "MERCHANT_ID", operator: "EQ", valueText: "9" }), 0],
    ["MERCHANT_ID NEQ fail", cond({ conditionType: "MERCHANT_ID", operator: "NEQ", valueMin: 9 }), 0],
    ["MERCHANT_STORE_ID EQ pass", cond({ conditionType: "MERCHANT_STORE_ID", operator: "EQ", valueMin: 41 }), 0],
    ["MERCHANT_STORE_ID EQ fail", cond({ conditionType: "MERCHANT_STORE_ID", operator: "EQ", valueText: "42" }), 0],
    ["ITEM_CATEGORY list pass", cond({ conditionType: "ITEM_CATEGORY", operator: "IN", valueJson: ["Pizza", "biryani"] }), 0],
    ["ITEM_CATEGORY text fail", cond({ conditionType: "ITEM_CATEGORY", operator: "EQ", valueText: "Dessert" }), 0],
    ["USER_TYPE pass", cond({ conditionType: "USER_TYPE", operator: "EQ", valueText: "Customer" }), 0],
    ["USER_TYPE fail", cond({ conditionType: "USER_TYPE", operator: "EQ", valueText: "merchant" }), 0],
  ];
  const out: Record<string, boolean> = {};
  for (const [label, row, v] of rows) {
    const r = evaluateCondition(row, ctx, v);
    out[label] = r;
    note(n, `condition:${row.conditionType}:${r ? "pass" : "fail"}`);
  }
  return out;
};

// --- Taxes on every base (including an unknown base, which falls back to items after discount).
CASES["tax/every-base"] = (n) => {
  const bases = ["ITEM_SUBTOTAL", "AFTER_DISCOUNTS", "ITEM_AFTER_DISCOUNT", "DELIVERY_FEE", "PLATFORM_FEE", "PACKAGING_FEE", "SURGE_FEE", "SMALL_ORDER_FEE", "CONVENIENCE_FEE", "SUBSCRIPTION_FEE", "GRAND_BEFORE_TAX", "SOMETHING_ELSE"];
  const ds = dataset({
    rules: [
      rule({ id: 1601, name: "Delivery ₹30", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 30, priority: 1 }),
      rule({ id: 1602, name: "Platform ₹8", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 8, priority: 2 }),
      rule({ id: 1603, name: "Packaging ₹6", type: "PACKAGING", calculationType: "FIXED", valueNumeric: 6, priority: 3 }),
      rule({ id: 1604, name: "Surge ₹9", type: "SURGE", calculationType: "FIXED", valueNumeric: 9, priority: 4 }),
      rule({ id: 1605, name: "Small ₹11", type: "SMALL_ORDER_FEE", calculationType: "FIXED", valueNumeric: 11, priority: 5 }),
      rule({ id: 1606, name: "Convenience ₹4", type: "CONVENIENCE_FEE", calculationType: "FIXED", valueNumeric: 4, priority: 6 }),
      rule({ id: 1607, name: "Plus ₹49", type: "SUBSCRIPTION", calculationType: "FIXED", valueNumeric: 49, priority: 7 }),
      rule({ id: 1608, name: "10% off", type: "DISCOUNT", calculationType: "PERCENTAGE", valueNumeric: 10, priority: 8 }),
    ],
    taxConfigs: bases.map((b, i) => tax({ id: 1650 + i, name: `GST ${b}`, rate: 0.05 + i * 0.01, applicableBase: b, taxGroup: i % 2 ? "GST_A" : null, priority: i, chargeOrderKey: 100 + (i % 3) })),
  });
  return bill(n, foodCtx(PLAIN_CART, ds, { subscriptionOptIn: true }), ds);
};

// --- Merchant store offers on the customer checkout (Boost/BOGO + exactly one cart promo).
const BOGO_CART: Line[] = [
  { id: "201", unit: 150, qty: 2 },
  { id: "202", unit: 120, qty: 3 },
  { id: "203", unit: 60, qty: 2 },
  { id: "204", unit: 210, qty: 1 },
  { id: "205", unit: 80, qty: 2 },
];
CASES["merchant/item-surface"] = (n) => {
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 901, offerType: "PERCENTAGE", discountPercentage: 20, metadata: { menu_item_ids: ["201"] } }),
      merchantOffer({ id: 902, offerType: "FLAT", discountValue: 25, metadata: { menu_item_ids: ["204"] } }),
      merchantOffer({ id: 903, offerType: "BUY_N_GET_M", buyQuantity: 2, getQuantity: 1, metadata: { menu_item_ids: ["202"] } }),
      merchantOffer({ id: 904, offerType: "FREE_ITEM", minOrderAmount: 100, metadata: { free_item_ids: ["203"], free_item_qty: 1 } }),
      merchantOffer({ id: 905, offerType: "BUNDLE", discountPercentage: 10, metadata: { bundle_items: [{ item_id: "205", qty: 2 }] } }),
    ],
    taxConfigs: [GST5_ITEMS],
  });
  return bill(n, foodCtx(BOGO_CART, ds), ds);
};
CASES["merchant/bogo-and-buy-x-get-y"] = (n) => {
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 911, offerType: "BOGO", metadata: { menu_item_ids: ["201"] } }),
      merchantOffer({ id: 912, offerType: "BUY_X_GET_Y", buyQuantity: 1, getQuantity: 1, maxDiscountAmount: 100, metadata: { menu_item_ids: ["202"] } }),
    ],
  });
  return bill(n, foodCtx(BOGO_CART, ds), ds);
};
CASES["merchant/cart-surface-auto-best"] = (n) => {
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 921, offerType: "CART_PERCENTAGE", discountPercentage: 15, maxDiscountAmount: 90, minOrderAmount: 200 }),
      merchantOffer({ id: 922, offerType: "CART_FLAT", discountValue: 50, minOrderAmount: 300 }),
    ],
    rules: [rule({ id: 1701, name: "Delivery ₹35", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 35 })],
    taxConfigs: [GST5_ITEMS],
  });
  return bill(n, foodCtx(PLAIN_CART, ds), ds);
};
CASES["merchant/cart-surface-selected"] = (n) => {
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 931, offerType: "TIERED", metadata: { tiers: [{ min_order: 200, discount_flat: 30 }, { min_order: 400, discount_pct: 12 }] }, maxDiscountAmount: 55 }),
      merchantOffer({ id: 932, offerType: "FREE_DELIVERY", minOrderAmount: 150 }),
      merchantOffer({ id: 933, offerType: "COUPON", couponCode: "STORE20", discountPercentage: 20, maxDiscountAmount: 70, autoApply: false }),
      merchantOffer({ id: 934, offerType: "PERCENTAGE", discountPercentage: 8, metadata: { conditions_mode: "precision" } }),
    ],
    rules: [rule({ id: 1801, name: "Delivery ₹35", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 35 })],
  });
  const run = (sel: number, patch: Partial<BillContext> = {}) => bill(n, foodCtx(PLAIN_CART, ds, { selectedMerchantOfferId: sel, ...patch }), ds);
  return {
    tiered: run(931),
    freeDelivery: run(932),
    coupon: run(933, { couponCode: "store20" }),
    precision: run(934),
  };
};
CASES["merchant/schedule-and-segment-gates"] = (n) => {
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 941, offerType: "CART_FLAT", discountValue: 40, applicableOnDays: ["WEDNESDAY"], applicableTimeStart: "11:00", applicableTimeEnd: "15:00" }),
      merchantOffer({ id: 942, offerType: "CART_PERCENTAGE", discountPercentage: 30, firstOrderOnly: true }),
      merchantOffer({ id: 943, offerType: "CART_FLAT", discountValue: 60, maxUsesPerUser: 1 }),
    ],
  });
  const run = (now: Date, patch: Partial<BillContext> = {}) =>
    bill(n, foodCtx(PLAIN_CART, ds, { now, merchantOfferUsagesByUser: new Map([[943, 1]]), ...patch }), ds);
  return {
    insideWindow: run(WED_NOON_IST),
    outsideWindow: run(WED_1800_IST),
    otherDay: run(SAT_NOON_IST),
    newCustomer: run(SAT_NOON_IST, { userSegment: "NEW" }),
  };
};
CASES["merchant/partner-audience-chain"] = (n) => {
  // Non-customer audiences take the legacy chain: all merchant offers, then platform, then coupon.
  const ds = dataset({
    merchantOffers: [
      merchantOffer({ id: 951, offerType: "PERCENTAGE", discountPercentage: 10, isStackable: true }),
      merchantOffer({ id: 952, offerType: "COUPON", couponCode: "PARTNER5", discountValue: 5, isStackable: true }),
    ],
    coupon: coupon({ id: 9601, code: "PARTNER5", discountType: "FIXED", valueNumeric: 12, offerAudience: "MERCHANT" }),
  });
  return bill(n, foodCtx(PLAIN_CART, ds, { checkoutAudience: "MERCHANT", couponCode: "PARTNER5" }), ds);
};

// --- Platform offers (GatiMitra-funded) on the customer checkout.
const DELIVERY_40 = rule({ id: 1901, name: "Delivery ₹40", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 40, priority: 1 });
const FEES = [
  DELIVERY_40,
  rule({ id: 1902, name: "Platform ₹10", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 10, priority: 2 }),
  rule({ id: 1903, name: "Packaging ₹14", type: "PACKAGING", calculationType: "FIXED", valueNumeric: 14, priority: 3 }),
  rule({ id: 1904, name: "Surge ₹20", type: "SURGE", calculationType: "FIXED", valueNumeric: 20, priority: 4 }),
  rule({ id: 1905, name: "Small ₹15", type: "SMALL_ORDER_FEE", calculationType: "FIXED", valueNumeric: 15, priority: 5 }),
  rule({ id: 1906, name: "Convenience ₹8", type: "CONVENIENCE_FEE", calculationType: "FIXED", valueNumeric: 8, priority: 6 }),
];
CASES["platform/cart-kinds"] = (n) => {
  const offers = [
    platformOffer({ id: 1001, offerKind: "DISCOUNT", discountType: "PERCENTAGE", valueNumeric: 20, maxDiscountAmount: 80, promoConfig: { auto_apply: true } }),
    platformOffer({ id: 1002, offerKind: "FLAT_DISCOUNT", discountType: "FIXED", valueNumeric: 60, minOrderAmount: 199 }),
    platformOffer({ id: 1003, offerKind: "CASHBACK", discountType: "FIXED", valueNumeric: 45 }),
    platformOffer({ id: 1004, offerKind: "COUPON", discountType: "PERCENTAGE", valueNumeric: 12 }),
    platformOffer({ id: 1005, offerKind: "BUNDLE_DISCOUNT", discountType: "FIXED", valueNumeric: 33 }),
    platformOffer({ id: 1006, offerKind: "LOYALTY_REWARD", discountType: "FIXED", valueNumeric: 21 }),
    platformOffer({ id: 1007, offerKind: "BUY_X_GET_Y", discountType: "PERCENTAGE", valueNumeric: 100, buyQty: 2, getQty: 1, conditions: { menu_item_ids: ["101"] } }),
    platformOffer({ id: 1008, offerKind: "FREE_MENU_ITEM", getQty: 1, conditions: { menu_item_ids: ["102"] } }),
    platformOffer({ id: 1009, offerKind: "SUBSCRIPTION_BENEFIT", discountType: "FIXED", valueNumeric: 50, fundingMode: "SPLIT", platformSharePct: 60, merchantSharePct: 40 }),
  ];
  const ds = dataset({ rules: FEES, platformOffers: offers, taxConfigs: [GST5_ITEMS] });
  const out: Record<string, unknown> = {};
  out.auto = bill(n, foodCtx(PLAIN_CART, ds), ds);
  for (const o of offers.slice(1)) {
    out[`selected-${o.offerKind}`] = bill(n, foodCtx(PLAIN_CART, ds, { selectedPlatformOfferId: o.id, customerSubscriptionActive: true }), ds);
  }
  return out;
};
CASES["platform/delivery-and-fee-buckets"] = (n) => {
  const offers = [
    platformOffer({ id: 1101, offerKind: "FREE_DELIVERY", minOrderAmount: 149 }),
    platformOffer({ id: 1102, offerKind: "FREE_DELIVERY", deliveryDiscountType: "PERCENTAGE", deliveryDiscountValue: 50 }),
    platformOffer({ id: 1103, offerKind: "DISCOUNT", discountType: "PERCENTAGE", valueNumeric: 5, deliveryDiscountType: "FIXED", deliveryDiscountValue: 15 }),
    platformOffer({ id: 1104, offerKind: "PACKAGING_DISCOUNT", discountType: "PERCENTAGE", valueNumeric: 50 }),
    platformOffer({ id: 1105, offerKind: "SURGE_DISCOUNT", discountType: "FIXED", valueNumeric: 12 }),
    platformOffer({ id: 1106, offerKind: "SMALL_ORDER_FEE_OFF", discountType: "PERCENTAGE", valueNumeric: 100 }),
    platformOffer({ id: 1107, offerKind: "CONVENIENCE_FEE_OFF", discountType: "FIXED", valueNumeric: 8, maxDiscountAmount: 5 }),
  ];
  const out: Record<string, unknown> = {};
  for (const o of offers) {
    const ds = dataset({ rules: FEES, platformOffers: [o], taxConfigs: [GST5_ITEMS, tax({ id: 1190, name: "GST delivery", rate: 0.18, applicableBase: "DELIVERY_FEE", priority: 1 })] });
    out[`${o.id}-${o.offerKind}`] = bill(n, foodCtx(PLAIN_CART, ds), ds);
  }
  const subDs = dataset({ rules: FEES, platformOffers: [offers[0]!] });
  out["membership-free-delivery-skips-platform-fd"] = bill(n, foodCtx(PLAIN_CART, subDs, { customerSubscriptionFreeDeliveryEligible: true }), subDs);
  return out;
};
CASES["platform/usage-caps-and-gates"] = (n) => {
  const capped = platformOffer({ id: 1201, offerKind: "FLAT_DISCOUNT", discountType: "FIXED", valueNumeric: 40, maxUsesPerUser: 2, maxUsesPerDay: 1, maxUsesPerMonth: 3, maxUsesTotal: 100, promoConfig: { auto_apply: true } });
  const ds = dataset({ platformOffers: [capped] });
  const run = (u: { lifetime: number; day: number; month: number }, total: number) =>
    bill(n, foodCtx(PLAIN_CART, ds, {
      platformOfferUsagesByUser: new Map([[1201, u]]),
      platformOfferLifetimeUseCounts: new Map([[1201, total]]),
    }), ds);
  return {
    underCaps: run({ lifetime: 1, day: 0, month: 1 }, 10),
    dayCapReached: run({ lifetime: 1, day: 1, month: 1 }, 10),
    monthCapReached: run({ lifetime: 1, day: 0, month: 3 }, 10),
    userCapReached: run({ lifetime: 2, day: 0, month: 1 }, 10),
    totalCapReached: run({ lifetime: 0, day: 0, month: 0 }, 100),
    notGeoBound: bill(n, foodCtx(PLAIN_CART, ds, { platformOfferGeoBindingEffectiveIds: new Set() }), ds),
  };
};
CASES["platform/flash-sale"] = (n) => {
  const flash = platformOffer({ id: 1301, offerKind: "FLASH_SALE", targetScope: "MERCHANT", merchantIds: [41], conditions: { flash_sale_items: [{ menu_item_id: "301", flash_price: 49 }], max_flash_quantity: 2 } });
  const ds = dataset({ platformOffers: [flash], taxConfigs: [GST5_ITEMS] });
  const items = [
    { menuItemId: 301, itemName: "Golden item", quantity: 3, basePrice: 129, variantId: null, variantKey: null, variantName: null, addons: [], itemSnapshot: { canonical_pricing: { customer_item_price_unit: 129 } }, specialInstructions: null },
    { menuItemId: 302, itemName: "Golden item 2", quantity: 1, basePrice: 90, variantId: null, variantKey: null, variantName: null, addons: [], itemSnapshot: null, specialInstructions: null },
  ] as NormalizedOrderItem[];
  const pre = foodCtx([{ id: "301", unit: 129, qty: 3 }, { id: "302", unit: 90, qty: 1 }], ds);
  const overlaid = applyFoodFlashSaleOverlayToItems({ items, ctx: pre, dataset: ds });
  const lines = overlaid.items.map((i) => ({ id: String(i.menuItemId), unit: i.basePrice, qty: i.quantity }));
  const ctx = foodCtx(lines, ds, { flashSaleOverlay: overlaid.overlay });
  const b = bill(n, ctx, ds);
  if (b.discounts.some((d) => d.meta?.flashSale === true && d.amount > 0)) note(n, "flash_sale");
  return { overlay: overlaid.overlay, items: overlaid.items.map((i) => ({ id: i.menuItemId, basePrice: i.basePrice, qty: i.quantity })), bill: b };
};

// --- Checkout coupons (billing_discounts).
CASES["coupon/types-and-config"] = (n) => {
  const run = (c: DiscountRow, patch: Partial<BillContext> = {}) => {
    const ds = dataset({ coupon: c, rules: [DELIVERY_40], taxConfigs: [GST5_ITEMS] });
    return bill(n, foodCtx(PLAIN_CART, ds, patch), ds);
  };
  return {
    fixed: run(coupon({ id: 1401, code: "GOLD50", discountType: "FIXED", valueNumeric: 50, metadata: { description: "Flat ₹50 off" } })),
    percentRowCap: run(coupon({ id: 1402, code: "GOLD30", discountType: "PERCENTAGE", valueNumeric: 30, maxDiscountCap: 75 })),
    percentConfigCap: run(coupon({ id: 1403, code: "GOLD25", discountType: "PERCENTAGE", valueNumeric: 25, couponConfig: { max_discount: 40, usage_mode: "UNLIMITED" } })),
    belowMinOrder: run(coupon({ id: 1404, code: "GOLDMIN", discountType: "FIXED", valueNumeric: 50, couponConfig: { min_order_value: 999 } })),
    oncePerDayUsed: run(coupon({ id: 1405, code: "GOLDDAY", discountType: "FIXED", valueNumeric: 50, couponConfig: { usage_mode: "ONCE_PER_DAY" } }), { couponUsageSnapshot: { lifetime: 4, day: 1, week: 1, month: 2, year: 4 } }),
    weekdaySlot: run(coupon({ id: 1406, code: "GOLDWED", discountType: "FIXED", valueNumeric: 20, couponConfig: { weekdays: [3], time_slots: [{ start: "11:00", end: "14:00" }], usage_mode: "UNLIMITED" } })),
    weekdaySlotMiss: run(coupon({ id: 1407, code: "GOLDSAT", discountType: "FIXED", valueNumeric: 20, couponConfig: { weekdays: [6], usage_mode: "UNLIMITED" } })),
    perUserLimit: run(coupon({ id: 1408, code: "GOLDPU", discountType: "FIXED", valueNumeric: 20, perUserUsageLimit: 2, couponConfig: { usage_mode: "UNLIMITED" } }), { couponUsageSnapshot: { lifetime: 2, day: 0, week: 0, month: 0, year: 2 } }),
    notGeoBound: run(coupon({ id: 1409, code: "GOLDGEO", discountType: "FIXED", valueNumeric: 20 }), { checkoutCouponGeoBindingEffectiveIds: new Set() }),
  };
};
CASES["coupon/auto-apply-vs-merchant"] = (n) => {
  const ds = dataset({
    autoApplyCoupons: [
      coupon({ id: 1501, code: "AUTO40", discountType: "FIXED", valueNumeric: 40, couponConfig: { auto_apply: true, priority: 5 } }),
      coupon({ id: 1502, code: "AUTO10P", discountType: "PERCENTAGE", valueNumeric: 10, couponConfig: { auto_apply: true, priority: 1 } }),
    ],
    merchantOffers: [merchantOffer({ id: 1503, offerType: "CART_FLAT", discountValue: 35 })],
  });
  return bill(n, foodCtx(PLAIN_CART, ds), ds);
};
CASES["coupon/usage-modes"] = (n) => {
  const used = { lifetime: 1, day: 1, week: 1, month: 1, year: 1 };
  const fresh = { lifetime: 0, day: 0, week: 0, month: 0, year: 0 };
  const out: Record<string, unknown> = {};
  for (const mode of COUPON_USAGE_MODES) {
    const cfg = sanitizeCheckoutCouponConfig({ usage_mode: mode, usage_n: 2 });
    const r = {
      fresh: checkoutCouponUsagePasses(cfg, fresh, 0),
      usedOnce: checkoutCouponUsagePasses(cfg, used, 1),
      usedTwice: checkoutCouponUsagePasses(cfg, { lifetime: 2, day: 2, week: 2, month: 2, year: 2 }, 2),
    };
    out[mode] = r;
    if (r.fresh) note(n, `coupon_usage:${mode}:pass`);
    if (!r.usedOnce || !r.usedTwice) note(n, `coupon_usage:${mode}:limits`);
    if (mode === "UNLIMITED" || mode === "EVERY_ORDER") note(n, `coupon_usage:${mode}:limits`);
  }
  return out;
};

// --- Grocery: FOOD charge/tax rules, GROCERY-scoped offers.
CASES["grocery/rules-and-offers"] = (n) => {
  const allRules = [
    rule({ id: 2001, name: "Food delivery", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 30, serviceType: "FOOD" }),
    rule({ id: 2002, name: "All platform", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 4, serviceType: "ALL" }),
    rule({ id: 2003, name: "Food platform", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 6, serviceType: "FOOD", priority: 11 }),
    rule({ id: 2004, name: "Ride surge", type: "SURGE", calculationType: "FIXED", valueNumeric: 25, serviceType: "RIDE" }),
  ];
  const allTaxes = [
    tax({ id: 2010, name: "GST all", rate: 0.12, applicableBase: "ITEM_AFTER_DISCOUNT", serviceType: "ALL" }),
    tax({ id: 2011, name: "GST food", rate: 0.05, applicableBase: "ITEM_AFTER_DISCOUNT", serviceType: "FOOD" }),
  ];
  const rules = narrowBillingRulesForService(allRules, "GROCERY");
  const taxConfigs = narrowTaxConfigsForService(allTaxes, "GROCERY");
  const ds = dataset({
    rules,
    taxConfigs,
    platformOffers: [
      platformOffer({ id: 2020, offerKind: "FLAT_DISCOUNT", discountType: "FIXED", valueNumeric: 25, serviceType: "GROCERY", promoConfig: { auto_apply: true } }),
      platformOffer({ id: 2021, offerKind: "FLAT_DISCOUNT", discountType: "FIXED", valueNumeric: 90, serviceType: "FOOD", promoConfig: { auto_apply: true } }),
    ],
  });
  const b = bill(n, foodCtx([{ id: "401", unit: 64, qty: 4 }, { id: "402", unit: 32.5, qty: 2 }], ds, { serviceType: "GROCERY" }), ds);
  if (b.discounts.some((d) => d.meta?.platformOfferId === 2020)) note(n, "grocery:scoped_offer");
  return { ruleIds: rules.map((r) => r.id), taxIds: taxConfigs.map((t) => t.id), bill: b };
};

// --- Ride.
const RIDE_RULES = [
  rule({ id: 3001, name: "Ride platform", type: "PLATFORM_FEE", calculationType: "FIXED", valueNumeric: 2, serviceType: "RIDE" }),
  rule({ id: 3002, name: "Ride night", type: "SURGE", calculationType: "FIXED", valueNumeric: 15, serviceType: "RIDE", conditions: [cond({ conditionType: "TIME_WINDOW", operator: "BETWEEN", valueJson: { startHour: 23, endHour: 5 } })] }),
];
const RIDE_TAX = tax({ id: 3010, name: "GST ride 5%", rate: 0.05, applicableBase: "ITEM_SUBTOTAL", serviceType: "RIDE" });
const promo = (id: number, promoConfig: Record<string, unknown>, extra: Partial<PlatformOfferRow> = {}) =>
  platformOffer({ id, offerKind: "DISCOUNT", serviceType: "RIDE", promoConfig: { auto_apply: true, ...promoConfig }, ...extra });
CASES["ride/promo-types"] = (n) => {
  const offers = [
    promo(3101, { promo_type: "FREE_FIRST_N", first_n_completed: 1, max_fare_covered: 60 }),
    promo(3102, { promo_type: "FREE_UP_TO_KM", max_km: 8, max_free_count: 3 }),
    promo(3103, { promo_type: "FLAT_FARE_UP_TO_KM", max_km: 6, flat_fare: 29 }),
    promo(3104, { promo_type: "PAY_FIXED", pay_fixed: 49 }),
    promo(3105, { promo_type: "FARE_CAP", fare_cap: 99 }),
    promo(3106, { promo_type: "DISTANCE_TIERED", distance_tiers: [{ up_to_km: 2, discount_pct: 50 }, { up_to_km: 5, discount_pct: 20 }, { up_to_km: null, discount_pct: 10 }] }),
    promo(3107, { promo_type: "PERCENT_OFF" }, { discountType: "PERCENTAGE", valueNumeric: 15, maxDiscountAmount: 30 }),
    promo(3108, { promo_type: "FLAT_OFF", payment_modes: ["cashless"] }, { discountType: "FIXED", valueNumeric: 20 }),
    promo(3109, { promo_type: "PEAK_HOUR", peak_slots: ["night"], vehicle_types: ["bike", "auto"] }, { discountType: "FIXED", valueNumeric: 18 }),
    promo(3110, { promo_type: "LOYALTY_MILESTONE", loyalty_complete_count: 5 }, { discountType: "FIXED", valueNumeric: 25 }),
  ];
  const out: Record<string, unknown> = {};
  for (const o of offers) {
    const ds = dataset({ rules: RIDE_RULES, taxConfigs: [RIDE_TAX], platformOffers: [o] });
    out[`${o.id}`] = bill(n, rideCtx(142.6, 5.4, ds, { selectedPlatformOfferId: o.id, completedPersonRideCount: o.id === 3110 ? 7 : 0 }), ds);
  }
  const night = dataset({ rules: RIDE_RULES, taxConfigs: [RIDE_TAX], platformOffers: [offers[8]!] });
  out["peak-night-auto"] = bill(n, rideCtx(142.6, 5.4, night, { now: MON_2300_IST }), night);
  out["first-n-unknown-history"] = (() => {
    const ds = dataset({ rules: RIDE_RULES, platformOffers: [offers[0]!] });
    return bill(n, rideCtx(142.6, 5.4, ds, { completedPersonRideCount: null }), ds);
  })();
  return out;
};
CASES["ride/coupon-and-tip"] = (n) => {
  const ds = dataset({
    rules: [...RIDE_RULES, rule({ id: 3201, name: "Tip your captain", type: "RIDER_TIP", calculationType: "FIXED", serviceType: "RIDE" })],
    taxConfigs: [RIDE_TAX],
    coupon: coupon({ id: 3202, code: "RIDE20", discountType: "PERCENTAGE", valueNumeric: 20, serviceType: "RIDE", couponConfig: { max_ride_distance_km: 10, vehicle_types: ["BIKE"], usage_mode: "UNLIMITED" } }),
  });
  const b = bill(n, rideCtx(188.4, 7.9, ds, { tipAmount: 20 }), ds);
  const tooFar = bill(n, rideCtx(188.4, 12, ds), ds);
  const snapshot = enrichRideBillingSnapshot({ ...(b as unknown as Record<string, unknown>), computedAt: "fixed" }, { rideFare: 188.4, distanceKm: 7.9 });
  return { bill: b, tooFar, snapshotKeys: { ride_fare: snapshot.ride_fare, fare_amount: snapshot.fare_amount, serviceType: snapshot.serviceType, distanceKm: snapshot.distanceKm } };
};

// --- Parcel.
CASES["parcel/promo-types"] = (n) => {
  const rules = [
    rule({ id: 4001, name: "Parcel platform", type: "PLATFORM_FEE", calculationType: "PERCENTAGE", valueNumeric: 2, serviceType: "PARCEL" }),
    rule({ id: 4002, name: "Parcel handling", type: "FEE", calculationType: "FIXED", valueNumeric: 5, serviceType: "PARCEL" }),
  ];
  const taxes = [tax({ id: 4010, name: "GST parcel 18%", rate: 0.18, applicableBase: "GRAND_BEFORE_TAX", serviceType: "PARCEL" })];
  const p = (id: number, cfg: Record<string, unknown>, extra: Partial<PlatformOfferRow> = {}) =>
    platformOffer({ id, offerKind: "DISCOUNT", serviceType: "PARCEL", promoConfig: { auto_apply: true, ...cfg }, ...extra });
  const offers = [
    p(4101, { promo_type: "FREE_PICKUP" }, { maxDiscountAmount: 25 }),
    p(4102, { promo_type: "FREE_DROP", max_fare_covered: 40 }),
    p(4103, { promo_type: "WEIGHT_BASED", min_weight_kg: 1, max_weight_kg: 10 }, { discountType: "PERCENTAGE", valueNumeric: 10 }),
    p(4104, { promo_type: "EXPRESS", parcel_speed: "express" }, { discountType: "FIXED", valueNumeric: 12 }),
    p(4105, { promo_type: "FREE_FIRST_N", first_n_completed: 2 }),
  ];
  const out: Record<string, unknown> = {};
  for (const o of offers) {
    const ds = dataset({ rules, taxConfigs: taxes, platformOffers: [o] });
    // Parcel quotes via computeBillForParcel do not pass weight/speed/history (fail-closed gates);
    // the food-style path (computeBillForOrder serviceType PARCEL) does. Both are recorded.
    out[`${o.id}/parcel-service`] = bill(n, parcelCtx(96.5, 6.2, ds, { selectedPlatformOfferId: o.id }), ds);
    out[`${o.id}/order-path`] = bill(n, parcelCtx(96.5, 6.2, ds, { selectedPlatformOfferId: o.id, parcelWeightKg: 3, parcelSpeed: "express", parcelScope: "same_city", completedParcelCount: 1 }), ds);
  }
  const snapshot = enrichParcelBillingSnapshot({ computedAt: "fixed" }, { parcelFare: 96.5, distanceKm: 6.2 });
  out.snapshot = snapshot;
  return out;
};

// --- Post-pipeline: membership benefit and subscription charge (customer-subscription-billing).
CASES["subscription/benefits"] = (n) => {
  const ds = dataset({
    rules: [rule({ id: 5001, name: "Delivery ₹48", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 48 })],
    taxConfigs: [GST5_ITEMS, tax({ id: 5002, name: "GST delivery 18%", rate: 0.18, applicableBase: "DELIVERY_FEE", priority: 1 })],
  });
  const base = executeBillingPipeline(foodCtx(PLAIN_CART, ds), ds);
  const full = applyCustomerSubscriptionToBilling(base, { planId: 2, planName: "GMitra Plus", freeDeliveryEnabled: true, maxFreeDeliveryRadiusKm: 5, distanceKm: 3.2 });
  const partial = applyCustomerSubscriptionToBilling(base, {
    planId: 2, planName: "GMitra Plus", freeDeliveryEnabled: true, maxFreeDeliveryRadiusKm: 3, distanceKm: 6.5,
    deliveryPricing: { pricingEngine: "fallback_per_km", fallbackRates: { baseInr: 20, perKmInr: 5, minFeeInr: 0 } },
  });
  const withCharge = applyCustomerSubscriptionToBilling(base, {
    planId: 4, planName: "GMitra Gold", freeDeliveryEnabled: false, maxFreeDeliveryRadiusKm: 0, distanceKm: 3.2,
    subscriptionCharge: { subtotal: 149, gstAmount: 26.82, gstPercent: 18, label: "GMitra Gold (monthly)" },
  });
  if (full.delivery_fee === 0 && base.delivery_fee > 0) note(n, "subscription:free_delivery_full");
  if (partial.delivery_fee > 0 && partial.delivery_fee < base.delivery_fee) note(n, "subscription:free_delivery_partial");
  if (withCharge.final_amount > base.final_amount) note(n, "subscription:checkout_charge");
  return { base: base.final_amount, full, partial, withCharge };
};

// --- Post-pipeline: dynamic surcharges (night/rain/peak…), every value type and funding.
CASES["dynamic/surcharges"] = (n) => {
  const r = (id: number, p: Partial<DynamicPricingRule>): DynamicPricingRule => ({
    id, mode: "NIGHT", serviceType: "food", vehicleType: null, geoLevel: "state", geoRefId: "golden-state", name: null,
    valueType: "FIXED", value: 10, maxAmount: null, funding: "customer", customerSharePct: 100, taxable: false, gstRate: 0,
    allDay: true, startTime: null, endTime: null, daysOfWeek: null, activeFrom: null, activeTo: null, manualActive: false,
    priority: 0, isActive: true, ...p,
  });
  const rules = [
    r(6001, { mode: "NIGHT", valueType: "FIXED", value: 25, taxable: true, gstRate: 0.18, allDay: false, startTime: "22:00", endTime: "06:00" }),
    r(6002, { mode: "RAIN", valueType: "PER_KM", value: 3, maxAmount: 15, funding: "shared", customerSharePct: 40 }),
    r(6003, { mode: "PEAK", valueType: "PERCENTAGE", value: 8, funding: "company" }),
    r(6004, { mode: "FESTIVAL", valueType: "MULTIPLIER", value: 1.25, daysOfWeek: [1, 3] }),
    r(6005, { mode: "MANUAL", valueType: "FIXED", value: 7, allDay: false, startTime: "01:00", endTime: "02:00" }),
  ];
  const ds = dataset({ rules: [rule({ id: 6100, name: "Delivery ₹30", type: "DELIVERY", calculationType: "FIXED", valueNumeric: 30 })], taxConfigs: [GST5_ITEMS] });
  const out: Record<string, unknown> = {};
  for (const [label, now] of [["mon-2300", MON_2300_IST], ["wed-noon", WED_NOON_IST], ["sat-noon", SAT_NOON_IST]] as const) {
    const active = rules.filter((x) => isDynamicRuleActiveNow(x, now));
    const b = executeBillingPipeline(foodCtx(PLAIN_CART, ds, { now }), ds);
    const resolved = active.map((x) => resolveOneDynamicSurcharge(x, b.items_net_after_discounts, 5.5));
    const app = aggregateDynamicSurcharges(resolved);
    const { companySubsidy } = applyDynamicSurchargesToBilling(b, app);
    for (const s of resolved) {
      if (s.total > 0) note(n, `dynamic:${s.valueType}`);
      if (s.total > 0) note(n, `dynamic_funding:${s.funding}`);
    }
    out[label] = { active: active.map((x) => x.id), app, companySubsidy, bill: b };
  }
  return out;
};

// --- Post-pipeline: GatiCash wallet and missed-offer adjustments; payment breakdown.
CASES["wallet/gaticash-adjustments"] = (n) => {
  const partial = parseCheckoutGatiCashAdjustments({ gatiCashAmount: 120.555 }, 412.3);
  const overAsk = parseCheckoutGatiCashAdjustments({ gatiCashAmount: 999 }, 412.3);
  const topLevel = parseCheckoutGatiCashAdjustments({}, 412.3, 50);
  const missed = parseCheckoutGatiCashAdjustments({
    gatiCashAmount: 30,
    missedOfferCompensation: { amountInr: 650, discountInr: 75, offerKey: "platform:1002", offerSource: "platform", offerKind: "FLAT_DISCOUNT", offerTitle: "Golden unlock", offerId: 1002 },
  }, 180);
  const merchantUnverified = parseCheckoutGatiCashAdjustments({
    missedOfferCompensation: { amountInr: 40, discountInr: 30, offerKey: "merchant:921", offerSource: "merchant", offerKind: "CART_PERCENTAGE" },
  }, 180);
  const snapshot = enrichBillingSnapshotWithCheckoutAdjustments({ final_amount: 180 }, missed);
  if (partial.gatiCashApplied > 0) note(n, "gaticash:applied");
  if (overAsk.gatiCashApplied < 999) note(n, "gaticash:capped_at_due");
  if (missed.missedOfferDiscount > 0) note(n, "missed_offer:discount");
  if (missed.missedOfferWalletAdd > 0) note(n, "missed_offer:wallet_add");
  const pending = {
    itemTotal: 455, addonTotal: 40, tipAmount: 20, donationAmount: 0, grandTotal: missed.adjustedGrandTotal, couponCode: null,
    gatiCashApplied: missed.gatiCashApplied, missedOfferDiscount: missed.missedOfferDiscount, missedOfferWalletAdd: missed.missedOfferWalletAdd,
    billingSnapshot: {
      discounts: [
        { amount: 40, label: "Coupon GOLD40", meta: { couponId: 1, code: "gold40" } },
        { amount: 25, label: "Golden platform", meta: { platformOfferId: 1001, offerKind: "DISCOUNT" } },
        { amount: 30, label: "Plus benefit", meta: { offerKind: "SUBSCRIPTION_BENEFIT" } },
      ],
      deliveryFeeWaivedInr: 35,
    },
  };
  const mixed = buildOrderPaymentBreakdown(pending, { gatewayAmount: missed.adjustedGrandTotal, gatewayMethod: "UPI" });
  const walletOnly = buildOrderPaymentBreakdown({ ...pending, grandTotal: 0 }, { gatewayAmount: 0 });
  if (mixed.settlement === "mixed") note(n, "payment:mixed_settlement");
  return { partial, overAsk, topLevel, missed, merchantUnverified, snapshot, mixed, walletOnly };
};

// --- Cancellation / refund amounts computed by pure functions.
CASES["refund/amounts"] = (n) => {
  const facts = (p: Partial<RefundPaidAmountFacts>): RefundPaidAmountFacts => ({
    grandTotal: 412.3, corePaymentMethod: "online", corePaymentStatus: "PAID", capturedPaidAmount: 0, paymentGateway: "razorpay",
    paymentMethod: "upi", gatiCashFromBreakdown: 0, gatewayAmtFromBreakdown: 0, pendingGatiCash: 0, orderType: "food", ...p,
  });
  const refundable = {
    breakdownMixed: resolveRefundablePaidAmountFromFacts(facts({ gatiCashFromBreakdown: 120.55, gatewayAmtFromBreakdown: 291.75 })),
    capturedGatewayRow: resolveRefundablePaidAmountFromFacts(facts({ capturedPaidAmount: 412.3 })),
    walletRow: resolveRefundablePaidAmountFromFacts(facts({ capturedPaidAmount: 99.5, paymentGateway: "gati_cash" })),
    pendingGatiCashOnly: resolveRefundablePaidAmountFromFacts(facts({ pendingGatiCash: 60 })),
    corePaidNoRow: resolveRefundablePaidAmountFromFacts(facts({})),
    postTripUnpaidRide: resolveRefundablePaidAmountFromFacts(facts({ orderType: "person_ride" })),
  };
  const engine = {
    approved: refundFieldsFromEngineResult({ ok: true, amounts: { refund: 250.5 } }),
    approvalRequired: refundFieldsFromEngineResult({ ok: true, amounts: { refund: 100 }, execution_status: "APPROVAL_REQUIRED" }),
    zero: refundFieldsFromEngineResult({ ok: true, amounts: { refund: 0 } }),
    failed: refundFieldsFromEngineResult({ ok: false }),
  };
  const policy = {
    customerActor: resolvePostCancelAutoRefundPolicy({ actorRole: "customer", engineRefund: engine.approved, orderGross: 412.3 }),
    engineAmount: resolvePostCancelAutoRefundPolicy({ actorRole: "admin", engineRefund: engine.approved, orderGross: 412.3 }),
    storeSilent: resolvePostCancelAutoRefundPolicy({ actorRole: "store", engineRefund: engine.zero, orderGross: 412.3 }),
    adminSilent: resolvePostCancelAutoRefundPolicy({ actorRole: "admin", engineRefund: engine.zero, orderGross: 412.3 }),
    systemForced: resolvePostCancelAutoRefundPolicy({ actorRole: "admin", engineRefund: engine.failed, orderGross: 412.3, forceCustomerRefundWhenEngineSilent: true }),
    pendingApproval: resolvePostCancelAutoRefundPolicy({ actorRole: "admin", engineRefund: engine.approvalRequired, orderGross: 412.3 }),
  };
  if (refundable.breakdownMixed > 0) note(n, "refund:refundable_paid_amount");
  if ((engine.approved.refundAmount ?? 0) > 0) note(n, "refund:engine_amount");
  if (policy.storeSilent.shouldAutoExecute) note(n, "refund:cancel_policy");
  return { refundable, engine, policy };
};

/* -------------------------------------------------------------------------- */
/* Run + record                                                               */
/* -------------------------------------------------------------------------- */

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
  ev.clear();
  const out: Record<string, unknown> = {};
  for (const [name, fn] of Object.entries(CASES)) out[name] = plain(fn(name));
  return out;
}

test("golden bills (extended): every rule-type case bills exactly as recorded", () => {
  const actual = computeAll();
  if (UPDATE) {
    writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 1)}\n`);
    return;
  }
  assert.ok(existsSync(FIXTURE), "golden-bills-extended.json missing: record it with GOLDEN_BILLS_UPDATE=1");
  const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), "the case list changed");
  for (const key of Object.keys(expected)) {
    assert.deepEqual(actual[key], expected[key], `bill changed for ${key}`);
  }
});

/* -------------------------------------------------------------------------- */
/* Coverage: every implemented rule type must move money in some case         */
/* -------------------------------------------------------------------------- */

function src(rel: string): string {
  return readFileSync(new URL(rel, import.meta.url), "utf8");
}
function caseLabels(text: string): string[] {
  return [...text.matchAll(/case "([A-Z_]+)":/g)].map((m) => m[1]!);
}
function sliceFn(text: string, signature: string): string {
  const start = text.indexOf(signature);
  assert.ok(start >= 0, `source moved: ${signature}`);
  const next = text.indexOf("\nexport function ", start + signature.length);
  const nextLocal = text.indexOf("\nfunction ", start + signature.length);
  const ends = [next, nextLocal].filter((x) => x > 0);
  return text.slice(start, ends.length ? Math.min(...ends) : undefined);
}
function setLiteral(text: string, name: string): string[] {
  const m = new RegExp(`${name}[^=]*=\\s*new Set\\(\\[([^\\]]*)\\]`).exec(text);
  assert.ok(m, `source moved: ${name}`);
  return [...m[1]!.matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]!);
}

/** Rule types the code implements, read from the source wherever it enumerates them. */
function implementedRuleTypes(): string[] {
  const req = new Set<string>();
  const applyRuleSrc = src("./applyRule.ts");
  const chargeCases = caseLabels(sliceFn(applyRuleSrc, "export function applyRule("));
  for (const t of chargeCases) {
    if (t === "TAX" || t === "DISCOUNT" || t === "OFFER") continue; // other phases (taxes / discount rules)
    if (t === "DONATION") req.add("donation");
    else if (t === "RIDER_TIP") req.add("tip");
    else req.add(`charge:${t}`);
  }
  for (const m of applyRuleSrc.matchAll(/key === "([A-Z_]+)"/g)) req.add(`formula:${m[1]}`);
  for (const on of ["ITEMS_TOTAL", "SUBTOTAL", "DELIVERY_FEE", "PLATFORM_FEE", "PACKAGING_FEE"]) {
    assert.ok(applyRuleSrc.includes(`appliesOn === "${on}"`), `discount base ${on} no longer in applyRule.ts`);
    req.add(`discount_rule:DISCOUNT:${on}:PERCENTAGE`);
  }
  req.add("discount_rule:DISCOUNT:ITEMS_TOTAL:FIXED");
  req.add("discount_rule:OFFER:ITEMS_TOTAL:FIXED");

  const pipelineSrc = src("./executeBillingPipeline.ts");
  for (const b of caseLabels(sliceFn(pipelineSrc, "function baseForTax("))) req.add(`tax_base:${b}`);
  for (const m of pipelineSrc.matchAll(/source: "([a-z0-9_]+_fallback|env_default_delivery_formula)"/g)) req.add(`delivery:${m[1]}`);
  req.add("delivery:delivery_minimum_floor");

  for (const c of caseLabels(src("./conditions.ts"))) {
    req.add(`condition:${c}:pass`);
    req.add(`condition:${c}:fail`);
  }

  for (const t of caseLabels(sliceFn(src("./merchantOffersApply.ts"), "function applyMerchantStoreOffersFiltered("))) {
    req.add(`merchant_offer:${t}`);
  }

  const platformSrc = src("./platformOffersApply.ts");
  for (const k of setLiteral(platformSrc, "CART_LIKE_KINDS")) req.add(`platform_offer:${k}`);
  const feeKinds = /FEE_KIND_TO_REM_KEY[^{]*\{([^}]*)\}/.exec(platformSrc);
  assert.ok(feeKinds, "source moved: FEE_KIND_TO_REM_KEY");
  for (const m of feeKinds[1]!.matchAll(/([A-Z_]+):/g)) req.add(`platform_offer:${m[1]}`);
  for (const k of ["FREE_DELIVERY", "BUY_X_GET_Y", "FREE_MENU_ITEM", "SUBSCRIPTION_BENEFIT"]) {
    assert.ok(platformSrc.includes(`"${k}"`), `platform kind ${k} no longer in platformOffersApply.ts`);
    req.add(`platform_offer:${k}`);
  }
  for (const d of ["PERCENTAGE", "FIXED"]) req.add(`platform_delivery_cut:${d}`);
  req.add("flash_sale");
  for (const t of setLiteral(platformSrc, "RIDE_PARCEL_SPECIAL_PROMO_TYPES")) req.add(`ride_parcel_promo:${t}`);
  for (const t of ["PERCENT_OFF", "FLAT_OFF", "PEAK_HOUR", "LOYALTY_MILESTONE", "WEIGHT_BASED", "EXPRESS"]) req.add(`ride_parcel_promo:${t}`);

  req.add("coupon:FIXED");
  req.add("coupon:PERCENTAGE");
  for (const mode of COUPON_USAGE_MODES) {
    req.add(`coupon_usage:${mode}:pass`);
    req.add(`coupon_usage:${mode}:limits`);
  }

  const dynSrc = src("../../lib/dynamic-pricing.ts");
  for (const t of caseLabels(sliceFn(dynSrc, "export function computeDynamicSurchargeTotal("))) req.add(`dynamic:${t}`);
  for (const f of ["customer", "company", "shared"]) req.add(`dynamic_funding:${f}`);

  for (const t of [
    "item:commission_markup", "item:addon_markup", "item:variant_price", "item:boost_PERCENTAGE", "item:boost_FLAT",
    "item:bogo_split", "item:packaging_per_item", "packaging:store_default", "inactive_fee_quote", "grocery:scoped_offer",
    "subscription:free_delivery_full", "subscription:free_delivery_partial", "subscription:checkout_charge",
    "gaticash:applied", "gaticash:capped_at_due", "missed_offer:discount", "missed_offer:wallet_add", "payment:mixed_settlement",
    "refund:refundable_paid_amount", "refund:engine_amount", "refund:cancel_policy",
  ]) req.add(t);
  return [...req].sort();
}

test("golden bills (extended): every implemented rule type moves money in at least one case", () => {
  computeAll();
  const seen = new Set<string>();
  for (const tags of ev.values()) for (const t of tags) seen.add(t);
  const missing = implementedRuleTypes().filter((t) => !seen.has(t));
  assert.deepEqual(missing, [], `rule types not exercised by any golden case: ${missing.join(", ")}`);
});

test("golden bills (extended): food, grocery, ride and parcel bills are all present", () => {
  const names = Object.keys(CASES);
  for (const family of ["food/", "grocery/", "ride/", "parcel/", "merchant/", "platform/", "coupon/", "delivery/", "tax/"]) {
    assert.ok(names.some((x) => x.startsWith(family)), `no ${family} case`);
  }
});
