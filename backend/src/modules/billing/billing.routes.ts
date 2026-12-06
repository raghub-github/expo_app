import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getEnv } from "../../config/env.js";
import { getDb } from "../../db/client.js";
import { customers } from "../../db/schema.js";
import { auth } from "../../plugins/auth.js";
import { normalizeOrderItems } from "../orders/orderNormalizer.js";
import { normalizeOrderItemSpecialInstructions } from "../../lib/order-item-special-instructions.js";
import { computeBillForOrder, listCheckoutBillOffers } from "./billing.service.js";
import { getRulesetVersion } from "./billing.repository.js";
import type { BillingResult } from "./types.js";

const addonSchema = z.object({
  addonId: z.union([z.string(), z.number()]),
  customizationId: z.union([z.string(), z.number()]).optional().nullable(),
  addonName: z.string(),
  addonPrice: z.number(),
  quantity: z.number().int().positive(),
});

const itemSchema = z.object({
  menuItemId: z.union([z.string(), z.number()]),
  itemName: z.string(),
  quantity: z.number().int().positive(),
  basePrice: z.number().nonnegative(),
  variantId: z.union([z.string(), z.number()]).optional().nullable(),
  variantName: z.string().optional().nullable(),
  addons: z.array(addonSchema).optional().default([]),
  specialInstructions: z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => normalizeOrderItemSpecialInstructions(v ?? null)),
  itemSnapshot: z.record(z.string(), z.unknown()).optional().nullable(),
  /** Client hint — ignored for money math; server recomputes eligibility (Offer Engine v2). */
  isDiscountEligible: z.boolean().optional(),
});

const checkoutOffersQuerySchema = z.object({
  merchantId: z.string().min(1),
  addressId: z.coerce.number().int().positive().optional(),
  dropLat: z.coerce.number().optional(),
  dropLon: z.coerce.number().optional(),
  cartSubtotal: z.coerce.number().nonnegative().optional().default(0),
  serviceType: z.enum(["FOOD", "GROCERY", "PARCEL", "RIDE", "ALL"]).optional(),
  userSegment: z.enum(["NEW", "EXISTING", "ALL"]).optional(),
  // Live location from the customer app's location store. Preferred over the saved
  // address fields (which may carry "—" placeholders if reverse-geocoding failed
  // when the address was created). Geo inheritance walks pincode→state, but state
  // alone is enough to resolve state-bound offers when the pincode chain is broken.
  pincode: z.string().optional(),
  state: z.string().optional(),
  city: z.string().optional(),
  /** Pre-discount payable cart (items + addons + fees) — aligns with bill apply. */
  qualifyingCartTotal: z.coerce.number().nonnegative().optional(),
  /** Comma-separated cart menu item ids for item-scoped merchant offer eligibility. */
  menuItemIds: z.string().optional(),
});

const checkoutOfferMerchantRowSchema = z.object({
  id: z.number(),
  title: z.string(),
  summary: z.string(),
  autoApply: z.boolean().optional(),
  requiresCouponCode: z.string().nullable().optional(),
  minOrderAmount: z.number().nullable().optional(),
  estimatedSavingsInr: z.number().nullable().optional(),
  displaySurface: z.enum(["item", "sheet", "both"]).optional(),
  offerType: z.string().optional(),
  conditionsMode: z.enum(["boost", "precision", "bogo"]).nullable().optional(),
});

const checkoutOfferPlatformRowSchema = z.object({
  id: z.number(),
  name: z.string().nullable(),
  couponCode: z.string().nullable().optional(),
  offerKind: z.string(),
  summary: z.string(),
  estimatedSavingsInr: z.number().nullable().optional(),
});

