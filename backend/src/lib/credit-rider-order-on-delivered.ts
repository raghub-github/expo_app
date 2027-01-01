import { getSql } from "../db/client.js";
import { isRiderEligibleForDeliveryWalletCredit } from "./rider-delivery-wallet-eligibility.js";
import { resolveOrderRiderPayoutAmount } from "./resolve-order-rider-payout.js";
import type { OrderRiderPayoutService } from "./resolve-order-rider-payout.js";
import { riderHasActiveGmitraMax } from "../modules/rider-payout-pricing/riderPayoutPricing.repository.js";
import { rideTripDistanceFromCheckoutMetadata, rideGeoFromCheckoutMetadata } from "./ride-address-display.js";
import { readRideRiderPayoutSnapshot } from "./ride-rider-payout-snapshot.js";
import {
  buildRiderSettlementBreakdown,
  persistRiderSettlementBreakdown,
  resolveAcceptedPayoutSnapshot,
} from "./rider-settlement-breakdown.js";
// Rider payout basis (gross, offer-independent) — shared so the accept-snapshot and
// the delivery-time settlement resolve it identically. Re-exported for existing importers.
import {
  resolveRiderDeliveryFeeFromCore,
  resolveRideGrossFareForPayout,
} from "./rider-fare-basis.js";
export { resolveRiderDeliveryFeeFromCore, resolveRideGrossFareForPayout };
import { readDynamicRiderIncentiveFromSnapshot } from "./dynamic-pricing.js";
import {
  defaultPrePickupFunding,
  normalizePrePickupFunding,
} from "./rider-payout-composition.js";
import { reconcileRiderLegs } from "@gatimitra/slab-pricing";
import {
  resolveRiderLegsForOrder,
  resolveOrderLegVehicleType,
} from "./resolve-rider-legs-for-order.js";
import type { DispatchServiceType } from "./order-assignment-engine.js";
import { loadParcelPaymentContext, settleParcelOnDelivery } from "./parcel-postpaid-settlement.js";
import {
  hasOrderLinkedManualCredit,
  postRiderOrderEarningLines,
  readOrderLinkedManualCredits,
  type RiderOrderEarningLine,
} from "./rider-order-earning-posting.js";
import { RIDER_EARNING_EVENT, recordRiderEarningException } from "./rider-earning-exceptions.js";
import { ledgerRefConflictMessage, ledgerRowBelongsToOrder } from "./rider-ledger-order-match.js";

export type RiderOrderWalletServiceType = "food" | "parcel" | "person_ride";

