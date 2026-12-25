/**
 * Server gates for the checkout "missed offer" unlock: an offer may be unlocked with a
 * GatiCash top-up only when its minimum cart is the ONLY thing holding it back.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { platformOfferMinCartOnlyLock } from "./platformOffersApply.js";
import { merchantOfferMinOrderOnlyLock } from "./merchantOffersCheckout.js";
import { businessClock } from "../../lib/business-time.js";
import type { BillContext, MerchantOfferRow, PlatformOfferRow } from "./types.js";

const ctx = (over: Partial<BillContext> = {}): BillContext => ({
  itemSubtotal: 280,
  addonSubtotal: 0,
  addonQtyTotal: 0,
  orderLines: [],
  distanceKm: 2,
  merchantStoreId: 42,
  merchantParentId: null,
  now: new Date(),
  userType: "customer",
  userSegment: "EXISTING",
  couponCode: null,
  lineCategories: [],
  itemPackagingTotal: 0,
  packagingChargeAmount: 0,
  deliveryChargePerKm: 0,
  serviceType: "FOOD",
  cityName: null,
  dropPostalCode: "560001",
  dropGeoRefByLevel: null,
  platformOfferGeoBindingEffectiveIds: new Set([7]),
  checkoutCouponGeoBindingEffectiveIds: new Set(),
  deliveryFeeFromRateCard: 0,
  deliveryFeeFromGeo: null,
  deliveryDefaultBaseInr: 25,
  deliveryDefaultPerKmInr: 5,
  tipAmount: 0,
  donationAmount: 0,
  checkoutAudience: "CUSTOMER",
  subscriptionOptIn: false,
  ...over,
});

const platformOffer = (over: Partial<PlatformOfferRow> = {}): PlatformOfferRow => ({
  id: 7,
  name: "Flat ₹50 off",
  couponCode: "FLAT50",
  promoConfig: {},
  serviceType: "FOOD",
  discountType: "FIXED",
  valueNumeric: 50,
  deliveryDiscountType: null,
  deliveryDiscountValue: null,
  offerKind: "DISCOUNT",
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
  minOrderAmount: 300,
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
  priority: 0,
  isHidden: false,
  conditions: {},
  ...over,
});

const merchantOffer = (over: Partial<MerchantOfferRow> = {}): MerchantOfferRow =>
  ({
    id: 3,
    offerId: "MO3",
    title: "Free delivery above ₹300",
    offerType: "FREE_DELIVERY",
    offerSubType: null,
    discountValue: 30,
    discountPercentage: null,
    maxDiscountAmount: null,
    minOrderAmount: 300,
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
    createdSourcePlatform: "MERCHANT",
    createdByRole: "MERCHANT",
    approvalStatus: "APPROVED",
    ...over,
  }) as MerchantOfferRow;

describe("platformOfferMinCartOnlyLock", () => {
  it("locked only by min cart → shortfall in whole rupees (ceil)", () => {
    const r = platformOfferMinCartOnlyLock(ctx(), platformOffer(), 280.4);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.shortfallInr, 20);
  });

  it("min cart already met → not an unlock", () => {
    const r = platformOfferMinCartOnlyLock(ctx(), platformOffer(), 300);
    assert.deepEqual(r, { ok: false, reason: "min_cart_met" });
  });

  it("no min cart → not an unlock", () => {
    const r = platformOfferMinCartOnlyLock(ctx(), platformOffer({ minOrderAmount: null }), 100);
    assert.equal(r.ok, false);
  });

  it("expired / not yet started → blocked", () => {
    const past = new Date(Date.now() - 86_400_000);
    const future = new Date(Date.now() + 86_400_000);
    assert.equal(platformOfferMinCartOnlyLock(ctx(), platformOffer({ endsAt: past }), 280).ok, false);
    assert.equal(platformOfferMinCartOnlyLock(ctx(), platformOffer({ startsAt: future }), 280).ok, false);
  });

  it("per-customer usage limit reached → blocked", () => {
    const c = ctx({
      platformOfferUsagesByUser: new Map([[7, { lifetime: 1, day: 0, month: 1 }]]),
    });
    const r = platformOfferMinCartOnlyLock(c, platformOffer({ maxUsesPerUser: 1 }), 280);
    assert.deepEqual(r, { ok: false, reason: "other_gate" });
  });

  it("total uses / budget exhausted → blocked", () => {
    const total = ctx({ platformOfferLifetimeUseCounts: new Map([[7, 100]]) });
    assert.equal(platformOfferMinCartOnlyLock(total, platformOffer({ maxUsesTotal: 100 }), 280).ok, false);
    assert.equal(
      platformOfferMinCartOnlyLock(ctx(), platformOffer({ budgetTotal: 1000, budgetUsed: 1000 }), 280).ok,
      false
    );
  });

  it("not bound to the delivery location → blocked", () => {
    const c = ctx({ platformOfferGeoBindingEffectiveIds: new Set() });
    assert.equal(platformOfferMinCartOnlyLock(c, platformOffer(), 280).ok, false);
  });

  it("new-customer offer for an existing customer → blocked", () => {
    assert.deepEqual(
      platformOfferMinCartOnlyLock(ctx(), platformOffer({ customerSegment: "NEW" }), 280),
      { ok: false, reason: "segment" }
    );
  });

  it("non-customer audience, other service, membership-only → blocked", () => {
    assert.equal(platformOfferMinCartOnlyLock(ctx(), platformOffer({ offerAudience: "MERCHANT" }), 280).ok, false);
    assert.equal(platformOfferMinCartOnlyLock(ctx(), platformOffer({ serviceType: "RIDE" }), 280).ok, false);
    assert.deepEqual(
      platformOfferMinCartOnlyLock(ctx(), platformOffer({ offerKind: "SUBSCRIPTION_BENEFIT" }), 280),
      { ok: false, reason: "subscription_benefit" }
    );
  });

  it("does not mutate the caller's context", () => {
    const c = ctx();
    platformOfferMinCartOnlyLock(c, platformOffer(), 280);
    assert.equal(c.waiveMinCartForSelectedPlatformOffer, undefined);
    assert.equal(c.selectedPlatformOfferId, undefined);
  });
});

describe("merchantOfferMinOrderOnlyLock", () => {
  it("locked only by min order → shortfall", () => {
    const r = merchantOfferMinOrderOnlyLock(merchantOffer(), ctx(), 270);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.shortfallInr, 30);
  });

  it("min order met → not an unlock", () => {
    assert.equal(merchantOfferMinOrderOnlyLock(merchantOffer(), ctx(), 300).ok, false);
  });

  it("usage cap, new-user-only, coupon code and item scope all block", () => {
    const used = ctx({ merchantOfferUsagesByUser: new Map([[3, 1]]) });
    assert.deepEqual(merchantOfferMinOrderOnlyLock(merchantOffer({ maxUsesPerUser: 1 }), used, 270), {
      ok: false,
      reason: "usage_cap",
    });
    assert.deepEqual(merchantOfferMinOrderOnlyLock(merchantOffer({ newUserOnly: true }), ctx(), 270), {
      ok: false,
      reason: "new_users_only",
    });
    assert.deepEqual(merchantOfferMinOrderOnlyLock(merchantOffer({ offerType: "COUPON" }), ctx(), 270), {
      ok: false,
      reason: "coupon_code_required",
    });
    const scoped = merchantOffer({ metadata: { menu_item_ids: ["999"] } });
    const withLine = ctx({
      orderLines: [{ menuItemId: "1", quantity: 1, lineTotal: 270, discountEligible: true }],
    });
    assert.deepEqual(merchantOfferMinOrderOnlyLock(scoped, withLine, 270), {
      ok: false,
      reason: "item_scope",
    });
  });

  it("outside the offer's time window → blocked", () => {
    const now = new Date();
    // The schedule is read in store local time (businessClock), not the server's zone:
    // with getDay() on a UTC runner, "tomorrow" was today in India from 18:30 to 24:00 UTC.
    const other = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][(businessClock(now).weekday + 1) % 7]!;
    assert.deepEqual(
      merchantOfferMinOrderOnlyLock(merchantOffer({ applicableOnDays: [other] }), ctx({ now }), 270),
      { ok: false, reason: "time_window" }
    );
  });
});