const calculateBodySchema = z.object({
  merchantId: z.string().min(1),
  items: z.array(itemSchema).min(1),
  addressId: z.union([z.string(), z.number()]).optional(),
  dropLat: z.number().optional(),
  dropLon: z.number().optional(),
  tipAmount: z.number().nonnegative().optional(),
  donationAmount: z.number().nonnegative().optional(),
  couponCode: z.string().optional().nullable(),
  pickupLat: z.number().optional(),
  pickupLon: z.number().optional(),
  serviceType: z.enum(["FOOD", "GROCERY", "PARCEL", "RIDE", "ALL"]).optional(),
  cityName: z.string().optional().nullable(),
  /** Live / client geo — fills empty customer_addresses.postal_code/state on first bill. */
  pincode: z.string().optional().nullable(),
  stateName: z.string().optional().nullable(),
  userSegment: z.enum(["NEW", "EXISTING", "ALL"]).optional(),
  subscriptionOptIn: z.boolean().optional(),
  subscriptionPlanId: z.coerce.number().int().positive().optional(),
  subscriptionBillingCycle: z.enum(["weekly", "monthly", "yearly"]).optional(),
  checkoutAudience: z.enum(["CUSTOMER", "MERCHANT", "RIDER"]).optional(),
  couponRedemptionsByUser: z.number().int().nonnegative().optional(),
  /** 'delivery' (default) or 'self_pickup' — waives delivery fee on the billing engine side. */
  deliveryType: z.enum(["delivery", "self_pickup"]).optional(),
  selectedPlatformOfferId: z.coerce.number().int().positive().optional().nullable(),
  selectedMerchantOfferId: z.coerce.number().int().positive().optional().nullable(),
  forceNoAutoOffer: z.boolean().optional(),
  waiveMinCartForSelectedPlatformOffer: z.boolean().optional(),
  parcelWeightKg: z.coerce.number().nonnegative().optional().nullable(),
  parcelSpeed: z.string().optional().nullable(),
  parcelScope: z.string().optional().nullable(),
  paymentMode: z.string().optional().nullable(),
});

function isSimRequest(req: { headers: Record<string, string | string[] | undefined> }): boolean {
  const env = getEnv();
  if (!env.BILLING_SIM_SECRET) return false;
  const h = req.headers["x-billing-sim-secret"];
  const v = Array.isArray(h) ? h[0] : h;
  return typeof v === "string" && v === env.BILLING_SIM_SECRET;
}

function mapGstLine(g: BillingResult["gst_components"]["items"]) {
  return {
    original: g.original,
    discount: g.discount,
    taxable_value: g.taxable_value,
    gst: g.gst,
  };
}