export type CreditRiderOrderEarningInput = {
  ordersCoreId: number;
  riderId: number;
  orderType: RiderOrderWalletServiceType;
  deliveryFee?: number;
  tipAmount?: number;
  formattedOrderId?: string | null;
  orderIdText?: string | null;
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function deliveryRef(coreId: number): string {
  return `rider_earn:delivery:${coreId}`;
}

async function runReferralEvalAfterDelivery(opts: {
  riderId: number;
  coreId: number;
  orderType?: string;
}): Promise<void> {
  try {
    const sql = getSql();
    const {
      evaluateRiderReferralOnOrderDelivered,
      evaluateCustomerReferralOnOrderDelivered,
      evaluateMerchantReferralOnEvent,
    } = await import("../modules/referral/referral.engine.js");
    await evaluateRiderReferralOnOrderDelivered({
      riderId: opts.riderId,
      ordersCoreId: opts.coreId,
      orderType: opts.orderType,
    });
    const [orderRow] = await sql<Array<{
      customer_id: string | null;
      merchant_parent_id: string | null;
      merchant_store_id: string | null;
    }>>`
      SELECT
        customer_id::text AS customer_id,
        merchant_parent_id::text AS merchant_parent_id,
        merchant_store_id::text AS merchant_store_id
      FROM orders_core
      WHERE id = ${opts.coreId}
      LIMIT 1
    `;
    const customerPk = Number(orderRow?.customer_id ?? 0);
    if (Number.isFinite(customerPk) && customerPk > 0) {
      await evaluateCustomerReferralOnOrderDelivered({
        customerPk,
        ordersCoreId: opts.coreId,
      });
    }
    const merchantParentPk = Number(orderRow?.merchant_parent_id ?? 0);
    const merchantStorePk = Number(orderRow?.merchant_store_id ?? 0);
    if (Number.isFinite(merchantParentPk) && merchantParentPk > 0) {
      await evaluateMerchantReferralOnEvent({
        merchantParentId: merchantParentPk,
        eventType: "FIRST_ORDER_DELIVERED",
        ordersCoreId: opts.coreId,
        merchantStoreId: Number.isFinite(merchantStorePk) && merchantStorePk > 0 ? merchantStorePk : null,
        incrementOrder: true,
      });
      await evaluateMerchantReferralOnEvent({
        merchantParentId: merchantParentPk,
        eventType: "ORDER_DELIVERED_COUNT",
        ordersCoreId: opts.coreId,
        merchantStoreId: Number.isFinite(merchantStorePk) && merchantStorePk > 0 ? merchantStorePk : null,
      });
    }
  } catch (refErr) {
    console.warn(
      "[creditRiderOrderEarningOnDelivered] referral eval failed (tolerated)",
      (refErr as Error).message,
    );
  }
}

function tipRef(coreId: number): string {
  return `rider_earn:tip:${coreId}`;
}

function dynamicIncentiveRef(coreId: number): string {
  return `rider_earn:dyn:${coreId}`;
}

async function readLedgerEarningTotal(riderId: number, coreId: number): Promise<number> {
  const sql = getSql();
  const rows = await sql`
    SELECT COALESCE(SUM(amount::numeric), 0) AS total
    FROM wallet_ledger
    WHERE rider_id = ${riderId}
      AND ref IN (${deliveryRef(coreId)}, ${tipRef(coreId)}, ${dynamicIncentiveRef(coreId)})
  `;
  return round2(Number((rows[0] as { total?: unknown })?.total ?? 0));
}

async function syncRiderEarningOnOrderCore(coreId: number, total: number): Promise<void> {
  if (total <= 0) return;
  const sql = getSql();
  await sql`
    UPDATE orders_core
    SET
      rider_earning = ${total.toFixed(2)},
      updated_at = NOW()
    WHERE id = ${coreId}
      AND (rider_earning IS NULL OR rider_earning::numeric = 0)
  `;
}

/** Ledger refs that mean an order's earning (or its cash settlement) was posted automatically. */
function automaticEarningRefs(coreId: number): string[] {
  return [
    deliveryRef(coreId),
    tipRef(coreId),
    dynamicIncentiveRef(coreId),
    `parcel_cash_settle:${coreId}`,
    `ride_cash_settle:${coreId}`,
  ];
}

/** What the automatic credit would pay for an order (previewRiderOrderEarning). */
export type RiderOrderEarningPreview = {
  total: number;
  delivery: number;
  tip: number;
  dynamicIncentive: number;
};

export type CreditRiderOrderEarningResult = {
  credited: boolean;
  deliveryCredited: boolean;
  tipCredited: boolean;
  error?: string;
  /** Set only by the read-only preview mode. */
  preview?: RiderOrderEarningPreview;
};

/**
 * "credit" posts (the normal path). "preview" runs the same resolution and returns the
 * amount before the first write: no ledger row, no exception event, no order update, no
 * referral evaluation.
 */
type EarningMode = "credit" | "preview";

/** Eligibility outcomes that are expected and need no report. */
const QUIET_INELIGIBLE = new Set(["not_delivered", "ride_payment_pending", "invalid_input"]);

/**
 * Credit rider wallet when an order is delivered.
 *
 * Every delivered order ends in exactly one of: lines posted to wallet_ledger
 * (idempotent: one transaction, one row per ref), or a durable exception row
 * (payment_events, source 'rider_earning') saying why not. It never returns
 * quietly with nothing recorded, and it never throws: callers fire it without
 * awaiting, and the rider-earning reconciler retries what failed.
 */
export async function creditRiderOrderEarningOnDelivered(
  input: CreditRiderOrderEarningInput
): Promise<CreditRiderOrderEarningResult> {
  try {
    return await creditRiderOrderEarningOnDeliveredInner(input);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const coreId = Number(input.ordersCoreId);
    const riderId = Number(input.riderId);
    if (Number.isFinite(coreId) && coreId > 0 && Number.isFinite(riderId) && riderId > 0) {
      await recordRiderEarningException({
        eventType: RIDER_EARNING_EVENT.CREDIT_FAILED,
        orderIdText: input.orderIdText?.trim() || null,
        orderCoreId: coreId,
        riderId,
        message: msg,
        payload: { serviceType: input.orderType, stage: "resolve" },
      });
    }
    return { credited: false, deliveryCredited: false, tipCredited: false, error: msg };
  }
}

/**
 * What the automatic credit would pay for this order now — pay rules, frozen promise,
 * tip and dynamic incentive — by the same code path as the credit, stopped before any
 * write. Used to show the rule amount next to a manual credit that blocked the automatic
 * one. Null when the order is not eligible or the amount cannot be resolved. Never writes.
 */
export async function previewRiderOrderEarning(
  input: CreditRiderOrderEarningInput
): Promise<RiderOrderEarningPreview | null> {
  try {
    const result = await creditRiderOrderEarningOnDeliveredInner(input, "preview");
    return result.preview ?? null;
  } catch {
    return null;
  }
}

async function creditRiderOrderEarningOnDeliveredInner(
  input: CreditRiderOrderEarningInput,
  mode: EarningMode = "credit"
): Promise<CreditRiderOrderEarningResult> {
  const coreId = Number(input.ordersCoreId);
  const riderId = Number(input.riderId);
  if (!Number.isFinite(coreId) || coreId <= 0 || !Number.isFinite(riderId) || riderId <= 0) {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "invalid_input" };
  }

  const sql = getSql();
  const eligibility = await isRiderEligibleForDeliveryWalletCredit(coreId, riderId, sql);
  if (!eligibility.eligible) {
    if (mode === "preview") {
      return { credited: false, deliveryCredited: false, tipCredited: false, error: eligibility.error };
    }
    void runReferralEvalAfterDelivery({ riderId, coreId, orderType: input.orderType });
    if (!QUIET_INELIGIBLE.has(eligibility.error)) {
      await recordRiderEarningException({
        eventType: RIDER_EARNING_EVENT.NOT_ELIGIBLE,
        orderIdText: input.orderIdText?.trim() || null,
        orderCoreId: coreId,
        riderId,
        message: eligibility.error,
        payload: { serviceType: input.orderType },
      });
    }
    return {
      credited: false,
      deliveryCredited: false,
      tipCredited: false,
      error: eligibility.error,
    };
  }

  // Settlement engine is the SSOT for person_ride wallet credits. Skip legacy
  // percentage-payout credit when a ride_settlements row already exists.
  if (input.orderType === "person_ride") {
    const settled = await sql<Array<{ settlement_id: string | null }>>`
      SELECT settlement_id FROM orders_ride WHERE order_id = ${coreId} LIMIT 1
    `;
    if (settled[0]?.settlement_id) {
      return {
        credited: false,
        deliveryCredited: false,
        tipCredited: false,
        error: "ride_settlement_ssot",
      };
    }
  }

  // An admin already paid this order by hand (credit request linked to the order)
  // and nothing was posted automatically: posting now would pay the rider twice,
  // including a cash parcel's settlement. Report it for reconciliation instead.
  // postRiderOrderEarningLines repeats this check under the order lock.
  // The preview mode skips it: it only reports the amount and writes nothing.
  if (mode === "credit") {
    const refRows = await sql<Array<{ ref: string; order_id_text: string | null; order_text: string | null }>>`
      SELECT l.ref, l.metadata->>'orderIdText' AS order_id_text,
        (SELECT c.order_id FROM orders_core c WHERE c.id = ${coreId}) AS order_text
      FROM wallet_ledger l
      WHERE l.rider_id = ${riderId} AND l.ref IN ${sql(automaticEarningRefs(coreId))}
    `;
    const autoRows = refRows.filter((r) => ledgerRowBelongsToOrder(r.order_id_text, r.order_text));
    if (autoRows.length === 0) {
      const manual = await readOrderLinkedManualCredits(sql, riderId, coreId);
      if (hasOrderLinkedManualCredit(manual)) {
        // What the pay rules give for this order, so the dashboard can show the order's
        // own earning next to the manual credit. Read-only; null when not resolvable.
        const rule = await previewRiderOrderEarning(input);
        await recordRiderEarningException({
          eventType: RIDER_EARNING_EVENT.MANUAL_CREDIT_EXISTS,
          orderIdText: input.orderIdText?.trim() || null,
          orderCoreId: coreId,
          riderId,
          message: "order already has a manual wallet credit; automatic earning not posted",
          payload: {
            serviceType: input.orderType,
            computedEarning: rule ? rule.total : null,
            approvedManualTotal: manual.approvedTotal,
            pendingManualTotal: manual.pendingTotal,
            manualLedgerRefs: manual.ledgerRefs,
          },
        });
        return {
          credited: false,
          deliveryCredited: false,
          tipCredited: false,
          error: "manual_credit_exists",
        };
      }
    }
  }

  let deliveryFee = input.deliveryFee;
  let tipAmount = input.tipAmount;
  let orderIdText = input.orderIdText?.trim() || null;
  let displayId = input.formattedOrderId?.trim() || null;

  const rows = await sql`
    SELECT
      c.order_id,
      c.formatted_order_id,
      c.order_type,
      c.rider_earning,
      c.rider_pre_pickup_allowance,
      c.rider_pre_pickup_funding,
      c.rider_pickup_distance_meters,
      c.rider_post_pickup_amount,
      c.rider_post_pickup_funding,
      c.fare_amount,
      c.tip_amount,
      c.billing_snapshot,
      c.pickup_lat,
      c.pickup_lon,
      c.drop_lat,
      c.drop_lon,
      c.distance_km,
      c.checkout_metadata,
      r.ride_type,
      r.pickup_wait_seconds,
      f.pickup_wait_seconds AS food_pickup_wait_seconds,
      p.pickup_wait_seconds AS parcel_pickup_wait_seconds,
      r.estimated_fare,
      r.final_fare,
      p.weight_kg AS parcel_weight_kg,
      p.vehicle_category AS parcel_vehicle_category
    FROM orders_core c
    LEFT JOIN orders_ride r ON r.order_id = c.id
    LEFT JOIN orders_parcel p ON p.order_id = c.id
    LEFT JOIN orders_food f ON f.order_id = c.id
    WHERE c.id = ${coreId}
    LIMIT 1
  `;
  const row = rows[0] as {
    order_id?: string | null;
    formatted_order_id?: string | null;
    order_type?: string | null;
    rider_earning?: unknown;
    rider_pre_pickup_allowance?: unknown;
    rider_pre_pickup_funding?: unknown;
    rider_pickup_distance_meters?: unknown;
    rider_post_pickup_amount?: unknown;
    rider_post_pickup_funding?: unknown;
    fare_amount?: unknown;
    tip_amount?: unknown;
    billing_snapshot?: unknown;
    pickup_lat?: unknown;
    pickup_lon?: unknown;
    drop_lat?: unknown;
    drop_lon?: unknown;
    distance_km?: unknown;
    checkout_metadata?: unknown;
    ride_type?: string | null;
    pickup_wait_seconds?: number | null;
    food_pickup_wait_seconds?: number | null;
    parcel_pickup_wait_seconds?: number | null;
    estimated_fare?: unknown;
    final_fare?: unknown;
    parcel_weight_kg?: unknown;
    parcel_vehicle_category?: string | null;
  } | undefined;

  if (!row) {
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "order_not_found" };
  }

  orderIdText = orderIdText || row.order_id?.trim() || String(coreId);
  displayId = displayId || row.formatted_order_id?.trim() || orderIdText;

  // Callers pass `deliveryFee: 0` as a "resolve it" sentinel (they don't hold the value),
  // so we must resolve on <= 0, not only on null. The previous `== null` check let a 0
  // through unresolved: basePool became 0 and the rider was credited ONLY the company-
  // funded pre-pickup allowance (e.g. ₹11) instead of the frozen delivery earning (e.g.
  // ₹59) — the "₹59 at completion but ₹26 in ledger" bug.
  if (deliveryFee == null || deliveryFee <= 0) {
    const orderType = String(row.order_type ?? input.orderType);
    const payoutService: OrderRiderPayoutService =
      orderType === "person_ride" ? "ride" : orderType === "parcel" ? "parcel" : "food";

    // Snapshot-first for ALL dispatch services (ride / food / parcel) so delivery
    // credit matches the frozen accept promise instead of silently recomputing.
    if (
      orderType === "person_ride" ||
      orderType === "food" ||
      orderType === "parcel"
    ) {
      const acceptSnap = readRideRiderPayoutSnapshot(row.billing_snapshot);
      if (acceptSnap != null && acceptSnap.totalEarning > 0) {
        // The DELIVERY earning excludes the tip (credited separately below). Sum the
        // explicit components so we never double-subtract a tip that may or may not be
        // inside `totalEarning` across snapshot versions — the old `totalEarning - tip`
        // underpaid by the tip whenever totalEarning already excluded it.
        deliveryFee = round2(
          Math.max(
            0,
            acceptSnap.baseEarning + acceptSnap.waitingEarning + acceptSnap.surgeEarning
          )
        );
      }
    }

    if (deliveryFee == null || deliveryFee <= 0) {
      const tripKmFromBooking = rideTripDistanceFromCheckoutMetadata(row.checkout_metadata);
      const tripKmCore = Number(row.distance_km);
      const tripKm =
        tripKmFromBooking ??
        (Number.isFinite(tripKmCore) && tripKmCore > 0 ? tripKmCore : undefined);
      const waitSec = Number(
        row.pickup_wait_seconds ?? row.food_pickup_wait_seconds ?? row.parcel_pickup_wait_seconds
      );
      const waitingMinutesRaw =
        Number.isFinite(waitSec) && waitSec > 0 ? Math.max(0, Math.round(waitSec / 60)) : 0;
      // GatiMitra Max gate: the customer/merchant are still charged waiting, but a rider
      // without an active Max subscription does not receive it — zero the waiting minutes
      // so the settlement payout excludes waiting (parcel + food/ride snapshot-less fallback).
      const waitingMinutes =
        waitingMinutesRaw > 0 && riderId != null && riderId > 0
          ? (await riderHasActiveGmitraMax(riderId))
            ? waitingMinutesRaw
            : 0
          : waitingMinutesRaw;
      const rideGeo =
        payoutService === "ride" ? rideGeoFromCheckoutMetadata(row.checkout_metadata) : {};
      // Rider Fare Engine base is always the GROSS (pre-discount) service value so a
      // customer offer / free ride / coupon / membership never reduces rider payout.
      // Ride: gross metered fare (estimated_fare), never the discounted final_fare.
      // Food/parcel: gross delivery fee (delivery_fee_gross), never the net fee.
      const customerFare =
        payoutService === "ride"
          ? resolveRideGrossFareForPayout({
              estimatedFare: row.estimated_fare,
              finalFare: row.final_fare,
              fareAmount: row.fare_amount,
              billingSnapshot: row.billing_snapshot,
            })
          : resolveRiderDeliveryFeeFromCore({
              riderEarning: null,
              fareAmount: row.fare_amount,
              billingSnapshot: row.billing_snapshot,
            });
      const geoPayout =
        Number.isFinite(customerFare) && customerFare > 0
          ? await resolveOrderRiderPayoutAmount({
              service: payoutService,
              customerFare,
              pickupLat: Number(row.pickup_lat),
              pickupLng: Number(row.pickup_lon),
              dropLat: Number(row.drop_lat),
              dropLng: Number(row.drop_lon),
              dropKm: tripKm,
              riderId,
              rideCatalogCode: row.ride_type,
              // parcel's real vehicle so a vehicle-specific rider%/waiting rule actually
              // matches at settlement — the internal fallback only resolves for "ride".
              vehicleType: resolveOrderLegVehicleType({
                service: payoutService,
                rideCatalogCode: row.ride_type,
                parcelVehicleCategory: row.parcel_vehicle_category,
              }),
              waitingMinutes:
                payoutService === "ride" || payoutService === "food" || payoutService === "parcel"
                  ? waitingMinutes
                  : undefined,
              pincode: rideGeo.pickupPincode,
              state: rideGeo.pickupState,
            })
          : null;
      if (geoPayout != null && geoPayout > 0) {
        deliveryFee = geoPayout;
      } else {
        deliveryFee = resolveRiderDeliveryFeeFromCore({
          riderEarning: row.rider_earning,
          fareAmount: row.fare_amount,
          billingSnapshot: row.billing_snapshot,
        });
      }
    }
  }
  if (tipAmount == null) {
    const tip = Number(row.tip_amount);
    tipAmount = Number.isFinite(tip) && tip > 0 ? round2(tip) : 0;
  }

  deliveryFee = round2(Math.max(0, Number(deliveryFee ?? 0)));
  tipAmount = round2(Math.max(0, Number(tipAmount ?? 0)));
  displayId = displayId || orderIdText || String(coreId);

  const serviceType = input.orderType;
  const payoutSnap = readRideRiderPayoutSnapshot(row.billing_snapshot);

  // Geo Delivery Pricing v3.1 — compose the first-mile (pre-pickup) allowance WITH the
  // rider % pool instead of the legacy unconditional "add on top":
  //   • funding "company"  → first-mile is a company top-up on top (default FOOD),
  //   • funding "customer" → first-mile is carved out of the pool, capped at the pool
  //                          (default PARCEL + PERSON RIDE),
  //   • funding "shared"   → carved from the pool, company funds the overflow.
  // The funding source is frozen at accept; historical/in-flight orders (null) fall back
  // to the service default so no in-flight payout is retroactively changed.
  const prePickupRaw = round2(Math.max(0, Number(row.rider_pre_pickup_allowance ?? 0)));
  const settlementService: OrderRiderPayoutService =
    serviceType === "person_ride" ? "ride" : serviceType === "parcel" ? "parcel" : "food";
  const prePickupFunding = normalizePrePickupFunding(
    row.rider_pre_pickup_funding,
    defaultPrePickupFunding(settlementService)
  );
  // Decompose the pool from the accept snapshot when present; otherwise treat the
  // already-resolved deliveryFee (= finalAmount) as the base pool with no separately
  // tracked surge/waiting — the composition total is identical either way.
  const snapSurge = round2(Math.max(0, Number(payoutSnap?.surgeEarning ?? 0)));
  const snapWaiting = round2(Math.max(0, Number(payoutSnap?.waitingEarning ?? 0)));

  // v3.2 — settle the two legs INDEPENDENTLY, resolving them the SAME way the offer did so
  // offered == paid. PRE: a pre-leg rule if configured, else the frozen first-mile. POST:
  // the frozen post-leg amount (immutable) if present, else a live post-leg rule, else 0 ⇒
  // pool remainder (v3.1). With no leg rules this is byte-identical to the v3.1 credit.
  const legPickupKm = Math.max(0, Number(row.rider_pickup_distance_meters ?? 0)) / 1000;
  const legDropKm = Math.max(
    0,
    rideTripDistanceFromCheckoutMetadata(row.checkout_metadata) ??
      (Number.isFinite(Number(row.distance_km)) ? Number(row.distance_km) : 0)
  );
  const legRideGeo =
    settlementService === "ride" ? rideGeoFromCheckoutMetadata(row.checkout_metadata) : {};
  // Vehicle (ride catalog code / parcel booked category) + parcel weight are the order's
  // REAL values, so vehicle-/weight-specific leg rules actually match real orders (same
  // resolution the offer used, so offered vehicle/weight rule == paid vehicle/weight rule).
  const legVehicleType = resolveOrderLegVehicleType({
    service: settlementService,
    rideCatalogCode: row.ride_type,
    parcelVehicleCategory: row.parcel_vehicle_category,
  });
  const parcelWeightNum = Number(row.parcel_weight_kg);
  const legWeightKg = Number.isFinite(parcelWeightNum) && parcelWeightNum > 0 ? parcelWeightNum : null;
  const legs = await resolveRiderLegsForOrder({
    serviceType: serviceType as DispatchServiceType,
    vehicleType: legVehicleType,
    weightKg: legWeightKg,
    pickupKm: legPickupKm,
    dropKm: legDropKm,
    geo: {
      pincode: legRideGeo.pickupPincode ?? null,
      state: legRideGeo.pickupState ?? null,
      latitude: Number(row.pickup_lat) || null,
      longitude: Number(row.pickup_lon) || null,
    },
    fallbackPre: { amount: prePickupRaw, funding: prePickupFunding },
  }).catch(() => null);

  const frozenPostAmount =
    row.rider_post_pickup_amount != null
      ? round2(Math.max(0, Number(row.rider_post_pickup_amount)))
      : null;
  const preLegAmount = legs ? legs.pre.amount : prePickupRaw;
  const preLegFunding = legs ? legs.pre.funding : prePickupFunding;
  const postLegAmount = frozenPostAmount ?? (legs ? legs.post.amount : 0);
  const postLegFunding = normalizePrePickupFunding(
    row.rider_post_pickup_funding ?? legs?.post.funding,
    "customer"
  );

  // Rider pay is derived SOLELY from the rider's own pre/post distance legs (rider_leg_pricing),
  // never from the customer delivery fee. The pool is the CUSTOMER-funded portion of the legs so
  // company-funded legs (e.g. food first-mile) add on top; total = pre + post + surge + waiting.
  const custLegSum = round2(
    (preLegFunding === "customer" ? preLegAmount : 0) +
      (postLegFunding === "customer" ? postLegAmount : 0)
  );
  const composition = reconcileRiderLegs({
    pool: custLegSum,
    pre: { rawAmount: preLegAmount, funding: preLegFunding },
    post: { rawAmount: postLegAmount, funding: postLegFunding },
    surge: snapSurge,
    waiting: snapWaiting,
    capExcessToPool: false,
  });
  // Single wallet delivery credit (tip + dynamic incentive credited separately below).
  deliveryFee = composition.riderDeliveryCredit;

  const baseMeta = {
    ordersCoreId: coreId,
    orderIdText,
    displayId,
    orderPublicId: displayId,
    serviceType,
    source: "order_delivered",
    ...(payoutSnap
      ? {
          baseEarning: payoutSnap.baseEarning,
          waitingEarning: payoutSnap.waitingEarning,
          surgeEarning: payoutSnap.surgeEarning,
        }
      : {}),
    // v3.2 independent-leg ledger (audit): raw + allocated pre/post + two funding pools.
    ...(preLegAmount > 0 || postLegAmount > 0
      ? {
          prePickupRaw: preLegAmount,
          prePickupFunding: preLegFunding,
          prePickupFromPool: composition.pre.allocated,
          prePickupCompanyFunded: composition.pre.companyFunded,
          postPickupRaw: postLegAmount,
          postPickupFunding: postLegFunding,
          postPickup: composition.post.allocated,
          preRuleId: legs?.pre.ruleId ?? null,
          postRuleId: legs?.post.ruleId ?? null,
          deliveryFeeFunded: composition.deliveryFeeFundedTotal,
          companyFunded: composition.companyFundedTotal,
        }
      : {}),
  };

  let deliveryCredited = false;
  let tipCredited = false;

  // Company-funded dynamic incentive (night/rain/peak/festival) from the customer bill.
  const dynamicIncentive = round2(
    Math.max(0, readDynamicRiderIncentiveFromSnapshot(row.billing_snapshot).amount)
  );

  // PROMISE FLOOR — the rider never receives less than the earning they were
  // shown when they accepted. The frozen snapshot is that promise; the leg
  // recomputation above is the entitlement. They should agree, and when they do
  // this is a no-op, but the two are resolved from different inputs (the snapshot
  // from the accept-time geo, the legs from live rule lookups), so a rider must
  // not absorb the difference. The dynamic incentive is inside the snapshot's
  // surge figure but is credited as its own ledger line, so take it back out
  // before comparing or it would be paid twice.
  const promisedDeliveryEarning = payoutSnap
    ? round2(
        Math.max(
          0,
          payoutSnap.baseEarning +
            payoutSnap.waitingEarning +
            payoutSnap.surgeEarning -
            dynamicIncentive
        )
      )
    : 0;
  if (promisedDeliveryEarning > deliveryFee) {
    console.info("[credit-rider] honouring accepted earning over recomputed legs", {
      order_id: orderIdText,
      promised: promisedDeliveryEarning,
      recomputed: deliveryFee,
    });
    deliveryFee = promisedDeliveryEarning;
  }

  // A parcel paid in CASH settles net against the cash the rider is holding
  // (lib/postpaid-settlement.ts): wallet Δ = earning − cash. Crediting the
  // delivery earning on its own as well paid the rider twice. Online parcels keep
  // the itemized credits below and are recorded as a settlement afterwards.
  const parcelPayment = serviceType === "parcel" ? await loadParcelPaymentContext(coreId) : null;
  const settleNetAgainstCash = parcelPayment?.method === "cash";

  // A cash parcel still settles at a ₹0 earning: the rider holds the customer's cash.
  if (deliveryFee <= 0 && tipAmount <= 0 && dynamicIncentive <= 0 && !settleNetAgainstCash) {
    if (mode === "preview") {
      return {
        credited: false,
        deliveryCredited: false,
        tipCredited: false,
        error: "zero_earning",
        preview: { total: 0, delivery: 0, tip: 0, dynamicIncentive: 0 },
      };
    }
    // A delivered order that pays the rider nothing means no pay rule covers its
    // distances (e.g. no 0–2 km post-pickup slab in the order's state). Report it:
    // the rider's money must not disappear without a trace.
    await recordRiderEarningException({
      eventType: RIDER_EARNING_EVENT.NO_PAY_RULE,
      orderIdText,
      orderCoreId: coreId,
      riderId,
      message: "rider pay rules produced ₹0 for a delivered order",
      payload: {
        serviceType,
        pickupKm: Math.round(legPickupKm * 1000) / 1000,
        dropKm: Math.round(legDropKm * 1000) / 1000,
        vehicleType: legVehicleType,
        preLegAmount,
        preRuleId: legs?.pre.ruleId ?? null,
        postLegAmount,
        postRuleId: legs?.post.ruleId ?? null,
        legsResolved: legs != null,
      },
    });
    return { credited: false, deliveryCredited: false, tipCredited: false, error: "zero_earning" };
  }

  const totalRiderEarningPreview = round2(deliveryFee + tipAmount + dynamicIncentive);
  if (mode === "preview") {
    // Stop before the first write (settlement breakdown, parcel settlement, ledger lines).
    return {
      credited: false,
      deliveryCredited: false,
      tipCredited: false,
      preview: { total: totalRiderEarningPreview, delivery: deliveryFee, tip: tipAmount, dynamicIncentive },
    };
  }
  const acceptSnap = resolveAcceptedPayoutSnapshot({
    billingSnapshot: row.billing_snapshot,
  });
  const finalSnap = readRideRiderPayoutSnapshot(row.billing_snapshot) ?? acceptSnap;
  const promiseFloorHonoured =
    promisedDeliveryEarning > 0 &&
    Math.abs(deliveryFee - promisedDeliveryEarning) < 0.05;
  const settlementBreakdown = buildRiderSettlementBreakdown({
    acceptedSnapshot: acceptSnap,
    finalSnapshot: finalSnap
      ? {
          ...finalSnap,
          baseEarning: Math.max(
            0,
            round2(
              deliveryFee -
                (finalSnap.waitingEarning || 0) -
                Math.max(0, (finalSnap.surgeEarning || 0) - dynamicIncentive)
            )
          ),
          waitingEarning: finalSnap.waitingEarning || 0,
          surgeEarning: finalSnap.surgeEarning || 0,
          totalEarning: totalRiderEarningPreview,
        }
      : null,
    walletCreditedAmount: totalRiderEarningPreview,
    tipAmount,
    dynamicIncentiveAmount: dynamicIncentive,
    promiseFloorHonoured,
    quoteId: `order:${orderIdText}`,
  });
  const settlementMeta = {
    dispatch_offer_amount: settlementBreakdown.dispatch_offer_amount,
    accepted_quote_amount: settlementBreakdown.accepted_quote_amount,
    final_settlement_amount: settlementBreakdown.final_settlement_amount,
    difference_amount: settlementBreakdown.difference_amount,
    difference_reason_code: settlementBreakdown.difference_reason_code,
    difference_reason_text: settlementBreakdown.difference_reason_text,
    investigation_required: settlementBreakdown.investigation_required,
  };

  try {
    if (settleNetAgainstCash && parcelPayment) {
      const outcome = await settleParcelOnDelivery({
        orderCoreId: coreId,
        orderIdText: orderIdText || String(coreId),
        riderId,
        deliveryEarning: round2(Math.max(0, deliveryFee)),
        dynamicIncentive,
        ctx: parcelPayment,
        ledgerMeta: { ...baseMeta, settlement: settlementMeta },
      });
      deliveryCredited = outcome.status !== "legacy_flagged";
    }

    // Delivery, tip and the company-funded dynamic incentive (night/rain/peak) post
    // in ONE transaction under a per-order lock: all or nothing, once per ref.
    const lines: RiderOrderEarningLine[] = [];
    if (deliveryFee > 0 && !settleNetAgainstCash) {
      lines.push({
        component: "delivery",
        ref: deliveryRef(coreId),
        amount: deliveryFee,
        description: `Delivery earning — Order #${displayId}`,
        metadata: { ...baseMeta, settlement: settlementMeta },
      });
    }
    if (tipAmount > 0) {
      lines.push({
        component: "tip",
        ref: tipRef(coreId),
        amount: tipAmount,
        description: `Customer tip — Order #${displayId}`,
        metadata: { ...baseMeta, settlement: settlementMeta },
      });
    }
    if (dynamicIncentive > 0 && !settleNetAgainstCash) {
      lines.push({
        component: "dynamic_incentive",
        ref: dynamicIncentiveRef(coreId),
        amount: dynamicIncentive,
        description: `Dynamic incentive (night/rain/peak) — Order #${displayId}`,
        metadata: { ...baseMeta, settlement: settlementMeta },
      });
    }
    if (lines.length > 0) {
      const posting = await postRiderOrderEarningLines(sql, {
        riderId,
        orderCoreId: coreId,
        serviceType,
        lines,
        deliveryRef: deliveryRef(coreId),
        orderIdText: row.order_id?.trim() || null,
      });
      if (posting.status === "ref_conflict") {
        await recordRiderEarningException({
          eventType: RIDER_EARNING_EVENT.LEDGER_REF_CONFLICT,
          orderIdText,
          orderCoreId: coreId,
          riderId,
          message: ledgerRefConflictMessage(posting.ref, posting.otherOrderIdText),
          payload: { serviceType, computedEarning: totalRiderEarningPreview, ref: posting.ref },
        });
        return { credited: false, deliveryCredited, tipCredited: false, error: "ledger_ref_conflict" };
      }
      if (posting.status === "manual_credit_exists") {
        await recordRiderEarningException({
          eventType: RIDER_EARNING_EVENT.MANUAL_CREDIT_EXISTS,
          orderIdText,
          orderCoreId: coreId,
          riderId,
          message: "order already has a manual wallet credit; automatic earning not posted",
          payload: {
            serviceType,
            computedEarning: totalRiderEarningPreview,
            approvedManualTotal: posting.manual.approvedTotal,
            pendingManualTotal: posting.manual.pendingTotal,
            manualLedgerRefs: posting.manual.ledgerRefs,
          },
        });
        return { credited: false, deliveryCredited, tipCredited: false, error: "manual_credit_exists" };
      }
      if (lines.some((l) => l.component === "delivery")) deliveryCredited = true;
      if (lines.some((l) => l.component === "tip")) tipCredited = true;
    }

    const totalRiderEarning = round2(deliveryFee + tipAmount + dynamicIncentive);
    const ledgerTotal = await readLedgerEarningTotal(riderId, coreId);
    // A cash parcel's wallet only carries the net movement, so the ledger is not its earning.
    const earningToSync = settleNetAgainstCash
      ? totalRiderEarning
      : ledgerTotal > 0
        ? ledgerTotal
        : totalRiderEarning;
    if (earningToSync > 0) {
      await syncRiderEarningOnOrderCore(coreId, earningToSync);
    }

    if (parcelPayment?.method === "online") {
      // Audit record only — the wallet was credited line-by-line above.
      try {
        await settleParcelOnDelivery({
          orderCoreId: coreId,
          orderIdText: orderIdText || String(coreId),
          riderId,
          deliveryEarning: round2(Math.max(0, deliveryFee)),
          dynamicIncentive,
          ctx: parcelPayment,
        });
      } catch (settleErr) {
        console.warn(
          "[credit-rider] online parcel settlement record failed:",
          orderIdText,
          (settleErr as Error)?.message ?? settleErr
        );
      }
    }

    try {
      await persistRiderSettlementBreakdown(coreId, settlementBreakdown);
      if (settlementBreakdown.investigation_required) {
        console.warn("[credit-rider] settlement investigation required", {
          order_id: orderIdText,
          difference: settlementBreakdown.difference_amount,
          reason: settlementBreakdown.difference_reason_text,
        });
      }
    } catch (breakdownErr) {
      console.warn(
        "[credit-rider] settlement breakdown persist failed:",
        orderIdText,
        (breakdownErr as Error)?.message ?? breakdownErr
      );
    }

    if (deliveryCredited || tipCredited || dynamicIncentive > 0) {
      const {
        touchRiderIncomeTimestamp,
        autoSettleSubscriptionDuesFromEarnings,
      } = await import("./rider-subscription-wallet.js");
      await touchRiderIncomeTimestamp(riderId);
      await autoSettleSubscriptionDuesFromEarnings(riderId);
    }

    // Unified referral engine — rider milestones + customer first-order rewards
    await runReferralEvalAfterDelivery({
      riderId,
      coreId,
      orderType: serviceType,
    });

    return { credited: true, deliveryCredited, tipCredited };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unique|duplicate/i.test(msg)) {
      return { credited: true, deliveryCredited: true, tipCredited: tipAmount > 0 };
    }
    console.warn("[creditRiderOrderEarningOnDelivered]", coreId, msg);
    await recordRiderEarningException({
      eventType: RIDER_EARNING_EVENT.CREDIT_FAILED,
      orderIdText,
      orderCoreId: coreId,
      riderId,
      message: msg,
      payload: { serviceType, stage: "post" },
    });
    return { credited: false, deliveryCredited, tipCredited, error: msg };
  }
}