function traceFromSnapshot(snap: Record<string, unknown> | undefined) {
  if (!snap) {
    return {
      distanceKm: null as number | null,
      durationMin: null as number | null,
      routingSource: null as "mapbox" | "osrm" | "haversine" | null,
      routingApproximate: false,
      routeCached: false,
      dropPostalCode: null as string | null,
      serviceable: true,
      serviceRadiusKm: null as number | null,
      unserviceableReason: null as "out_of_range" | "store_inactive" | null,
    };
  }
  const d = snap.distanceKm;
  const distanceKm = typeof d === "number" && Number.isFinite(d) ? d : null;
  const dm = snap.durationMin;
  const durationMin = typeof dm === "number" && Number.isFinite(dm) ? dm : null;
  const rs = snap.routingSource;
  const routingSource =
    rs === "mapbox" || rs === "osrm" || rs === "haversine" ? rs : null;
  const sr = snap.serviceRadiusKm;
  const serviceRadiusKm = typeof sr === "number" && Number.isFinite(sr) ? sr : null;
  const ur = snap.unserviceableReason;
  const unserviceableReason =
    ur === "out_of_range" || ur === "store_inactive" ? (ur as "out_of_range" | "store_inactive") : null;
  return {
    distanceKm,
    durationMin,
    routingSource,
    routingApproximate: snap.routingApproximate === true,
    routeCached: snap.routeCached === true,
    dropPostalCode:
      typeof snap.dropPostalCode === "string" && snap.dropPostalCode.trim() !== ""
        ? snap.dropPostalCode.trim()
        : null,
    serviceable: snap.serviceable === false ? false : true,
    serviceRadiusKm,
    unserviceableReason,
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function mapBillingToResponse(b: BillingResult, snapshot?: Record<string, unknown>) {
  const trace = traceFromSnapshot(snapshot);
  const gc = b.gst_components;
  return {
    ...trace,
    deliveryPricingEngine:
      snapshot && typeof snapshot.deliveryPricingEngine === "string"
        ? (snapshot.deliveryPricingEngine as string)
        : null,
    deliverySlabQuote: snapshot?.deliverySlabQuote,
    deliveryFeeExplainSubtext:
      snapshot && typeof snapshot.deliveryFeeExplainSubtext === "string"
        ? snapshot.deliveryFeeExplainSubtext
        : null,
    itemTotal: b.item_total,
    addonTotal: b.addon_total,
    discountTotal: b.discount_total,
    deliveryFee: b.delivery_fee,
    deliveryFeeQuotedInr: (() => {
      if (snapshot == null) return null;
      const v = (snapshot as { deliveryFeeQuotedInr?: unknown }).deliveryFeeQuotedInr;
      if (typeof v !== "number" || !Number.isFinite(v)) return null;
      const x = Math.max(0, v);
      return x > 0.005 ? x : null;
    })(),
    inactiveFeeQuotes: (() => {
      const raw = (snapshot as { inactiveFeeQuotes?: unknown } | undefined)?.inactiveFeeQuotes;
      if (raw == null || typeof raw !== "object") return undefined;
      const src = raw as Record<string, unknown>;
      const out: Record<string, number> = {};
      for (const key of ["delivery", "platform", "packaging", "surge", "smallOrder", "convenience", "fee"] as const) {
        const v = src[key];
        if (typeof v === "number" && Number.isFinite(v) && v > 0.005) out[key] = round2(v);
      }
      return Object.keys(out).length > 0 ? out : undefined;
    })(),
    deliveryFeeWaivedInr: (() => {
      const fromSnap = snapshot?.deliveryFeeWaivedInr;
      if (typeof fromSnap === "number" && Number.isFinite(fromSnap) && fromSnap > 0.005) {
        return round2(fromSnap);
      }
      const marker = b.charges.find(
        (c) => c.meta?.source === "customer_subscription_delivery_waived_marker"
      );
      if (marker && marker.amount > 0.005) return round2(marker.amount);
      const subDisc = b.discounts.find(
        (d) => d.meta?.source === "customer_subscription_free_delivery"
      );
      const platformWaived = b.discounts
        .filter((d) => {
          const kind = String(d.meta?.offerKind ?? "").toUpperCase();
          return kind === "FREE_DELIVERY" && d.amount > 0.005;
        })
        .reduce((s, d) => s + d.amount, 0);
      const subWaived = subDisc && subDisc.amount > 0.005 ? subDisc.amount : 0;
      const combined = round2(subWaived + platformWaived);
      if (combined > 0.005) return combined;
      if (b.delivery_fee > 0.005) return null;
      return subDisc && subDisc.amount > 0.005 ? round2(subDisc.amount) : null;
    })(),
    subscriptionDeliveryBenefit:
      snapshot && typeof snapshot.subscriptionDeliveryBenefit === "object"
        ? snapshot.subscriptionDeliveryBenefit
        : null,
    subscriptionDeliveryBenefitEstimate:
      snapshot && typeof snapshot.subscriptionDeliveryBenefitEstimate === "object"
        ? snapshot.subscriptionDeliveryBenefitEstimate
        : null,
    platformFee: b.platform_fee,
    packagingFee: b.packaging_fee,
    surgeFee: b.surge_fee,
    smallOrderFee: b.small_order_fee,
    convenienceFee: b.convenience_fee,
    miscFee: b.misc_fee,
    taxTotal: b.tax_total,
    tipAmount: b.tip_amount,
    donationAmount: b.donation_amount,
    tipEnabled: b.tip_enabled === true,
    donationEnabled: b.donation_enabled === true,
    finalAmount: b.final_amount,
    itemsNetAfterDiscounts: b.items_net_after_discounts,
    taxesByGroup: b.taxes_by_group,
    components: {
      items: mapGstLine(gc.items),
      delivery: mapGstLine(gc.delivery),
      platform: mapGstLine(gc.platform),
      surge: mapGstLine(gc.surge),
      packaging: mapGstLine(gc.packaging),
      small_order: mapGstLine(gc.small_order),
      convenience: mapGstLine(gc.convenience),
      ...(gc.subscription ? { subscription: mapGstLine(gc.subscription) } : {}),
    },
    totals: {
      total_discount: b.gst_totals.total_discount,
      total_tax: b.gst_totals.total_tax,
      final_payable: b.gst_totals.final_payable,
    },
    charges: b.charges.map((c) => ({
      kind: c.kind,
      ruleId: c.ruleId,
      label: c.label,
      amount: c.amount,
      hidden: c.hidden ?? false,
      meta: c.meta,
    })),
    discounts: b.discounts.map((c) => ({
      kind: c.kind,
      ruleId: c.ruleId,
      label: c.label,
      amount: c.amount,
      hidden: c.hidden ?? false,
      meta: c.meta,
    })),
    taxes: b.taxes.map((c) => ({
      kind: c.kind,
      ruleId: c.ruleId,
      label: c.label,
      amount: c.amount,
      hidden: c.hidden ?? false,
      meta: c.meta,
    })),
    breakdownSteps: b.breakdown_steps.map((s) => ({
      step: s.step,
      amount: s.amount,
      meta: s.meta,
    })),
    rulesetVersion: b.ruleset_version,
    eligibleSubtotal: b.eligible_subtotal,
    orderLineEligibility: b.order_line_eligibility.map((l) => ({
      menuItemId: l.menuItemId,
      lineTotal: l.lineTotal,
      quantity: l.quantity,
      isDiscountEligible: l.isDiscountEligible,
      ineligibilityReason: l.ineligibilityReason,
    })),
    orderLinePricing: (b.order_line_pricing ?? []).map((l) => ({
      menuItemId: l.menuItemId,
      quantity: l.quantity,
      catalogLineTotal: l.catalogLineTotal,
      effectiveLineTotal: l.effectiveLineTotal,
      offerDiscountAmount: l.offerDiscountAmount,
      appliedOfferId: l.appliedOfferId,
      appliedOfferLabel: l.appliedOfferLabel,
      appliedOfferType: l.appliedOfferType,
      isDiscountEligible: l.isDiscountEligible,
      ineligibilityReason: l.ineligibilityReason,
      boostAlreadyInPrice: l.boostAlreadyInPrice === true,
      canonicalPricing: l.canonical_pricing ?? null,
    })),
  };
}

const billInflight = new Map<string, Promise<unknown>>();
const billResultCache = new Map<string, { at: number; body: unknown }>();
const BILL_RESULT_TTL_MS = 20_000;
/** Hard ceiling so a long-lived process never accumulates unbounded bills. */
const BILL_RESULT_MAX_ENTRIES = 2_000;

function rememberBill(key: string, body: unknown): void {
  const now = Date.now();
  // Map iterates in insertion order (oldest first): drop expired, then overflow.
  for (const [k, v] of billResultCache) {
    if (now - v.at < BILL_RESULT_TTL_MS) break;
    billResultCache.delete(k);
  }
  billResultCache.delete(key);
  while (billResultCache.size >= BILL_RESULT_MAX_ENTRIES) {
    const oldest = billResultCache.keys().next().value;
    if (oldest === undefined) break;
    billResultCache.delete(oldest);
  }
  billResultCache.set(key, { at: now, body });
}

/**
 * Checkout often drops the socket while calculate is still running, then posts again.
 * Share that in-flight work and keep a short success cache so the retry is the same bill,
 * not a second full pricing pass.
 */
function shareCustomerBill<T>(key: string, run: () => Promise<T>): Promise<T> {
  const cached = billResultCache.get(key);
  if (cached && Date.now() - cached.at < BILL_RESULT_TTL_MS) {
    return Promise.resolve(cached.body as T);
  }
  const pending = billInflight.get(key);
  if (pending) return pending as Promise<T>;
  const job = run()
    .then((body) => {
      rememberBill(key, body);
      return body;
    })
    .finally(() => {
      if (billInflight.get(key) === job) billInflight.delete(key);
    });
  billInflight.set(key, job);
  return job;
}

export async function billingRoutes(app: FastifyInstance) {
  /** Cheap poll target so an open checkout can refetch the moment Super Admin toggles a rule. */
  app.get(
    "/ruleset-version",
    {
      schema: {
        response: {
          200: z.object({ version: z.number() }),
        },
      },
    },
    async () => {
      const version = await getRulesetVersion(getDb());
      return { version };
    }
  );

  app.post(
    "/calculate",
    {
      schema: {
        body: calculateBodySchema,
        response: {
          200: z.object({
            distanceKm: z.number().nullable(),
            durationMin: z.number().nullable(),
            routingSource: z.enum(["mapbox", "osrm", "haversine"]).nullable(),
            routingApproximate: z.boolean(),
            routeCached: z.boolean(),
            dropPostalCode: z.string().nullable(),
            serviceable: z.boolean(),
            serviceRadiusKm: z.number().nullable(),
            unserviceableReason: z.enum(["out_of_range", "store_inactive"]).nullable(),
            deliveryPricingEngine: z.string().nullable().optional(),
            deliverySlabQuote: z.any().optional(),
            deliveryFeeExplainSubtext: z.string().nullable().optional(),
            itemTotal: z.number(),
            addonTotal: z.number(),
            discountTotal: z.number(),
            deliveryFee: z.number(),
            /** Geo/slabs delivery fee before self-pickup waiver; null when unknown. */
            deliveryFeeQuotedInr: z.number().nullable().optional(),
            inactiveFeeQuotes: z
              .object({
                delivery: z.number().optional(),
                platform: z.number().optional(),
                packaging: z.number().optional(),
                surge: z.number().optional(),
                smallOrder: z.number().optional(),
                convenience: z.number().optional(),
                fee: z.number().optional(),
              })
              .optional(),
            platformFee: z.number(),
            packagingFee: z.number(),
            surgeFee: z.number(),
            smallOrderFee: z.number(),
            convenienceFee: z.number(),
            miscFee: z.number(),
            taxTotal: z.number(),
            tipAmount: z.number(),
            donationAmount: z.number(),
            tipEnabled: z.boolean(),
            donationEnabled: z.boolean(),
            finalAmount: z.number(),
            itemsNetAfterDiscounts: z.number(),
            taxesByGroup: z.record(z.string(), z.number()),
            components: z.object({
              items: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              delivery: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              platform: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              surge: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              packaging: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              small_order: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
              convenience: z.object({
                original: z.number(),
                discount: z.number(),
                taxable_value: z.number(),
                gst: z.number(),
              }),
            }),
            totals: z.object({
              total_discount: z.number(),
              total_tax: z.number(),
              final_payable: z.number(),
            }),
            charges: z.array(z.any()),
            discounts: z.array(z.any()),
            taxes: z.array(z.any()),
            breakdownSteps: z.array(z.any()),
            rulesetVersion: z.number(),
            eligibleSubtotal: z.number().optional(),
            orderLineEligibility: z
              .array(
                z.object({
                  menuItemId: z.string(),
                  lineTotal: z.number(),
                  quantity: z.number(),
                  isDiscountEligible: z.boolean(),
                  ineligibilityReason: z.enum(["ITEM_PROMO", "MRP"]).nullable(),
                })
              )
              .optional(),
            orderLinePricing: z
              .array(
                z.object({
                  menuItemId: z.string(),
                  quantity: z.number(),
                  catalogLineTotal: z.number(),
                  effectiveLineTotal: z.number(),
                  offerDiscountAmount: z.number(),
                  appliedOfferId: z.number().nullable(),
                  appliedOfferLabel: z.string().nullable(),
                  appliedOfferType: z.string().nullable(),
                  isDiscountEligible: z.boolean(),
                  ineligibilityReason: z.enum(["ITEM_PROMO", "MRP"]).nullable(),
                  boostAlreadyInPrice: z.boolean().optional(),
                  canonicalPricing: z.any().nullable().optional(),
                })
              )
              .optional(),
          }),
          400: z.object({ error: z.string(), message: z.string() }),
          403: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const body = req.body as z.infer<typeof calculateBodySchema>;
      const norm = normalizeOrderItems(body.items);
      if (!norm.ok) {
        return reply.status(400).send({ error: norm.code, message: norm.message });
      }

      const db = getDb();
      const sim = isSimRequest(req);

      if (sim) {
        if (body.dropLat == null || body.dropLon == null) {
          return reply.status(400).send({
            error: "INVALID_INPUT",
            message: "Simulator requests require dropLat and dropLon.",
          });
        }
        const result = await computeBillForOrder(db, {
          customerId: 0,
          merchantId: body.merchantId,
          items: norm.items,
          dropLat: body.dropLat,
          dropLon: body.dropLon,
          tipAmount: body.tipAmount,
          donationAmount: body.donationAmount,
          couponCode: body.couponCode,
          pickupLat: body.pickupLat,
          pickupLon: body.pickupLon,
          serviceType: body.serviceType,
          cityName: body.cityName ?? null,
          userSegment: body.userSegment,
          subscriptionOptIn: body.subscriptionOptIn,
          subscriptionPlanId: body.subscriptionPlanId,
          subscriptionBillingCycle: body.subscriptionBillingCycle,
          checkoutAudience: body.checkoutAudience,
          couponRedemptionsByUser: body.couponRedemptionsByUser,
          deliveryType: body.deliveryType,
          selectedPlatformOfferId: body.selectedPlatformOfferId ?? null,
          selectedMerchantOfferId: body.selectedMerchantOfferId ?? null,
          forceNoAutoOffer: body.forceNoAutoOffer,
          parcelWeightKg: body.parcelWeightKg ?? null,
          parcelSpeed: body.parcelSpeed ?? null,
          parcelScope: body.parcelScope ?? null,
          paymentMode: body.paymentMode ?? null,
        });
        if (!result.ok) {
          return reply.status(400).send({ error: result.code, message: result.message });
        }
        return reply.send(mapBillingToResponse(result.billing, result.snapshot as Record<string, unknown>));
      }

      const sub = req.auth?.sub;
      if (!sub || req.auth?.role !== "customer") {
        return reply.status(403).send({ error: "Customer only" });
      }

      const [customerRow] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.customerId, sub))
        .limit(1);
      const customerPk = customerRow?.id ?? null;
      if (customerPk == null) {
        return reply.status(403).send({ error: "Customer not found" });
      }

      const hasAddressId = body.addressId != null && String(body.addressId).trim() !== "";
      const hasDrop =
        body.dropLat != null &&
        body.dropLon != null &&
        Number.isFinite(body.dropLat) &&
        Number.isFinite(body.dropLon);

      // Takeaway is priced from the restaurant, so it does not need a customer drop.
      // Saved address is required for placeable delivery bills. GPS drop is allowed only for
      // provisional checkout totals before the customer picks a delivery address.
      const isSelfPickup = body.deliveryType === "self_pickup";
      if (!isSelfPickup && !hasAddressId && !hasDrop) {
        return reply.status(400).send({
          error: "INVALID_ADDRESS_DATA",
          message: "addressId or dropLat/dropLon is required.",
        });
      }

      let addressIdNum: number | undefined;
      if (hasAddressId) {
        addressIdNum =
          typeof body.addressId === "number" ? body.addressId : parseInt(String(body.addressId), 10);
        if (Number.isNaN(addressIdNum)) {
          return reply.status(400).send({ error: "INVALID_ADDRESS_DATA", message: "Invalid addressId." });
        }
      }

      const billInput = {
        customerId: Number(customerPk),
        merchantId: body.merchantId,
        items: norm.items,
        ...(addressIdNum != null ? { addressId: addressIdNum } : {}),
        ...(addressIdNum == null && hasDrop
          ? { dropLat: body.dropLat, dropLon: body.dropLon }
          : {}),
        tipAmount: body.tipAmount,
        donationAmount: body.donationAmount,
        couponCode: body.couponCode,
        pickupLat: body.pickupLat,
        pickupLon: body.pickupLon,
        serviceType: body.serviceType,
        cityName: body.cityName ?? null,
        livePincode: body.pincode ?? null,
        liveState: body.stateName ?? null,
        userSegment: body.userSegment,
        subscriptionOptIn: body.subscriptionOptIn,
        subscriptionPlanId: body.subscriptionPlanId,
        subscriptionBillingCycle: body.subscriptionBillingCycle,
        checkoutAudience: body.checkoutAudience,
        couponRedemptionsByUser: body.couponRedemptionsByUser,
        deliveryType: body.deliveryType,
        selectedPlatformOfferId: body.selectedPlatformOfferId ?? null,
        selectedMerchantOfferId: body.selectedMerchantOfferId ?? null,
        forceNoAutoOffer: body.forceNoAutoOffer,
        parcelWeightKg: body.parcelWeightKg ?? null,
        parcelSpeed: body.parcelSpeed ?? null,
        parcelScope: body.parcelScope ?? null,
        paymentMode: body.paymentMode ?? null,
      } satisfies Parameters<typeof computeBillForOrder>[1];

      // Key on EVERY pricing input (payment mode, plan, parcel fields, addons …)
      // plus the ruleset version, so a retry reuses the bill but any change —
      // including a Super Admin rule toggle the checkout polls for — re-prices.
      const rulesetVersion = await getRulesetVersion(db).catch(() => null);
      const billKey = JSON.stringify([rulesetVersion, billInput]);

      const payload = await shareCustomerBill(billKey, async () => {
        const result = await computeBillForOrder(db, billInput);
        if (!result.ok) {
          return { ok: false as const, error: result.code, message: result.message };
        }
        return {
          ok: true as const,
          body: mapBillingToResponse(result.billing, result.snapshot as Record<string, unknown>),
        };
      });

      if (!payload.ok) {
        return reply.status(400).send({ error: payload.error, message: payload.message });
      }

      return reply.send(payload.body);
    }
  );

  app.get(
    "/checkout-offers",
    {
      schema: {
        querystring: checkoutOffersQuerySchema,
        response: {
          200: z.object({
            ok: z.literal(true),
            coupons: z.array(
              z.object({
                code: z.string(),
                discountType: z.string(),
                description: z.string(),
                estimatedSavingsInr: z.number().nullable().optional(),
                minOrderAmount: z.number().nullable().optional(),
                customerSegment: z.string().nullable().optional(),
              })
            ),
            merchantOffers: z.array(checkoutOfferMerchantRowSchema),
            merchantOffersIneligible: z
              .array(
                checkoutOfferMerchantRowSchema.extend({
                  reason: z.string(),
                  lockReason: z.string(),
                })
              )
              .optional(),
            platformOffers: z.array(checkoutOfferPlatformRowSchema),
            // Ineligible — shown grayed-out in the app with the rejection reason
            // (e.g. "minCart=399 cart=163"). Lets the customer see exactly which
            // configured offers they could unlock by adjusting the cart.
            platformOffersIneligible: z
              .array(
                checkoutOfferPlatformRowSchema.extend({
                  reason: z.string(),
                  minCartAmount: z.number().nullable().optional(),
                })
              )
              .optional(),
            eligibleSubtotal: z.number().optional(),
            fetchedCartSubtotal: z.number().optional(),
            orderLineEligibility: z
              .array(
                z.object({
                  menuItemId: z.string(),
                  lineTotal: z.number(),
                  quantity: z.number(),
                  isDiscountEligible: z.boolean(),
                  ineligibilityReason: z.enum(["ITEM_PROMO", "MRP"]).nullable(),
                })
              )
              .optional(),
          }),
          400: z.object({ error: z.string(), message: z.string() }),
          403: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const sub = req.auth?.sub;
      if (!sub || req.auth?.role !== "customer") {
        return reply.status(403).send({ error: "Customer only" });
      }

      const q = req.query as z.infer<typeof checkoutOffersQuerySchema>;
      const db = getDb();

      const [customerRow] = await db
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.customerId, sub))
        .limit(1);
      const customerPk = customerRow?.id ?? null;
      if (customerPk == null) {
        return reply.status(403).send({ error: "Customer not found" });
      }

      const result = await listCheckoutBillOffers(db, {
        customerId: Number(customerPk),
        merchantId: q.merchantId,
        addressId: q.addressId ?? null,
        dropLat: q.dropLat ?? null,
        dropLon: q.dropLon ?? null,
        cartSubtotal: q.cartSubtotal,
        serviceType: q.serviceType,
        userSegment: q.userSegment,
        livePincode: q.pincode,
        liveState: q.state,
        liveCity: q.city,
        qualifyingCartTotal: q.qualifyingCartTotal,
        menuItemIds: q.menuItemIds
          ? q.menuItemIds
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined,
      });

      if (!result.ok) {
        return reply.status(400).send({ error: result.code, message: result.message });
      }

      return reply.send(result);
    }
  );
}

/** Customer /billing/* routes (auth required except where handler branches). */
export async function billingModule(app: FastifyInstance) {
  await app.register(auth, { required: false });
  await app.register(billingRoutes);
}
