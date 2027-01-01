/**
 * Rider dispatch pool — available ride orders, accept, reject.
 */

import { and, eq, isNull, isNotNull, inArray, or, sql, desc, asc, notInArray } from "drizzle-orm";
import { getDb, getSql } from "../../db/client.js";
import { recordRiderOrderMilestoneLocationEvent } from "../../lib/rider-location-business-event.js";
import { assertRiderServiceCapacityInTx } from "../../lib/rider-assignment-capacity-guard.js";
import {
  claimFoodOrderForRider,
  claimParcelOrderForRider,
  PARCEL_CLAIMABLE_CURRENT_STATUSES,
} from "./rider-order-claim.js";
import { assertBatchFeasibleAtAccept } from "../../lib/batch-dispatch/batch-dispatch-integration.js";
import {
  customers,
  merchantStoreRatings,
  ordersCore,
  ordersCoreItems,
  ordersCorePayments,
  ordersFood,
  ordersParcel,
  ordersRide,
  riders,
} from "../../db/schema.js";
import { buildCustomerOrderDetailItemsFromJson } from "../../lib/customer-order-detail-items.js";
import { appendOrderTimeline } from "../../lib/order-placement-timeline.js";
import { isMerchantFoodOrderReady } from "../../lib/food-order-ready.js";
import {
  resolveDropCoordinates,
  resolveHumanAddressLabel,
  resolvePickupCoordinates,
} from "../../lib/resolve-order-map-coordinates.js";
import {
  recordDeliveredTimelineTx,
  recordDispatchedTimelineTx,
  recordRiderPickedUpTimelineTx,
} from "../../lib/order-food-status-timeline.js";
import { finalizeMerchantOrderDelivered } from "../../lib/merchant-order-delivered-wallet.js";
import { notifyMerchantRiderReachedPickup, notifyMerchantRiderAssigned } from "../../lib/merchant-push-notify.js";
import {
  notifyCustomerFoodLifecycle,
  notifyCustomerParcelLifecycle,
  notifyCustomerRideLifecycle,
} from "../../lib/customer-lifecycle-notify.js";
import {
  publishOrderEvent,
  publishStoreEvent,
} from "../realtime/publish.js";
import type { ActiveRiderAssignmentMilestones, RiderDistanceSnapshot } from "../../lib/order-rider-assignment-history.js";
import { resolveRiderOrderDistanceSnapshot, attachRiderOrderDistanceBreakdown } from "../../lib/rider-order-distance-snapshot.js";
import { recordFoodRiderAssignedTimeline } from "../../lib/food-rider-assigned-timeline.js";
import {
  backfillAcceptTimelineDistances,
  loadActiveRiderAssignmentMilestones,
  loadActiveRiderAssignmentMilestonesForRider,
  recordRiderAssignmentMilestone,
} from "../../lib/order-rider-assignment-history.js";
import { recordOrderDeliveryProofImageTx } from "../../lib/record-order-delivery-image.js";
import {
  assertFoodDeliveryOtpMatch,
  loadFoodDeliveryOtpCandidates,
} from "../../lib/resolve-food-delivery-otp.js";
import { recordRiderDispatchExclusion } from "../../lib/rider-dispatch-order-exclusion.js";
import {
  isValidRiderOrderRejectReasonCode,
  RIDER_ORDER_REJECT_REASON_LABELS,
} from "../../lib/rider-order-reject-reasons.js";
import { parseOrderRefParam } from "../../lib/order-ref-resolve.js";
import {
  fetchLedgerEarningForCoreId,
  fetchLedgerEarningsByCoreIds,
  resolveRiderOrderEarnings,
} from "../../lib/rider-order-earning-resolve.js";
import {
  applyRiderOrderManualSettlement,
  loadRiderOrderManualSettlements,
  type RiderOrderManualSettlementDto,
} from "../../lib/rider-order-manual-settlement.js";
import type { DispatchServiceType } from "../../lib/order-assignment-engine.js";
import { computePrePickupAllowanceForPickup } from "../../lib/pre-pickup-pay.js";
import {
  isGenericRideLocationLabel,
  rideAddressLabelsFromCheckoutMetadata,
  rideGeoFromCheckoutMetadata,
  resolveRideAddressDisplayLabel,
  rideTripDistanceFromCheckoutMetadata,
  roundRideTripDistanceKm,
} from "../../lib/ride-address-display.js";
import {
  persistRideRiderAcceptPayoutSnapshot,
  persistFoodRiderAcceptPayoutSnapshot,
  persistParcelRiderAcceptPayoutSnapshot,
  persistRideRiderPayoutFromSummary,
  applyRidePickupWaitingToBilling,
  readRideRiderPayoutSnapshot,
  resolveRideRiderPayoutForDisplay,
  ensureRidePickupWaitingBillingReconciled,
  isRideFarePaymentPending,
  maskRideEarningsIfWalletCreditPending,
} from "../../lib/ride-rider-payout-snapshot.js";
import {
  buildAndDtoFromSnapshots,
  readRiderSettlementBreakdown,
  toRiderSettlementBreakdownDto,
  type RiderSettlementBreakdownDto,
} from "../../lib/rider-settlement-breakdown.js";
import {
  attachRidePickupWaitFields,
  computeRidePickupWaitSeconds,
  resolveRidePickupWaitingConfig,
} from "../../lib/ride-pickup-wait.js";
import { applyFoodPickupWaitingToBilling } from "../../lib/food-pickup-wait.js";
import { applyParcelPickupWaitingToBilling } from "../../lib/parcel-pickup-wait.js";
import {
  assertRiderMilestoneGeoFence,
  getOrderMilestoneGeoFenceStatuses,
  type StatusMilestoneKey,
} from "../../lib/rider-status-geo-fence.js";
import {
  haversineDistanceMeters,
  listDispatchPoolOrdersForRider,
  listPendingDispatchPoolOrdersForRider,
  loadRiderGpsLastKnown,
  resolveRiderAssignmentContext,
  RiderDispatchIneligibleError,
  FOOD_DISPATCHABLE_ORDER_STATUSES,
  isFoodOrderDispatchable,
  type DispatchPoolOrderRow,
} from "../../lib/order-assignment-engine.js";
import { finalizeWinningDispatchClaim } from "../../lib/dispatch-claim-finalize.js";
import { fetchFoodDispatchableStatusesForFlow } from "../../lib/food-rider-accept-flow.js";
import { recordDispatchAssignmentAudit, listPendingDispatchOffersForOrder } from "../../lib/rider-dispatch-assignment-audit.js";
import {
  recordRideRiderAccepted,
  recordRideRiderReachedPickup,
  recordRideRiderUnassign,
  recordRiderOrderAccepted,
} from "../../lib/rider-ride-assignment.js";
import {
  barcodeMatchesPickupToken,
  type FoodPickupVerificationMethod,
} from "../../lib/food-pickup-verification.js";
import { loadFoodPickupVerificationSettings } from "../../lib/food-pickup-verification-settings.js";
import {
  maskOrderContactPhone,
  resolveRiderCustomerContactFields,
} from "../../lib/order-alternate-contact.js";
import {
  isRideFareAwaitingCustomerPayment,
  resolvePersonRideCustomerPayable,
} from "../../lib/ride-customer-payable.js";
import { reconcileAndSettlePersonRideCustomerPayable } from "../../lib/settle-zero-payable-person-ride.js";
import {
  applyParcelFareCollected,
  isParcelFareCollectionRequired,
  resolveParcelCustomerPayable,
} from "../../lib/parcel-fare-collection.js";
import { loadRiderOrderLocationMedia } from "../../lib/rider-order-location-media.js";

export const RIDER_ACCEPT_WINDOW_SEC = 60;
export {
  riderDispatchLocationMaxAgeSeconds,
  riderDispatchLocationMaxAgeMinutes,
} from "../../lib/order-assignment-engine.js";

/** Person ride pickup after OTP — passenger at pickup (not food `reached_store`). */
export const PERSON_RIDE_AT_USER_STATUS = "reached_user" as const;

/** Before OTP: only accepted (reach slide does not change orders_core.status). */
const PERSON_RIDE_PRE_PICKUP_OTP_STATUSES = ["accepted", "reached_store"] as const;

/** After OTP verified — start ride requires reached_user only. */
const PERSON_RIDE_READY_TO_START_STATUSES = [PERSON_RIDE_AT_USER_STATUS] as const;

function noteRiderOrderLocationMilestone(
  riderId: number,
  orderId: string | null | undefined,
  status: string,
  gps?: { lat?: number | null; lng?: number | null }
): void {
  const oid = orderId?.trim();
  if (!oid) return;
  void recordRiderOrderMilestoneLocationEvent({
    riderId,
    orderId: oid,
    status,
    lat: gps?.lat ?? null,
    lng: gps?.lng ?? null,
  });
}

export type RiderOrderSummary = {
  id: string;
  status: "pending" | "assigned" | "picked_up" | "in_transit" | "delivered" | "cancelled";
  category: "food" | "parcel" | "ride";
  pickup: { address: string; lat: number; lng: number };
  delivery: { address: string; lat: number; lng: number };
  /** Intermediate ride stops (max 2). Omitted when the customer did not add any. */
  stops?: { address: string; lat: number; lng: number }[];
  distanceKm?: number;
  /** Rider GPS → pickup */
  pickupDistanceKm?: number;
  /** Pickup → drop trip distance */
  tripDistanceKm?: number;
  /** pickup + trip when both known */
  totalDistanceKm?: number;
  estimatedEarning: number;
  /** Base slab payout before surge (pickup + drop + base fare). */
  baseEarning?: number;
  /** Customer-added tip (ride tip boost / food tip). */
  customerTipAmount?: number;
  /** Waiting charge included in slab quote (usually 0 at offer time). */
  waitingEarning?: number;
  /** Total surge amount when multiple surges are active. */
  surgeEarning?: number;
  /** Individual surge lines with names for rider offer UI. */
  appliedSurges?: { name: string; amount: number }[];
  /** Slab + surge + waiting before tip. */
  totalEarning?: number;
  /**
   * Backend settlement transparency: dispatch/accept quote vs final wallet credit.
   * Never invent differences in the app — only render this payload.
   */
  settlementBreakdown?: RiderSettlementBreakdownDto | null;
  /**
   * Set when this delivered order was paid by an admin's wallet credit instead of the
   * automatic earning: what was expected, what was paid, and what is still due.
   */
  manualSettlement?: RiderOrderManualSettlementDto;
  higherDispatchPriority?: boolean;
  merchantName?: string | null;
  itemCount?: number;
  createdAt: string;
  acceptDeadlineAt?: string;
  rideType?: string;
  formattedOrderId?: string | null;
  atPickup?: boolean;
  /** Person ride: pickup OTP entered; trip not started until rider slides Start ride. */
  pickupOtpVerified?: boolean;
  rideStarted?: boolean;
  /** orders_food.order_status — updated only by merchant / agent / dashboard. */
  foodOrderStatus?: string | null;
  /** True when merchant marked ready (READY_FOR_PICKUP+). */
  merchantOrderReady?: boolean;
  /** Rider tapped "Okay, I'm picking!" on the pick-order sheet for this assignment. */
  pickupAcknowledged?: boolean;
  /** ISO timestamp when rider acknowledged pickup intent. */
  pickupAcknowledgedAt?: string | null;
  /** ISO timestamp when rider marked reached pickup — persists across app restarts. */
  pickupWaitStartedAt?: string | null;
  /** Seconds waited at store until merchant ready. NULL while still waiting; 0 if pre-ready. */
  pickupWaitSeconds?: number | null;
  /** True when pickup_wait_seconds is persisted (waiting phase ended). */
  pickupWaitFinalized?: boolean;
  /** ISO timestamp when merchant marked order ready (orders_food.prepared_at). */
  preparedAt?: string | null;
  /** ISO timestamp when 3-minute pickup window started. */
  pickupTimerStartedAt?: string | null;
  /** Pickup window budget in seconds (default 180). */
  pickupTimerBudgetSeconds?: number;
  /** Person ride: free OTP grace minutes from geo slab. */
  ridePickupWaitFreeMinutes?: number;
  /** Seconds from pickup window start to picked up (set on pickup). */
  pickupDurationSeconds?: number | null;
  /** Kitchen prep deadline + delay inputs for rider delay UI. */
  prepReadyByAt?: string | null;
  acceptedAt?: string | null;
  preparingAt?: string | null;
  preparationTimeMinutes?: number | null;
  prepDelayMinutes?: number | null;
  /** True when rider marked reached customer (drop). */
  atCustomer?: boolean;
  customerName?: string | null;
  customerPhone?: string | null;
  customerPrimaryName?: string | null;
  customerPrimaryPhone?: string | null;
  customerAlternateName?: string | null;
  customerAlternatePhone?: string | null;
  /** Server-masked display phones (rider call sheet). */
  customerPhoneMasked?: string | null;
  customerPrimaryPhoneMasked?: string | null;
  customerAlternatePhoneMasked?: string | null;
  pickupAddressGeocoded?: string;
  dropAddressGeocoded?: string;
  /** Line items for pickup verification screen. */
  foodItems?: RiderFoodOrderItem[];
  deliveryInstructions?: string | null;
  requiresUtensils?: boolean;
  restaurantPhone?: string | null;
  /** True when rider submitted or skipped merchant pickup feedback. */
  merchantFeedbackSubmitted?: boolean;
  /** True when rider submitted or skipped customer delivery feedback. */
  customerFeedbackSubmitted?: boolean;
  /** orders_core.payment_method — online, cod, upi, etc. */
  paymentMethod?: string | null;
  /** orders_core.payment_status — paid, pending, etc. */
  paymentStatus?: string | null;
  /**
   * Parcel cash/COD collection point: `pickup` | `drop`.
   * Null when prepaid/online (nothing to collect).
   */
  payAt?: "pickup" | "drop" | null;
  /** True once rider recorded cash collection for this parcel/ride. */
  cashCollected?: boolean;
  /** Parcel receiver name (drop contact). */
  receiverName?: string | null;
  /** Customer amount due after discounts (₹). Not rider earning. */
  customerPayable?: number;
  /** True only when customer still owes a collectible fare. */
  paymentRequired?: boolean;
  /** Admin released rider while customer fare still due. */
  adminRiderPaymentClearedAt?: string | null;
  /** Delivered ride: customer fare unpaid — earnings not yet in wallet/ledger. */
  walletCreditPending?: boolean;
  /** Average rider feedback rating for this customer (1–5). */
  customerRating?: number | null;
  /** Customer saved-address door / building photo for reach-customer. */
  dropAddressImageUrl?: string | null;
  /** Merchant pickup location photo — not the store marketing banner. */
  storeImageUrl?: string | null;
  /** Person ride: passenger's star rating for this trip (1–5). */
  passengerRating?: number | null;
  /** Admin/dashboard cancellation penalty debited from rider wallet. */
  cancellationPenaltyApplied?: boolean;
  cancellationPenaltyAmount?: number | null;
  /** Who cancelled — customer | rider | admin | system (from orders_ride / OCR). */
  cancelledByType?: string | null;
};

export type RiderFoodOrderItem = {
  name: string;
  quantity: number;
  variantName?: string | null;
};

export type RiderGpsPayload = { lat?: number; lng?: number };

export type RiderDeliveryVerifyPayload = RiderGpsPayload & {
  deliveryImageUrl?: string;
  deliveryImageR2Key?: string;
};

export type RiderPickupVerifyPayload = RiderGpsPayload & {
  deviceTimestamp?: string;
  pickupImageUrl?: string;
  pickupImageR2Key?: string;
};

async function riderDistanceAtMilestone(
  riderId: number,
  orderCorePk: number,
  gps?: RiderGpsPayload
): Promise<RiderDistanceSnapshot | undefined> {
  const snap = await resolveRiderOrderDistanceSnapshot(riderId, orderCorePk, gps);
  return snap ?? undefined;
}

function throwDispatchError(error: unknown): never {
  if (error instanceof RiderDispatchIneligibleError) {
    throw Object.assign(new Error(error.message), { statusCode: error.statusCode });
  }
  throw error;
}

function orderRefWhere(orderRef: string) {
  const { isNumericId, orderIdNum } = parseOrderRefParam(orderRef);
  if (isNumericId) {
    return eq(ordersCore.id, orderIdNum);
  }
  return or(eq(ordersCore.orderId, orderRef), eq(ordersCore.formattedOrderId, orderRef));
}

function parseCoord(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function estimateRiderEarning(fare: unknown, riderEarning: unknown): number {
  const direct = Number(riderEarning);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const fareNum = Number(fare);
  if (Number.isFinite(fareNum) && fareNum > 0) return Math.round(fareNum * 0.82);
  return 0;
}

function parseBillingAmount(snapshot: unknown, keys: string[]): number {
  if (snapshot == null || typeof snapshot !== "object") return 0;
  const obj = snapshot as Record<string, unknown>;
  for (const key of keys) {
    const n = Number(obj[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function resolveRiderDeliveryFee(row: {
  riderEarning: string | null;
  fareAmount: string | null;
  billingSnapshot?: unknown;
}): number {
  return resolveRiderOrderEarnings(row).baseEarning;
}

function resolveCustomerTipAmount(tipAmount: unknown): number {
  const tip = Number(tipAmount);
  return Number.isFinite(tip) && tip > 0 ? Math.round(tip) : 0;
}

type RideRow = {
  orderId: string | null;
  formattedOrderId: string | null;
  pickupAddressRaw: string;
  pickupAddressNormalized?: string | null;
  pickupLat: string;
  pickupLon: string;
  pickupAddressGeocoded?: string | null;
  dropAddressRaw: string;
  dropLat: string;
  dropLon: string;
  dropAddressGeocoded?: string | null;
  currentStatus?: string | null;
  distanceKm: string | null;
  riderEarning: string | null;
  fareAmount: string | null;
  grandTotal: string | null;
  createdAt: Date;
  rideType: string | null;
  estimatedFare: string | null;
  searchExpiresAt: Date | null;
  customerTipAmount?: string | null;
  higherDispatchPriority?: boolean | null;
  passengerName?: string | null;
  passengerPhone?: string | null;
  customerFullName?: string | null;
  customerPrimaryMobile?: string | null;
  /** orders_core contact fields — last-resort name when passenger/profile are empty */
  deliveryPrimaryContactName?: string | null;
  alternateContactName?: string | null;
  pickupOtpVerifiedAt?: Date | null;
  /** orders_ride.pickup_address / drop_address — preferred over core raw lat/lng text */
  ridePickupAddress?: string | null;
  rideDropAddress?: string | null;
  stop1Address?: string | null;
  stop1Lat?: string | null;
  stop1Lon?: string | null;
  stop2Address?: string | null;
  stop2Lat?: string | null;
  stop2Lon?: string | null;
  checkoutMetadata?: unknown;
  billingSnapshot?: unknown;
  acceptPayoutSnapshot?: unknown;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  tipAmount?: string | null;
  adminRiderPaymentClearedAt?: Date | null;
};

const RIDE_STOP_SELECT = {
  stop1Address: ordersRide.stop1Address,
  stop1Lat: ordersRide.stop1Lat,
  stop1Lon: ordersRide.stop1Lon,
  stop2Address: ordersRide.stop2Address,
  stop2Lat: ordersRide.stop2Lat,
  stop2Lon: ordersRide.stop2Lon,
};

function rideStopsFromRow(row: RideRow): { address: string; lat: number; lng: number }[] {
  const out: { address: string; lat: number; lng: number }[] = [];
  const push = (address?: string | null, lat?: string | null, lon?: string | null) => {
    const addr = address?.trim();
    if (!addr) return;
    out.push({
      address: addr,
      lat: parseCoord(lat ?? "0"),
      lng: parseCoord(lon ?? "0"),
    });
  };
  push(row.stop1Address, row.stop1Lat, row.stop1Lon);
  push(row.stop2Address, row.stop2Lat, row.stop2Lon);
  return out;
}

function resolveRideCustomer(row: RideRow): { name: string | null; phone: string | null } {
  const name =
    row.passengerName?.trim() ||
    row.customerFullName?.trim() ||
    row.deliveryPrimaryContactName?.trim() ||
    row.alternateContactName?.trim() ||
    null;
  const phone = row.passengerPhone?.trim() || row.customerPrimaryMobile?.trim() || null;
  return { name, phone };
}

function maskRiderContactPhone(phone: string | null | undefined): string | null {
  const trimmed = phone?.trim();
  if (!trimmed) return null;
  return maskOrderContactPhone(trimmed);
}

function withMaskedCustomerPhones(summary: RiderOrderSummary): RiderOrderSummary {
  return {
    ...summary,
    customerPhoneMasked: maskRiderContactPhone(summary.customerPhone),
    customerPrimaryPhoneMasked: maskRiderContactPhone(summary.customerPrimaryPhone),
    customerAlternatePhoneMasked: maskRiderContactPhone(summary.customerAlternatePhone),
  };
}

function resolveRideStoredTripKm(row: {
  distanceKm: string | null;
  checkoutMetadata?: unknown;
}): number | undefined {
  const fromBooking = rideTripDistanceFromCheckoutMetadata(row.checkoutMetadata);
  if (fromBooking != null) return fromBooking;
  const fromCore = row.distanceKm != null ? Number(row.distanceKm) : undefined;
  return roundRideTripDistanceKm(fromCore);
}

function enrichOrderDistances(
  order: RiderOrderSummary,
  riderLat: number | null,
  riderLng: number | null
): RiderOrderSummary {
  const pickupLat = parseCoord(order.pickup.lat);
  const pickupLng = parseCoord(order.pickup.lng);
  const dropLat = parseCoord(order.delivery.lat);
  const dropLng = parseCoord(order.delivery.lng);

  // Live rider→pickup is only meaningful before the drop leg. After pickup /
  // at customer / delivered, GPS is near drop so that leg ≈ trip and would
  // inflate totalDistanceKm to ~2× trip.
  const pastPickup =
    order.status === "picked_up" ||
    order.status === "in_transit" ||
    order.status === "delivered" ||
    order.atCustomer === true ||
    order.rideStarted === true;

  const pickupDistanceKm =
    !pastPickup && riderLat != null && riderLng != null && pickupLat && pickupLng
      ? haversineDistanceMeters(riderLat, riderLng, pickupLat, pickupLng) / 1000
      : undefined;

  // Prefer booking-time trip km already on the summary (checkout metadata /
  // orders_core.distanceKm). Haversine pickup→drop is last resort only —
  // it understates road distance vs what the customer was quoted.
  const tripDistanceKm =
    order.category === "ride"
      ? roundRideTripDistanceKm(order.tripDistanceKm ?? order.distanceKm)
      : roundRideTripDistanceKm(order.tripDistanceKm ?? order.distanceKm) ??
        (pickupLat && pickupLng && dropLat && dropLng
          ? Math.round(
              (haversineDistanceMeters(pickupLat, pickupLng, dropLat, dropLng) / 1000) * 10
            ) / 10
          : undefined);

  const totalDistanceKm =
    pickupDistanceKm != null && tripDistanceKm != null
      ? Math.round((pickupDistanceKm + tripDistanceKm) * 10) / 10
      : tripDistanceKm ?? pickupDistanceKm;

  return {
    ...order,
    pickupDistanceKm,
    tripDistanceKm,
    totalDistanceKm,
    distanceKm: tripDistanceKm ?? order.distanceKm,
  };
}

function attachSettlementBreakdown(
  summary: RiderOrderSummary,
  billingSnapshot?: unknown,
  acceptPayoutSnapshot?: unknown,
  ledgerTotal?: number | null
): RiderOrderSummary {
  const existing = readRiderSettlementBreakdown(billingSnapshot);
  if (existing) {
    return {
      ...summary,
      settlementBreakdown: toRiderSettlementBreakdownDto(existing),
    };
  }
  const dto = buildAndDtoFromSnapshots({
    billingSnapshot,
    acceptPayoutSnapshot,
    walletCreditedAmount: ledgerTotal ?? summary.totalEarning ?? 0,
    tipAmount: summary.customerTipAmount,
  });
  if (!dto) return summary;
  return { ...summary, settlementBreakdown: dto };
}

function applyRidePayoutSnapshot(
  summary: RiderOrderSummary,
  billingSnapshot?: unknown,
  acceptPayoutSnapshot?: unknown,
  ledgerTotal?: number | null
): RiderOrderSummary {
  const snap = resolveRideRiderPayoutForDisplay({
    billingSnapshot,
    acceptPayoutSnapshot,
  });
  const withSnap = !snap
    ? summary
    : (() => {
        const distancePatch =
          snap.tripDistanceKm != null
            ? {
                pickupDistanceKm: snap.pickupDistanceKm,
                tripDistanceKm: snap.tripDistanceKm,
                totalDistanceKm: snap.totalDistanceKm,
                distanceKm: snap.tripDistanceKm,
              }
            : {};
        return {
          ...summary,
          ...distancePatch,
          baseEarning: snap.baseEarning,
          waitingEarning: snap.waitingEarning > 0 ? snap.waitingEarning : undefined,
          surgeEarning: snap.surgeEarning > 0 ? snap.surgeEarning : undefined,
          appliedSurges: snap.appliedSurges.length > 0 ? snap.appliedSurges : undefined,
          estimatedEarning: snap.totalEarning,
          totalEarning: snap.totalEarning,
        };
      })();
  return attachSettlementBreakdown(
    withSnap,
    billingSnapshot,
    acceptPayoutSnapshot,
    ledgerTotal
  );
}

function mapRideRow(row: RideRow, ledgerTotal?: number | null): RiderOrderSummary {
  const fare = row.estimatedFare ?? row.grandTotal ?? row.fareAmount;
  let earnings = resolveRiderOrderEarnings(
    {
      riderEarning: row.riderEarning,
      fareAmount: row.fareAmount,
      tipAmount: row.customerTipAmount ?? row.tipAmount ?? null,
      billingSnapshot: row.billingSnapshot,
    },
    ledgerTotal
  );

  // Pending dispatch: never surface customer fare as rider earning.
  // Rider Fare Engine v3.0 (applyGeoSlabRiderEarnings) fills the real payout.
  const hasFrozenPayout =
    (ledgerTotal != null && ledgerTotal > 0) ||
    (Number.isFinite(Number(row.riderEarning)) && Number(row.riderEarning) > 0);
  if (!hasFrozenPayout) {
    const tipRounded = resolveCustomerTipAmount(row.customerTipAmount ?? row.tipAmount);
    earnings = {
      baseEarning: 0,
      customerTipAmount: tipRounded > 0 ? tipRounded : undefined,
      totalEarning: tipRounded,
      estimatedEarning: 0,
    };
  } else if (earnings.totalEarning <= 0) {
    const tipRounded = resolveCustomerTipAmount(row.customerTipAmount);
    earnings = {
      baseEarning: 0,
      customerTipAmount: tipRounded > 0 ? tipRounded : undefined,
      totalEarning: tipRounded,
      estimatedEarning: 0,
    };
  }

  const addressLabels = rideAddressLabelsFromCheckoutMetadata(row.checkoutMetadata);
  const bookingTripKm = resolveRideStoredTripKm(row);
  const canonicalId = row.orderId?.trim() || row.formattedOrderId?.trim() || "";
  const payment = resolveOrderPaymentFields(row);
  const customerPayable = resolvePersonRideCustomerPayable({
    grandTotal: row.grandTotal,
    checkoutMetadata: row.checkoutMetadata,
    billingSnapshot: row.billingSnapshot,
  });
  const paymentRequired = isRideFareAwaitingCustomerPayment({
    paymentStatus: payment.paymentStatus,
    customerPayable,
  });
  const customer = resolveRideCustomer(row);
  const rideStops = rideStopsFromRow(row);
  const mapped: RiderOrderSummary = {
    id: canonicalId,
    status: "pending",
    category: "ride",
    pickup: {
      address: resolveRideAddressDisplayLabel({
        label: addressLabels.pickupLabel,
        fullAddress: addressLabels.pickupFullAddress,
        fallbacks: [row.ridePickupAddress, row.pickupAddressGeocoded, row.pickupAddressRaw],
        defaultLabel: "Pickup",
      }),
      lat: parseCoord(row.pickupLat),
      lng: parseCoord(row.pickupLon),
    },
    delivery: {
      address: resolveRideAddressDisplayLabel({
        label: addressLabels.dropLabel,
        fullAddress: addressLabels.dropFullAddress,
        fallbacks: [row.rideDropAddress, row.dropAddressGeocoded, row.dropAddressRaw],
        defaultLabel: "Drop location",
      }),
      lat: parseCoord(row.dropLat),
      lng: parseCoord(row.dropLon),
    },
    distanceKm: bookingTripKm,
    tripDistanceKm: bookingTripKm,
    baseEarning: earnings.baseEarning,
    customerTipAmount: earnings.customerTipAmount,
    totalEarning: earnings.totalEarning,
    estimatedEarning: earnings.estimatedEarning,
    higherDispatchPriority: row.higherDispatchPriority === true,
    createdAt: row.createdAt.toISOString(),
    acceptDeadlineAt: row.searchExpiresAt?.toISOString?.() ?? undefined,
    rideType: row.rideType ?? undefined,
    formattedOrderId: row.formattedOrderId,
    customerName: customer.name,
    customerPhone: customer.phone,
    pickupAddressGeocoded: row.pickupAddressGeocoded?.trim() || undefined,
    dropAddressGeocoded: row.dropAddressGeocoded?.trim() || undefined,
    ...(rideStops.length > 0 ? { stops: rideStops } : {}),
    paymentMethod: payment.paymentMethod,
    paymentStatus: payment.paymentStatus,
    customerPayable,
    paymentRequired,
    adminRiderPaymentClearedAt: row.adminRiderPaymentClearedAt
      ? row.adminRiderPaymentClearedAt instanceof Date
        ? row.adminRiderPaymentClearedAt.toISOString()
        : String(row.adminRiderPaymentClearedAt)
      : undefined,
  };
  return withMaskedCustomerPhones(
    applyRidePayoutSnapshot(
      mapped,
      row.billingSnapshot,
      row.acceptPayoutSnapshot,
      ledgerTotal
    )
  );
}

type FoodRow = {
  orderId: string | null;
  formattedOrderId: string | null;
  pickupAddressRaw: string;
  pickupAddressNormalized?: string | null;
  pickupLat: string;
  pickupLon: string;
  pickupAddressGeocoded?: string | null;
  dropAddressRaw: string;
  dropLat: string;
  dropLon: string;
  dropAddressGeocoded?: string | null;
  distanceKm: string | null;
  riderEarning: string | null;
  fareAmount: string | null;
  grandTotal: string | null;
  tipAmount: string | null;
  billingSnapshot: unknown;
  createdAt: Date;
  restaurantName: string | null;
  foodItemsCount: number | null;
  customerName: string | null;
  customerPhone: string | null;
  alternateContactName?: string | null;
  alternateContactPhone?: string | null;
  deliveryPrimaryContactName?: string | null;
  deliveryPrimaryContactPhone?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
};

function resolveOrderPaymentFields(row: {
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  billingSnapshot?: unknown;
}): { paymentMethod: string | null; paymentStatus: string | null } {
  let paymentMethod = row.paymentMethod?.trim() || null;
  let paymentStatus = row.paymentStatus?.trim() || null;
  if (row.billingSnapshot && typeof row.billingSnapshot === "object") {
    const snap = row.billingSnapshot as Record<string, unknown>;
    if (!paymentMethod) {
      const fromSnap =
        typeof snap.paymentMethod === "string"
          ? snap.paymentMethod
          : typeof snap.payment_method === "string"
            ? snap.payment_method
            : null;
      if (fromSnap?.trim()) paymentMethod = fromSnap.trim();
    }
    if (!paymentStatus) {
      const fromSnap =
        typeof snap.paymentStatus === "string"
          ? snap.paymentStatus
          : typeof snap.payment_status === "string"
            ? snap.payment_status
            : null;
      if (fromSnap?.trim()) paymentStatus = fromSnap.trim();
    }
  }
  return { paymentMethod, paymentStatus };
}

function mapFoodRow(row: FoodRow, ledgerTotal?: number | null): RiderOrderSummary {
  const payment = resolveOrderPaymentFields(row);
  let earnings = resolveRiderOrderEarnings(row, ledgerTotal);
  const hasFrozenPayout =
    (ledgerTotal != null && ledgerTotal > 0) ||
    (Number.isFinite(Number(row.riderEarning)) && Number(row.riderEarning) > 0);
  if (!hasFrozenPayout) {
    const tipRounded = resolveCustomerTipAmount(row.tipAmount);
    earnings = {
      baseEarning: 0,
      customerTipAmount: tipRounded > 0 ? tipRounded : undefined,
      totalEarning: tipRounded,
      estimatedEarning: 0,
    };
  }
  const canonicalId = row.orderId?.trim() || row.formattedOrderId?.trim() || "";
  const pickupPin = resolvePickupCoordinates(
    row.pickupLat,
    row.pickupLon,
    row.pickupAddressGeocoded
  );
  const dropPin = resolveDropCoordinates(row.dropLat, row.dropLon, row.dropAddressGeocoded);
  const contacts = resolveRiderCustomerContactFields({
    foodCustomerName: row.customerName,
    foodCustomerPhone: row.customerPhone,
    alternate: row,
  });
  const mapped: RiderOrderSummary = {
    id: canonicalId,
    status: "pending",
    category: "food",
    pickup: {
      address: resolveHumanAddressLabel(
        [row.pickupAddressNormalized, row.pickupAddressRaw, row.restaurantName],
        "Restaurant pickup"
      ),
      lat: pickupPin?.lat ?? 0,
      lng: pickupPin?.lng ?? 0,
    },
    delivery: {
      address: row.dropAddressRaw?.trim() || "Delivery location",
      lat: dropPin?.lat ?? 0,
      lng: dropPin?.lng ?? 0,
    },
    distanceKm: row.distanceKm != null ? Number(row.distanceKm) : undefined,
    estimatedEarning: earnings.estimatedEarning,
    baseEarning: earnings.baseEarning,
    customerTipAmount: earnings.customerTipAmount,
    totalEarning: earnings.totalEarning,
    merchantName: row.restaurantName,
    itemCount: row.foodItemsCount ?? undefined,
    createdAt: row.createdAt.toISOString(),
    formattedOrderId: row.formattedOrderId,
    customerName: contacts.customerName,
    customerPhone: contacts.customerPhone,
    customerPrimaryName: contacts.customerPrimaryName,
    customerPrimaryPhone: contacts.customerPrimaryPhone,
    customerAlternateName: contacts.customerAlternateName,
    customerAlternatePhone: contacts.customerAlternatePhone,
    pickupAddressGeocoded: row.pickupAddressGeocoded?.trim() || undefined,
    dropAddressGeocoded: row.dropAddressGeocoded?.trim() || undefined,
    paymentMethod: payment.paymentMethod,
    paymentStatus: payment.paymentStatus,
  };
  const withSnapshot = applyRidePayoutSnapshot(
    mapped,
    row.billingSnapshot,
    undefined,
    ledgerTotal
  );
  if (ledgerTotal != null && ledgerTotal > 0) {
    return withMaskedCustomerPhones({
      ...withSnapshot,
      totalEarning: ledgerTotal,
      estimatedEarning: ledgerTotal,
    });
  }
  return withMaskedCustomerPhones(withSnapshot);
}

type FoodRowWithStatus = FoodRow & {
  status?: string | null;
  currentStatus?: string | null;
  foodStatus?: string | null;
  riderReachedPickupAt?: Date | string | null;
  pickupWaitSeconds?: number | null;
  pickupTimerStartedAt?: Date | string | null;
  pickupDurationSeconds?: number | null;
  preparedAt?: Date | string | null;
  acceptedAt?: Date | string | null;
  preparingAt?: Date | string | null;
  prepReadyByAt?: Date | string | null;
  preparationTimeMinutes?: number | null;
  prepDelayMinutes?: number | null;
};

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  const t = new Date(String(value)).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function attachFoodPrepTiming(
  summary: RiderOrderSummary,
  row: Pick<
    FoodRowWithStatus,
    | "acceptedAt"
    | "preparingAt"
    | "prepReadyByAt"
    | "preparationTimeMinutes"
    | "prepDelayMinutes"
  >
): RiderOrderSummary {
  return {
    ...summary,
    acceptedAt: toIsoOrNull(row.acceptedAt),
    preparingAt: toIsoOrNull(row.preparingAt),
    prepReadyByAt: toIsoOrNull(row.prepReadyByAt),
    preparationTimeMinutes:
      row.preparationTimeMinutes != null ? Number(row.preparationTimeMinutes) : null,
    prepDelayMinutes: row.prepDelayMinutes != null ? Number(row.prepDelayMinutes) : null,
  };
}

const FOOD_PICKUP_TIMER_BUDGET_SECONDS = 180;

function resolvePickupTimerStartedAtIso(
  riderReachedAt: string | null,
  preparedAt: Date | string | null | undefined,
  storedTimerStartedAt: Date | string | null | undefined,
  merchantReady: boolean
): string | null {
  const stored = toIsoOrNull(storedTimerStartedAt);
  if (stored) return stored;
  if (!merchantReady || !riderReachedAt) return null;
  const reachedMs = new Date(riderReachedAt).getTime();
  if (!Number.isFinite(reachedMs)) return null;
  const preparedIso = toIsoOrNull(preparedAt);
  const preparedMs = preparedIso ? new Date(preparedIso).getTime() : reachedMs;
  const startMs = Math.max(
    reachedMs,
    Number.isFinite(preparedMs) ? preparedMs : reachedMs
  );
  return new Date(startMs).toISOString();
}

function attachFoodPickupWait(
  summary: RiderOrderSummary,
  riderReachedPickupAt?: Date | string | null,
  storedPickupWaitSeconds?: number | null,
  pickupTimerStartedAt?: Date | string | null,
  pickupDurationSeconds?: number | null,
  preparedAt?: Date | string | null
): RiderOrderSummary {
  const startedAt = toIsoOrNull(riderReachedPickupAt);
  const preparedIso = toIsoOrNull(preparedAt);
  const timerStartedAt = resolvePickupTimerStartedAtIso(
    startedAt,
    preparedAt,
    pickupTimerStartedAt,
    !!summary.merchantOrderReady
  );

  if (!startedAt) {
    return {
      ...summary,
      ...(preparedIso ? { preparedAt: preparedIso } : {}),
    };
  }

  const waitFinalized = storedPickupWaitSeconds != null;
  const stillWaiting =
    !waitFinalized && !timerStartedAt && !summary.merchantOrderReady;

  return {
    ...summary,
    ...(preparedIso ? { preparedAt: preparedIso } : {}),
    pickupWaitStartedAt: startedAt,
    pickupWaitSeconds: waitFinalized
      ? Math.max(0, Number(storedPickupWaitSeconds) || 0)
      : stillWaiting
        ? null
        : storedPickupWaitSeconds,
    pickupWaitFinalized: waitFinalized,
    ...(timerStartedAt
      ? {
          pickupTimerStartedAt: timerStartedAt,
          pickupTimerBudgetSeconds: FOOD_PICKUP_TIMER_BUDGET_SECONDS,
        }
      : {}),
    ...(pickupDurationSeconds != null
      ? { pickupDurationSeconds: Math.max(0, Number(pickupDurationSeconds) || 0) }
      : {}),
  };
}

type RidePickupWaitRow = {
  checkoutMetadata?: unknown;
  pickupLat?: unknown;
  pickupLon?: unknown;
  rideType?: string | null;
  riderReachedPickupAt?: Date | string | null;
  pickupWaitSeconds?: number | null;
  pickupOtpVerifiedAt?: Date | string | null;
};

async function loadPassengerRatingForOrder(
  db: ReturnType<typeof getDb>,
  coreOrderPk: number
): Promise<number | null> {
  const [row] = await db
    .select({
      serviceRating: merchantStoreRatings.serviceRating,
      rating: merchantStoreRatings.rating,
    })
    .from(merchantStoreRatings)
    .where(eq(merchantStoreRatings.orderId, coreOrderPk))
    .limit(1);
  const raw =
    row?.serviceRating != null && Number(row.serviceRating) >= 1
      ? Number(row.serviceRating)
      : row?.rating != null && Number(row.rating) >= 1
        ? Number(row.rating)
        : null;
  if (raw != null && Number.isFinite(raw) && raw >= 1 && raw <= 5) {
    return Math.round(raw);
  }
  return null;
}

async function enrichRideOrderSummary(
  summary: RiderOrderSummary,
  row: RidePickupWaitRow
): Promise<RiderOrderSummary> {
  if (summary.category !== "ride") return summary;
  const waitConfig = await resolveRidePickupWaitingConfig({
    checkoutMetadata: row.checkoutMetadata,
    pickupLat: Number(row.pickupLat),
    pickupLng: Number(row.pickupLon),
    rideType: row.rideType,
  });
  return attachRidePickupWaitFields(summary, {
    riderReachedPickupAt: row.riderReachedPickupAt,
    pickupWaitSeconds: row.pickupWaitSeconds,
    pickupOtpVerifiedAt: row.pickupOtpVerifiedAt,
    pickupWaitFreeMinutes: waitConfig.freeMinutes,
    pickupWaitingChargePerMin: waitConfig.chargePerMin,
    pickupWaitingMaxCharge: waitConfig.maxCharge,
  });
}

async function loadRiderFoodOrderItems(
  db: ReturnType<typeof getDb>,
  coreOrderPk: number,
  itemsJson: unknown
): Promise<RiderFoodOrderItem[]> {
  const coreItems = await db
    .select({
      itemName: ordersCoreItems.itemName,
      quantity: ordersCoreItems.quantity,
      variantName: ordersCoreItems.variantName,
    })
    .from(ordersCoreItems)
    .where(eq(ordersCoreItems.orderId, String(coreOrderPk)));

  if (coreItems.length > 0) {
    return coreItems.map((i) => ({
      name: i.itemName?.trim() || "Item",
      quantity: Math.max(1, Number(i.quantity) || 1),
      variantName: i.variantName?.trim() || null,
    }));
  }

  const fromJson = buildCustomerOrderDetailItemsFromJson(
    Array.isArray(itemsJson) ? (itemsJson as Parameters<typeof buildCustomerOrderDetailItemsFromJson>[0]) : null
  );
  return fromJson.map((i) => ({
    name: i.name,
    quantity: i.quantity,
    variantName: i.variantName,
  }));
}

function resolveFoodWorkflowMilestones(
  activeAssignment: ActiveRiderAssignmentMilestones | null | undefined,
  row: FoodRowWithStatus,
  coreSt: string,
  currentSt: string,
  foodSt: string
): {
  atPickup: boolean;
  rideStarted: boolean;
  atCustomer: boolean;
  delivered: boolean;
  pickupWaitReachedAt: Date | string | null;
} {
  const orderReachedAt = toIsoOrNull(row.riderReachedPickupAt);
  const reachedMerchant =
    activeAssignment?.reachedMerchantAt != null ||
    orderReachedAt != null ||
    coreSt === "reached_store" ||
    currentSt === "RIDER_AT_PICKUP";

  const pickedUp =
    activeAssignment?.pickedUpAt != null ||
    (row.pickupDurationSeconds != null &&
      Number.isFinite(Number(row.pickupDurationSeconds)));

  const reachedCustomer =
    activeAssignment?.reachedCustomerAt != null || currentSt === "REACHED_CUSTOMER";
  const delivered =
    activeAssignment?.deliveredAt != null ||
    coreSt === "delivered" ||
    foodSt === "DELIVERED";

  const pickupWaitReachedAt =
    activeAssignment?.reachedMerchantAt ?? row.riderReachedPickupAt ?? null;

  return {
    atPickup: reachedMerchant && !pickedUp,
    rideStarted: pickedUp && !delivered,
    atCustomer: reachedCustomer && !delivered,
    delivered,
    pickupWaitReachedAt,
  };
}

async function withFoodLocationMedia(
  summary: RiderOrderSummary,
  row: {
    orderId?: string | null;
    customerId?: number | null;
    merchantStoreId?: number | null;
    dropLat?: string | number | null;
    dropLon?: string | number | null;
  }
): Promise<RiderOrderSummary> {
  const orderId = summary.id?.trim() || row.orderId?.trim() || "";
  if (!orderId) return summary;
  try {
    const media = await loadRiderOrderLocationMedia({
      orderId,
      customerId: row.customerId != null ? Number(row.customerId) : null,
      merchantStoreId: row.merchantStoreId != null ? Number(row.merchantStoreId) : null,
      dropLat: row.dropLat != null ? Number(row.dropLat) : null,
      dropLon: row.dropLon != null ? Number(row.dropLon) : null,
    });
    return { ...summary, ...media };
  } catch (err) {
    console.warn("[rider-media] attach failed", orderId, (err as Error).message);
    return summary;
  }
}

function mapFoodRowWithStatus(
  row: FoodRowWithStatus,
  ledgerTotal?: number | null,
  riderAssignmentStatus?: string | null,
  activeAssignment?: ActiveRiderAssignmentMilestones | null
): RiderOrderSummary {
  const base = mapFoodRow(row, ledgerTotal);
  const coreSt = String(row.status ?? "accepted");
  const foodSt = String(row.foodStatus ?? "").trim().toUpperCase();
  const currentSt = String(row.currentStatus ?? "").trim().toUpperCase();
  const merchantOrderReady = isMerchantFoodOrderReady(foodSt);

  let atPickup: boolean;
  let rideStarted: boolean;
  let atCustomer: boolean;
  let status: RiderOrderSummary["status"];

  if (activeAssignment != null) {
    const workflow = resolveFoodWorkflowMilestones(
      activeAssignment,
      row,
      coreSt,
      currentSt,
      foodSt
    );
    atPickup = workflow.atPickup;
    rideStarted = workflow.rideStarted;
    atCustomer = workflow.atCustomer;

    if (workflow.delivered) {
      status = "delivered";
    } else if (
      coreSt === "cancelled" ||
      foodSt === "CANCELLED" ||
      foodSt === "RTO" ||
      currentSt === "CANCELLED"
    ) {
      status = "cancelled";
    } else if (rideStarted) {
      status = "in_transit";
    } else {
      status = "assigned";
    }
  } else {
    atPickup = coreSt === "reached_store" || currentSt === "RIDER_AT_PICKUP";
    /** Rider left restaurant with order — not merchant/dashboard "Dispatch Ready" alone. */
    const foodPickedUp =
      foodSt === "OUT_FOR_DELIVERY" ||
      currentSt === "OUT_FOR_DELIVERY" ||
      currentSt === "DISPATCHED" ||
      currentSt === "IN_TRANSIT" ||
      coreSt === "in_transit";
    atCustomer = currentSt === "REACHED_CUSTOMER";
    rideStarted =
      foodPickedUp && coreSt !== "delivered" && foodSt !== "DELIVERED";
    status = "assigned";
    if (coreSt === "delivered" || foodSt === "DELIVERED") status = "delivered";
    else if (
      coreSt === "cancelled" ||
      foodSt === "CANCELLED" ||
      foodSt === "RTO" ||
      currentSt === "CANCELLED"
    ) {
      status = "cancelled";
    } else if (rideStarted) status = "in_transit";
  }

  status = applyRiderAssignmentHistoryStatus(
    status,
    riderAssignmentStatus ?? activeAssignment?.assignmentStatus
  );

  const workflowPickupWaitReachedAt =
    activeAssignment != null
      ? resolveFoodWorkflowMilestones(activeAssignment, row, coreSt, currentSt, foodSt)
          .pickupWaitReachedAt
      : row.riderReachedPickupAt;
  const pickupWaitReachedAt = workflowPickupWaitReachedAt;
  const pickupDurationSeconds = activeAssignment
    ? activeAssignment.pickedUpAt != null
      ? row.pickupDurationSeconds
      : null
    : row.pickupDurationSeconds;
  const pickupWaitSeconds = activeAssignment
    ? activeAssignment.pickedUpAt != null
      ? row.pickupWaitSeconds
      : null
    : row.pickupWaitSeconds;
  const pickupTimerStartedAt = activeAssignment
    ? activeAssignment.pickedUpAt != null
      ? null
      : row.pickupTimerStartedAt
    : row.pickupTimerStartedAt;

  return attachFoodPrepTiming(
    attachFoodPickupWait(
      {
        ...base,
        atPickup,
        rideStarted,
        atCustomer,
        status,
        foodOrderStatus: foodSt || null,
        merchantOrderReady,
        pickupAcknowledged: activeAssignment?.pickupAcknowledged === true,
        pickupAcknowledgedAt: toIsoOrNull(activeAssignment?.pickupAcknowledgedAt ?? null),
      },
      pickupWaitReachedAt,
      pickupWaitSeconds,
      pickupTimerStartedAt,
      pickupDurationSeconds,
      row.preparedAt
    ),
    row
  );
}

async function mapFoodRowForActiveRider(
  dbOrTx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0] | ReturnType<typeof getDb>,
  row: FoodRowWithStatus,
  riderId: number,
  orderCorePk: number,
  ledgerTotal?: number | null
): Promise<RiderOrderSummary> {
  const activeAssignment = await loadActiveRiderAssignmentMilestones(
    dbOrTx,
    orderCorePk,
    riderId
  );
  return mapFoodRowWithStatus(row, ledgerTotal, null, activeAssignment);
}

type ParcelRowWithStatus = ParcelRow & {
  status?: string | null;
  currentStatus?: string | null;
  pickupOtpVerifiedAt?: Date | string | null;
};

function mapParcelRowWithStatus(
  row: ParcelRowWithStatus,
  ledgerTotal?: number | null,
  riderAssignmentStatus?: string | null
): RiderOrderSummary {
  const base = mapParcelRow(row, ledgerTotal);
  const coreSt = String(row.status ?? "accepted");
  const currentSt = String(row.currentStatus ?? "").trim().toUpperCase();
  const atPickup = coreSt === "reached_store" || currentSt === "RIDER_AT_PICKUP";
  // Only core pickup/in-transit means the parcel left pickup.
  // Accept used to set currentStatus=OUT_FOR_DELIVERY while status stayed "accepted",
  // which incorrectly flipped the rider UI to the drop leg.
  const rideStarted = coreSt === "picked_up" || coreSt === "in_transit";
  // Required so Reach-drop slide advances to delivery OTP (same as food/ride mappers).
  const atCustomer =
    currentSt === "REACHED_CUSTOMER" &&
    coreSt !== "delivered" &&
    coreSt !== "cancelled";
  const pickupOtpVerified = row.pickupOtpVerifiedAt != null || rideStarted;
  let status: RiderOrderSummary["status"] = "assigned";
  if (coreSt === "delivered") status = "delivered";
  else if (coreSt === "cancelled") status = "cancelled";
  else if (rideStarted) status = "in_transit";
  status = applyRiderAssignmentHistoryStatus(status, riderAssignmentStatus);
  return { ...base, atPickup, rideStarted, atCustomer, pickupOtpVerified, status };
}

type ParcelRow = {
  orderId: string | null;
  formattedOrderId: string | null;
  pickupAddressRaw: string;
  pickupAddressNormalized?: string | null;
  pickupAddressGeocoded?: string | null;
  pickupLat: string;
  pickupLon: string;
  dropAddressRaw: string;
  dropAddressNormalized?: string | null;
  dropAddressGeocoded?: string | null;
  dropLat: string;
  dropLon: string;
  distanceKm: string | null;
  checkoutMetadata?: unknown;
  riderEarning: string | null;
  fareAmount: string | null;
  grandTotal: string | null;
  tipAmount: string | null;
  billingSnapshot: unknown;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  createdAt: Date;
  senderName?: string | null;
  senderMobile?: string | null;
  receiverName?: string | null;
  receiverMobile?: string | null;
  /** orders_parcel.pickup_label / pickup_address — booking-time street text. */
  parcelPickupLabel?: string | null;
  parcelPickupAddress?: string | null;
  parcelDropLabel?: string | null;
  parcelDropAddress?: string | null;
  parcelPayAt?: string | null;
  parcelPaymentMethod?: string | null;
  cashCollectedAt?: Date | null;
  deliveryPrimaryContactName?: string | null;
  deliveryPrimaryContactPhone?: string | null;
  alternateContactName?: string | null;
  customerFullName?: string | null;
  customerPrimaryMobile?: string | null;
};

/** Shared address/payment columns for every parcel order select → mapParcelRow. */
const PARCEL_ADDRESS_SELECT = {
  pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
  dropAddressNormalized: ordersCore.dropAddressNormalized,
  dropAddressGeocoded: ordersCore.dropAddressGeocoded,
  checkoutMetadata: ordersCore.checkoutMetadata,
  parcelPickupLabel: ordersParcel.pickupLabel,
  parcelPickupAddress: ordersParcel.pickupAddress,
  parcelDropLabel: ordersParcel.dropLabel,
  parcelDropAddress: ordersParcel.dropAddress,
} as const;

function resolveParcelStopAddress(args: {
  label?: string | null;
  parcelAddress?: string | null;
  coreRaw?: string | null;
  coreNormalized?: string | null;
  geocoded?: string | null;
  metaLabel?: string | null;
  metaFull?: string | null;
  lat?: unknown;
  lon?: unknown;
  defaultLabel: string;
}): string {
  const resolved = resolveRideAddressDisplayLabel({
    label: args.metaLabel ?? args.label ?? args.coreNormalized,
    fullAddress: args.metaFull ?? args.parcelAddress ?? args.coreRaw,
    fallbacks: [
      args.parcelAddress,
      args.metaFull,
      args.geocoded,
      args.coreRaw,
      args.coreNormalized,
      args.label,
      args.metaLabel,
    ],
    defaultLabel: args.defaultLabel,
  });
  // Never leave the rider with a useless "Pickup"/"Delivery location" when we
  // at least have coordinates (common when customer used "Current location").
  if (
    resolved === args.defaultLabel ||
    isGenericRideLocationLabel(resolved)
  ) {
    const lat = parseCoord(args.lat);
    const lon = parseCoord(args.lon);
    if (lat !== 0 || lon !== 0) {
      return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    }
  }
  return resolved;
}

function normalizeParcelPayAt(raw: string | null | undefined): "pickup" | "drop" | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "pickup" || v === "drop") return v;
  return null;
}

function mapParcelRow(row: ParcelRow, ledgerTotal?: number | null): RiderOrderSummary {
  const payment = resolveOrderPaymentFields({
    ...row,
    paymentMethod: row.parcelPaymentMethod?.trim() || row.paymentMethod,
  });
  let earnings = resolveRiderOrderEarnings(row, ledgerTotal);
  const hasFrozenPayout =
    (ledgerTotal != null && ledgerTotal > 0) ||
    (Number.isFinite(Number(row.riderEarning)) && Number(row.riderEarning) > 0);
  if (!hasFrozenPayout) {
    const tipRounded = resolveCustomerTipAmount(row.tipAmount);
    earnings = {
      baseEarning: 0,
      customerTipAmount: tipRounded > 0 ? tipRounded : undefined,
      totalEarning: tipRounded,
      estimatedEarning: 0,
    };
  }
  const canonicalId = row.orderId?.trim() || row.formattedOrderId?.trim() || "";
  const customerName =
    row.senderName?.trim() ||
    row.deliveryPrimaryContactName?.trim() ||
    row.customerFullName?.trim() ||
    row.alternateContactName?.trim() ||
    null;
  const receiverName = row.receiverName?.trim() || null;
  const senderPhone =
    row.senderMobile?.trim() ||
    row.customerPrimaryMobile?.trim() ||
    null;
  const receiverPhone =
    row.receiverMobile?.trim() ||
    row.deliveryPrimaryContactPhone?.trim() ||
    null;
  const method = (payment.paymentMethod || "").toLowerCase();
  const isCash =
    method === "cash" || method === "cod" || method.includes("cod") || method.includes("cash");
  const payAtConfigured = normalizeParcelPayAt(row.parcelPayAt);
  // Prefer explicit pay_at; for cash/COD default to pickup when unset.
  const payAt = payAtConfigured ?? (isCash ? "pickup" : null);
  // SSOT = placement billing final_amount → grandTotal; never slab-only fareAmount first.
  // A ₹0 grand total confirmed by the snapshot is a free (offer) parcel — payable 0,
  // nothing to collect — not a reason to fall back to the raw fare.
  const parcelPayable = resolveParcelCustomerPayable({
    grandTotal: row.grandTotal,
    fareAmount: row.fareAmount,
    billingSnapshot: row.billingSnapshot,
  });
  // Keep paise (e.g. 48.38) so rider drop/collect UI matches what customer paid.
  const customerPayable =
    parcelPayable.payable > 0 ? parcelPayable.payable : parcelPayable.free ? 0 : undefined;
  const paymentCompleted = ["paid", "completed", "captured"].includes(
    String(payment.paymentStatus ?? "")
      .trim()
      .toLowerCase()
  );
  const fareCollected = row.cashCollectedAt != null || paymentCompleted;
  // Prefer booking-time road km from checkout metadata (same as customer fare),
  // not a later haversine fallback that understates trip vs customer UI.
  const bookingTripKm =
    rideTripDistanceFromCheckoutMetadata(row.checkoutMetadata) ??
    roundRideTripDistanceKm(
      row.distanceKm != null && Number.isFinite(Number(row.distanceKm))
        ? Number(row.distanceKm)
        : null
    );
  const addressLabels = rideAddressLabelsFromCheckoutMetadata(row.checkoutMetadata);
  const pickupAddress = resolveParcelStopAddress({
    label: row.parcelPickupLabel ?? row.pickupAddressNormalized,
    parcelAddress: row.parcelPickupAddress,
    coreRaw: row.pickupAddressRaw,
    coreNormalized: row.pickupAddressNormalized,
    geocoded: row.pickupAddressGeocoded,
    metaLabel: addressLabels.pickupLabel,
    metaFull: addressLabels.pickupFullAddress,
    lat: row.pickupLat,
    lon: row.pickupLon,
    defaultLabel: "Pickup",
  });
  const dropAddress = resolveParcelStopAddress({
    label: row.parcelDropLabel ?? row.dropAddressNormalized,
    parcelAddress: row.parcelDropAddress,
    coreRaw: row.dropAddressRaw,
    coreNormalized: row.dropAddressNormalized,
    geocoded: row.dropAddressGeocoded,
    metaLabel: addressLabels.dropLabel,
    metaFull: addressLabels.dropFullAddress,
    lat: row.dropLat,
    lon: row.dropLon,
    defaultLabel: "Delivery location",
  });
  const mapped: RiderOrderSummary = {
    id: canonicalId,
    status: "pending",
    category: "parcel",
    pickup: {
      address: pickupAddress,
      lat: parseCoord(row.pickupLat),
      lng: parseCoord(row.pickupLon),
    },
    delivery: {
      address: dropAddress,
      lat: parseCoord(row.dropLat),
      lng: parseCoord(row.dropLon),
    },
    distanceKm: bookingTripKm,
    tripDistanceKm: bookingTripKm,
    estimatedEarning: earnings.estimatedEarning,
    baseEarning: earnings.baseEarning,
    customerTipAmount: earnings.customerTipAmount,
    totalEarning: earnings.totalEarning,
    createdAt: row.createdAt.toISOString(),
    formattedOrderId: row.formattedOrderId,
    customerName,
    receiverName,
    /** Pickup dial — sender. */
    restaurantPhone: senderPhone,
    /** Drop dial — receiver. */
    customerPhone: receiverPhone,
    customerPrimaryPhone: receiverPhone,
    pickupAddressGeocoded: row.pickupAddressGeocoded?.trim() || undefined,
    dropAddressGeocoded: row.dropAddressGeocoded?.trim() || undefined,
    paymentMethod: payment.paymentMethod,
    paymentStatus: payment.paymentStatus,
    payAt,
    cashCollected: fareCollected,
    paymentRequired: isParcelFareCollectionRequired({
      payAt,
      cashCollectedAt: row.cashCollectedAt ?? null,
      paymentStatus: payment.paymentStatus ?? null,
      payable: parcelPayable,
    }),
    customerPayable,
  };
  return attachSettlementBreakdown(
    mapped,
    row.billingSnapshot,
    (row as ParcelRow & { acceptPayoutSnapshot?: unknown }).acceptPayoutSnapshot,
    ledgerTotal
  );
}

async function applyGeoSlabRiderEarnings(
  order: RiderOrderSummary,
  ctx: { riderId: number; riderLat: number | null; riderLng: number | null; orderCoreId: number },
  _rideCheckoutMetadata?: unknown
): Promise<RiderOrderSummary> {
  if (ctx.riderLat == null || ctx.riderLng == null) return order;
  // Rider fare CONSISTENCY (bug fix): the pool/offer LIST used to show a bare
  // percentage-of-customer-fare number (resolveOrderRiderPayoutBreakdown only), while the
  // dispatch offer push AND the delivery-time credit both reconcile the v3.2 pre/post legs
  // (company-funded, on top). That made the SAME order show a different amount on different
  // screens. Route this display through the SAME canonical resolver the offer push + credit
  // use, so offered == displayed == paid everywhere.
  const serviceType: DispatchServiceType =
    order.category === "ride" ? "person_ride" : order.category === "parcel" ? "parcel" : "food";
  try {
    const { buildDispatchOfferRiderEarnings } = await import(
      "../../lib/build-dispatch-offer-rider-earnings.js"
    );
    const pickupDistanceMeters = Math.max(0, Number(order.pickupDistanceKm ?? 0)) * 1000;
    const earnings = await buildDispatchOfferRiderEarnings({
      orderCoreId: ctx.orderCoreId,
      serviceType,
      riderId: ctx.riderId,
      riderLat: ctx.riderLat,
      riderLng: ctx.riderLng,
      pickupDistanceMeters,
    });
    if (!earnings || earnings.totalEarning <= 0) return order;
    return {
      ...order,
      baseEarning: earnings.baseEarning,
      waitingEarning: earnings.waitingEarning,
      surgeEarning: earnings.surgeEarning,
      appliedSurges: earnings.appliedSurges,
      customerTipAmount: earnings.customerTipAmount ?? order.customerTipAmount,
      // totalEarning already includes tip + legs + surge/incentive (see reconcileRiderLegs).
      estimatedEarning: earnings.totalEarning,
      totalEarning: earnings.totalEarning,
    };
  } catch (err) {
    console.warn("[dispatch] geo rider payout failed", order.id, (err as Error).message);
    return order;
  }
}

async function hydrateDispatchPoolOrder(
  entry: DispatchPoolOrderRow,
  riderLat: number | null,
  riderLng: number | null,
  riderId: number
): Promise<RiderOrderSummary | null> {
  const db = getDb();

  if (entry.serviceType === "person_ride") {
    const [row] = await db
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        checkoutMetadata: ordersCore.checkoutMetadata,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        customerTipAmount: ordersRide.customerTipAmount,
        higherDispatchPriority: ordersRide.higherDispatchPriority,
        ridePickupAddress: ordersRide.pickupAddress,
        rideDropAddress: ordersRide.dropAddress,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        ...RIDE_STOP_SELECT,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        alternateContactName: ordersCore.alternateContactName,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, entry.orderCoreId))
      .limit(1);
    if (!row?.orderId) return null;
    return applyGeoSlabRiderEarnings(
      enrichOrderDistances(mapRideRow(row as RideRow), riderLat, riderLng),
      { riderId, riderLat, riderLng, orderCoreId: entry.orderCoreId },
      row.checkoutMetadata
    );
  }

  if (entry.serviceType === "food") {
    const [row] = await db
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        createdAt: ordersCore.createdAt,
        restaurantName: ordersFood.restaurantName,
        foodItemsCount: ordersFood.foodItemsCount,
        customerName: ordersFood.customerName,
        customerPhone: ordersFood.customerPhone,
        alternateContactName: ordersCore.alternateContactName,
        alternateContactPhone: ordersCore.alternateContactPhone,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
        coreRiderId: ordersCore.riderId,
        foodRiderId: ordersFood.riderId,
        foodStatus: ordersFood.orderStatus,
        foodCancelledAt: ordersFood.cancelledAt,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(eq(ordersCore.id, entry.orderCoreId))
      .limit(1);
    if (!row?.orderId) return null;
    if (row.foodCancelledAt != null) return null;

    // Force Assignment keeps the current rider on the order until accept.
    // Normal pool hydration must skip assigned food orders — but the target
    // rider of a pending force offer must still see/accept it via poll.
    const hasAssignedRider = row.coreRiderId != null || row.foodRiderId != null;
    if (hasAssignedRider || !isFoodOrderDispatchable(row.foodStatus)) {
      try {
        const { getPendingForceAssignmentForRider } = await import(
          "../../lib/force-assignment.service.js"
        );
        const force = await getPendingForceAssignmentForRider(riderId);
        if (!force || force.orderCoreId !== entry.orderCoreId) return null;
      } catch {
        return null;
      }
    }

    return applyGeoSlabRiderEarnings(
      {
        ...enrichOrderDistances(mapFoodRow(row), riderLat, riderLng),
        // Preserve pool-row priority (Force Assignment inject sets this).
        higherDispatchPriority: entry.higherDispatchPriority === true,
      },
      { riderId, riderLat, riderLng, orderCoreId: entry.orderCoreId }
    );
  }

  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      senderName: ordersParcel.senderName,
      senderMobile: ordersParcel.senderMobile,
      receiverName: ordersParcel.receiverName,
      receiverMobile: ordersParcel.receiverMobile,
      parcelPayAt: ordersParcel.payAt,
      parcelPaymentMethod: ordersParcel.paymentMethod,
      cashCollectedAt: ordersParcel.cashCollectedAt,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      alternateContactName: ordersCore.alternateContactName,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
      ...PARCEL_ADDRESS_SELECT,
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(eq(ordersCore.id, entry.orderCoreId))
    .limit(1);
  if (!row?.orderId) return null;
  return applyGeoSlabRiderEarnings(
    enrichOrderDistances(mapParcelRow(row as ParcelRow), riderLat, riderLng),
    { riderId, riderLat, riderLng, orderCoreId: entry.orderCoreId }
  );
}

export async function getAvailableOrdersForRider(riderId: number): Promise<RiderOrderSummary[]> {
  const { isRiderSubscriptionDispatchBlocked } = await import(
    "../../lib/rider-subscription-wallet.js"
  );
  const subscriptionBlocked = await isRiderSubscriptionDispatchBlocked(riderId);

  const [pool, pending] = await Promise.all([
    subscriptionBlocked ? Promise.resolve([] as DispatchPoolOrderRow[]) : listDispatchPoolOrdersForRider(riderId),
    subscriptionBlocked
      ? (async () => {
          try {
            const { appendForceAssignmentPoolRow } = await import(
              "../../lib/force-assignment.service.js"
            );
            return await appendForceAssignmentPoolRow(riderId, []);
          } catch {
            return [] as DispatchPoolOrderRow[];
          }
        })()
      : listPendingDispatchPoolOrdersForRider(riderId),
  ]);

  const byId = new Map<number, DispatchPoolOrderRow>();
  for (const row of pool) byId.set(row.orderCoreId, row);
  for (const row of pending) {
    if (!byId.has(row.orderCoreId)) byId.set(row.orderCoreId, row);
  }
  const merged = [...byId.values()];
  if (merged.length === 0) return [];

  const ctx = await resolveRiderAssignmentContext(riderId, { skipAssignmentCheck: true });
  const lastKnown = ctx ? null : await loadRiderGpsLastKnown(riderId);
  // Never fall back to the order pickup as "rider GPS" — that forced TO PICKUP
  // to ~0.0 km even when the captain was elsewhere / GPS was stale.
  const gps = ctx
    ? { lat: ctx.lat, lng: ctx.lng }
    : lastKnown
      ? { lat: lastKnown.lat, lng: lastKnown.lng }
      : null;
  const riderLat = gps?.lat ?? null;
  const riderLng = gps?.lng ?? null;

  // Hydrate nearby offers concurrently (was sequential — stacked with the pool
  // scan and tripped available_orders_timeout → empty [] → no rides in the app).
  const HYDRATE_CONCURRENCY = 4;
  const summaries: RiderOrderSummary[] = [];
  let hydrateIdx = 0;
  const hydrateWorkers = Array.from(
    { length: Math.min(HYDRATE_CONCURRENCY, Math.max(1, merged.length)) },
    async () => {
      while (hydrateIdx < merged.length) {
        const entry = merged[hydrateIdx++];
        if (!entry) continue;
        try {
          const summary = await hydrateDispatchPoolOrder(entry, riderLat, riderLng, riderId);
          if (summary) summaries.push(summary);
        } catch (err) {
          console.warn(
            "[dispatch] hydrate available order failed",
            entry.orderId,
            (err as Error).message
          );
        }
      }
    }
  );
  await Promise.all(hydrateWorkers);
  return summaries;
}

export async function getPendingOffersForRider(riderId: number): Promise<RiderOrderSummary[]> {
  const { isRiderSubscriptionDispatchBlocked } = await import(
    "../../lib/rider-subscription-wallet.js"
  );
  const subscriptionBlocked = await isRiderSubscriptionDispatchBlocked(riderId);

  const pending = subscriptionBlocked
    ? await (async () => {
        try {
          const { appendForceAssignmentPoolRow } = await import(
            "../../lib/force-assignment.service.js"
          );
          return await appendForceAssignmentPoolRow(riderId, []);
        } catch {
          return [] as DispatchPoolOrderRow[];
        }
      })()
    : await listPendingDispatchPoolOrdersForRider(riderId);
  if (pending.length === 0) return [];

  // Do not fake rider GPS as the order pickup — that made TO PICKUP show 0.0 km.
  const gps = await loadRiderGpsLastKnown(riderId);
  const riderLat = gps?.lat ?? null;
  const riderLng = gps?.lng ?? null;

  const summaries: RiderOrderSummary[] = [];
  for (const entry of pending) {
    try {
      const summary = await hydrateDispatchPoolOrder(entry, riderLat, riderLng, riderId);
      if (summary) summaries.push(summary);
    } catch (err) {
      console.warn(
        "[dispatch] hydrate pending offer failed",
        entry.orderId,
        (err as Error).message
      );
    }
  }
  return summaries;
}

const ACTIVE_CORE_TERMINAL_STATUSES = ["delivered", "cancelled", "failed"] as const;
const ACTIVE_FOOD_TERMINAL_STATUSES = ["DELIVERED", "CANCELLED", "RTO"] as const;

export type RidePaymentHoldSummary = {
  orderId: string;
  formattedOrderId: string | null;
  totalEarning: number;
  passengerFare: number;
  completedAt: string;
};

/** Delivered rides where customer fare is unpaid and admin has not cleared rider hold. */
export async function getRidePaymentHoldsForRider(
  riderId: number
): Promise<RidePaymentHoldSummary[]> {
  const db = getDb();
  const rows = await db
    .select({
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      grandTotal: ordersCore.grandTotal,
      riderEarning: ordersCore.riderEarning,
      billingSnapshot: ordersCore.billingSnapshot,
      checkoutMetadata: ordersCore.checkoutMetadata,
      customerTipAmount: ordersRide.customerTipAmount,
      actualDeliveryTime: ordersCore.actualDeliveryTime,
      updatedAt: ordersCore.updatedAt,
      paymentStatus: ordersCore.paymentStatus,
    })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .where(
      and(
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "person_ride"),
        eq(ordersCore.status, "delivered"),
        isNull(ordersRide.adminRiderPaymentClearedAt)
      )
    )
    .orderBy(desc(ordersCore.updatedAt))
    .limit(5);

  return rows
    .filter((row) => {
      if (!row.orderId?.trim()) return false;
      const payable = resolvePersonRideCustomerPayable({
        grandTotal: row.grandTotal,
        checkoutMetadata: row.checkoutMetadata,
        billingSnapshot: row.billingSnapshot,
      });
      return isRideFareAwaitingCustomerPayment({
        paymentStatus: row.paymentStatus,
        customerPayable: payable,
      });
    })
    .map((row) => {
      const snap = readRideRiderPayoutSnapshot(row.billingSnapshot);
      const tip = Math.max(0, Number(row.customerTipAmount) || 0);
      const totalEarning =
        snap?.totalEarning ?? Math.round(Number(row.riderEarning) || 0) + tip;
      const at = row.actualDeliveryTime ?? row.updatedAt;
      return {
        orderId: row.orderId!.trim(),
        formattedOrderId: row.formattedOrderId?.trim() || null,
        totalEarning,
        passengerFare: Math.round(Number(row.grandTotal) || 0),
        completedAt: (at instanceof Date ? at : new Date(at)).toISOString(),
      };
    });
}

export async function getActiveOrdersForRider(riderId: number): Promise<RiderOrderSummary[]> {
  const db = getDb();

  const [rideRows, foodRows, parcelRows] = await Promise.all([
    db
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        checkoutMetadata: ordersCore.checkoutMetadata,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        riderReachedPickupAt: ordersRide.riderReachedPickupAt,
        pickupWaitSeconds: ordersRide.pickupWaitSeconds,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerTipAmount: ordersRide.customerTipAmount,
        higherDispatchPriority: ordersRide.higherDispatchPriority,
        ridePickupAddress: ordersRide.pickupAddress,
        rideDropAddress: ordersRide.dropAddress,
        ...RIDE_STOP_SELECT,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(
        and(
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          notInArray(ordersCore.status, [...ACTIVE_CORE_TERMINAL_STATUSES]),
          sql`${ordersRide.cancelledAt} IS NULL`
        )
      )
      .orderBy(desc(ordersCore.updatedAt))
      .limit(5),
    db
      .select({
        coreId: ordersCore.id,
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
        riderReachedPickupAt: ordersFood.riderReachedPickupAt,
        pickupWaitSeconds: ordersFood.pickupWaitSeconds,
        pickupTimerStartedAt: ordersFood.pickupTimerStartedAt,
        pickupDurationSeconds: ordersFood.pickupDurationSeconds,
        preparedAt: ordersFood.preparedAt,
        acceptedAt: ordersFood.acceptedAt,
        preparingAt: ordersFood.preparingAt,
        prepReadyByAt: ordersFood.prepReadyByAt,
        preparationTimeMinutes: ordersFood.preparationTimeMinutes,
        prepDelayMinutes: ordersFood.prepDelayMinutes,
        restaurantName: ordersFood.restaurantName,
        foodItemsCount: ordersFood.foodItemsCount,
        customerName: ordersFood.customerName,
        customerPhone: ordersFood.customerPhone,
        customerId: ordersCore.customerId,
        merchantStoreId: ordersCore.merchantStoreId,
        alternateContactName: ordersCore.alternateContactName,
        alternateContactPhone: ordersCore.alternateContactPhone,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(
        and(
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "food"),
          notInArray(ordersCore.status, [...ACTIVE_CORE_TERMINAL_STATUSES]),
          notInArray(ordersFood.orderStatus, [...ACTIVE_FOOD_TERMINAL_STATUSES]),
          sql`${ordersFood.cancelledAt} IS NULL`
        )
      )
      .orderBy(desc(ordersCore.updatedAt))
      .limit(5),
    db
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        paymentMethod: ordersCore.paymentMethod,
        paymentStatus: ordersCore.paymentStatus,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        senderName: ordersParcel.senderName,
        senderMobile: ordersParcel.senderMobile,
        receiverName: ordersParcel.receiverName,
        receiverMobile: ordersParcel.receiverMobile,
        parcelPayAt: ordersParcel.payAt,
        parcelPaymentMethod: ordersParcel.paymentMethod,
        cashCollectedAt: ordersParcel.cashCollectedAt,
        pickupOtpVerifiedAt: ordersParcel.pickupOtpVerifiedAt,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
        alternateContactName: ordersCore.alternateContactName,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
        ...PARCEL_ADDRESS_SELECT,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(
        and(
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "parcel"),
          notInArray(ordersCore.status, [...ACTIVE_CORE_TERMINAL_STATUSES])
        )
      )
      .orderBy(desc(ordersCore.updatedAt))
      .limit(5),
  ]);

  const foodCustomerIds = foodRows
    .map((r) => Number((r as { customerId?: unknown }).customerId))
    .filter((id) => Number.isFinite(id) && id > 0);
  let ratingByCustomer = new Map<number, number>();
  if (foodCustomerIds.length > 0) {
    const { loadCustomerAverageRatingsMap } = await import(
      "../../lib/customer-average-rating-for-rider.js"
    );
    ratingByCustomer = await loadCustomerAverageRatingsMap(foodCustomerIds);
  }

  const foodCoreIds = foodRows
    .map((r) => Number((r as { coreId?: unknown }).coreId))
    .filter((id) => Number.isFinite(id) && id > 0);
  const foodAssignmentMap = await loadActiveRiderAssignmentMilestonesForRider(
    db,
    riderId,
    foodCoreIds
  );

  const rideSummaries = await Promise.all(
    rideRows
      .filter((r) => r.orderId)
      .map((r) =>
        enrichRideOrderSummary(
          mapRideRowWithStatus(r as RideRow & { status?: string | null }, r.status),
          r
        )
      )
  );

  const foodSummaries = await Promise.all(
    foodRows.filter((r) => r.orderId).map(async (r) => {
      const coreId = Number((r as { coreId?: unknown }).coreId);
      const activeAssignment =
        Number.isFinite(coreId) && coreId > 0
          ? (foodAssignmentMap.get(coreId) ?? null)
          : null;
      const summary = mapFoodRowWithStatus(r, undefined, null, activeAssignment);
      const customerId = Number((r as { customerId?: unknown }).customerId);
      const rating = customerId > 0 ? ratingByCustomer.get(customerId) : undefined;
      const withRating = rating != null ? { ...summary, customerRating: rating } : summary;
      return withFoodLocationMedia(withRating, r);
    })
  );

  const summaries: RiderOrderSummary[] = [
    ...rideSummaries,
    ...foodSummaries,
    ...parcelRows.filter((r) => r.orderId).map((r) => mapParcelRowWithStatus(r)),
  ];

  return summaries.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export type RiderOrderHistoryCategory = "food" | "ride" | "parcel" | "all";

export type RiderOrderHistoryResult = {
  orders: RiderOrderSummary[];
  total: number;
  hasMore: boolean;
};

/** @deprecated Use RiderOrderHistoryResult */
export type RiderRideOrderHistoryResult = RiderOrderHistoryResult;

const HISTORY_CORE_TERMINAL = ["delivered", "cancelled", "failed"] as const;
const HISTORY_FOOD_TERMINAL = ["DELIVERED", "CANCELLED", "RTO"] as const;

function sqlRiderAssignmentEndedForHistory(riderId: number) {
  return sql`(
    EXISTS (
      SELECT 1
      FROM order_rider_assignments ora
      WHERE ora.order_core_id = ${ordersCore.id}
        AND ora.rider_id = ${riderId}
        AND (
          ora.assignment_status IN ('cancelled', 'unassigned')
          OR ora.cancelled_at IS NOT NULL
          OR ora.unassigned_at IS NOT NULL
          OR (ora.assignment_status = 'rejected' AND ora.accepted_at IS NOT NULL)
        )
    )
    OR EXISTS (
      SELECT 1
      FROM order_rider_ride_unassignments uru
      WHERE uru.order_core_id = ${ordersCore.id}
        AND uru.rider_id = ${riderId}
    )
  )`;
}

function sqlRiderAssignmentStatusForHistory(riderId: number) {
  return sql<string | null>`(
    SELECT ora.assignment_status::text
    FROM order_rider_assignments ora
    WHERE ora.order_core_id = ${ordersCore.id}
      AND ora.rider_id = ${riderId}
    ORDER BY ora.updated_at DESC, ora.id DESC
    LIMIT 1
  )`.as("rider_assignment_status");
}

function applyRiderAssignmentHistoryStatus(
  status: RiderOrderSummary["status"],
  riderAssignmentStatus?: string | null,
  riderRideUnassigned?: boolean
): RiderOrderSummary["status"] {
  if (status === "delivered") return status;
  if (riderRideUnassigned) return "cancelled";
  const assignSt = String(riderAssignmentStatus ?? "")
    .trim()
    .toLowerCase();
  if (assignSt === "cancelled" || assignSt === "unassigned" || assignSt === "rejected") {
    return "cancelled";
  }
  return status;
}

async function attachRiderOrderCancellationPenalty(
  summary: RiderOrderSummary,
  orderCorePk: number,
  riderId: number
): Promise<RiderOrderSummary> {
  if (summary.status !== "cancelled") return summary;

  let cancelledByType = summary.cancelledByType ?? null;
  let cancellationPenaltyApplied = summary.cancellationPenaltyApplied;
  let cancellationPenaltyAmount = summary.cancellationPenaltyAmount ?? null;

  try {
    const db = getDb();

    if (!cancelledByType) {
      const actorRows = await db.execute<{ cancelled_by_type: string | null }>(sql`
        SELECT COALESCE(
          NULLIF(BTRIM(r.cancelled_by_type), ''),
          NULLIF(BTRIM(p.cancelled_by_type), ''),
          NULLIF(BTRIM(c.cancelled_by), ''),
          NULLIF(BTRIM(f.cancelled_by_label), '')
        ) AS cancelled_by_type
        FROM orders_core c
        LEFT JOIN orders_ride r ON r.order_id = c.id
        LEFT JOIN orders_parcel p ON p.order_id = c.id
        LEFT JOIN orders_food f ON f.order_id = c.id
        WHERE c.id = ${orderCorePk}
        LIMIT 1
      `);
      cancelledByType =
        (actorRows as { cancelled_by_type: string | null }[])[0]?.cancelled_by_type?.trim() ||
        null;
    }

    const ocrRows = await db.execute<{
      penalty_applied: boolean | null;
      penalty_amount: string | null;
      cancelled_by_type: string | null;
    }>(sql`
      SELECT penalty_applied, penalty_amount::text, cancelled_by_type
      FROM order_cancellation_reasons
      WHERE order_id = ${orderCorePk}
      ORDER BY created_at DESC
      LIMIT 1
    `);
    const ocr = (
      ocrRows as {
        penalty_applied: boolean | null;
        penalty_amount: string | null;
        cancelled_by_type: string | null;
      }[]
    )[0];
    if (!cancelledByType && ocr?.cancelled_by_type?.trim()) {
      cancelledByType = ocr.cancelled_by_type.trim();
    }

    const fromReason =
      ocr?.penalty_amount != null && Number.isFinite(Number(ocr.penalty_amount))
        ? Number(ocr.penalty_amount)
        : null;
    if (fromReason != null && fromReason > 0) {
      return {
        ...summary,
        cancelledByType,
        cancellationPenaltyApplied: true,
        cancellationPenaltyAmount: fromReason,
      };
    }

    const ledgerRows = await db.execute<{ total: string | null }>(sql`
      SELECT COALESCE(SUM(amount), 0)::text AS total
      FROM wallet_ledger
      WHERE rider_id = ${riderId}
        AND direction = 'DEBIT'
        AND ref LIKE ${`rider_cancel_pen:${orderCorePk}:%`}
    `);
    const ledgerTotal = Number((ledgerRows as { total: string | null }[])[0]?.total ?? 0);
    if (Number.isFinite(ledgerTotal) && ledgerTotal > 0) {
      return {
        ...summary,
        cancelledByType,
        cancellationPenaltyApplied: true,
        cancellationPenaltyAmount: ledgerTotal,
      };
    }

    if (ocr?.penalty_applied === true) {
      return {
        ...summary,
        cancelledByType,
        cancellationPenaltyApplied: true,
        cancellationPenaltyAmount: null,
      };
    }
  } catch {
    /* optional tables */
  }

  if (cancelledByType || cancellationPenaltyApplied) {
    return {
      ...summary,
      ...(cancelledByType ? { cancelledByType } : {}),
      ...(cancellationPenaltyApplied ? { cancellationPenaltyApplied, cancellationPenaltyAmount } : {}),
    };
  }
  return summary;
}

export function parseRiderOrderHistoryCategory(
  raw?: string | null
): RiderOrderHistoryCategory {
  const v = String(raw ?? "all")
    .trim()
    .toLowerCase();
  if (v === "food") return "food";
  if (v === "parcel") return "parcel";
  if (v === "ride" || v === "person" || v === "person_ride") return "ride";
  return "all";
}

async function fetchPersonRideOrderHistory(
  riderId: number,
  limit: number,
  offset: number
): Promise<RiderOrderHistoryResult> {
  const db = getDb();

  const historyWhere = and(
    eq(ordersCore.orderType, "person_ride"),
    or(
      and(
        eq(ordersCore.riderId, riderId),
        or(
          inArray(ordersCore.status, [...HISTORY_CORE_TERMINAL]),
          sql`${ordersRide.cancelledAt} IS NOT NULL`
        )
      ),
      sqlRiderAssignmentEndedForHistory(riderId)
    )
  );

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .where(historyWhere);

  const total = Number(countRow?.count ?? 0);

  const rideRows = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      adminRiderPaymentClearedAt: ordersRide.adminRiderPaymentClearedAt,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      rideType: ordersRide.rideType,
      estimatedFare: ordersRide.estimatedFare,
      searchExpiresAt: ordersRide.searchExpiresAt,
      pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
      passengerName: ordersRide.passengerName,
      passengerPhone: ordersRide.passengerPhone,
      ridePickupAddress: ordersRide.pickupAddress,
      rideDropAddress: ordersRide.dropAddress,
      ...RIDE_STOP_SELECT,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
      riderAssignmentStatus: sqlRiderAssignmentStatusForHistory(riderId),
      riderRideUnassigned: sql<boolean>`EXISTS (
        SELECT 1
        FROM order_rider_ride_unassignments uru
        WHERE uru.order_core_id = ${ordersCore.id}
          AND uru.rider_id = ${riderId}
      )`.as("rider_ride_unassigned"),
    })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(historyWhere)
    .orderBy(desc(ordersCore.updatedAt))
    .limit(limit)
    .offset(offset);

  const coreIds = rideRows
    .map((r) => Number((r as { coreId?: unknown }).coreId))
    .filter((id) => Number.isFinite(id) && id > 0);
  const [ledgerMap, manualMap] = await Promise.all([
    fetchLedgerEarningsByCoreIds(riderId, coreIds),
    loadRiderOrderManualSettlements(riderId, coreIds),
  ]);

  const orders = rideRows
    .filter((r) => r.orderId)
    .map((r) => {
      const coreId = Number((r as { coreId?: unknown }).coreId);
      const auto = ledgerMap.get(coreId) ?? null;
      const mapped = mapRideRowWithStatus(
        {
          ...r,
          customerTipAmount: r.tipAmount,
          ridePickupAddress: r.ridePickupAddress,
          rideDropAddress: r.rideDropAddress,
          billingSnapshot: r.billingSnapshot,
          paymentMethod: r.paymentMethod,
          paymentStatus: r.paymentStatus,
          adminRiderPaymentClearedAt: r.adminRiderPaymentClearedAt,
        } as RideRow & {
          status?: string | null;
          pickupOtpVerifiedAt?: Date | null;
          currentStatus?: string | null;
        },
        r.status,
        r.currentStatus,
        auto,
        (r as { riderAssignmentStatus?: string | null }).riderAssignmentStatus,
        (r as { riderRideUnassigned?: boolean }).riderRideUnassigned === true
      );
      return applyRiderOrderManualSettlement(mapped, manualMap.get(coreId), auto);
    });

  return {
    orders,
    total,
    hasMore: offset + orders.length < total,
  };
}

async function fetchFoodOrderHistory(
  riderId: number,
  limit: number,
  offset: number
): Promise<RiderOrderHistoryResult> {
  const db = getDb();

  const historyWhere = and(
    eq(ordersCore.orderType, "food"),
    or(
      and(
        eq(ordersCore.riderId, riderId),
        or(
          inArray(ordersCore.status, [...HISTORY_CORE_TERMINAL]),
          inArray(ordersFood.orderStatus, [...HISTORY_FOOD_TERMINAL]),
          sql`${ordersFood.cancelledAt} IS NOT NULL`
        )
      ),
      sqlRiderAssignmentEndedForHistory(riderId)
    )
  );

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(historyWhere);

  const total = Number(countRow?.count ?? 0);

  const foodRows = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      foodStatus: ordersFood.orderStatus,
      restaurantName: ordersFood.restaurantName,
      foodItemsCount: ordersFood.foodItemsCount,
      customerName: ordersFood.customerName,
      customerPhone: ordersFood.customerPhone,
      alternateContactName: ordersCore.alternateContactName,
      alternateContactPhone: ordersCore.alternateContactPhone,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      riderAssignmentStatus: sqlRiderAssignmentStatusForHistory(riderId),
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(historyWhere)
    .orderBy(desc(ordersCore.updatedAt))
    .limit(limit)
    .offset(offset);

  const foodCoreIds = foodRows
    .map((r) => Number((r as { coreId?: unknown }).coreId))
    .filter((id) => Number.isFinite(id) && id > 0);
  const [foodLedgerMap, foodManualMap] = await Promise.all([
    fetchLedgerEarningsByCoreIds(riderId, foodCoreIds),
    loadRiderOrderManualSettlements(riderId, foodCoreIds),
  ]);

  const orders = foodRows
    .filter((r) => r.orderId)
    .map((r) => {
      const coreId = Number((r as { coreId?: unknown }).coreId);
      const auto = foodLedgerMap.get(coreId) ?? null;
      const mapped = mapFoodRowWithStatus(
        r as FoodRowWithStatus,
        auto,
        (r as { riderAssignmentStatus?: string | null }).riderAssignmentStatus
      );
      return applyRiderOrderManualSettlement(mapped, foodManualMap.get(coreId), auto);
    });

  return {
    orders,
    total,
    hasMore: offset + orders.length < total,
  };
}

async function fetchParcelOrderHistory(
  riderId: number,
  limit: number,
  offset: number
): Promise<RiderOrderHistoryResult> {
  const db = getDb();

  const historyWhere = and(
    eq(ordersCore.orderType, "parcel"),
    or(
      and(
        eq(ordersCore.riderId, riderId),
        inArray(ordersCore.status, [...HISTORY_CORE_TERMINAL])
      ),
      sqlRiderAssignmentEndedForHistory(riderId)
    )
  );

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .where(historyWhere);

  const total = Number(countRow?.count ?? 0);

  const parcelRows = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      riderAssignmentStatus: sqlRiderAssignmentStatusForHistory(riderId),
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .where(historyWhere)
    .orderBy(desc(ordersCore.updatedAt))
    .limit(limit)
    .offset(offset);

  const parcelCoreIds = parcelRows
    .map((r) => Number((r as { coreId?: unknown }).coreId))
    .filter((id) => Number.isFinite(id) && id > 0);
  const [parcelLedgerMap, parcelManualMap] = await Promise.all([
    fetchLedgerEarningsByCoreIds(riderId, parcelCoreIds),
    loadRiderOrderManualSettlements(riderId, parcelCoreIds),
  ]);

  const orders = parcelRows
    .filter((r) => r.orderId)
    .map((r) => {
      const coreId = Number((r as { coreId?: unknown }).coreId);
      const auto = parcelLedgerMap.get(coreId) ?? null;
      const mapped = mapParcelRowWithStatus(
        r as ParcelRowWithStatus,
        auto,
        (r as { riderAssignmentStatus?: string | null }).riderAssignmentStatus
      );
      return applyRiderOrderManualSettlement(mapped, parcelManualMap.get(coreId), auto);
    });

  return {
    orders,
    total,
    hasMore: offset + orders.length < total,
  };
}

/** Terminal orders for this rider (food, person ride, parcel) — newest first. */
export async function getOrderHistoryForRider(
  riderId: number,
  opts?: {
    limit?: number;
    offset?: number;
    category?: RiderOrderHistoryCategory;
  }
): Promise<RiderOrderHistoryResult> {
  const limit = Math.min(Math.max(opts?.limit ?? 30, 1), 100);
  const offset = Math.max(opts?.offset ?? 0, 0);
  const category = opts?.category ?? "all";

  if (category === "ride") {
    return fetchPersonRideOrderHistory(riderId, limit, offset);
  }
  if (category === "food") {
    return fetchFoodOrderHistory(riderId, limit, offset);
  }
  if (category === "parcel") {
    return fetchParcelOrderHistory(riderId, limit, offset);
  }

  const fetchCap = limit + offset;
  const [rides, foods, parcels] = await Promise.all([
    fetchPersonRideOrderHistory(riderId, fetchCap, 0),
    fetchFoodOrderHistory(riderId, fetchCap, 0),
    fetchParcelOrderHistory(riderId, fetchCap, 0),
  ]);

  const merged = [...rides.orders, ...foods.orders, ...parcels.orders].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  const orders = merged.slice(offset, offset + limit);
  const total = rides.total + foods.total + parcels.total;

  return {
    orders,
    total,
    hasMore: offset + orders.length < total,
  };
}

/** @deprecated Use getOrderHistoryForRider */
export async function getRideOrderHistoryForRider(
  riderId: number,
  opts?: { limit?: number; offset?: number }
): Promise<RiderOrderHistoryResult> {
  return getOrderHistoryForRider(riderId, { ...opts, category: "ride" });
}

async function loadRideSummaryForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary | null> {
  const db = getDb();
  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      rideType: ordersRide.rideType,
      estimatedFare: ordersRide.estimatedFare,
      searchExpiresAt: ordersRide.searchExpiresAt,
      pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
      passengerName: ordersRide.passengerName,
      passengerPhone: ordersRide.passengerPhone,
      ridePickupAddress: ordersRide.pickupAddress,
      rideDropAddress: ordersRide.dropAddress,
      ...RIDE_STOP_SELECT,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
    })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "person_ride"),
        eq(ordersCore.riderId, riderId)
      )
    )
    .limit(1);

  if (!row?.orderId) return null;
  return mapRideRowWithStatus(row as RideRow & { status?: string | null }, row.status);
}

/** Idempotent accept fallback when the rider owns the food order but it is briefly missing from actives. */
async function loadOwnedFoodSummaryForRider(
  riderId: number,
  orderCorePk: number
): Promise<RiderOrderSummary | null> {
  const db = getDb();
  const [row] = await db
    .select({
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      createdAt: ordersCore.createdAt,
      restaurantName: ordersFood.restaurantName,
      foodItemsCount: ordersFood.foodItemsCount,
      customerName: ordersFood.customerName,
      customerPhone: ordersFood.customerPhone,
      alternateContactName: ordersCore.alternateContactName,
      alternateContactPhone: ordersCore.alternateContactPhone,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(and(eq(ordersCore.id, orderCorePk), eq(ordersCore.riderId, riderId)))
    .limit(1);

  if (!row?.orderId) return null;
  return mapFoodRowForActiveRider(db, row, riderId, orderCorePk);
}

async function loadOwnedParcelSummaryForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary | null> {
  const db = getDb();
  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      senderName: ordersParcel.senderName,
      senderMobile: ordersParcel.senderMobile,
      receiverName: ordersParcel.receiverName,
      receiverMobile: ordersParcel.receiverMobile,
      parcelPayAt: ordersParcel.payAt,
      parcelPaymentMethod: ordersParcel.paymentMethod,
      cashCollectedAt: ordersParcel.cashCollectedAt,
      pickupOtpVerifiedAt: ordersParcel.pickupOtpVerifiedAt,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      alternateContactName: ordersCore.alternateContactName,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
      ...PARCEL_ADDRESS_SELECT,
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "parcel"),
        eq(ordersCore.riderId, riderId)
      )
    )
    .limit(1);

  if (!row?.orderId || row.coreId == null) return null;
  return mapParcelRowWithStatus(row, null, null);
}

function throwOrderAlreadyAssigned(args: {
  orderId: string;
  attemptedRiderId: number;
  winnerRiderId?: number | null;
}): never {
  console.info(
    "[dispatch] ORDER_ALREADY_ASSIGNED",
    JSON.stringify({
      order: args.orderId,
      winner: args.winnerRiderId ?? null,
      attempted_rider: args.attemptedRiderId,
    })
  );
  throw Object.assign(new Error("Order already assigned"), {
    statusCode: 409,
    code: "ORDER_ALREADY_ASSIGNED",
  });
}

function enqueueAcceptSideEffect(label: string, work: () => Promise<unknown>): void {
  void work().catch((err) => {
    console.warn(`[${label}] post-accept side effect failed:`, (err as Error)?.message ?? err);
  });
}

/**
 * Stamp first-mile pickup meters BEFORE freezing the accept payout snapshot.
 * Previously this raced with persist*AcceptPayoutSnapshot via a separate
 * fire-and-forget side effect, so offer/settle pickup km could diverge.
 */
async function stampAcceptPrePickupDistance(args: {
  serviceType: "food" | "parcel" | "person_ride";
  orderCoreId: number;
  riderId: number;
  pickupLat: unknown;
  pickupLon: unknown;
  checkoutMetadata?: unknown;
}): Promise<void> {
  const db = getDb();
  const gps = await loadRiderGpsLastKnown(args.riderId);
  if (!gps) return;
  const pickupLat = parseCoord(args.pickupLat);
  const pickupLon = parseCoord(args.pickupLon);
  const rideGeo =
    args.serviceType === "person_ride"
      ? rideGeoFromCheckoutMetadata(args.checkoutMetadata)
      : {};
  const allowance = await computePrePickupAllowanceForPickup(
    args.serviceType,
    gps.lat,
    gps.lng,
    pickupLat,
    pickupLon,
    {
      pincode: rideGeo.pickupPincode,
      state: rideGeo.pickupState,
      latitude: pickupLat,
      longitude: pickupLon,
    }
  ).catch(() => null);
  if (!allowance) return;
  await db
    .update(ordersCore)
    .set({
      riderPrePickupAllowance: String(allowance.amount),
      riderPickupDistanceMeters: allowance.pickupDistanceMeters,
      riderPrePickupFunding: allowance.funding,
      updatedAt: new Date(),
    })
    .where(eq(ordersCore.id, args.orderCoreId));
}

async function assertOfferStillClaimable(riderId: number, orderCoreId: number): Promise<void> {
  const [{ isOrderDispatchManualHold }, { isRiderExcludedFromOrderDispatch }] = await Promise.all([
    import("../../lib/order-dispatch-manual-hold.js"),
    import("../../lib/rider-dispatch-order-exclusion.js"),
  ]);
  const [hold, excluded] = await Promise.all([
    isOrderDispatchManualHold(orderCoreId),
    isRiderExcludedFromOrderDispatch(riderId, orderCoreId),
  ]);
  if (hold) {
    throw Object.assign(new Error("This order is waiting for admin assignment"), { statusCode: 409 });
  }
  if (excluded) {
    throw Object.assign(new Error("This order is no longer available to you"), { statusCode: 409 });
  }
}

export async function acceptOrderForRider(
  riderId: number,
  orderRef: string,
  opts?: { idempotencyKey?: string }
): Promise<RiderOrderSummary> {
  const startedAt = Date.now();
  const idempotencyKey = opts?.idempotencyKey?.trim() || "";
  console.info(
    "[dispatch] OFFER_ACCEPT_ATTEMPT",
    JSON.stringify({ order: orderRef, rider: riderId, idempotencyKey: idempotencyKey || null })
  );
  console.info(
    "[acceptOrderForRider] accept_request_received",
    JSON.stringify({ riderId, orderRef, t: startedAt })
  );

  const { isRiderSubscriptionDispatchBlockedReadOnly } = await import(
    "../../lib/rider-subscription-wallet.js"
  );
  if (await isRiderSubscriptionDispatchBlockedReadOnly(riderId)) {
    throw Object.assign(new Error("Subscription dues pending — clear outstanding balance to accept orders"), {
      statusCode: 403,
      code: "subscription_dispatch_blocked",
    });
  }
  const afterSubMs = Date.now() - startedAt;

  const db = getDb();
  const [meta] = await db
    .select({
      orderType: ordersCore.orderType,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
    })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!meta?.orderType) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }
  const afterMetaMs = Date.now() - startedAt;

  // Backend-authoritative eligibility at pickup (same engine as dispatch). Honors
  // RIDER_ELIGIBILITY_MODE: shadow logs, enforce throws 403, off skips.
  {
    const { assertRiderEligibleForOrderAccept } = await import(
      "../rider-eligibility/riderEligibility.service.js"
    );
    const pickupLat = meta.pickupLat != null ? Number(meta.pickupLat) : null;
    const pickupLng = meta.pickupLon != null ? Number(meta.pickupLon) : null;
    await assertRiderEligibleForOrderAccept({
      riderId,
      orderType: meta.orderType,
      pickupLat: Number.isFinite(pickupLat) ? pickupLat : null,
      pickupLng: Number.isFinite(pickupLng) ? pickupLng : null,
    });
  }

  // GAP-2 accept revalidation runs on the normal path (do not skip). Force-assign
  // returns earlier via acceptForceAssignmentForRider before GAP-2.
  let summary: RiderOrderSummary;
  if (meta.orderType === "food") {
    summary = await acceptFoodOrderForRider(riderId, orderRef);
  } else if (meta.orderType === "person_ride") {
    summary = await acceptRideOrderForRider(riderId, orderRef);
  } else if (meta.orderType === "parcel") {
    summary = await acceptParcelOrderForRider(riderId, orderRef);
  } else {
    throw Object.assign(new Error("Order type not supported for rider accept"), { statusCode: 409 });
  }

  const afterClaimMs = Date.now() - startedAt;
  console.info(
    "[acceptOrderForRider] accept_response_sent",
    JSON.stringify({
      riderId,
      orderRef,
      orderType: meta.orderType,
      subscriptionMs: afterSubMs,
      metaMs: afterMetaMs,
      claimMs: afterClaimMs,
    })
  );

  enqueueAcceptSideEffect("acceptOrderForRider:subscriptionSettle", async () => {
    const { autoSettleSubscriptionDuesFromEarnings, refreshRiderSubscriptionDispatchBlock } =
      await import("../../lib/rider-subscription-wallet.js");
    await autoSettleSubscriptionDuesFromEarnings(riderId);
    await refreshRiderSubscriptionDispatchBlock(riderId);
    const { maybeChargeDailySubscriptionOnFirstAccept } = await import(
      "../../lib/rider-subscription-accept-fee.js"
    );
    await maybeChargeDailySubscriptionOnFirstAccept(riderId);
  });

  if (idempotencyKey) {
    console.info(
      "[acceptOrderForRider] idempotent_accept",
      JSON.stringify({ riderId, orderRef, idempotencyKey, orderId: summary.id })
    );
  }

  return summary;
}

async function acceptFoodOrderForRider(
  riderId: number,
  orderRef: string,
  _opts?: { skipAcceptLocationRevalidation?: boolean }
): Promise<RiderOrderSummary> {
  const { acceptForceAssignmentForRider } = await import(
    "../../lib/force-assignment.service.js"
  );
  const forceHandled = await acceptForceAssignmentForRider(riderId, orderRef);
  if (forceHandled.handled) {
    const ownedSummary = await loadOwnedFoodSummaryForRider(
      riderId,
      forceHandled.orderCoreId
    );
    if (ownedSummary) return { ...ownedSummary, status: "assigned" };
    const actives = await getActiveOrdersForRider(riderId);
    const hit = actives.find(
      (o) =>
        o.id === forceHandled.summaryOrderId ||
        o.formattedOrderId?.trim() === orderRef.trim()
    );
    if (hit) return hit;
    throw Object.assign(new Error("Force Assignment completed but order summary missing"), {
      statusCode: 500,
    });
  }

  const db = getDb();
  const now = new Date();

  // Idempotent re-accept (retry after timeout) — do not 409 the winner.
  const [alreadyOwned] = await db
    .select({ id: ordersCore.id, orderId: ordersCore.orderId })
    .from(ordersCore)
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "food"),
        eq(ordersCore.riderId, riderId)
      )
    )
    .limit(1);
  if (alreadyOwned?.id) {
    const actives = await getActiveOrdersForRider(riderId);
    const hit = actives.find(
      (o) =>
        o.id === alreadyOwned.orderId?.trim() ||
        o.id === orderRef.trim() ||
        o.formattedOrderId?.trim() === orderRef.trim()
    );
    if (hit) return hit;
    // Owned but temporarily absent from actives list (e.g. status race) — never 409 the owner.
    const ownedSummary = await loadOwnedFoodSummaryForRider(riderId, alreadyOwned.id);
    if (ownedSummary) return { ...ownedSummary, status: "assigned" };
  }

  const dispatchableStatuses = [...(await fetchFoodDispatchableStatusesForFlow())];

  const [preCheck] = await db
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      foodStatus: ordersFood.orderStatus,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "food"),
        isNull(ordersCore.riderId),
        inArray(ordersFood.orderStatus, dispatchableStatuses),
        sql`${ordersFood.cancelledAt} IS NULL`
      )
    )
    .limit(1);

  if (!preCheck?.id || !preCheck.orderId) {
    const [existing] = await db
      .select({ id: ordersCore.id, orderId: ordersCore.orderId, riderId: ordersCore.riderId })
      .from(ordersCore)
      .where(and(orderRefWhere(orderRef), eq(ordersCore.orderType, "food")))
      .limit(1);
    if (existing?.riderId === riderId) {
      const ownedSummary = await loadOwnedFoodSummaryForRider(riderId, existing.id);
      if (ownedSummary) return { ...ownedSummary, status: "assigned" };
    }
    if (existing?.riderId) {
      throwOrderAlreadyAssigned({
        orderId: existing.orderId ?? orderRef,
        attemptedRiderId: riderId,
        winnerRiderId: existing.riderId,
      });
    }
    throw Object.assign(new Error("Order not available"), { statusCode: 409 });
  }

  const foodStatusAtAccept = String(preCheck.foodStatus ?? "").trim().toUpperCase();

  await assertOfferStillClaimable(riderId, preCheck.id);

  // GAP 2 — final location revalidation. The offer was validated at dispatch time; re-check the
  // rider's current location + pickup radius at the moment of accept so a stale / moved-away rider
  // cannot claim the order. Runs BEFORE the atomic claim; gated by RIDER_ACCEPT_REVALIDATE_MODE.
  {
    const { enforceRiderAcceptLocationRevalidation } = await import(
      "../../lib/rider-accept-location-guard.js"
    );
    await enforceRiderAcceptLocationRevalidation({
      riderId,
      orderCoreId: preCheck.id,
      serviceType: "food",
      pickupLat: preCheck.pickupLat,
      pickupLon: preCheck.pickupLon,
      skip: _opts?.skipAcceptLocationRevalidation,
    });
  }

  // §37–39 authoritative accept-time batch check — a busy rider can't accept an additional food
  // order that no longer batches safely (e.g. they picked up their first order after being offered
  // this one). Fail-open: idle riders and the flag-off case are no-ops.
  await assertBatchFeasibleAtAccept(riderId, "food", preCheck.id);

  const txStartedAt = Date.now();
  console.info(
    "[acceptFoodOrderForRider] accept_transaction_started",
    JSON.stringify({ riderId, orderCoreId: preCheck.id, t: txStartedAt })
  );

  const [riderProfile] = await db
    .select({ name: riders.name, mobile: riders.mobile })
    .from(riders)
    .where(eq(riders.id, riderId))
    .limit(1);

  const accepted = await db.transaction(async (tx) => {
    // §43 atomic capacity — serialise this rider's concurrent accepts and re-check the configured
    // limit BEFORE claiming, so two near-simultaneous accepts can never exceed the max.
    await assertRiderServiceCapacityInTx(tx, riderId, "food");
    // Claim FIRST — conditional UPDATE is the atomic lock (no unlocked re-select race window).
    const currentFoodStatus = String(foodStatusAtAccept).trim().toUpperCase();
    const readyNow = currentFoodStatus === "READY_FOR_PICKUP";
    const nextCoreStatus = readyNow ? "OUT_FOR_DELIVERY" : "RIDER_ASSIGNED";
    const nextFoodStatus = readyNow ? "OUT_FOR_DELIVERY" : currentFoodStatus;

    // W11-01: the claim re-checks the pre-check's availability rule atomically (rider-order-claim.ts).
    const updated = await claimFoodOrderForRider(tx, {
      orderCoreId: preCheck.id,
      riderId,
      dispatchableStatuses,
      currentStatus: readyNow ? "RIDER_ASSIGNED" : nextCoreStatus,
      now,
    });

    if (!updated?.id) {
      throwOrderAlreadyAssigned({
        orderId: preCheck.orderId ?? "",
        attemptedRiderId: riderId,
      });
    }

    await tx
      .update(ordersFood)
      .set({
        riderId,
        riderName: riderProfile?.name ?? null,
        riderPhone: riderProfile?.mobile ?? null,
        orderStatus: nextFoodStatus,
        riderReachedPickupAt: null,
        pickupDurationSeconds: null,
        pickupTimerStartedAt: null,
        pickupWaitSeconds: null,
        ...(readyNow ? { dispatchedAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(ordersFood.orderId, updated.id));

    await recordFoodRiderAssignedTimeline(tx, {
      orderCorePk: updated.id,
      previousStatus: currentFoodStatus,
      riderId,
      riderName: riderProfile?.name ?? null,
      statusMessage: readyNow
        ? "Rider accepted food delivery"
        : "Delivery partner assigned",
      occurredAt: now,
    });

    const orderIdText = (updated.orderId ?? preCheck.orderId ?? "").trim();
    await recordRiderOrderAccepted(tx, {
      orderCorePk: updated.id,
      orderIdText,
      riderId,
      serviceType: "food",
      occurredAt: now,
      riderName: riderProfile?.name ?? null,
      riderMobile: riderProfile?.mobile ?? null,
    });

    const [row] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        createdAt: ordersCore.createdAt,
        restaurantName: ordersFood.restaurantName,
        foodItemsCount: ordersFood.foodItemsCount,
        customerName: ordersFood.customerName,
        customerPhone: ordersFood.customerPhone,
        alternateContactName: ordersCore.alternateContactName,
        alternateContactPhone: ordersCore.alternateContactPhone,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(eq(ordersCore.id, updated.id))
      .limit(1);

    if (!row?.orderId) throw new Error("Accepted order missing");
    return mapFoodRow(row);
  });
  console.info(
    "[acceptFoodOrderForRider] accept_transaction_completed",
    JSON.stringify({
      riderId,
      orderCoreId: preCheck.id,
      txMs: Date.now() - txStartedAt,
    })
  );

  const orderIdText = preCheck.orderId.trim();
  console.info(
    "[dispatch] ORDER_CLAIM_SUCCESS",
    JSON.stringify({ order: orderIdText, rider: riderId })
  );
  // Return HTTP 200 immediately after DB claim — finalize (wave stop / lose-offer
  // cancels / audits) must not hold the accept response past the rider client timeout.
  enqueueAcceptSideEffect("acceptFoodOrderForRider:finalizeClaim", () =>
    finalizeWinningDispatchClaim({
      orderCoreId: preCheck.id,
      orderId: orderIdText,
      winnerRiderId: riderId,
      serviceType: "food",
      occurredAt: now,
    })
  );

  void (async () => {
    try {
      await stampAcceptPrePickupDistance({
        serviceType: "food",
        orderCoreId: preCheck.id,
        riderId,
        pickupLat: preCheck.pickupLat,
        pickupLon: preCheck.pickupLon,
      });
      const ctx = await resolveRiderAssignmentContext(riderId, { skipAssignmentCheck: true });
      // Capture MX/CX at accept for Assigned timeline box (outside claim TX).
      await backfillAcceptTimelineDistances({
        orderCorePk: preCheck.id,
        riderId,
        explicitGps: ctx ? { lat: ctx.lat, lng: ctx.lng } : undefined,
      });
      if (!ctx) {
        await persistFoodRiderAcceptPayoutSnapshot(preCheck.id, riderId);
        return;
      }
      const withDistances = await attachRiderOrderDistanceBreakdown(
        riderId,
        preCheck.id,
        accepted
      );
      const withEarnings = await applyGeoSlabRiderEarnings(withDistances, {
        riderId,
        riderLat: ctx.lat,
        riderLng: ctx.lng,
        orderCoreId: preCheck.id,
      });
      await persistRideRiderPayoutFromSummary(preCheck.id, {
        baseEarning: withEarnings.baseEarning,
        waitingEarning: withEarnings.waitingEarning,
        surgeEarning: withEarnings.surgeEarning,
        appliedSurges: withEarnings.appliedSurges,
        totalEarning: withEarnings.totalEarning,
        estimatedEarning: withEarnings.estimatedEarning,
        customerTipAmount: withEarnings.customerTipAmount,
        pickupDistanceKm: withEarnings.pickupDistanceKm,
        tripDistanceKm: withEarnings.tripDistanceKm,
        totalDistanceKm: withEarnings.totalDistanceKm,
      });
    } catch (err) {
      console.warn("[acceptFoodOrderForRider] payout snapshot failed:", err);
      await persistFoodRiderAcceptPayoutSnapshot(preCheck.id, riderId).catch(() => {});
    }
  })();

  noteRiderOrderLocationMilestone(riderId, accepted.id, "accepted");

  void (async () => {
    const riderName = String(riderProfile?.name ?? "").trim() || "Your rider";
    const merchantName = String(accepted.merchantName ?? "").trim() || null;
    if (foodStatusAtAccept === "READY_FOR_PICKUP") {
      await notifyCustomerFoodLifecycle({
        orderIdText,
        templateCode: "ORDER_OUT_FOR_DELIVERY",
        riderId,
        riderName,
        merchantName,
      });
    } else {
      await notifyCustomerFoodLifecycle({
        orderIdText,
        templateCode: "ORDER_RIDER_ASSIGNED",
        riderId,
        riderName,
        merchantName,
      });
    }
  })();

  void (async () => {
    try {
      const sql = getSql();
      const rows = await sql`
        SELECT
          f.id AS food_id,
          f.merchant_store_id,
          COALESCE(f.formatted_order_id, c.formatted_order_id, c.order_id) AS display_id
        FROM orders_food f
        INNER JOIN orders_core c ON c.id = f.order_id
        WHERE c.id = ${preCheck.id}
        LIMIT 1
      `;
      const meta = rows[0] as
        | {
            food_id?: number | string;
            merchant_store_id?: number;
            display_id?: string | null;
          }
        | undefined;
      const storeId = Number(meta?.merchant_store_id);
      if (!Number.isFinite(storeId) || storeId < 1) return;
      const foodOrderId =
        meta?.food_id != null && /^\d+$/.test(String(meta.food_id))
          ? Number(meta.food_id)
          : null;
      await notifyMerchantRiderAssigned(sql, {
        storeId,
        displayOrderId: String(meta?.display_id ?? orderIdText).trim() || orderIdText,
        riderName: String(riderProfile?.name ?? "").trim() || "Rider",
        foodOrderId,
      });
    } catch (err) {
      console.warn(
        "[acceptFoodOrderForRider] merchant rider-assigned notify failed",
        (err as Error).message
      );
    }
  })();

  return { ...accepted, status: "assigned" };
}

async function acceptParcelOrderForRider(
  riderId: number,
  orderRef: string,
  _opts?: { skipAcceptLocationRevalidation?: boolean }
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();

  // Idempotent re-accept (retry after timeout / flaky network) — do not 409 the winner.
  const alreadyOwned = await loadOwnedParcelSummaryForRider(riderId, orderRef);
  if (alreadyOwned) {
    return { ...alreadyOwned, status: "assigned" };
  }

  const [preCheck] = await db
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      currentStatus: ordersCore.currentStatus,
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "parcel"),
        isNull(ordersCore.riderId),
        inArray(ordersCore.currentStatus, [...PARCEL_CLAIMABLE_CURRENT_STATUSES])
      )
    )
    .limit(1);

  if (!preCheck?.id || !preCheck.orderId) {
    throw Object.assign(new Error("Order not available"), { statusCode: 409 });
  }

  await assertOfferStillClaimable(riderId, preCheck.id);

  // GAP 2 — final location revalidation at accept (parcel), before the atomic claim.
  {
    const { enforceRiderAcceptLocationRevalidation } = await import(
      "../../lib/rider-accept-location-guard.js"
    );
    await enforceRiderAcceptLocationRevalidation({
      riderId,
      orderCoreId: preCheck.id,
      serviceType: "parcel",
      pickupLat: preCheck.pickupLat,
      pickupLon: preCheck.pickupLon,
      skip: _opts?.skipAcceptLocationRevalidation,
    });
  }

  // §37–39 authoritative accept-time batch check (fail-open; idle / flag-off = no-op).
  await assertBatchFeasibleAtAccept(riderId, "parcel", preCheck.id);

  const previousStatus = String(preCheck.currentStatus ?? "SEARCHING_RIDER");

  const accepted = await db.transaction(async (tx) => {
    // §43 atomic capacity — serialise + re-check before claiming.
    await assertRiderServiceCapacityInTx(tx, riderId, "parcel");
    const [existing] = await tx
      .select({ id: ordersCore.id, orderId: ordersCore.orderId })
      .from(ordersCore)
      .where(and(eq(ordersCore.id, preCheck.id), isNull(ordersCore.riderId)))
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Order not available"), { statusCode: 409 });
    }

    // W11-01: the claim re-checks the pre-check's statuses atomically (rider-order-claim.ts).
    const updated = await claimParcelOrderForRider(tx, { orderCoreId: existing.id, riderId, now });

    if (!updated?.id) {
      throwOrderAlreadyAssigned({
        orderId: existing.orderId,
        attemptedRiderId: riderId,
      });
    }

    await tx
      .update(ordersParcel)
      .set({
        assignedRiderId: riderId,
        riderAssignedAt: now,
        updatedAt: now,
      })
      .where(eq(ordersParcel.orderId, updated.id));

    await appendOrderTimeline(tx, {
      orderCorePk: updated.id,
      status: "RIDER_ASSIGNED",
      previousStatus,
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Rider accepted parcel delivery",
      occurredAt: now,
    });

    await recordRiderOrderAccepted(tx, {
      orderCorePk: updated.id,
      orderIdText: existing.orderId.trim(),
      riderId,
      serviceType: "parcel",
      occurredAt: now,
    });

    const [row] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        paymentMethod: ordersCore.paymentMethod,
        paymentStatus: ordersCore.paymentStatus,
        createdAt: ordersCore.createdAt,
        senderName: ordersParcel.senderName,
        senderMobile: ordersParcel.senderMobile,
        receiverName: ordersParcel.receiverName,
        receiverMobile: ordersParcel.receiverMobile,
        parcelPayAt: ordersParcel.payAt,
        parcelPaymentMethod: ordersParcel.paymentMethod,
        cashCollectedAt: ordersParcel.cashCollectedAt,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
        alternateContactName: ordersCore.alternateContactName,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
        ...PARCEL_ADDRESS_SELECT,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, updated.id))
      .limit(1);

    if (!row?.orderId) throw new Error("Accepted order missing");
    return mapParcelRow(row as ParcelRow);
  });

  const orderIdText = preCheck.orderId.trim();
  console.info(
    "[dispatch] ORDER_CLAIM_SUCCESS",
    JSON.stringify({ order: orderIdText, rider: riderId })
  );
  // Return HTTP 200 immediately after DB claim — finalize must not block accept.
  enqueueAcceptSideEffect("acceptParcelOrderForRider:finalizeClaim", () =>
    finalizeWinningDispatchClaim({
      orderCoreId: preCheck.id,
      orderId: orderIdText,
      winnerRiderId: riderId,
      serviceType: "parcel",
      occurredAt: now,
    })
  );
  noteRiderOrderLocationMilestone(riderId, accepted.id, "accepted");
  void (async () => {
    try {
      // Stamp pickup meters first so accept snapshot uses the same first-mile
      // distance as settlement (no race with a separate prePickup side effect).
      await stampAcceptPrePickupDistance({
        serviceType: "parcel",
        orderCoreId: preCheck.id,
        riderId,
        pickupLat: preCheck.pickupLat,
        pickupLon: preCheck.pickupLon,
      });
      await backfillAcceptTimelineDistances({ orderCorePk: preCheck.id, riderId });
    } catch (err) {
      console.warn("[acceptParcelOrderForRider] timeline distance backfill failed:", err);
    }
    // Freeze what the parcel rider accepted. Runs after the distance backfill so
    // the first-mile leg is priced off the stamped pickup distance rather than a
    // stale rider location, and so the delivery credit can read the frozen surge
    // and waiting back out of it.
    try {
      await persistParcelRiderAcceptPayoutSnapshot(preCheck.id, riderId);
    } catch (err) {
      console.warn("[acceptParcelOrderForRider] payout snapshot failed:", err);
    }
  })();
  void notifyCustomerParcelLifecycle({
    orderIdText,
    templateCode: "PARCEL_RIDER_ON_THE_WAY",
    riderId,
  });
  return { ...accepted, status: "assigned" };
}

async function acceptRideOrderForRider(
  riderId: number,
  orderRef: string,
  _opts?: { skipAcceptLocationRevalidation?: boolean }
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();

  const alreadyAccepted = await loadRideSummaryForRider(riderId, orderRef);
  if (alreadyAccepted) {
    return { ...alreadyAccepted, status: "assigned" };
  }

  const [preCheck] = await db
    .select({
      id: ordersCore.id,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      checkoutMetadata: ordersCore.checkoutMetadata,
    })
    .from(ordersCore)
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.orderType, "person_ride"),
        eq(ordersCore.status, "assigned"),
        isNull(ordersCore.riderId)
      )
    )
    .limit(1);

  if (!preCheck?.id) {
    throw Object.assign(new Error("Order not available"), { statusCode: 409 });
  }

  await assertOfferStillClaimable(riderId, preCheck.id);

  // GAP 2 — final location revalidation at accept (ride), before the atomic claim.
  {
    const { enforceRiderAcceptLocationRevalidation } = await import(
      "../../lib/rider-accept-location-guard.js"
    );
    await enforceRiderAcceptLocationRevalidation({
      riderId,
      orderCoreId: preCheck.id,
      serviceType: "person_ride",
      pickupLat: preCheck.pickupLat,
      pickupLon: preCheck.pickupLon,
      skip: _opts?.skipAcceptLocationRevalidation,
    });
  }

  const [riderProfile] = await db
    .select({ name: riders.name, mobile: riders.mobile })
    .from(riders)
    .where(eq(riders.id, riderId))
    .limit(1);

  const accepted = await db.transaction(async (tx) => {
    // §43 atomic capacity — serialise + re-check before claiming (person-ride max is 1).
    await assertRiderServiceCapacityInTx(tx, riderId, "person_ride");
    const [existing] = await tx
      .select({ id: ordersCore.id })
      .from(ordersCore)
      .where(
        and(
          eq(ordersCore.id, preCheck.id),
          eq(ordersCore.orderType, "person_ride"),
          eq(ordersCore.status, "assigned"),
          isNull(ordersCore.riderId)
        )
      )
      .limit(1);

    if (!existing?.id) {
      throw Object.assign(new Error("Order not available"), { statusCode: 409 });
    }

    const [updated] = await tx
      .update(ordersCore)
      .set({
        riderId,
        status: "accepted",
        currentStatus: "RIDER_ASSIGNED",
        updatedAt: now,
      })
      .where(
        and(
          eq(ordersCore.id, existing.id),
          isNull(ordersCore.riderId),
          eq(ordersCore.status, "assigned")
        )
      )
      .returning({ id: ordersCore.id });

    if (!updated?.id) {
      throwOrderAlreadyAssigned({
        orderId: orderRef,
        attemptedRiderId: riderId,
      });
    }

    await tx
      .update(ordersRide)
      .set({
        assignedRiderId: riderId,
        riderAssignedAt: now,
        updatedAt: now,
      })
      .where(eq(ordersRide.orderId, updated.id));

    await appendOrderTimeline(tx, {
      orderCorePk: updated.id,
      status: "RIDER_ASSIGNED",
      previousStatus: "SEARCHING_RIDER",
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Rider accepted ride",
      occurredAt: now,
    });

    const [orderIdRow] = await tx
      .select({ orderId: ordersCore.orderId })
      .from(ordersCore)
      .where(eq(ordersCore.id, updated.id))
      .limit(1);
    const orderIdText = orderIdRow?.orderId?.trim();
    if (orderIdText) {
      await recordRideRiderAccepted(tx, {
        orderCorePk: updated.id,
        orderIdText,
        riderId,
        occurredAt: now,
        riderName: riderProfile?.name ?? null,
        riderMobile: riderProfile?.mobile ?? null,
      });
    }

    const [row] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .where(eq(ordersCore.id, updated.id))
      .limit(1);

    if (!row?.orderId) throw new Error("Accepted order missing");
    return mapRideRow({ ...row, status: undefined } as RideRow);
  });

  const orderIdText = accepted.id?.trim() || orderRef.trim();
  console.info(
    "[dispatch] ORDER_CLAIM_SUCCESS",
    JSON.stringify({ order: orderIdText, rider: riderId })
  );
  // Return HTTP 200 immediately after DB claim — finalize must not block accept.
  enqueueAcceptSideEffect("acceptRideOrderForRider:finalizeClaim", () =>
    finalizeWinningDispatchClaim({
      orderCoreId: preCheck.id,
      orderId: orderIdText,
      winnerRiderId: riderId,
      serviceType: "person_ride",
      occurredAt: now,
    })
  );

  void (async () => {
    const { notifyCustomerRideCaptainOnTheWay } = await import(
      "../../lib/customer-ride-captain-notify.js"
    );
    await notifyCustomerRideCaptainOnTheWay(preCheck.id, orderIdText, riderId);
  })();

  void (async () => {
    try {
      await stampAcceptPrePickupDistance({
        serviceType: "person_ride",
        orderCoreId: preCheck.id,
        riderId,
        pickupLat: preCheck.pickupLat,
        pickupLon: preCheck.pickupLon,
        checkoutMetadata: preCheck.checkoutMetadata,
      });
      const ctx = await resolveRiderAssignmentContext(riderId, { skipAssignmentCheck: true });
      await backfillAcceptTimelineDistances({
        orderCorePk: preCheck.id,
        riderId,
        explicitGps: ctx ? { lat: ctx.lat, lng: ctx.lng } : undefined,
      });
      if (!ctx) {
        await persistRideRiderAcceptPayoutSnapshot(preCheck.id, riderId);
        return;
      }
      const [metaRow] = await db
        .select({ checkoutMetadata: ordersCore.checkoutMetadata })
        .from(ordersCore)
        .where(eq(ordersCore.id, preCheck.id))
        .limit(1);
      const withDistances = await attachRiderOrderDistanceBreakdown(
        riderId,
        preCheck.id,
        accepted
      );
      const withEarnings = await applyGeoSlabRiderEarnings(
        withDistances,
        { riderId, riderLat: ctx.lat, riderLng: ctx.lng, orderCoreId: preCheck.id },
        metaRow?.checkoutMetadata
      );
      await persistRideRiderPayoutFromSummary(preCheck.id, {
        baseEarning: withEarnings.baseEarning,
        waitingEarning: withEarnings.waitingEarning,
        surgeEarning: withEarnings.surgeEarning,
        appliedSurges: withEarnings.appliedSurges,
        totalEarning: withEarnings.totalEarning,
        estimatedEarning: withEarnings.estimatedEarning,
        customerTipAmount: withEarnings.customerTipAmount,
        pickupDistanceKm: withEarnings.pickupDistanceKm,
        tripDistanceKm: withEarnings.tripDistanceKm,
        totalDistanceKm: withEarnings.totalDistanceKm,
      });
    } catch (err) {
      console.warn("[acceptRideOrderForRider] payout snapshot failed:", err);
      await persistRideRiderAcceptPayoutSnapshot(preCheck.id, riderId).catch(() => {});
    }
  })();

  noteRiderOrderLocationMilestone(riderId, accepted.id, "accepted");
  return { ...accepted, status: "assigned" };
}

/** Rider did not accept before offer timer expired (or dismissed incoming modal). */
export async function missOrderOfferForRider(
  riderId: number,
  orderRef: string,
  input?: { reason?: string | null }
): Promise<{ ok: true; recorded: boolean }> {
  const now = new Date();
  const reason = input?.reason?.trim() || "timer_expired";

  const [row] = await getDb()
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
    })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!row?.id || !row.orderId) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }

  if (row.riderId != null && Number(row.riderId) !== riderId) {
    return { ok: true, recorded: false };
  }

  if (row.riderId != null && Number(row.riderId) === riderId) {
    return { ok: true, recorded: false };
  }

  const pending = await listPendingDispatchOffersForOrder(row.id, null);
  const mine = pending.filter((p) => p.rider_id === riderId);
  if (mine.length === 0) {
    return { ok: true, recorded: false };
  }

  for (const offer of mine) {
    await recordDispatchAssignmentAudit({
      orderCoreId: row.id,
      orderId: offer.order_id,
      riderId,
      eventType: "timeout",
      assignmentAttemptNumber: offer.assignment_attempt_number,
      dispatchSessionId: offer.dispatch_session_id,
      waveNumber: offer.wave_number,
      timeoutAt: now,
      responseReceivedAt: now,
      actorType: "rider",
      actorId: String(riderId),
      metadata: {
        missReason: reason,
        serviceType: row.orderType ?? offer.metadata?.serviceType ?? null,
      },
      occurredAt: now,
    });
  }

  return { ok: true, recorded: true };
}

export async function rejectOrderForRider(
  riderId: number,
  orderRef: string,
  input: { reasonCode: string; reasonText?: string | null }
): Promise<{ ok: true; penaltyApplied?: boolean; penaltyAmount?: number }> {
  const now = new Date();
  const rawCode = String(input.reasonCode ?? "").trim().toUpperCase();
  if (!isValidRiderOrderRejectReasonCode(rawCode)) {
    throw Object.assign(new Error("Select a valid rejection reason"), { statusCode: 400 });
  }
  const reasonCode = rawCode;
  const reasonText =
    input.reasonText?.trim() ||
    RIDER_ORDER_REJECT_REASON_LABELS[reasonCode] ||
    reasonCode;

  const [row] = await getDb()
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
    })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!row?.id || !row.orderId) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }

  if (row.riderId != null && Number(row.riderId) === riderId) {
    throw Object.assign(new Error("Cancel the assigned order instead of rejecting the offer"), {
      statusCode: 409,
    });
  }

  await recordRiderDispatchExclusion({
    orderCoreId: row.id,
    orderId: row.orderId.trim(),
    riderId,
    exclusionSource: "rider_reject",
    reasonCode,
    reasonText,
    actorType: "rider",
    actorId: String(riderId),
    metadata: { serviceType: row.orderType ?? "unknown" },
  });

  await recordDispatchAssignmentAudit({
    orderCoreId: row.id,
    orderId: row.orderId.trim(),
    riderId,
    eventType: "rejected",
    rejectedAt: now,
    responseReceivedAt: now,
    removalReason: reasonText,
    actorType: "rider",
    actorId: String(riderId),
    metadata: { serviceType: row.orderType ?? "unknown", reasonCode, reasonText },
    occurredAt: now,
  });

  try {
    const { markForceAssignmentRejected } = await import(
      "../../lib/force-assignment.service.js"
    );
    await markForceAssignmentRejected({ orderCoreId: row.id, riderId });
  } catch {
    /* non-fatal */
  }

  return { ok: true };
}

function mapRideRowWithStatus(
  row: RideRow & { status?: string | null; pickupOtpVerifiedAt?: Date | null },
  dbStatus?: string | null,
  currentStatusRaw?: string | null,
  ledgerTotal?: number | null,
  riderAssignmentStatus?: string | null,
  riderRideUnassigned?: boolean
): RiderOrderSummary {
  const base = mapRideRow(row, ledgerTotal);
  const st = String(dbStatus ?? "accepted");
  const currentSt = String(currentStatusRaw ?? row.currentStatus ?? "").trim().toUpperCase();
  const rideStarted = st === "picked_up" || st === "in_transit" || st === "delivered";
  const pickupOtpVerified = row.pickupOtpVerifiedAt != null;
  const atPickup =
    pickupOtpVerified &&
    !rideStarted &&
    (st === PERSON_RIDE_AT_USER_STATUS || currentSt === "RIDER_AT_PICKUP");
  const atCustomer = currentSt === "REACHED_CUSTOMER";
  let status: RiderOrderSummary["status"] =
    st === "picked_up" || st === "in_transit"
      ? ("in_transit" as const)
      : st === PERSON_RIDE_AT_USER_STATUS
        ? ("assigned" as const)
        : st === "delivered"
          ? ("delivered" as const)
          : st === "cancelled" || st === "failed"
            ? ("cancelled" as const)
            : st === "accepted"
              ? ("assigned" as const)
              : ("assigned" as const);
  status = applyRiderAssignmentHistoryStatus(
    status,
    riderAssignmentStatus,
    riderRideUnassigned
  );
  return maskRideEarningsIfWalletCreditPending(
    {
      ...base,
      atPickup,
      pickupOtpVerified,
      rideStarted,
      atCustomer,
      status,
    },
    ledgerTotal
  );
}

export async function getOrderForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!meta?.orderType) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }
  if (meta.orderType === "food") {
    return getFoodOrderForRider(riderId, orderRef);
  }
  if (meta.orderType === "parcel") {
    return getParcelOrderForRider(riderId, orderRef);
  }
  return getRideOrderForRider(riderId, orderRef);
}

export async function getFoodOrderForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      foodStatus: ordersFood.orderStatus,
      riderReachedPickupAt: ordersFood.riderReachedPickupAt,
      pickupWaitSeconds: ordersFood.pickupWaitSeconds,
      pickupTimerStartedAt: ordersFood.pickupTimerStartedAt,
      pickupDurationSeconds: ordersFood.pickupDurationSeconds,
      preparedAt: ordersFood.preparedAt,
      acceptedAt: ordersFood.acceptedAt,
      preparingAt: ordersFood.preparingAt,
      prepReadyByAt: ordersFood.prepReadyByAt,
      preparationTimeMinutes: ordersFood.preparationTimeMinutes,
      prepDelayMinutes: ordersFood.prepDelayMinutes,
      restaurantName: ordersFood.restaurantName,
      restaurantPhone: ordersFood.restaurantPhone,
      foodItemsCount: ordersFood.foodItemsCount,
      foodItemsJson: ordersFood.items,
      deliveryInstructions: ordersFood.deliveryInstructions,
      requiresUtensils: ordersFood.requiresUtensils,
      customerName: ordersFood.customerName,
      customerPhone: ordersFood.customerPhone,
      customerId: ordersCore.customerId,
      merchantStoreId: ordersCore.merchantStoreId,
      alternateContactName: ordersCore.alternateContactName,
      alternateContactPhone: ordersCore.alternateContactPhone,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "food")
      )
    )
    .limit(1);

  if (!row?.orderId) {
    throw Object.assign(new Error("Food order not found"), { statusCode: 404 });
  }

  const ledgerTotal = await fetchLedgerEarningForCoreId(riderId, row.coreId);
  const activeAssignment = await loadActiveRiderAssignmentMilestones(db, row.coreId, riderId);
  const manual = (await loadRiderOrderManualSettlements(riderId, [Number(row.coreId)])).get(Number(row.coreId));
  const summary = applyRiderOrderManualSettlement(
    mapFoodRowWithStatus(row, ledgerTotal, null, activeAssignment),
    manual,
    ledgerTotal
  );
  const foodItems = await loadRiderFoodOrderItems(db, row.coreId, row.foodItemsJson);
  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    row.orderId.trim()
  );
  const customerFeedbackSubmitted = await loadRiderCustomerFeedbackSubmitted(
    db,
    riderId,
    row.coreId
  );
  let customerRating: number | null = null;
  const customerId = Number((row as { customerId?: unknown }).customerId);
  if (Number.isFinite(customerId) && customerId > 0) {
    const { getCustomerAverageRatingByCustomerId } = await import(
      "../../lib/customer-average-rating-for-rider.js"
    );
    customerRating = await getCustomerAverageRatingByCustomerId(customerId);
  }
  return attachRiderOrderCancellationPenalty(
    await attachRiderOrderDistanceBreakdown(riderId, row.coreId, {
      ...(await withFoodLocationMedia(summary, row)),
      foodItems,
      deliveryInstructions: row.deliveryInstructions?.trim() || null,
      requiresUtensils: row.requiresUtensils === true,
      restaurantPhone: row.restaurantPhone?.trim() || null,
      merchantFeedbackSubmitted,
      customerFeedbackSubmitted,
      customerRating,
    }),
    row.coreId,
    riderId
  );
}

export async function getParcelOrderForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      senderName: ordersParcel.senderName,
      senderMobile: ordersParcel.senderMobile,
      receiverName: ordersParcel.receiverName,
      receiverMobile: ordersParcel.receiverMobile,
      parcelPayAt: ordersParcel.payAt,
      parcelPaymentMethod: ordersParcel.paymentMethod,
      cashCollectedAt: ordersParcel.cashCollectedAt,
      pickupOtpVerifiedAt: ordersParcel.pickupOtpVerifiedAt,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      alternateContactName: ordersCore.alternateContactName,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
      ...PARCEL_ADDRESS_SELECT,
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "parcel")
      )
    )
    .limit(1);

  if (!row?.orderId) {
    throw Object.assign(new Error("Parcel order not found"), { statusCode: 404 });
  }

  const ledgerTotal = await fetchLedgerEarningForCoreId(riderId, row.coreId);
  const manual = (await loadRiderOrderManualSettlements(riderId, [Number(row.coreId)])).get(Number(row.coreId));
  return attachRiderOrderDistanceBreakdown(
    riderId,
    row.coreId,
    applyRiderOrderManualSettlement(
      mapParcelRowWithStatus(row as ParcelRowWithStatus, ledgerTotal),
      manual,
      ledgerTotal
    )
  );
}

export async function getRideOrderForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [row] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      rideType: ordersRide.rideType,
      estimatedFare: ordersRide.estimatedFare,
      searchExpiresAt: ordersRide.searchExpiresAt,
      pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
      riderReachedPickupAt: ordersRide.riderReachedPickupAt,
      pickupWaitSeconds: ordersRide.pickupWaitSeconds,
      checkoutMetadata: ordersCore.checkoutMetadata,
      billingSnapshot: ordersCore.billingSnapshot,
      acceptPayoutSnapshot: ordersRide.acceptPayoutSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      tipAmount: ordersCore.tipAmount,
      adminRiderPaymentClearedAt: ordersRide.adminRiderPaymentClearedAt,
      customerTipAmount: ordersRide.customerTipAmount,
      passengerName: ordersRide.passengerName,
      passengerPhone: ordersRide.passengerPhone,
      customerFullName: customers.fullName,
      customerPrimaryMobile: customers.primaryMobile,
    })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .leftJoin(customers, eq(ordersCore.customerId, customers.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "person_ride")
      )
    )
    .limit(1);

  if (!row?.orderId) {
    throw Object.assign(new Error("Ride order not found"), { statusCode: 404 });
  }

  if (row.status === "delivered") {
    if (
      isRideFarePaymentPending(row.paymentStatus) &&
      row.pickupWaitSeconds != null &&
      Number(row.pickupWaitSeconds) > 0
    ) {
      await ensureRidePickupWaitingBillingReconciled(row.coreId, riderId);
    }
    await reconcileAndSettlePersonRideCustomerPayable(row.coreId);
    const [refreshed] = await db
      .select({
        billingSnapshot: ordersCore.billingSnapshot,
        acceptPayoutSnapshot: ordersRide.acceptPayoutSnapshot,
        grandTotal: ordersCore.grandTotal,
        riderEarning: ordersCore.riderEarning,
        paymentStatus: ordersCore.paymentStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .where(eq(ordersCore.id, row.coreId))
      .limit(1);
    if (refreshed) {
      row.billingSnapshot = refreshed.billingSnapshot;
      row.acceptPayoutSnapshot = refreshed.acceptPayoutSnapshot;
      row.grandTotal = refreshed.grandTotal;
      row.riderEarning = refreshed.riderEarning;
      row.paymentStatus = refreshed.paymentStatus;
    }
  }

  const ledgerTotal = await fetchLedgerEarningForCoreId(riderId, row.coreId);
  const withDistances = await attachRiderOrderDistanceBreakdown(
    riderId,
    row.coreId,
    mapRideRowWithStatus(row, row.status, row.currentStatus, ledgerTotal)
  );
  const manual = (await loadRiderOrderManualSettlements(riderId, [Number(row.coreId)])).get(Number(row.coreId));
  // Last, so no later step overwrites the hand-paid total.
  const enriched = applyRiderOrderManualSettlement(
    await enrichRideOrderSummary(withDistances, row),
    manual,
    ledgerTotal
  );
  const passengerRating = await loadPassengerRatingForOrder(db, row.coreId);
  const withRating =
    passengerRating != null ? { ...enriched, passengerRating } : enriched;
  return attachRiderOrderCancellationPenalty(withRating, row.coreId, riderId);
}

export async function verifyPickupOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  gps?: RiderPickupVerifyPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (meta?.orderType === "food") {
    return verifyFoodPickupOtpForRider(
      riderId,
      orderRef,
      otpInput,
      gps,
      gps?.deviceTimestamp
    );
  }
  if (meta?.orderType === "parcel") {
    // Parcel pickup: OTP + parcel item photo required, then mark picked up.
    const db = getDb();
    const now = new Date();
    const normalizedOtp = String(otpInput ?? "").trim().replace(/\D/g, "");
    if (normalizedOtp.length !== 4) {
      throw Object.assign(new Error("Enter the 4-digit pickup OTP"), { statusCode: 400 });
    }
    const proofUrl = String(gps?.pickupImageUrl ?? "").trim();
    const proofKey = String(gps?.pickupImageR2Key ?? "").trim();
    if (!proofUrl || !proofKey) {
      throw Object.assign(
        new Error("Capture a clear photo of the parcel before verifying pickup OTP"),
        { statusCode: 400, code: "parcel_pickup_photo_required" }
      );
    }
    if (!/\/attachments\/proxy/i.test(proofUrl)) {
      throw Object.assign(new Error("Invalid parcel pickup photo URL"), { statusCode: 400 });
    }
    const [row] = await db
      .select({
        id: ordersCore.id,
        pickupOtp: ordersCore.pickupOtp,
        pickupOtpVerifiedAt: ordersParcel.pickupOtpVerifiedAt,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.orderType, "parcel"),
          eq(ordersCore.riderId, riderId)
        )
      )
      .limit(1);
    if (!row?.id) {
      throw Object.assign(new Error("Parcel order not found"), { statusCode: 404 });
    }
    const expected = String(row.pickupOtp ?? "").trim();
    if (!expected || expected !== normalizedOtp) {
      throw Object.assign(new Error("Incorrect pickup OTP"), { statusCode: 403 });
    }
    await db.transaction(async (tx) => {
      await tx
        .update(ordersParcel)
        .set({
          pickupOtpVerifiedAt: row.pickupOtpVerifiedAt ?? now,
          pickupProofImageUrl: proofUrl,
          pickupProofR2Key: proofKey,
          pickupProofAt: now,
          updatedAt: now,
        })
        .where(eq(ordersParcel.orderId, row.id));
      await recordOrderDeliveryProofImageTx(tx, {
        orderCorePk: row.id,
        riderId,
        imageUrl: proofUrl,
        r2Key: proofKey,
        imageType: "pickup",
        takenAt: now,
      });
    });
    return markParcelPickedUpForRider(riderId, orderRef, gps);
  }

  const now = new Date();
  const normalizedOtp = String(otpInput ?? "").trim().replace(/\D/g, "");
  if (normalizedOtp.length !== 4) {
    throw Object.assign(new Error("Enter the 4-digit pickup OTP"), { statusCode: 400 });
  }

  const [alreadyVerified] = await db
    .select({ pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "person_ride")
      )
    )
    .limit(1);
  if (alreadyVerified?.pickupOtpVerifiedAt) {
    return getRideOrderForRider(riderId, orderRef);
  }

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        pickupOtp: ordersCore.pickupOtp,
        ridePickupOtp: ordersRide.pickupOtp,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        riderReachedPickupAt: ordersRide.riderReachedPickupAt,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          inArray(ordersCore.status, [...PERSON_RIDE_PRE_PICKUP_OTP_STATUSES]),
          isNull(ordersRide.pickupOtpVerifiedAt),
          isNotNull(ordersRide.riderReachedPickupAt)
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(
        new Error("Reach the passenger pickup location and slide Reach pickup before entering OTP"),
        { statusCode: 409 }
      );
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "person_ride",
      milestoneKey: "pickup_confirmation",
      gps,
    });

    const storedOtp = String(existing.pickupOtp ?? existing.ridePickupOtp ?? "")
      .trim()
      .replace(/\D/g, "");
    if (!storedOtp || storedOtp !== normalizedOtp) {
      throw Object.assign(new Error("Incorrect pickup OTP"), { statusCode: 403 });
    }

    const [statusRow] = await tx
      .update(ordersCore)
      .set({
        status: PERSON_RIDE_AT_USER_STATUS,
        currentStatus: "RIDER_AT_PICKUP",
        updatedAt: now,
      })
      .where(
        and(
          eq(ordersCore.id, existing.id),
          eq(ordersCore.riderId, riderId),
          inArray(ordersCore.status, [...PERSON_RIDE_PRE_PICKUP_OTP_STATUSES])
        )
      )
      .returning({ id: ordersCore.id });

    if (!statusRow?.id) {
      throw Object.assign(new Error("Pickup OTP could not be applied to this ride"), {
        statusCode: 409,
      });
    }

    const waitSeconds = computeRidePickupWaitSeconds(
      existing.riderReachedPickupAt!,
      now
    );

    await tx
      .update(ordersRide)
      .set({
        pickupOtpVerifiedAt: now,
        pickupWaitSeconds: waitSeconds,
        updatedAt: now,
      })
      .where(eq(ordersRide.orderId, existing.id));

    const orderIdText = existing.orderId.trim();
    await appendOrderTimeline(tx, {
      orderCorePk: existing.id,
      status: "PICKUP_OTP_VERIFIED",
      previousStatus: String(existing.currentStatus ?? "RIDER_AT_PICKUP"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Pickup OTP verified",
      occurredAt: now,
      metadata: { pickupOtpVerified: true },
    });

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, existing.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Ride missing after OTP verify");
    return { corePk: existing.id, summary: mapRideRowWithStatus(full, full.status, full.currentStatus) };
  });

  try {
    await applyRidePickupWaitingToBilling(updated.corePk, riderId);
  } catch (err) {
    console.warn("[verifyPickupOtpForRider] waiting billing update failed:", err);
  }

  void notifyCustomerRideLifecycle({
    orderIdText: orderRef.trim(),
    templateCode: "RIDE_RIDER_ARRIVED",
    riderId,
  });

  return getRideOrderForRider(riderId, orderRef);
}

export async function startRideForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (meta?.orderType !== "person_ride") {
    throw Object.assign(new Error("Start ride is only supported for person rides"), {
      statusCode: 409,
    });
  }

  const now = new Date();

  const [rideStartPre] = await db
    .select({ id: ordersCore.id, pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt })
    .from(ordersCore)
    .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "person_ride"),
        inArray(ordersCore.status, [...PERSON_RIDE_READY_TO_START_STATUSES])
      )
    )
    .limit(1);

  if (!rideStartPre?.id || !rideStartPre.pickupOtpVerifiedAt) {
    throw Object.assign(new Error("Verify pickup OTP before starting the ride"), {
      statusCode: 409,
    });
  }

  const [statusCheck] = await db
    .select({ status: ordersCore.status })
    .from(ordersCore)
    .where(eq(ordersCore.id, rideStartPre.id))
    .limit(1);

  if (statusCheck?.status !== PERSON_RIDE_AT_USER_STATUS) {
    throw Object.assign(new Error("Verify pickup OTP before starting the ride"), {
      statusCode: 409,
    });
  }

  await assertRiderMilestoneGeoFence({
    riderId,
    orderCorePk: rideStartPre.id,
    serviceType: "person_ride",
    milestoneKey: "start_ride",
    gps,
  });

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          inArray(ordersCore.status, [...PERSON_RIDE_READY_TO_START_STATUSES])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride not ready to start"), { statusCode: 409 });
    }
    if (!existing.pickupOtpVerifiedAt) {
      throw Object.assign(new Error("Verify pickup OTP before starting the ride"), {
        statusCode: 409,
      });
    }

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "picked_up",
        currentStatus: "RIDE_IN_PROGRESS",
        actualPickupTime: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(ordersCore.id, existing.id),
          eq(ordersCore.riderId, riderId),
          inArray(ordersCore.status, [...PERSON_RIDE_READY_TO_START_STATUSES])
        )
      )
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not start ride"), { statusCode: 409 });
    }

    await tx
      .update(ordersRide)
      .set({ updatedAt: now })
      .where(eq(ordersRide.orderId, row.id));

    const orderIdText = existing.orderId.trim();
    await tx.execute(sql`
      UPDATE delivery_assignments
      SET
        assignment_status = 'PICKED_UP',
        picked_up_at = COALESCE(picked_up_at, ${now.toISOString()}::timestamptz),
        updated_at = ${now.toISOString()}::timestamptz
      WHERE order_id = ${orderIdText} AND rider_id = ${riderId}
    `);

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "picked_up",
      occurredAt: now,
      distance,
      statusMessage: "Ride started",
    });

    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "RIDE_IN_PROGRESS",
      previousStatus: String(existing.currentStatus ?? "PICKUP_OTP_VERIFIED"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Ride started",
      occurredAt: now,
    });

    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "RIDE_IN_PROGRESS",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Ride missing after start");
    return mapRideRowWithStatus(full, "picked_up", full.currentStatus);
  });

  noteRiderOrderLocationMilestone(riderId, updated.id, "picked_up", gps);
  void notifyCustomerRideLifecycle({
    orderIdText: updated.id,
    templateCode: "RIDE_TRIP_STARTED",
    riderId,
  });
  return updated;
}

export async function markReachedPickupForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (meta?.orderType === "food") {
    return markReachedFoodPickupForRider(riderId, orderRef, gps);
  }
  if (meta?.orderType === "parcel") {
    return markReachedParcelPickupForRider(riderId, orderRef, gps);
  }

  const now = new Date();

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        riderReachedPickupAt: ordersRide.riderReachedPickupAt,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          eq(ordersCore.status, "accepted")
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride not in accepted state"), { statusCode: 409 });
    }

    if (existing.riderReachedPickupAt) {
      return;
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "person_ride",
      milestoneKey: "reach_pickup",
      gps,
    });
    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "person_ride",
      milestoneKey: "pickup_confirmation",
      gps,
    });

    const orderIdText = existing.orderId.trim();
    await recordRideRiderReachedPickup(tx, {
      orderCorePk: existing.id,
      orderIdText,
      riderId,
      occurredAt: now,
    });

    const distance = await riderDistanceAtMilestone(riderId, existing.id, gps);
    try {
      await recordRiderAssignmentMilestone(tx, {
        orderCorePk: existing.id,
        orderIdText,
        riderId,
        eventType: "reached_merchant",
        occurredAt: now,
        distance,
        statusMessage: "Reached pickup — waiting for passenger OTP",
      });
    } catch (milestoneErr) {
      console.warn("[markReachedPickupForRider] milestone recording failed:", milestoneErr);
    }

    await appendOrderTimeline(tx, {
      orderCorePk: existing.id,
      status: "RIDER_WAITING_FOR_OTP",
      previousStatus: String(existing.status ?? "accepted"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Captain reached pickup — waiting for passenger OTP",
      occurredAt: now,
      metadata: { riderReachedPickupAt: now.toISOString() },
    });
  });

  noteRiderOrderLocationMilestone(riderId, orderRef, "reached_store", gps);
  // One unique pickup-arrival notify: OTP/captain-arrived. Do not also send RIDE_RIDER_NEARBY.
  void import("../../lib/otp-radius-notify.js")
    .then(({ notifyCustomerPickupOtpOnRadius }) =>
      notifyCustomerPickupOtpOnRadius({
        orderIdText: orderRef.trim(),
        riderId,
      })
    )
    .catch(() => {});
  return getRideOrderForRider(riderId, orderRef);
}

/** Core statuses where rider can still mark "reached store" (incl. dashboard Dispatch Ready = picked_up). */
const FOOD_REACH_STORE_CORE_STATUSES = ["accepted", "reached_store", "picked_up"] as const;

async function selectFoodOrderRowForRider(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  orderCorePk: number
): Promise<FoodRowWithStatus | null> {
  const [full] = await tx
    .select({
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      pickupAddressRaw: ordersCore.pickupAddressRaw,
      pickupAddressNormalized: ordersCore.pickupAddressNormalized,
      pickupLat: ordersCore.pickupLat,
      pickupLon: ordersCore.pickupLon,
      pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
      dropAddressRaw: ordersCore.dropAddressRaw,
      dropLat: ordersCore.dropLat,
      dropLon: ordersCore.dropLon,
      dropAddressGeocoded: ordersCore.dropAddressGeocoded,
      distanceKm: ordersCore.distanceKm,
      riderEarning: ordersCore.riderEarning,
      fareAmount: ordersCore.fareAmount,
      grandTotal: ordersCore.grandTotal,
      tipAmount: ordersCore.tipAmount,
      billingSnapshot: ordersCore.billingSnapshot,
      paymentMethod: ordersCore.paymentMethod,
      paymentStatus: ordersCore.paymentStatus,
      createdAt: ordersCore.createdAt,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      foodStatus: ordersFood.orderStatus,
      riderReachedPickupAt: ordersFood.riderReachedPickupAt,
      pickupWaitSeconds: ordersFood.pickupWaitSeconds,
      pickupTimerStartedAt: ordersFood.pickupTimerStartedAt,
      pickupDurationSeconds: ordersFood.pickupDurationSeconds,
      preparedAt: ordersFood.preparedAt,
      acceptedAt: ordersFood.acceptedAt,
      preparingAt: ordersFood.preparingAt,
      prepReadyByAt: ordersFood.prepReadyByAt,
      preparationTimeMinutes: ordersFood.preparationTimeMinutes,
      prepDelayMinutes: ordersFood.prepDelayMinutes,
      restaurantName: ordersFood.restaurantName,
      foodItemsCount: ordersFood.foodItemsCount,
      customerName: ordersFood.customerName,
      customerPhone: ordersFood.customerPhone,
      alternateContactName: ordersCore.alternateContactName,
      alternateContactPhone: ordersCore.alternateContactPhone,
      deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
      deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(eq(ordersCore.id, orderCorePk))
    .limit(1);

  return full?.orderId ? (full as FoodRowWithStatus) : null;
}

async function markReachedParcelPickupForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let newlyReached = false;
  let orderIdText = "";

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "parcel"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Parcel order not found"), { statusCode: 404 });
    }
    orderIdText = existing.orderId.trim();

    const activeAssignment = await loadActiveRiderAssignmentMilestones(tx, existing.id, riderId);
    if (activeAssignment?.pickedUpAt) {
      throw Object.assign(new Error("Parcel already picked up"), { statusCode: 409 });
    }
    const curSt = String(existing.currentStatus ?? "").trim().toUpperCase();
    const alreadyAtPickup =
      activeAssignment?.reachedMerchantAt != null ||
      existing.status === "reached_store" ||
      curSt === "RIDER_AT_PICKUP";
    if (alreadyAtPickup) return;

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "parcel",
      milestoneKey: "reach_pickup",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "reached_store",
        currentStatus: "RIDER_AT_PICKUP",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });
    if (!row?.id) {
      throw Object.assign(new Error("Could not update parcel order"), { statusCode: 409 });
    }

    await tx
      .update(ordersParcel)
      .set({
        riderReachedPickupAt: now,
        updatedAt: now,
      })
      .where(eq(ordersParcel.orderId, row.id));

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "reached_merchant",
      occurredAt: now,
      distance,
      statusMessage: "Reached Parcel Pickup",
    });
    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "RIDER_AT_PICKUP",
      previousStatus: String(existing.currentStatus ?? existing.status ?? "RIDER_ASSIGNED"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Rider reached parcel pickup",
      occurredAt: now,
      metadata: { riderReachedPickupAt: now.toISOString() },
    });
    newlyReached = true;
  });

  if (newlyReached && orderIdText) {
    void notifyCustomerParcelLifecycle({
      orderIdText,
      templateCode: "PARCEL_RIDER_AT_PICKUP",
      riderId,
    });
    void import("../../lib/otp-radius-notify.js")
      .then(({ notifyCustomerPickupOtpOnRadius }) =>
        notifyCustomerPickupOtpOnRadius({ orderIdText, riderId })
      )
      .catch(() => {});
    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "RIDER_AT_PICKUP",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});
    noteRiderOrderLocationMilestone(riderId, orderIdText, "reached_store", gps);
  }

  return getParcelOrderForRider(riderId, orderRef);
}

export async function confirmParcelCashCollectedForRider(
  riderId: number,
  orderRef: string,
  opts?: { method?: "cash" | "online" }
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  const requestedMethod = opts?.method === "online" ? "online" : "cash";

  const [existing] = await db
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      grandTotal: ordersCore.grandTotal,
      fareAmount: ordersCore.fareAmount,
      paymentStatus: ordersCore.paymentStatus,
      billingSnapshot: ordersCore.billingSnapshot,
      payAt: ordersParcel.payAt,
      parcelPaymentMethod: ordersParcel.paymentMethod,
      corePaymentMethod: ordersCore.paymentMethod,
      cashCollectedAt: ordersParcel.cashCollectedAt,
      finalFare: ordersParcel.finalFare,
      estimatedFare: ordersParcel.estimatedFare,
    })
    .from(ordersCore)
    .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "parcel"),
        notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
      )
    )
    .limit(1);

  if (!existing?.id || !existing.orderId) {
    throw Object.assign(new Error("Parcel order not found"), { statusCode: 404 });
  }

  const paymentDone =
    existing.cashCollectedAt != null ||
    ["paid", "completed", "captured"].includes(
      String(existing.paymentStatus ?? "")
        .trim()
        .toLowerCase()
    );
  if (paymentDone) {
    return getParcelOrderForRider(riderId, orderRef);
  }

  const method = String(
    existing.parcelPaymentMethod?.trim() || existing.corePaymentMethod?.trim() || ""
  ).toLowerCase();
  const isCash =
    method === "cash" || method === "cod" || method.includes("cod") || method.includes("cash");
  const payAt = normalizeParcelPayAt(existing.payAt) ?? (isCash ? "pickup" : null);
  if (!payAt) {
    throw Object.assign(new Error("This parcel has no cash collection step"), {
      statusCode: 409,
      code: "parcel_no_cash_collect",
    });
  }

  const orderIdText = existing.orderId.trim();
  const payable = resolveParcelCustomerPayable(existing);
  const prevSnap =
    existing.billingSnapshot != null && typeof existing.billingSnapshot === "object"
      ? (existing.billingSnapshot as Record<string, unknown>)
      : {};

  // ₹0 to collect (an offer covered the fare): complete the fare step, collect nothing.
  if (!(payable.payable > 0.005)) {
    if (!payable.free) {
      throw Object.assign(new Error("Parcel fare amount is unavailable"), { statusCode: 409 });
    }
    await db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ paymentStatus: ordersCore.paymentStatus })
        .from(ordersCore)
        .where(eq(ordersCore.id, existing.id))
        .for("update");
      if (["paid", "completed", "captured"].includes(String(locked?.paymentStatus ?? "").toLowerCase())) return;
      await applyParcelFareCollected(tx, {
        orderCoreId: existing.id,
        orderIdText,
        riderId,
        customerBill: 0,
        method: "offer",
        payAt,
        prevSnapshot: prevSnap,
        now,
      });
    });
    return getParcelOrderForRider(riderId, orderRef);
  }

  const { reconcileParcelOnlineQrForRider } = await import(
    "../parcel/parcel-online-qr.service.js"
  );

  // "Customer paid online" is never taken from the rider's tap — only Razorpay
  // proves it (the QR finalizer records it). Re-check the gateway and report.
  if (requestedMethod === "online") {
    const res = await reconcileParcelOnlineQrForRider({ riderId, orderRef });
    if (res.status === "paid" || res.cashCollected) {
      return getParcelOrderForRider(riderId, orderRef);
    }
    throw Object.assign(
      new Error(
        "Online payment not received yet. Ask the customer to pay on the QR — it confirms automatically."
      ),
      { statusCode: 409, code: "ONLINE_PAYMENT_NOT_RECEIVED" }
    );
  }

  // Cash with a QR possibly still open: if the customer already paid it, the
  // fare is paid online and no cash may be taken; otherwise close the QR first.
  const { resolveOpenQrBeforeCash } = await import("../../lib/online-qr-capture.js");
  const qr = await resolveOpenQrBeforeCash(orderIdText, "parcel_online_qr");
  if (qr.paidOnline) {
    return getParcelOrderForRider(riderId, orderRef);
  }

  await db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ paymentStatus: ordersCore.paymentStatus, billingSnapshot: ordersCore.billingSnapshot })
      .from(ordersCore)
      .where(eq(ordersCore.id, existing.id))
      .for("update");
    const [lockedParcel] = await tx
      .select({ cashCollectedAt: ordersParcel.cashCollectedAt })
      .from(ordersParcel)
      .where(eq(ordersParcel.orderId, existing.id))
      .for("update");
    const alreadyCollected =
      lockedParcel?.cashCollectedAt != null ||
      ["paid", "completed", "captured"].includes(String(locked?.paymentStatus ?? "").toLowerCase());
    if (alreadyCollected) return; // a double tap, or the QR finalizer won the race
    const lockedSnap =
      locked?.billingSnapshot != null && typeof locked.billingSnapshot === "object"
        ? (locked.billingSnapshot as Record<string, unknown>)
        : prevSnap;
    await applyParcelFareCollected(tx, {
      orderCoreId: existing.id,
      orderIdText,
      riderId,
      customerBill: payable.payable,
      method: "cash",
      payAt,
      prevSnapshot: lockedSnap,
      now,
    });
  });

  return getParcelOrderForRider(riderId, orderRef);
}

async function markParcelPickedUpForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let orderIdText = "";
  let newlyPicked = false;
  let orderCorePk = 0;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        paymentStatus: ordersCore.paymentStatus,
        riderReachedPickupAt: ordersParcel.riderReachedPickupAt,
        pickupOtpVerifiedAt: ordersParcel.pickupOtpVerifiedAt,
        pickupProofAt: ordersParcel.pickupProofAt,
        payAt: ordersParcel.payAt,
        parcelPaymentMethod: ordersParcel.paymentMethod,
        corePaymentMethod: ordersCore.paymentMethod,
        cashCollectedAt: ordersParcel.cashCollectedAt,
        grandTotal: ordersCore.grandTotal,
        fareAmount: ordersCore.fareAmount,
        billingSnapshot: ordersCore.billingSnapshot,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "parcel"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Parcel order not found"), { statusCode: 404 });
    }
    orderIdText = existing.orderId.trim();
    orderCorePk = existing.id;

    if (existing.pickupOtpVerifiedAt == null) {
      throw Object.assign(
        new Error("Verify pickup OTP with the sender before marking the parcel picked up"),
        { statusCode: 409, code: "parcel_pickup_otp_required" }
      );
    }
    if (existing.pickupProofAt == null) {
      throw Object.assign(
        new Error("Upload a parcel photo at pickup before continuing"),
        { statusCode: 409, code: "parcel_pickup_photo_required" }
      );
    }

    const method = String(
      existing.parcelPaymentMethod?.trim() || existing.corePaymentMethod?.trim() || ""
    ).toLowerCase();
    const isCash =
      method === "cash" || method === "cod" || method.includes("cod") || method.includes("cash");
    const payAt = normalizeParcelPayAt(existing.payAt) ?? (isCash ? "pickup" : null);
    const paymentCompleted = ["paid", "completed", "captured"].includes(
      String(existing.paymentStatus ?? "")
        .trim()
        .toLowerCase()
    );
    if (payAt === "pickup" && existing.cashCollectedAt == null && !paymentCompleted) {
      const pickupPayable = resolveParcelCustomerPayable(existing);
      if (!pickupPayable.free) {
        throw Object.assign(
          new Error("Collect payment at pickup before marking the parcel picked up"),
          { statusCode: 409, code: "parcel_cash_required_at_pickup" }
        );
      }
      // Free (offer) parcel: nothing to collect — record the ₹0 fare step and go on.
      await applyParcelFareCollected(tx, {
        orderCoreId: existing.id,
        orderIdText: existing.orderId.trim(),
        riderId,
        customerBill: 0,
        method: "offer",
        payAt,
        prevSnapshot:
          existing.billingSnapshot != null && typeof existing.billingSnapshot === "object"
            ? (existing.billingSnapshot as Record<string, unknown>)
            : {},
        now,
      });
    }

    const activeAssignment = await loadActiveRiderAssignmentMilestones(tx, existing.id, riderId);
    if (activeAssignment?.pickedUpAt) {
      return;
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "parcel",
      milestoneKey: "pickup_confirmation",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "picked_up",
        currentStatus: "OUT_FOR_DELIVERY",
        actualPickupTime: now,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });
    if (!row?.id) {
      throw Object.assign(new Error("Could not mark parcel picked up"), { statusCode: 409 });
    }

    // Waiting-charge clock: same definition as food/ride (computeRidePickupWaitSeconds) —
    // total time from "rider reached pickup" to actual pickup confirmation.
    const pickupWaitSeconds = existing.riderReachedPickupAt
      ? computeRidePickupWaitSeconds(existing.riderReachedPickupAt, now)
      : null;

    if (pickupWaitSeconds != null) {
      await tx
        .update(ordersParcel)
        .set({
          pickupWaitSeconds,
          updatedAt: now,
        })
        .where(eq(ordersParcel.orderId, row.id));
    }

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "picked_up",
      occurredAt: now,
      distance,
      statusMessage: "Parcel Picked Up",
    });
    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "OUT_FOR_DELIVERY",
      previousStatus: String(existing.currentStatus ?? existing.status ?? "RIDER_AT_PICKUP"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Parcel picked up — out for delivery",
      occurredAt: now,
      metadata: { actualPickupTime: now.toISOString() },
    });
    newlyPicked = true;
  });

  if (newlyPicked && orderCorePk) {
    try {
      await applyParcelPickupWaitingToBilling(orderCorePk, riderId);
    } catch (err) {
      console.warn("[markParcelPickedUpForRider] waiting billing update failed:", err);
    }
  }

  if (newlyPicked && orderIdText) {
    void notifyCustomerParcelLifecycle({
      orderIdText,
      templateCode: "PARCEL_PICKED_UP",
      riderId,
    });
    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "OUT_FOR_DELIVERY",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});
    noteRiderOrderLocationMilestone(riderId, orderIdText, "picked_up", gps);
  }

  return getParcelOrderForRider(riderId, orderRef);
}

async function markReachedParcelCustomerForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let orderIdText = "";
  let newlyReached = false;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "parcel"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Parcel not ready for drop arrival"), { statusCode: 409 });
    }
    orderIdText = existing.orderId.trim();

    const curSt = String(existing.currentStatus ?? "").trim().toUpperCase();
    if (curSt === "REACHED_CUSTOMER") return;

    const activeAssignment = await loadActiveRiderAssignmentMilestones(tx, existing.id, riderId);
    if (
      !activeAssignment?.pickedUpAt &&
      existing.status !== "picked_up" &&
      existing.status !== "in_transit"
    ) {
      throw Object.assign(new Error("Pick up the parcel before reaching the drop"), {
        statusCode: 409,
      });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "parcel",
      milestoneKey: "reach_drop",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "in_transit",
        currentStatus: "REACHED_CUSTOMER",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });
    if (!row?.id) {
      throw Object.assign(new Error("Could not update parcel order"), { statusCode: 409 });
    }

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "reached_customer",
      occurredAt: now,
      distance,
      statusMessage: "Reached Parcel Drop",
    });
    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "REACHED_CUSTOMER",
      previousStatus: String(existing.currentStatus ?? existing.status ?? "OUT_FOR_DELIVERY"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Rider reached parcel drop",
      occurredAt: now,
    });
    newlyReached = true;
  });

  if (newlyReached && orderIdText) {
    void notifyCustomerParcelLifecycle({
      orderIdText,
      templateCode: "PARCEL_RIDER_NEARBY",
      riderId,
    });
    void import("../../lib/otp-radius-notify.js")
      .then(({ notifyCustomerDeliveryOtpOnRadius }) =>
        notifyCustomerDeliveryOtpOnRadius({ orderIdText, riderId })
      )
      .catch(() => {});
    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "REACHED_CUSTOMER",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});
  }

  return getParcelOrderForRider(riderId, orderRef);
}

async function verifyParcelDeliveryOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  payload?: RiderDeliveryVerifyPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let orderIdText = "";
  let orderCorePk = 0;
  let newlyDelivered = false;

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        paymentStatus: ordersCore.paymentStatus,
        deliveryOtp: ordersCore.deliveryOtp,
        requiresOtp: ordersParcel.requiresOtpVerification,
        payAt: ordersParcel.payAt,
        parcelPaymentMethod: ordersParcel.paymentMethod,
        corePaymentMethod: ordersCore.paymentMethod,
        cashCollectedAt: ordersParcel.cashCollectedAt,
        grandTotal: ordersCore.grandTotal,
        fareAmount: ordersCore.fareAmount,
        billingSnapshot: ordersCore.billingSnapshot,
      })
      .from(ordersCore)
      .innerJoin(ordersParcel, eq(ordersParcel.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "parcel"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Parcel not ready for delivery"), { statusCode: 409 });
    }
    orderIdText = existing.orderId.trim();
    orderCorePk = existing.id;

    const dropMethod = String(
      existing.parcelPaymentMethod?.trim() || existing.corePaymentMethod?.trim() || ""
    ).toLowerCase();
    const dropIsCash =
      dropMethod === "cash" ||
      dropMethod === "cod" ||
      dropMethod.includes("cod") ||
      dropMethod.includes("cash");
    const dropPayAt = normalizeParcelPayAt(existing.payAt) ?? (dropIsCash ? "pickup" : null);
    const dropPaymentDone =
      existing.cashCollectedAt != null ||
      ["paid", "completed", "captured"].includes(
        String(existing.paymentStatus ?? "")
          .trim()
          .toLowerCase()
      );
    if (dropPayAt === "drop" && !dropPaymentDone) {
      const dropPayable = resolveParcelCustomerPayable(existing);
      if (!dropPayable.free) {
        throw Object.assign(
          new Error("Collect payment at drop before completing delivery"),
          { statusCode: 409, code: "parcel_cash_required_at_drop" }
        );
      }
      // Free (offer) parcel: nothing to collect — record the ₹0 fare step and deliver.
      await applyParcelFareCollected(tx, {
        orderCoreId: existing.id,
        orderIdText: existing.orderId.trim(),
        riderId,
        customerBill: 0,
        method: "offer",
        payAt: dropPayAt,
        prevSnapshot:
          existing.billingSnapshot != null && typeof existing.billingSnapshot === "object"
            ? (existing.billingSnapshot as Record<string, unknown>)
            : {},
        now,
      });
    }

    {
      const expected = String(existing.deliveryOtp ?? "").trim();
      const got = String(otpInput ?? "").trim().replace(/\D/g, "");
      if (!expected || expected.length !== 4 || expected !== got) {
        throw Object.assign(new Error("Incorrect delivery OTP"), { statusCode: 403 });
      }
    }

    const proofUrl = String(payload?.deliveryImageUrl ?? "").trim();
    const proofKey = String(payload?.deliveryImageR2Key ?? "").trim();
    if (!proofUrl || !proofKey) {
      throw Object.assign(
        new Error("Capture a clear photo of the parcel before completing delivery"),
        { statusCode: 400, code: "parcel_delivery_photo_required" }
      );
    }
    if (!/\/attachments\/proxy/i.test(proofUrl)) {
      throw Object.assign(new Error("Invalid parcel delivery photo URL"), { statusCode: 400 });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "parcel",
      milestoneKey: "delivery_confirmation",
      gps: payload,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "delivered",
        currentStatus: "DELIVERED",
        actualDeliveryTime: now,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });
    if (!row?.id) {
      throw Object.assign(new Error("Could not confirm parcel delivery"), { statusCode: 409 });
    }

    await tx
      .update(ordersParcel)
      .set({
        deliveryOtpVerifiedAt: now,
        deliveryProofImageUrl: proofUrl,
        deliveryProofR2Key: proofKey,
        deliveryProofAt: now,
        updatedAt: now,
      })
      .where(eq(ordersParcel.orderId, row.id));

    const distance = await riderDistanceAtMilestone(riderId, row.id, payload);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "delivered",
      occurredAt: now,
      distance,
      statusMessage: "Parcel Delivered",
    });
    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "DELIVERED",
      previousStatus: String(existing.currentStatus ?? existing.status ?? "REACHED_CUSTOMER"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Parcel delivered",
      occurredAt: now,
      metadata: { deliveryProofAt: now.toISOString() },
    });

    await recordOrderDeliveryProofImageTx(tx, {
      orderCorePk: row.id,
      riderId,
      imageUrl: proofUrl,
      r2Key: proofKey,
      imageType: "delivery",
      takenAt: now,
    });
    newlyDelivered = true;
  });

  if (newlyDelivered && orderIdText) {
    void notifyCustomerParcelLifecycle({
      orderIdText,
      templateCode: "PARCEL_DELIVERED",
      riderId,
    });
    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "DELIVERED",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});
    void import("../../lib/credit-rider-order-on-delivered.js")
      .then(({ creditRiderOrderEarningOnDelivered }) =>
        creditRiderOrderEarningOnDelivered({
          ordersCoreId: orderCorePk,
          riderId,
          orderType: "parcel",
          orderIdText,
        })
      )
      .catch(() => {});
    noteRiderOrderLocationMilestone(riderId, orderIdText, "delivered", payload);
  }

  return getParcelOrderForRider(riderId, orderRef);
}

async function markReachedFoodPickupForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let didNewlyReachStore = false;

  const dbStarted = Date.now();
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "food")
        )
      )
      .limit(1);

    if (!existing?.id) {
      throw Object.assign(new Error("Food order not found"), { statusCode: 404 });
    }

    const coreSt = String(existing.status ?? "").trim();
    const curSt = String(existing.currentStatus ?? "").trim().toUpperCase();

    const activeAssignment = await loadActiveRiderAssignmentMilestones(
      tx,
      existing.id,
      riderId
    );

    if (activeAssignment?.pickedUpAt) {
      const full = await selectFoodOrderRowForRider(tx, existing.id);
      if (!full?.orderId) throw new Error("Food order missing after update");
      return mapFoodRowForActiveRider(tx, full, riderId, existing.id);
    }

    const alreadyAtStore =
      activeAssignment?.reachedMerchantAt != null ||
      coreSt === "reached_store" ||
      curSt === "RIDER_AT_PICKUP";

    if (alreadyAtStore) {
      const full = await selectFoodOrderRowForRider(tx, existing.id);
      if (!full?.orderId) throw new Error("Food order missing after update");
      return mapFoodRowForActiveRider(tx, full, riderId, existing.id);
    }

    const effectiveCoreSt =
      coreSt === "in_transit" && !activeAssignment?.pickedUpAt ? "accepted" : coreSt;

    if (!(FOOD_REACH_STORE_CORE_STATUSES as readonly string[]).includes(effectiveCoreSt)) {
      throw Object.assign(new Error("Food order not ready for pickup arrival"), {
        statusCode: 409,
      });
    }

    if (coreSt === "in_transit" && !activeAssignment?.pickedUpAt) {
      await tx
        .update(ordersCore)
        .set({
          status: "accepted",
          currentStatus: "RIDER_ASSIGNED",
          actualPickupTime: null,
          updatedAt: now,
        })
        .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)));
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "reach_store",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "reached_store",
        currentStatus: "RIDER_AT_PICKUP",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not update food order status"), { statusCode: 409 });
    }

    const [foodPickupRow] = await tx
      .select({ reachedAt: ordersFood.riderReachedPickupAt })
      .from(ordersFood)
      .where(eq(ordersFood.orderId, existing.id))
      .limit(1);
    if (!foodPickupRow?.reachedAt) {
      await tx
        .update(ordersFood)
        .set({ riderReachedPickupAt: now, updatedAt: now })
        .where(eq(ordersFood.orderId, existing.id));
    }

    const orderIdText = existing.orderId?.trim();
    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    if (orderIdText) {
      try {
        await recordRiderAssignmentMilestone(tx, {
          orderCorePk: row.id,
          orderIdText,
          riderId,
          eventType: "reached_merchant",
          occurredAt: now,
          distance,
          statusMessage: "Reached Merchant",
        });
      } catch (milestoneErr) {
        console.warn("[markReachedFoodPickupForRider] milestone recording failed:", milestoneErr);
      }
    }

    const full = await selectFoodOrderRowForRider(tx, row.id);
    if (!full?.orderId) throw new Error("Food order missing after update");
    didNewlyReachStore = true;
    return mapFoodRowForActiveRider(tx, full, riderId, row.id);
  });
  console.log("[RiderSlideDb]", {
    action: "reached_food_pickup",
    txnMs: Date.now() - dbStarted,
    riderId,
  });

  if (didNewlyReachStore) {
    void (async () => {
      try {
        const sql = getSql();
        const orderIdText = updated.id?.trim();
        if (!orderIdText) return;
        const rows = await sql`
          SELECT
            f.id::text AS food_id,
            f.formatted_order_id,
            f.merchant_store_id,
            f.pickup_otp,
            c.formatted_order_id AS core_formatted
          FROM orders_core c
          INNER JOIN orders_food f ON f.order_id = c.id
          WHERE c.order_id = ${orderIdText}
          LIMIT 1
        `;
        const meta = rows[0] as
          | {
              food_id?: string;
              formatted_order_id?: string | null;
              merchant_store_id?: number;
              pickup_otp?: string | null;
              core_formatted?: string | null;
            }
          | undefined;
        const storeId = Number(meta?.merchant_store_id);
        if (!Number.isFinite(storeId) || storeId < 1) return;
        const riderRows = await sql`
          SELECT name FROM riders WHERE id = ${riderId} LIMIT 1
        `;
        const riderName = String((riderRows[0] as { name?: string } | undefined)?.name ?? "Rider");
        const displayOrderId =
          (meta?.formatted_order_id && String(meta.formatted_order_id).trim()) ||
          (meta?.core_formatted && String(meta.core_formatted).trim()) ||
          orderIdText;
        const foodOrderId =
          meta?.food_id != null && /^\d+$/.test(String(meta.food_id))
            ? Number(meta.food_id)
            : null;
        await notifyMerchantRiderReachedPickup(sql, {
          storeId,
          displayOrderId,
          riderName,
          foodOrderId,
          pickupOtp: meta?.pickup_otp ?? null,
        });
        void notifyCustomerFoodLifecycle({
          orderIdText,
          templateCode: "ORDER_RIDER_AT_STORE",
          riderId,
          riderName,
        });
      } catch (err) {
        console.warn(
          "[markReachedFoodPickupForRider] merchant pickup notify failed",
          (err as Error).message
        );
      }
    })();
  }

  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    updated.id
  );

  const orderIdForEta = updated.id?.trim();
  if (orderIdForEta) {
    void import("../../modules/eta/eta.live-engine.js")
      .then(({ runLiveEtaForOrder }) => runLiveEtaForOrder(orderIdForEta, "STATUS_CHANGE"))
      .catch((e) =>
        console.warn("[markReachedFoodPickupForRider] live ETA refresh failed", (e as Error).message)
      );
  }

  noteRiderOrderLocationMilestone(riderId, updated.id, "reached_store", gps);
  if (didNewlyReachStore) {
    const orderIdText = updated.id?.trim();
    if (orderIdText) {
      void publishOrderEvent(orderIdText, {
        type: "status_changed",
        status: "RIDER_AT_PICKUP",
        orderId: orderIdText,
        riderId,
      }).catch(() => {});
    }
  }
  return { ...updated, merchantFeedbackSubmitted };
}

type FoodPickupVerificationAudit = {
  method?: FoodPickupVerificationMethod;
  barcodeValue?: string | null;
  otpVerified?: boolean;
  deviceTimestamp?: string | null;
};

async function finalizeFoodPickupVerificationForRider(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  riderId: number,
  existing: {
    id: number;
    orderId: string | null;
    foodStatus: string | null;
  },
  gps: RiderGpsPayload | undefined,
  audit: FoodPickupVerificationAudit
): Promise<FoodRowWithStatus> {
  const now = new Date();
  const foodSt = String(existing.foodStatus ?? "").trim().toUpperCase();
  const existingOrderId = (existing.orderId ?? "").trim();
  if (!existingOrderId) {
    throw Object.assign(new Error("Order id missing"), { statusCode: 500 });
  }

  const activeAssignment = await loadActiveRiderAssignmentMilestones(
    tx,
    existing.id,
    riderId
  );
  if (activeAssignment?.pickedUpAt || foodSt === "DELIVERED") {
    const full = await selectFoodOrderRowForRider(tx, existing.id);
    if (!full) {
      throw Object.assign(new Error("Food order missing after pickup"), { statusCode: 500 });
    }
    return full;
  }

  if (!isMerchantFoodOrderReady(foodSt)) {
    throw Object.assign(
      new Error("Order is not ready yet. Wait for the restaurant to mark it ready."),
      { statusCode: 409 }
    );
  }

  if (audit.method) {
    const deviceTs =
      audit.deviceTimestamp && !Number.isNaN(Date.parse(audit.deviceTimestamp))
        ? new Date(audit.deviceTimestamp)
        : null;

    try {
      await tx.execute(sql`
        INSERT INTO food_order_pickup_verifications (
          order_core_id,
          order_id_text,
          rider_id,
          verification_method,
          verification_time,
          device_timestamp,
          barcode_value,
          otp_verified
        )
        VALUES (
          ${existing.id},
          ${existingOrderId},
          ${riderId},
          ${audit.method},
          ${now.toISOString()}::timestamptz,
          ${deviceTs ? deviceTs.toISOString() : null},
          ${audit.barcodeValue ?? null},
          ${audit.otpVerified ?? null}
        )
      `);
    } catch (auditErr) {
      console.warn(
        "[finalizeFoodPickupVerificationForRider] pickup verification audit insert failed:",
        auditErr
      );
    }
  }

  const [row] = await tx
    .update(ordersCore)
    .set({
      status: "picked_up",
      currentStatus: "OUT_FOR_DELIVERY",
      actualPickupTime: now,
      updatedAt: now,
    })
    .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
    .returning({ id: ordersCore.id });

  if (!row?.id) {
    throw Object.assign(new Error("Could not confirm food pickup"), { statusCode: 409 });
  }

  const [foodPickupMeta] = await tx
    .select({
      pickupTimerStartedAt: ordersFood.pickupTimerStartedAt,
      pickupDurationSeconds: ordersFood.pickupDurationSeconds,
      riderReachedPickupAt: ordersFood.riderReachedPickupAt,
    })
    .from(ordersFood)
    .where(eq(ordersFood.orderId, row.id))
    .limit(1);

  const timerStarted = foodPickupMeta?.pickupTimerStartedAt;
  const pickupDurationSeconds =
    foodPickupMeta?.pickupDurationSeconds != null
      ? Number(foodPickupMeta.pickupDurationSeconds)
      : timerStarted instanceof Date
        ? Math.max(0, Math.floor((now.getTime() - timerStarted.getTime()) / 1000))
        : timerStarted
          ? Math.max(0, Math.floor((now.getTime() - new Date(String(timerStarted)).getTime()) / 1000))
          : null;

  // Waiting-charge clock: total time from "rider reached the store" to actual pickup —
  // same definition used for rides (computeRidePickupWaitSeconds). Free minutes/rate/funding
  // are resolved from service_payout_rules by applyFoodPickupWaitingToBilling below.
  const pickupWaitSeconds = foodPickupMeta?.riderReachedPickupAt
    ? computeRidePickupWaitSeconds(foodPickupMeta.riderReachedPickupAt, now)
    : null;

  await tx
    .update(ordersFood)
    .set({
      orderStatus: "OUT_FOR_DELIVERY",
      dispatchedAt: now,
      updatedAt: now,
      ...(pickupDurationSeconds != null ? { pickupDurationSeconds } : {}),
      ...(pickupWaitSeconds != null ? { pickupWaitSeconds } : {}),
    })
    .where(eq(ordersFood.orderId, row.id));

  await tx.execute(sql`
    UPDATE orders_food
    SET rider_picked_up_at = COALESCE(rider_picked_up_at, ${now.toISOString()}::timestamptz)
    WHERE order_id = ${row.id}
  `);

  await tx.execute(sql`
    UPDATE delivery_assignments
    SET
      assignment_status = 'PICKED_UP',
      picked_up_at = COALESCE(picked_up_at, ${now.toISOString()}::timestamptz),
      updated_at = ${now.toISOString()}::timestamptz
    WHERE order_id = ${existingOrderId} AND rider_id = ${riderId}
  `);

  const [riderProfile] = await tx
    .select({ name: riders.name })
    .from(riders)
    .where(eq(riders.id, riderId))
    .limit(1);

  const riderName = riderProfile?.name ?? null;
  const distance = await riderDistanceAtMilestone(riderId, row.id, gps);

  await recordRiderPickedUpTimelineTx(tx, {
    orderCorePk: row.id,
    pickedUpAt: now,
    riderId,
    riderName,
  });

  await recordDispatchedTimelineTx(tx, {
    orderCorePk: row.id,
    dispatchedAt: now,
    riderId,
    riderName,
  });

  await recordRiderAssignmentMilestone(tx, {
    orderCorePk: row.id,
    orderIdText: existingOrderId,
    riderId,
    eventType: "picked_up",
    occurredAt: now,
    distance,
    statusMessage: null,
    metadata: {
      actor_type: "rider",
      actor_id: "GatiMitra App",
    },
  });

  const full = await selectFoodOrderRowForRider(tx, row.id);
  if (!full?.orderId) throw new Error("Food order missing after pickup verification");
  return full;
}

async function loadFoodOrderAwaitingPickupVerification(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  riderId: number,
  orderRef: string
) {
  const [existing] = await tx
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      corePickupOtp: ordersCore.pickupOtp,
      foodPickupOtp: ordersFood.pickupOtp,
      foodStatus: ordersFood.orderStatus,
      status: ordersCore.status,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "food"),
        inArray(ordersCore.status, [...FOOD_REACH_STORE_CORE_STATUSES, "in_transit"])
      )
    )
    .limit(1);

  if (!existing?.id || !existing.orderId) {
    throw Object.assign(new Error("Food order not ready for pickup verification"), {
      statusCode: 409,
    });
  }

  const activeAssignment = await loadActiveRiderAssignmentMilestones(
    tx,
    existing.id,
    riderId
  );
  if (activeAssignment?.pickedUpAt) {
    throw Object.assign(new Error("Food order already picked up"), { statusCode: 409 });
  }

  const coreSt = String(existing.status ?? "").trim();
  if (
    coreSt === "in_transit" &&
    !(FOOD_REACH_STORE_CORE_STATUSES as readonly string[]).includes(coreSt)
  ) {
    const now = new Date();
    await tx
      .update(ordersCore)
      .set({
        status: "reached_store",
        currentStatus: "RIDER_AT_PICKUP",
        actualPickupTime: null,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)));
  }

  let pickupVerificationToken: string | null = null;
  let securePickupToken: string | null = null;
  let foodFormattedOrderId = existing.formattedOrderId;
  try {
    const tokenRows = await tx.execute<{
      pickup_verification_token: string | null;
      formatted_order_id: string | null;
    }>(sql`
      SELECT pickup_verification_token, formatted_order_id
      FROM orders_food
      WHERE order_id = ${existing.id}
      LIMIT 1
    `);
    const tokenMeta = (tokenRows as {
      pickup_verification_token: string | null;
      formatted_order_id: string | null;
    }[])[0];
    pickupVerificationToken = tokenMeta?.pickup_verification_token ?? null;
    foodFormattedOrderId = tokenMeta?.formatted_order_id ?? existing.formattedOrderId;
  } catch (tokenErr) {
    console.warn(
      "[loadFoodOrderAwaitingPickupVerification] pickup_verification_token unavailable:",
      tokenErr
    );
  }

  try {
    const secureRows = await tx.execute<{ token: string | null }>(sql`
      SELECT token
      FROM order_pickup_tokens
      WHERE order_id = ${existing.id}
      LIMIT 1
    `);
    securePickupToken = (secureRows as { token: string | null }[])[0]?.token ?? null;
  } catch (secureErr) {
    console.warn(
      "[loadFoodOrderAwaitingPickupVerification] order_pickup_tokens unavailable:",
      secureErr
    );
  }

  return {
    ...existing,
    pickupVerificationToken,
    securePickupToken,
    foodFormattedOrderId,
  };
}

/** Rider tapped "Okay, I'm picking!" — persisted per active assignment. */
export async function acknowledgeFoodPickupForRider(
  riderId: number,
  orderRef: string
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();

  const summary = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        riderId: ordersCore.riderId,
        foodStatus: ordersFood.orderStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "food")
        )
      )
      .limit(1);

    if (!existing?.id) {
      throw Object.assign(new Error("Food order not found"), { statusCode: 404 });
    }

    const activeAssignment = await loadActiveRiderAssignmentMilestones(
      tx,
      existing.id,
      riderId
    );

    if (activeAssignment?.pickedUpAt) {
      const full = await selectFoodOrderRowForRider(tx, existing.id);
      if (!full?.orderId) throw new Error("Food order missing after update");
      return mapFoodRowForActiveRider(tx, full, riderId, existing.id);
    }

    const foodSt = String(existing.foodStatus ?? "").trim().toUpperCase();
    if (!isMerchantFoodOrderReady(foodSt)) {
      throw Object.assign(
        new Error("Order is not ready yet. Wait for the restaurant to mark it ready."),
        { statusCode: 409 }
      );
    }

    if (!activeAssignment?.pickupAcknowledged) {
      await tx.execute(sql`
        UPDATE order_rider_assignments
        SET
          pickup_acknowledged = TRUE,
          pickup_acknowledged_at = COALESCE(pickup_acknowledged_at, ${now.toISOString()}::timestamptz),
          pickup_acknowledged_by = COALESCE(pickup_acknowledged_by, ${riderId}),
          pickup_acknowledgement_version = GREATEST(pickup_acknowledgement_version, 1),
          updated_at = ${now.toISOString()}::timestamptz
        WHERE order_core_id = ${existing.id}
          AND rider_id = ${riderId}
          AND is_active = TRUE
      `);
    }

    const full = await selectFoodOrderRowForRider(tx, existing.id);
    if (!full?.orderId) throw new Error("Food order missing after update");
    return mapFoodRowForActiveRider(tx, full, riderId, existing.id);
  });

  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    summary.id
  );
  return { ...summary, merchantFeedbackSubmitted };
}

export async function markFoodPickupWithoutVerificationForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload,
  deviceTimestamp?: string
): Promise<RiderOrderSummary> {
  const dbMeta = getDb();
  const [meta] = await dbMeta
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);
  if (meta?.orderType === "parcel") {
    throw Object.assign(
      new Error("Verify the sender pickup OTP before marking this parcel picked up"),
      { statusCode: 409, code: "parcel_pickup_otp_required" }
    );
  }

  const settings = await loadFoodPickupVerificationSettings();
  if (settings.verificationRequired) {
    throw Object.assign(new Error("Pickup verification is required for this order"), {
      statusCode: 409,
    });
  }

  const db = getDb();
  let orderCorePk = 0;
  const updated = await db.transaction(async (tx) => {
    const existing = await loadFoodOrderAwaitingPickupVerification(tx, riderId, orderRef);
    orderCorePk = existing.id;

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "mark_picked_up",
      gps,
    });

    return finalizeFoodPickupVerificationForRider(tx, riderId, existing, gps, {
      deviceTimestamp: deviceTimestamp ?? null,
    });
  });

  try {
    await applyFoodPickupWaitingToBilling(orderCorePk, riderId);
  } catch (err) {
    console.warn("[markFoodPickupWithoutVerificationForRider] waiting billing update failed:", err);
  }

  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    (updated.orderId ?? "").trim()
  );
  void notifyCustomerFoodLifecycle({
    orderIdText: (updated.orderId ?? "").trim(),
    templateCode: "ORDER_OUT_FOR_DELIVERY",
    riderId,
  });
  const orderIdText = (updated.orderId ?? "").trim();
  if (orderIdText) {
    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "OUT_FOR_DELIVERY",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});
  }
  const summary = await mapFoodRowForActiveRider(db, updated, riderId, orderCorePk);
  return { ...summary, merchantFeedbackSubmitted };
}

async function verifyFoodPickupOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  gps?: RiderGpsPayload,
  deviceTimestamp?: string
): Promise<RiderOrderSummary> {
  const settings = await loadFoodPickupVerificationSettings();
  if (!settings.otpEnabled) {
    throw Object.assign(new Error("OTP pickup verification is disabled"), { statusCode: 409 });
  }

  const db = getDb();
  const normalizedOtp = String(otpInput ?? "").trim().replace(/\D/g, "");
  if (normalizedOtp.length !== 4 && normalizedOtp.length !== 6) {
    throw Object.assign(new Error("Enter the pickup OTP"), { statusCode: 400 });
  }

  let orderCorePk = 0;
  const updated = await db.transaction(async (tx) => {
    const existing = await loadFoodOrderAwaitingPickupVerification(tx, riderId, orderRef);
    orderCorePk = existing.id;

    const storedOtp = String(existing.foodPickupOtp ?? existing.corePickupOtp ?? "").trim();
    if (!storedOtp || storedOtp !== normalizedOtp) {
      throw Object.assign(new Error("Incorrect pickup OTP"), { statusCode: 403 });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "mark_picked_up",
      gps,
    });

    const finalized = await finalizeFoodPickupVerificationForRider(tx, riderId, existing, gps, {
      method: "otp",
      otpVerified: true,
      deviceTimestamp: deviceTimestamp ?? null,
    });

    // Keep QR ACTIVE so a reassigned rider can scan the same printed KOT code.
    try {
      await tx.execute(sql`
        UPDATE order_pickup_tokens
        SET status = 'ACTIVE',
            scanned_at = COALESCE(scanned_at, now()),
            scanned_by_rider_id = COALESCE(scanned_by_rider_id, ${riderId}),
            assigned_rider_id = ${riderId},
            used_at = NULL,
            expires_at = NULL,
            updated_at = now()
        WHERE order_id = ${existing.id}
      `);
    } catch (consumeErr) {
      console.warn(
        "[verifyFoodPickupOtpForRider] order_pickup_tokens scan mark failed:",
        consumeErr
      );
    }

    return finalized;
  });

  try {
    await applyFoodPickupWaitingToBilling(orderCorePk, riderId);
  } catch (err) {
    console.warn("[verifyFoodPickupOtpForRider] waiting billing update failed:", err);
  }

  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    (updated.orderId ?? "").trim()
  );

  void import("../../modules/eta/eta.live-engine.js")
    .then(({ runLiveEtaForOrder }) => runLiveEtaForOrder((updated.orderId ?? "").trim(), "RIDER_PICKED_UP"))
    .catch(() => undefined);

  void notifyCustomerFoodLifecycle({
    orderIdText: (updated.orderId ?? "").trim(),
    templateCode: "ORDER_OUT_FOR_DELIVERY",
    riderId,
  });

  const summary = await mapFoodRowForActiveRider(db, updated, riderId, orderCorePk);
  return { ...summary, merchantFeedbackSubmitted };
}

export async function verifyFoodPickupBarcodeForRider(
  riderId: number,
  orderRef: string,
  barcodeInput: string,
  gps?: RiderGpsPayload,
  deviceTimestamp?: string
): Promise<RiderOrderSummary> {
  const settings = await loadFoodPickupVerificationSettings();
  if (!settings.barcodeEnabled) {
    throw Object.assign(new Error("Barcode pickup verification is disabled"), { statusCode: 409 });
  }

  const db = getDb();
  const scanned = String(barcodeInput ?? "").trim();
  if (!scanned) {
    throw Object.assign(new Error("Scan a valid barcode or QR code"), { statusCode: 400 });
  }

  let orderCorePk = 0;
  const updated = await db.transaction(async (tx) => {
    const existing = await loadFoodOrderAwaitingPickupVerification(tx, riderId, orderRef);
    orderCorePk = existing.id;

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "mark_picked_up",
      gps,
    });

    const matches = barcodeMatchesPickupToken(scanned, {
      pickupVerificationToken: existing.pickupVerificationToken,
      securePickupToken: existing.securePickupToken,
      formattedOrderId: existing.foodFormattedOrderId ?? existing.formattedOrderId,
      orderIdText: existing.orderId,
    });

    if (!matches) {
      throw Object.assign(
        new Error("Barcode does not match this order. Scan the bill or merchant QR code."),
        { statusCode: 403 }
      );
    }

    const finalized = await finalizeFoodPickupVerificationForRider(tx, riderId, existing, gps, {
      method: "barcode",
      barcodeValue: scanned,
      deviceTimestamp: deviceTimestamp ?? null,
    });

    // Keep QR ACTIVE so a reassigned rider can scan the same printed KOT code.
    try {
      await tx.execute(sql`
        UPDATE order_pickup_tokens
        SET status = 'ACTIVE',
            scanned_at = COALESCE(scanned_at, now()),
            scanned_by_rider_id = COALESCE(scanned_by_rider_id, ${riderId}),
            assigned_rider_id = ${riderId},
            used_at = NULL,
            expires_at = NULL,
            updated_at = now()
        WHERE order_id = ${existing.id}
      `);
    } catch (consumeErr) {
      console.warn(
        "[verifyFoodPickupBarcodeForRider] order_pickup_tokens scan mark failed:",
        consumeErr
      );
    }

    return finalized;
  });

  try {
    await applyFoodPickupWaitingToBilling(orderCorePk, riderId);
  } catch (err) {
    console.warn("[verifyFoodPickupBarcodeForRider] waiting billing update failed:", err);
  }

  const merchantFeedbackSubmitted = await loadRiderMerchantFeedbackSubmitted(
    db,
    riderId,
    (updated.orderId ?? "").trim()
  );
  void notifyCustomerFoodLifecycle({
    orderIdText: (updated.orderId ?? "").trim(),
    templateCode: "ORDER_OUT_FOR_DELIVERY",
    riderId,
  });
  const summary = await mapFoodRowForActiveRider(db, updated, riderId, orderCorePk);
  return { ...summary, merchantFeedbackSubmitted };
}

async function markReachedFoodCustomerForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  const dbStarted = Date.now();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "food"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Food order not ready for customer arrival"), {
        statusCode: 409,
      });
    }

    const foodSt = String(existing.foodStatus ?? "").trim().toUpperCase();
    if (foodSt !== "OUT_FOR_DELIVERY") {
      throw Object.assign(new Error("Order must be dispatched before reaching customer"), {
        statusCode: 409,
      });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "reach_customer",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "in_transit",
        currentStatus: "REACHED_CUSTOMER",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not update food order"), { statusCode: 409 });
    }

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText: existing.orderId.trim(),
      riderId,
      eventType: "reached_customer",
      occurredAt: now,
      distance,
      statusMessage: "Reached Customer",
    });

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
        restaurantName: ordersFood.restaurantName,
        foodItemsCount: ordersFood.foodItemsCount,
        customerName: ordersFood.customerName,
        customerPhone: ordersFood.customerPhone,
        alternateContactName: ordersCore.alternateContactName,
        alternateContactPhone: ordersCore.alternateContactPhone,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Food order missing after reach customer");
    return mapFoodRowForActiveRider(tx, full, riderId, row.id);
  });
  console.log("[RiderSlideDb]", {
    action: "reached_food_customer",
    txnMs: Date.now() - dbStarted,
    riderId,
  });

  noteRiderOrderLocationMilestone(riderId, updated.id, "reached_user", gps);
  void notifyCustomerFoodLifecycle({
    orderIdText: updated.id,
    templateCode: "ORDER_RIDER_ARRIVING",
    riderId,
  });
  void import("../../lib/otp-radius-notify.js")
    .then(({ notifyCustomerDeliveryOtpOnRadius }) =>
      notifyCustomerDeliveryOtpOnRadius({
        orderIdText: updated.id,
        riderId,
      })
    )
    .catch(() => {});
  return updated;
}

async function markReachedPersonRideDropForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
      })
      .from(ordersCore)
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          inArray(ordersCore.status, ["picked_up", "in_transit"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride not ready for drop arrival"), { statusCode: 409 });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "person_ride",
      milestoneKey: "reach_destination",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "in_transit",
        currentStatus: "REACHED_CUSTOMER",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not update ride"), { statusCode: 409 });
    }

    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText: existing.orderId.trim(),
      riderId,
      eventType: "reached_customer",
      occurredAt: now,
      distance,
      statusMessage: "Reached drop location",
    });

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Ride missing after reach drop");
    return mapRideRowWithStatus(full, full.status, full.currentStatus);
  });

  noteRiderOrderLocationMilestone(riderId, updated.id, "reached_user", gps);
  void notifyCustomerRideLifecycle({
    orderIdText: updated.id,
    templateCode: "RIDE_NEAR_DESTINATION",
    riderId,
  });
  return updated;
}

export async function markReachedCustomerForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (meta?.orderType === "food") {
    return markReachedFoodCustomerForRider(riderId, orderRef, gps);
  }

  if (meta?.orderType === "person_ride") {
    return markReachedPersonRideDropForRider(riderId, orderRef, gps);
  }

  if (meta?.orderType === "parcel") {
    return markReachedParcelCustomerForRider(riderId, orderRef, gps);
  }

  throw Object.assign(new Error("Reach customer is only supported for food, parcel, and person rides"), {
    statusCode: 409,
  });
}

/** Wallet, delivery image, and realtime — must not block verify-delivery-otp response. */
function runFoodDeliveryPostCommitEffects(input: {
  orderCorePk: number;
  orderIdText: string;
  riderId: number;
  proofUrl: string;
  proofKey: string;
  takenAt: Date;
  merchantStoreId: number | null;
}): void {
  const {
    orderCorePk,
    orderIdText,
    riderId,
    proofUrl,
    proofKey,
    takenAt,
    merchantStoreId,
  } = input;

  void (async () => {
    const { creditRiderOrderEarningOnDelivered } = await import(
      "../../lib/credit-rider-order-on-delivered.js"
    );
    const sideTasks: Promise<unknown>[] = [
      finalizeMerchantOrderDelivered({
        orderIdText,
        previousStatus: "OUT_FOR_DELIVERY",
      }),
      creditRiderOrderEarningOnDelivered({
        ordersCoreId: orderCorePk,
        riderId,
        orderType: "food",
        orderIdText,
      }),
      publishOrderEvent(orderIdText, {
        type: "status_changed",
        status: "DELIVERED",
        orderId: orderIdText,
        riderId,
      }),
      notifyCustomerFoodLifecycle({
        orderIdText,
        templateCode: "ORDER_DELIVERED",
        riderId,
      }),
      import("../../modules/eta/eta.live-engine.js").then(({ recordDeliveryEtaAccuracy }) =>
        recordDeliveryEtaAccuracy(orderIdText)
      ),
    ];

    if (merchantStoreId != null && merchantStoreId > 0) {
      sideTasks.push(
        publishStoreEvent(merchantStoreId, {
          type: "order_status_changed",
          orderId: orderIdText,
          status: "DELIVERED",
        })
      );
      sideTasks.push(
        (async () => {
          const { clearMerchantStoreOrderNotificationsByOrderRef } = await import(
            "../../lib/clear-merchant-order-notifications.js"
          );
          await clearMerchantStoreOrderNotificationsByOrderRef(getSql(), {
            merchantStoreId,
            orderIdText,
            formattedOrderId: orderIdText,
          });
        })()
      );
    }

    await Promise.allSettled(sideTasks);
  })().catch((err) => {
    console.warn("[verifyFoodDeliveryOtpForRider] post-commit effects failed:", err);
  });
}

async function verifyFoodDeliveryOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  payload?: RiderDeliveryVerifyPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  const proofUrl = String(payload?.deliveryImageUrl ?? "").trim();
  const proofKey = String(payload?.deliveryImageR2Key ?? "").trim();
  if (!proofUrl || !proofKey) {
    throw Object.assign(new Error("Delivery photo is required"), { statusCode: 400 });
  }
  if (!/\/attachments\/proxy/i.test(proofUrl)) {
    throw Object.assign(new Error("Invalid delivery image reference"), { statusCode: 400 });
  }

  let savedCorePk = 0;
  let savedMerchantStoreId: number | null = null;
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
        merchantStoreId: ordersCore.merchantStoreId,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "food"),
          notInArray(ordersCore.status, ["delivered", "cancelled", "failed"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Food order not ready for delivery"), { statusCode: 409 });
    }

    savedMerchantStoreId = existing.merchantStoreId ?? null;

    const otpCandidates = await loadFoodDeliveryOtpCandidates(tx, existing.id);
    assertFoodDeliveryOtpMatch(otpInput, otpCandidates);

    const foodSt = String(existing.foodStatus ?? "").trim().toUpperCase();
    if (foodSt !== "OUT_FOR_DELIVERY") {
      throw Object.assign(new Error("Order is not out for delivery"), { statusCode: 409 });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "food",
      milestoneKey: "mark_delivered",
      gps: payload,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "delivered",
        currentStatus: "DELIVERED",
        actualDeliveryTime: now,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not confirm delivery"), { statusCode: 409 });
    }

    await tx
      .update(ordersFood)
      .set({
        orderStatus: "DELIVERED",
        deliveredAt: now,
        updatedAt: now,
      })
      .where(eq(ordersFood.orderId, row.id));

    try {
      await tx.execute(sql`SAVEPOINT rider_delivery_assignment`);
      await tx.execute(sql`
        UPDATE delivery_assignments
        SET
          assignment_status = 'DELIVERED',
          delivered_at = COALESCE(delivered_at, ${now.toISOString()}::timestamptz),
          updated_at = ${now.toISOString()}::timestamptz
        WHERE order_id = ${existing.orderId.trim()} AND rider_id = ${riderId}
      `);
      await tx.execute(sql`RELEASE SAVEPOINT rider_delivery_assignment`);
    } catch (daErr) {
      try {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT rider_delivery_assignment`);
      } catch {
        /* savepoint may not exist */
      }
      console.warn("[verifyFoodDeliveryOtpForRider] delivery_assignments update skipped:", daErr);
    }

    const [riderProfile] = await tx
      .select({ name: riders.name })
      .from(riders)
      .where(eq(riders.id, riderId))
      .limit(1);

    const riderName = riderProfile?.name ?? null;
    const hasGps =
      payload?.lat != null &&
      payload?.lng != null &&
      Number.isFinite(payload.lat) &&
      Number.isFinite(payload.lng);
    const distance = hasGps
      ? await riderDistanceAtMilestone(riderId, row.id, payload)
      : undefined;

    savedCorePk = row.id;

    try {
      await tx.execute(sql`SAVEPOINT rider_delivered_timeline`);
      await recordDeliveredTimelineTx(tx, {
        orderCorePk: row.id,
        deliveredAt: now,
        riderId,
        riderName,
      });
      await tx.execute(sql`RELEASE SAVEPOINT rider_delivered_timeline`);
    } catch (timelineErr) {
      try {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT rider_delivered_timeline`);
      } catch {
        /* ignore */
      }
      console.warn("[verifyFoodDeliveryOtpForRider] order_timelines insert skipped:", timelineErr);
    }

    try {
      await tx.execute(sql`SAVEPOINT rider_delivered_milestone`);
      await recordRiderAssignmentMilestone(tx, {
        orderCorePk: row.id,
        orderIdText: existing.orderId.trim(),
        riderId,
        eventType: "delivered",
        occurredAt: now,
        distance,
        statusMessage: "Delivered",
      });
      await tx.execute(sql`RELEASE SAVEPOINT rider_delivered_milestone`);
    } catch (milestoneErr) {
      try {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT rider_delivered_milestone`);
      } catch {
        /* ignore */
      }
      console.warn("[verifyFoodDeliveryOtpForRider] rider milestone skipped:", milestoneErr);
    }

    try {
      await tx.execute(sql`SAVEPOINT rider_delivery_proof`);
      await recordOrderDeliveryProofImageTx(tx, {
        orderCorePk: row.id,
        riderId,
        imageUrl: proofUrl,
        r2Key: proofKey || null,
        takenAt: now,
      });
      await tx.execute(sql`RELEASE SAVEPOINT rider_delivery_proof`);
    } catch (imgErr) {
      try {
        await tx.execute(sql`ROLLBACK TO SAVEPOINT rider_delivery_proof`);
      } catch {
        /* ignore */
      }
      console.warn("[verifyFoodDeliveryOtpForRider] delivery image save skipped:", imgErr);
    }

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        tipAmount: ordersCore.tipAmount,
        billingSnapshot: ordersCore.billingSnapshot,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        foodStatus: ordersFood.orderStatus,
        restaurantName: ordersFood.restaurantName,
        foodItemsCount: ordersFood.foodItemsCount,
        customerName: ordersFood.customerName,
        customerPhone: ordersFood.customerPhone,
        alternateContactName: ordersCore.alternateContactName,
        alternateContactPhone: ordersCore.alternateContactPhone,
        deliveryPrimaryContactName: ordersCore.deliveryPrimaryContactName,
        deliveryPrimaryContactPhone: ordersCore.deliveryPrimaryContactPhone,
      })
      .from(ordersCore)
      .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Food order missing after delivery");
    const summary = await mapFoodRowForActiveRider(tx, full, riderId, row.id);
    return { summary, orderIdText: existing.orderId.trim() };
  });

  if (savedCorePk > 0) {
    runFoodDeliveryPostCommitEffects({
      orderCorePk: savedCorePk,
      orderIdText: updated.orderIdText,
      riderId,
      proofUrl,
      proofKey,
      takenAt: now,
      merchantStoreId: savedMerchantStoreId,
    });
  }

  return updated.summary;
}

export async function verifyDeliveryOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  payload?: RiderDeliveryVerifyPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const [meta] = await db
    .select({ orderType: ordersCore.orderType })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (meta?.orderType === "food") {
    return verifyFoodDeliveryOtpForRider(riderId, orderRef, otpInput, payload);
  }

  if (meta?.orderType === "parcel") {
    return verifyParcelDeliveryOtpForRider(riderId, orderRef, otpInput, payload);
  }

  if (meta?.orderType === "person_ride") {
    throw Object.assign(
      new Error("Person rides are completed without drop OTP — use complete ride"),
      { statusCode: 409 }
    );
  }

  throw Object.assign(new Error("Delivery OTP is only supported for food and parcel orders"), {
    statusCode: 409,
  });
}

async function finalizePersonRideAfterComplete(
  orderCorePk: number,
  riderId: number,
  orderIdText: string
): Promise<void> {
  try {
    await applyRidePickupWaitingToBilling(orderCorePk, riderId);
  } catch (err) {
    console.warn("[completePersonRideForRider] waiting billing update failed:", err);
  }
  try {
    await persistRideRiderAcceptPayoutSnapshot(orderCorePk, riderId);
  } catch {
    /* payout snapshot is best-effort */
  }
  try {
    await reconcileAndSettlePersonRideCustomerPayable(orderCorePk);
  } catch (err) {
    console.warn("[completePersonRideForRider] customer payable settle failed:", err);
  }
  try {
    const db = getDb();
    const [payRow] = await db
      .select({
        paymentStatus: ordersCore.paymentStatus,
        grandTotal: ordersCore.grandTotal,
        checkoutMetadata: ordersCore.checkoutMetadata,
        billingSnapshot: ordersCore.billingSnapshot,
      })
      .from(ordersCore)
      .where(eq(ordersCore.id, orderCorePk))
      .limit(1);
    const payable = resolvePersonRideCustomerPayable({
      grandTotal: payRow?.grandTotal,
      checkoutMetadata: payRow?.checkoutMetadata,
      billingSnapshot: payRow?.billingSnapshot,
    });
    if (
      isRideFareAwaitingCustomerPayment({
        paymentStatus: payRow?.paymentStatus,
        customerPayable: payable,
      })
    ) {
      return;
    }
    if (!(payable > 0.005)) {
      // Free (offer) ride: credit the rider through the settlement engine now —
      // the full earning, company-funded, recorded like every other ride.
      const { settleZeroBillRide } = await import("../rides/ride-zero-bill.service.js");
      await settleZeroBillRide(orderCorePk);
      return;
    }
    const { creditRiderOrderEarningOnDelivered } = await import(
      "../../lib/credit-rider-order-on-delivered.js"
    );
    await creditRiderOrderEarningOnDelivered({
      ordersCoreId: orderCorePk,
      riderId,
      orderType: "person_ride",
      orderIdText,
    });
  } catch (err) {
    console.warn("[completePersonRideForRider] rider wallet credit skipped:", err);
  }
}

export async function completePersonRideForRider(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  let savedCorePk = 0;
  let savedOrderIdText = "";

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
      })
      .from(ordersCore)
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          inArray(ordersCore.status, ["picked_up", "in_transit"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride not ready for completion"), { statusCode: 409 });
    }

    const currentSt = String(existing.currentStatus ?? "").trim().toUpperCase();
    if (currentSt !== "REACHED_CUSTOMER") {
      throw Object.assign(new Error("Reach drop location before completing the ride"), {
        statusCode: 409,
      });
    }

    await assertRiderMilestoneGeoFence({
      riderId,
      orderCorePk: existing.id,
      serviceType: "person_ride",
      milestoneKey: "complete_ride",
      gps,
    });

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "delivered",
        currentStatus: "DELIVERED",
        actualDeliveryTime: now,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not complete ride"), { statusCode: 409 });
    }

    const orderIdText = existing.orderId.trim();
    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "delivered",
      occurredAt: now,
      distance,
      statusMessage: "Ride completed",
    });

    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "DELIVERED",
      previousStatus: currentSt,
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Ride completed",
      occurredAt: now,
    });

    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "DELIVERED",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        billingSnapshot: ordersCore.billingSnapshot,
        paymentMethod: ordersCore.paymentMethod,
        paymentStatus: ordersCore.paymentStatus,
        tipAmount: ordersCore.tipAmount,
        checkoutMetadata: ordersCore.checkoutMetadata,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        customerTipAmount: ordersRide.customerTipAmount,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
        adminRiderPaymentClearedAt: ordersRide.adminRiderPaymentClearedAt,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Ride missing after completion");
    savedCorePk = row.id;
    savedOrderIdText = orderIdText;
    return mapRideRowWithStatus(full, "delivered", full.currentStatus);
  });

  if (savedCorePk > 0) {
    await finalizePersonRideAfterComplete(savedCorePk, riderId, savedOrderIdText);
    return getRideOrderForRider(riderId, savedOrderIdText);
  }

  const withDistances = await attachRiderOrderDistanceBreakdown(riderId, savedCorePk, updated);
  return withDistances;
}

async function verifyPersonRideDropOtpForRider(
  riderId: number,
  orderRef: string,
  otpInput: string,
  payload?: RiderGpsPayload
): Promise<RiderOrderSummary> {
  const gps = payload;
  const db = getDb();
  const now = new Date();
  const normalizedOtp = String(otpInput ?? "").trim().replace(/\D/g, "");
  if (normalizedOtp.length !== 4) {
    throw Object.assign(new Error("Enter the 4-digit drop OTP"), { statusCode: 400 });
  }

  let savedCorePk = 0;
  let savedOrderIdText = "";

  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        deliveryOtp: ordersCore.deliveryOtp,
      })
      .from(ordersCore)
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride"),
          inArray(ordersCore.status, ["picked_up", "in_transit"])
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride not ready for completion"), { statusCode: 409 });
    }

    const storedOtp = String(existing.deliveryOtp ?? "").trim();
    if (!storedOtp || storedOtp !== normalizedOtp) {
      throw Object.assign(new Error("Incorrect drop OTP"), { statusCode: 403 });
    }

    const [row] = await tx
      .update(ordersCore)
      .set({
        status: "delivered",
        currentStatus: "DELIVERED",
        actualDeliveryTime: now,
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, existing.id), eq(ordersCore.riderId, riderId)))
      .returning({ id: ordersCore.id });

    if (!row?.id) {
      throw Object.assign(new Error("Could not complete ride"), { statusCode: 409 });
    }

    const orderIdText = existing.orderId.trim();
    const distance = await riderDistanceAtMilestone(riderId, row.id, gps);
    await recordRiderAssignmentMilestone(tx, {
      orderCorePk: row.id,
      orderIdText,
      riderId,
      eventType: "delivered",
      occurredAt: now,
      distance,
      statusMessage: "Ride completed",
    });

    await appendOrderTimeline(tx, {
      orderCorePk: row.id,
      status: "DELIVERED",
      previousStatus: String(existing.currentStatus ?? "REACHED_CUSTOMER"),
      actorType: "rider",
      actorId: riderId,
      statusMessage: "Drop OTP verified — ride completed",
      occurredAt: now,
    });

    void publishOrderEvent(orderIdText, {
      type: "status_changed",
      status: "DELIVERED",
      orderId: orderIdText,
      riderId,
    }).catch(() => {});

    void notifyCustomerRideLifecycle({
      orderIdText,
      templateCode: "RIDE_COMPLETED",
      riderId,
    });

    const [full] = await tx
      .select({
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        pickupAddressRaw: ordersCore.pickupAddressRaw,
        pickupAddressNormalized: ordersCore.pickupAddressNormalized,
        pickupLat: ordersCore.pickupLat,
        pickupLon: ordersCore.pickupLon,
        pickupAddressGeocoded: ordersCore.pickupAddressGeocoded,
        dropAddressRaw: ordersCore.dropAddressRaw,
        dropLat: ordersCore.dropLat,
        dropLon: ordersCore.dropLon,
        dropAddressGeocoded: ordersCore.dropAddressGeocoded,
        distanceKm: ordersCore.distanceKm,
        riderEarning: ordersCore.riderEarning,
        fareAmount: ordersCore.fareAmount,
        grandTotal: ordersCore.grandTotal,
        billingSnapshot: ordersCore.billingSnapshot,
        paymentMethod: ordersCore.paymentMethod,
        paymentStatus: ordersCore.paymentStatus,
        tipAmount: ordersCore.tipAmount,
        checkoutMetadata: ordersCore.checkoutMetadata,
        createdAt: ordersCore.createdAt,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
        rideType: ordersRide.rideType,
        estimatedFare: ordersRide.estimatedFare,
        searchExpiresAt: ordersRide.searchExpiresAt,
        pickupOtpVerifiedAt: ordersRide.pickupOtpVerifiedAt,
        customerTipAmount: ordersRide.customerTipAmount,
        passengerName: ordersRide.passengerName,
        passengerPhone: ordersRide.passengerPhone,
        customerFullName: customers.fullName,
        customerPrimaryMobile: customers.primaryMobile,
      })
      .from(ordersCore)
      .innerJoin(ordersRide, eq(ordersRide.orderId, ordersCore.id))
      .leftJoin(customers, eq(ordersCore.customerId, customers.id))
      .where(eq(ordersCore.id, row.id))
      .limit(1);

    if (!full?.orderId) throw new Error("Ride missing after completion");
    savedCorePk = row.id;
    savedOrderIdText = orderIdText;
    return mapRideRowWithStatus(full, "delivered", full.currentStatus);
  });

  if (savedCorePk > 0) {
    await finalizePersonRideAfterComplete(savedCorePk, riderId, savedOrderIdText);
    const refreshed = await getRideOrderForRider(riderId, savedOrderIdText);
    noteRiderOrderLocationMilestone(riderId, refreshed.id, "delivered");
    return refreshed;
  }

  noteRiderOrderLocationMilestone(riderId, updated.id, "delivered");
  return updated;
}

/**
 * Food rider self-cancel is allowed after pickup / out-for-delivery (penalty via
 * Financial Rule Engine AFTER_MARK_PICKUP). Only terminal/closed statuses block.
 * Mirrors person-ride: RIDER_UNASSIGNABLE_STATUSES includes picked_up / in_transit.
 */
const FOOD_RIDER_SELF_CANCEL_BLOCKED_FOOD_STATUS = new Set([
  "DELIVERED",
  "CANCELLED",
  "RTO",
]);

const RIDER_UNASSIGNABLE_STATUSES = new Set([
  "accepted",
  "reached_store",
  PERSON_RIDE_AT_USER_STATUS,
  // After pickup / trip started — rider may still self-cancel (penalty applies).
  "picked_up",
  "in_transit",
]);

async function applySelfCancelPenaltyForRider(args: {
  riderId: number;
  orderCoreId: number;
  orderType: "food" | "person_ride";
  reasonCode: string;
}): Promise<{ penaltyApplied: boolean; penaltyAmount: number }> {
  const { applyRiderAppCancellationPenalty } = await import(
    "../../lib/rider-cancellation-penalty.service.js"
  );
  const penalty = await applyRiderAppCancellationPenalty({
    riderId: args.riderId,
    orderCoreId: args.orderCoreId,
    orderType: args.orderType,
    reasonCode: args.reasonCode,
  });
  return {
    penaltyApplied: Boolean(penalty.applied),
    penaltyAmount: penalty.amount ?? 0,
  };
}

export async function cancelAssignedRideForRider(
  riderId: number,
  orderRef: string,
  input: { reasonCode: string; reasonText?: string | null }
): Promise<{
  ok: true;
  penaltyApplied?: boolean;
  penaltyAmount?: number;
  formattedOrderId?: string | null;
  cancelledByType?: "rider";
}> {
  const db = getDb();
  const now = new Date();
  const reasonCode = input.reasonCode?.trim();
  if (!reasonCode) {
    throw Object.assign(new Error("Cancellation reason is required"), { statusCode: 400 });
  }

  const cancelled = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: ordersCore.id,
        orderId: ordersCore.orderId,
        formattedOrderId: ordersCore.formattedOrderId,
        status: ordersCore.status,
        currentStatus: ordersCore.currentStatus,
      })
      .from(ordersCore)
      .where(
        and(
          orderRefWhere(orderRef),
          eq(ordersCore.riderId, riderId),
          eq(ordersCore.orderType, "person_ride")
        )
      )
      .limit(1);

    if (!existing?.id || !existing.orderId) {
      throw Object.assign(new Error("Ride order not found"), { statusCode: 404 });
    }

    const st = String(existing.status ?? "").trim().toLowerCase();
    if (!RIDER_UNASSIGNABLE_STATUSES.has(st)) {
      throw Object.assign(
        new Error(
          st === "delivered" || st === "cancelled"
            ? "Ride is already closed and cannot be cancelled"
            : "Ride cannot be cancelled in current status"
        ),
        { statusCode: 409 }
      );
    }

    const orderIdText = existing.orderId.trim();
    const reasonText = input.reasonText?.trim() || null;

    return {
      orderCoreId: existing.id,
      orderIdText,
      formattedOrderId: existing.formattedOrderId,
      reasonText,
      status: st,
      currentStatus: existing.currentStatus,
    };
  });

  let penalty: { penaltyApplied: boolean; penaltyAmount: number } = {
    penaltyApplied: false,
    penaltyAmount: 0,
  };
  try {
    penalty = await applySelfCancelPenaltyForRider({
      riderId,
      orderCoreId: cancelled.orderCoreId,
      orderType: "person_ride",
      reasonCode,
    });
  } catch (err) {
    // Never block unassign/redispatch on wallet debit failure — ledger can be reconciled later.
    console.warn("[cancelAssignedRideForRider] penalty apply failed:", err);
  }

  await db.transaction(async (tx) => {
    await recordRideRiderUnassign(tx, {
      orderCorePk: cancelled.orderCoreId,
      orderIdText: cancelled.orderIdText,
      riderId,
      reasonCode,
      reasonText: cancelled.reasonText,
      coreStatusBefore: String(cancelled.currentStatus ?? cancelled.status),
      occurredAt: now,
    });

    await tx
      .update(ordersCore)
      .set({
        riderId: null,
        status: "assigned",
        currentStatus: "SEARCHING_RIDER",
        updatedAt: now,
      })
      .where(and(eq(ordersCore.id, cancelled.orderCoreId), eq(ordersCore.riderId, riderId)));

    await tx
      .update(ordersRide)
      .set({
        assignedRiderId: null,
        riderAssignedAt: null,
        riderReachedPickupAt: null,
        updatedAt: now,
      })
      .where(eq(ordersRide.orderId, cancelled.orderCoreId));

    await appendOrderTimeline(tx, {
      orderCorePk: cancelled.orderCoreId,
      status: "SEARCHING_RIDER",
      previousStatus: String(cancelled.currentStatus ?? cancelled.status).toUpperCase(),
      actorType: "rider",
      actorId: riderId,
      statusMessage: cancelled.reasonText ?? reasonCode,
      occurredAt: now,
      metadata: {
        riderUnassign: true,
        reasonCode,
        reasonText: cancelled.reasonText,
        serviceType: "person_ride",
        penaltyApplied: penalty.penaltyApplied,
        penaltyAmount: penalty.penaltyAmount,
      },
    });
  });

  await recordRiderDispatchExclusion({
    orderCoreId: cancelled.orderCoreId,
    orderId: cancelled.orderIdText,
    riderId,
    exclusionSource: "rider_cancel_assigned",
    reasonCode,
    reasonText: cancelled.reasonText,
    actorType: "rider",
    actorId: String(riderId),
    metadata: { serviceType: "person_ride" },
  });

  await recordDispatchAssignmentAudit({
    orderCoreId: cancelled.orderCoreId,
    orderId: cancelled.orderIdText,
    riderId,
    eventType: "cancelled",
    cancelledAt: now,
    removalReason: cancelled.reasonText ?? reasonCode,
    actorType: "rider",
    actorId: String(riderId),
    metadata: { reasonCode, reasonText: cancelled.reasonText, serviceType: "person_ride" },
    occurredAt: now,
  });

  const { notifyCustomerRideCaptainCancelled } = await import(
    "../../lib/customer-ride-captain-notify.js"
  );
  void notifyCustomerRideCaptainCancelled(cancelled.orderCoreId, cancelled.orderIdText);

  const { restartOrderDispatch } = await import("../../lib/order-dispatch.service.js");
  void restartOrderDispatch(cancelled.orderCoreId);

  return {
    ok: true as const,
    penaltyApplied: penalty.penaltyApplied,
    penaltyAmount: penalty.penaltyAmount,
    formattedOrderId: cancelled.formattedOrderId?.trim() || null,
    cancelledByType: "rider" as const,
  };
}

export async function cancelAssignedFoodForRider(
  riderId: number,
  orderRef: string,
  input: { reasonCode: string; reasonText?: string | null }
): Promise<{
  ok: true;
  penaltyApplied?: boolean;
  penaltyAmount?: number;
  formattedOrderId?: string | null;
  cancelledByType?: "rider";
}> {
  const db = getDb();
  const reasonCode = input.reasonCode?.trim();
  if (!reasonCode) {
    throw Object.assign(new Error("Cancellation reason is required"), { statusCode: 400 });
  }

  const [existing] = await db
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      formattedOrderId: ordersCore.formattedOrderId,
      foodStatus: ordersFood.orderStatus,
    })
    .from(ordersCore)
    .innerJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(
      and(
        orderRefWhere(orderRef),
        eq(ordersCore.riderId, riderId),
        eq(ordersCore.orderType, "food")
      )
    )
    .limit(1);

  if (!existing?.id || !existing.orderId) {
    throw Object.assign(new Error("Food order not found"), { statusCode: 404 });
  }

  const foodSt = String(existing.foodStatus ?? "")
    .trim()
    .toUpperCase();
  if (FOOD_RIDER_SELF_CANCEL_BLOCKED_FOOD_STATUS.has(foodSt)) {
    throw Object.assign(new Error("Delivery cannot be cancelled in current status"), {
      statusCode: 409,
    });
  }

  const penalty = await applySelfCancelPenaltyForRider({
    riderId,
    orderCoreId: existing.id,
    orderType: "food",
    reasonCode,
  });

  const { unassignFoodRiderAndRestartDispatch } = await import(
    "../../lib/food-rider-unassign.service.js"
  );

  try {
    await unassignFoodRiderAndRestartDispatch({
      orderCorePk: existing.id,
      orderIdText: existing.orderId.trim(),
      riderId,
      reasonCode,
      reasonText: input.reasonText?.trim() || null,
      removedBy: String(riderId),
      actorType: "rider",
      actorId: String(riderId),
      awaitDispatchRestart: false,
    });
  } catch (err) {
    const replay = await loadSelfCancelReplayResult(riderId, existing.id);
    if (replay) {
      return {
        ok: true as const,
        penaltyApplied: Boolean(penalty.penaltyApplied) || replay.penaltyApplied,
        penaltyAmount:
          Number(penalty.penaltyAmount ?? 0) > 0
            ? Number(penalty.penaltyAmount)
            : replay.penaltyAmount,
        formattedOrderId: existing.formattedOrderId?.trim() || null,
        cancelledByType: "rider" as const,
      };
    }
    throw err;
  }

  return {
    ok: true as const,
    penaltyApplied: penalty.penaltyApplied,
    penaltyAmount: penalty.penaltyAmount,
    formattedOrderId: existing.formattedOrderId?.trim() || null,
    cancelledByType: "rider" as const,
  };
}

async function riderAlreadySelfCancelledAssigned(
  riderId: number,
  orderCoreId: number
): Promise<boolean> {
  const pg = getSql();
  try {
    const excluded = (await pg`
      SELECT 1 AS ok
      FROM order_rider_dispatch_exclusions
      WHERE order_core_id = ${orderCoreId}
        AND rider_id = ${riderId}
        AND exclusion_source = 'rider_cancel_assigned'
      LIMIT 1
    `) as Array<{ ok: number }>;
    if (excluded.length > 0) return true;
  } catch {
    /* optional table */
  }

  try {
    const cancelled = (await pg`
      SELECT 1 AS ok
      FROM order_rider_assignments
      WHERE order_core_id = ${orderCoreId}
        AND rider_id = ${riderId}
        AND assignment_status::text = 'cancelled'
      LIMIT 1
    `) as Array<{ ok: number }>;
    if (cancelled.length > 0) return true;
  } catch {
    /* optional table */
  }

  return false;
}

async function loadSelfCancelReplayResult(
  riderId: number,
  orderCoreId: number
): Promise<{ ok: true; penaltyApplied: boolean; penaltyAmount: number } | null> {
  if (!(await riderAlreadySelfCancelledAssigned(riderId, orderCoreId))) return null;

  let penaltyAmount = 0;
  try {
    const ledgerRows = await getDb().execute<{ total: string | null }>(sql`
      SELECT COALESCE(SUM(amount), 0)::text AS total
      FROM wallet_ledger
      WHERE rider_id = ${riderId}
        AND direction = 'DEBIT'
        AND ref LIKE ${`rider_cancel_pen:${orderCoreId}:%`}
    `);
    const ledgerTotal = Number((ledgerRows as { total: string | null }[])[0]?.total ?? 0);
    if (Number.isFinite(ledgerTotal) && ledgerTotal > 0) penaltyAmount = ledgerTotal;
  } catch {
    /* optional ledger */
  }

  return {
    ok: true as const,
    penaltyApplied: penaltyAmount > 0,
    penaltyAmount,
  };
}

function riderCancelErrStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object" || !("statusCode" in err)) return undefined;
  const n = Number((err as { statusCode?: unknown }).statusCode);
  return Number.isFinite(n) ? n : undefined;
}

export async function cancelAssignedOrderForRider(
  riderId: number,
  orderRef: string,
  input: { reasonCode: string; reasonText?: string | null }
): Promise<{
  ok: true;
  penaltyApplied?: boolean;
  penaltyAmount?: number;
  formattedOrderId?: string | null;
  cancelledByType?: "rider";
}> {
  const db = getDb();
  const [existing] = await db
    .select({
      id: ordersCore.id,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
    })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!existing?.id || !existing.orderType) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }

  const assignedToCaller = Number(existing.riderId) === riderId;
  if (!assignedToCaller) {
    const replay = await loadSelfCancelReplayResult(riderId, existing.id);
    if (replay) return replay;
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }

  const orderType = String(existing.orderType).trim().toLowerCase();
  try {
    if (orderType === "food" || orderType === "person_ride") {
      const result =
        orderType === "food"
          ? await cancelAssignedFoodForRider(riderId, orderRef, input)
          : await cancelAssignedRideForRider(riderId, orderRef, input);
      // Immediate cancellation-rate auto-block re-evaluation (fire-and-forget; never blocks cancel).
      const { evaluateRiderCancellationBlocksSafe } = await import(
        "../../lib/rider-cancellation-auto-block.service.js"
      );
      evaluateRiderCancellationBlocksSafe(riderId, orderType);
      return result;
    }
  } catch (err) {
    const status = riderCancelErrStatus(err);
    if (status === 404 || status === 409) {
      const replay = await loadSelfCancelReplayResult(riderId, existing.id);
      if (replay) return replay;
    }
    throw err;
  }

  throw Object.assign(new Error("Order type does not support rider cancellation"), {
    statusCode: 409,
  });
}

const RIDER_MERCHANT_PICKUP_FEEDBACK_TAGS = new Set([
  "order_given_on_time",
  "merchant_was_nice",
  "easy_to_find",
  "pickup_experience_good",
  "waiting_time_ok",
  "waiting_time_long",
  "long_wait_time",
  "order_not_ready",
  "rude_behavior",
  "wrong_items",
]);

const RIDER_MERCHANT_PICKUP_FEEDBACK_LABELS: Record<string, string> = {
  order_given_on_time: "Order given on time",
  merchant_was_nice: "Merchant was nice",
  easy_to_find: "Easy to find store",
  pickup_experience_good: "Smooth pickup experience",
  waiting_time_ok: "Waiting time was fine",
  waiting_time_long: "Long waiting time",
  long_wait_time: "Long wait time",
  order_not_ready: "Order not ready",
  rude_behavior: "Rude behavior",
  wrong_items: "Wrong items",
};

function normalizeFeedbackTagIds(raw: unknown, allowed: Set<string>): string[] {
  return [
    ...new Set(
      (Array.isArray(raw) ? raw : [])
        .map((t) => String(t ?? "").trim())
        .filter((t) => allowed.has(t))
    ),
  ];
}

function feedbackTagLabels(ids: string[], labels: Record<string, string>): string[] {
  return ids.map((id) => labels[id] ?? id);
}

function normalizeFeedbackMessages(raw: unknown, max = 12): string[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .map((m) => String(m ?? "").trim())
        .filter((m) => m.length > 0)
        .map((m) => m.slice(0, 200))
    ),
  ].slice(0, max);
}

/** Safe TEXT[] literal for postgres.js — avoids ERR_INVALID_ARG_TYPE on JS arrays. */
function buildPostgresTextArrayLiteral(items: string[]): string {
  return `{${items
    .map((s) => {
      const t = String(s);
      return `"${t.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    })
    .join(",")}}`;
}

export type RiderMerchantPickupFeedbackPayload = {
  rating?: number;
  tags?: string[];
  messages?: string[];
  skipped?: boolean;
};

async function loadRiderMerchantFeedbackSubmitted(
  db: ReturnType<typeof getDb>,
  riderId: number,
  orderRef: string | number
): Promise<boolean> {
  const orderRefText = String(orderRef ?? "").trim();
  if (!orderRefText) return false;
  const { isNumericId, orderIdNum } = parseOrderRefParam(orderRefText);
  const coreIdMatch = isNumericId ? orderIdNum : -1;
  try {
    const rows = await db.execute<{ submitted: boolean }>(sql`
      SELECT
        (
          ora.rider_merchant_feedback_at IS NOT NULL
          OR ora.rider_merchant_feedback_skipped = TRUE
        ) AS submitted
      FROM order_rider_assignments ora
      INNER JOIN orders_core oc ON oc.id = ora.order_core_id
      LEFT JOIN orders_food f ON f.order_id = oc.id
      WHERE ora.rider_id = ${riderId}
        AND (
          oc.order_id = ${orderRefText}
          OR oc.formatted_order_id = ${orderRefText}
          OR oc.id = ${coreIdMatch}
          OR f.formatted_order_id = ${orderRefText}
          OR f.core_order_id = ${orderRefText}
        )
      ORDER BY ora.id DESC
      LIMIT 1
    `);
    return (rows as { submitted: boolean }[])[0]?.submitted === true;
  } catch (err) {
    console.warn("[loadRiderMerchantFeedbackSubmitted] lookup failed:", err);
    return false;
  }
}

export async function submitRiderMerchantPickupFeedback(
  riderId: number,
  orderRef: string,
  payload: RiderMerchantPickupFeedbackPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  const skipped = payload.skipped === true;

  const [meta] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      foodStatus: ordersFood.orderStatus,
    })
    .from(ordersCore)
    .leftJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!meta?.coreId || !meta.orderId) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }
  if (meta.orderType !== "food") {
    throw Object.assign(new Error("Merchant feedback is only for food orders"), { statusCode: 409 });
  }
  if (meta.riderId !== riderId) {
    throw Object.assign(new Error("Order not assigned to you"), { statusCode: 403 });
  }

  const coreSt = String(meta.status ?? "").trim();
  const currentSt = String(meta.currentStatus ?? "").trim().toUpperCase();
  const foodSt = String(meta.foodStatus ?? "").trim().toUpperCase();
  const pickupVerified =
    foodSt === "OUT_FOR_DELIVERY" ||
    currentSt === "OUT_FOR_DELIVERY" ||
    coreSt === "picked_up" ||
    coreSt === "in_transit";
  if (!pickupVerified) {
    throw Object.assign(new Error("Complete pickup verification before submitting feedback"), {
      statusCode: 409,
    });
  }

  const alreadySubmitted = await loadRiderMerchantFeedbackSubmitted(db, riderId, meta.orderId.trim());
  if (alreadySubmitted) {
    return getFoodOrderForRider(riderId, orderRef);
  }

  let rating: number | null = null;
  let normalizedTagIds: string[] = [];
  let feedbackMessages: string[] = [];

  if (!skipped) {
    const ratingNum = Number(payload.rating);
    if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
      throw Object.assign(new Error("Select a rating from 1 to 5"), { statusCode: 400 });
    }
    rating = ratingNum;
    normalizedTagIds = normalizeFeedbackTagIds(payload.tags, RIDER_MERCHANT_PICKUP_FEEDBACK_TAGS);
    const derivedMessages = feedbackTagLabels(
      normalizedTagIds,
      RIDER_MERCHANT_PICKUP_FEEDBACK_LABELS
    );
    const explicitMessages = normalizeFeedbackMessages(payload.messages);
    feedbackMessages =
      explicitMessages.length > 0 ? explicitMessages : derivedMessages;
  }

  const feedbackAt = skipped ? sql`NULL` : sql`${now.toISOString()}::timestamptz`;

  const assignmentRow = await db.execute<{ id: number }>(sql`
    SELECT id
    FROM order_rider_assignments
    WHERE order_core_id = ${meta.coreId}
      AND rider_id = ${riderId}
    ORDER BY is_active DESC, id DESC
    LIMIT 1
  `);
  const assignmentId = Number((assignmentRow as { id: number }[])[0]?.id ?? 0);
  if (!assignmentId) {
    throw Object.assign(new Error("No rider assignment found for this order"), {
      statusCode: 404,
    });
  }

  await db.execute(sql`
    UPDATE order_rider_assignments
    SET
      rider_merchant_rating = ${skipped ? null : rating},
      rider_merchant_feedback_tags = ${
        skipped ? sql`NULL::jsonb` : sql`${JSON.stringify(normalizedTagIds)}::jsonb`
      },
      rider_merchant_feedback_messages = ${
        skipped || feedbackMessages.length === 0
          ? sql`NULL::text[]`
          : sql`${buildPostgresTextArrayLiteral(feedbackMessages)}::text[]`
      },
      rider_merchant_feedback_at = ${feedbackAt},
      rider_merchant_feedback_skipped = ${skipped},
      updated_at = ${now.toISOString()}::timestamptz
    WHERE id = ${assignmentId}
  `);

  return getFoodOrderForRider(riderId, orderRef);
}

const RIDER_CUSTOMER_DELIVERY_FEEDBACK_TAGS = new Set([
  "polite_customer",
  "clear_instructions",
  "easy_to_find",
  "quick_handover",
  "long_wait_at_door",
  "hard_to_find",
  "rude_customer",
  "wrong_address",
  "customer_unreachable",
]);

const RIDER_CUSTOMER_DELIVERY_FEEDBACK_LABELS: Record<string, string> = {
  polite_customer: "Polite & cooperative",
  clear_instructions: "Clear delivery instructions",
  easy_to_find: "Easy to find location",
  quick_handover: "Quick handover",
  long_wait_at_door: "Long wait at door",
  hard_to_find: "Hard to find address",
  rude_customer: "Rude or unresponsive",
  wrong_address: "Wrong address given",
  customer_unreachable: "Customer unreachable",
};

export type RiderCustomerDeliveryFeedbackPayload = {
  rating?: number;
  tags?: string[];
  messages?: string[];
  comment?: string;
  skipped?: boolean;
};

async function loadRiderCustomerFeedbackSubmitted(
  db: ReturnType<typeof getDb>,
  riderId: number,
  orderCorePk: number
): Promise<boolean> {
  try {
    const rows = await db.execute<{ submitted: boolean }>(sql`
      SELECT (skipped = TRUE OR submitted_at IS NOT NULL) AS submitted
      FROM rider_customer_delivery_feedback
      WHERE order_core_id = ${orderCorePk}
        AND rider_id = ${riderId}
      LIMIT 1
    `);
    return (rows as { submitted: boolean }[])[0]?.submitted === true;
  } catch (err) {
    console.warn("[loadRiderCustomerFeedbackSubmitted] lookup failed:", err);
    return false;
  }
}

export async function submitRiderCustomerDeliveryFeedback(
  riderId: number,
  orderRef: string,
  payload: RiderCustomerDeliveryFeedbackPayload
): Promise<RiderOrderSummary> {
  const db = getDb();
  const now = new Date();
  const skipped = payload.skipped === true;

  const [meta] = await db
    .select({
      coreId: ordersCore.id,
      orderId: ordersCore.orderId,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
      status: ordersCore.status,
      currentStatus: ordersCore.currentStatus,
      foodStatus: ordersFood.orderStatus,
    })
    .from(ordersCore)
    .leftJoin(ordersFood, eq(ordersFood.orderId, ordersCore.id))
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!meta?.coreId || !meta.orderId) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }
  if (meta.orderType !== "food") {
    throw Object.assign(new Error("Customer feedback is only for food orders"), {
      statusCode: 409,
    });
  }
  if (meta.riderId !== riderId) {
    throw Object.assign(new Error("Order not assigned to you"), { statusCode: 403 });
  }

  const coreSt = String(meta.status ?? "").trim();
  const foodSt = String(meta.foodStatus ?? "").trim().toUpperCase();
  const delivered =
    coreSt === "delivered" || foodSt === "DELIVERED" || foodSt === "COMPLETED";
  if (!delivered) {
    throw Object.assign(new Error("Complete delivery before submitting customer feedback"), {
      statusCode: 409,
    });
  }

  const alreadySubmitted = await loadRiderCustomerFeedbackSubmitted(
    db,
    riderId,
    meta.coreId
  );
  if (alreadySubmitted) {
    return getFoodOrderForRider(riderId, orderRef);
  }

  let rating: number | null = null;
  let normalizedTagIds: string[] = [];
  let feedbackMessages: string[] = [];
  let commentText: string | null = null;

  if (!skipped) {
    const ratingNum = Number(payload.rating);
    if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
      throw Object.assign(new Error("Select a rating from 1 to 5"), { statusCode: 400 });
    }
    rating = ratingNum;
    normalizedTagIds = normalizeFeedbackTagIds(
      payload.tags,
      RIDER_CUSTOMER_DELIVERY_FEEDBACK_TAGS
    );
    const derivedMessages = feedbackTagLabels(
      normalizedTagIds,
      RIDER_CUSTOMER_DELIVERY_FEEDBACK_LABELS
    );
    const explicitMessages = normalizeFeedbackMessages(payload.messages);
    const comment = String(payload.comment ?? "").trim();
    commentText = comment.length > 0 ? comment.slice(0, 2000) : null;
    feedbackMessages =
      explicitMessages.length > 0
        ? explicitMessages
        : commentText
          ? [...derivedMessages, commentText]
          : derivedMessages;
  }

  const orderIdText = meta.orderId.trim();
  const submittedAt = skipped ? null : now.toISOString();

  const feedbackMessagesSql =
    skipped || feedbackMessages.length === 0
      ? sql`NULL::text[]`
      : sql`${buildPostgresTextArrayLiteral(feedbackMessages)}::text[]`;

  try {
    await db.execute(sql`
      INSERT INTO rider_customer_delivery_feedback (
        order_core_id,
        rider_id,
        order_id_text,
        rating,
        feedback_tags,
        feedback_messages,
        comment_text,
        skipped,
        submitted_at,
        created_at,
        updated_at
      ) VALUES (
        ${meta.coreId},
        ${riderId},
        ${orderIdText},
        ${skipped ? null : rating},
        ${skipped ? sql`NULL::jsonb` : sql`${JSON.stringify(normalizedTagIds)}::jsonb`},
        ${feedbackMessagesSql},
        ${skipped ? null : commentText},
        ${skipped},
        ${submittedAt != null ? sql`${submittedAt}::timestamptz` : sql`NULL`},
        ${now.toISOString()}::timestamptz,
        ${now.toISOString()}::timestamptz
      )
      ON CONFLICT (order_core_id, rider_id) DO UPDATE SET
        rating = EXCLUDED.rating,
        feedback_tags = EXCLUDED.feedback_tags,
        feedback_messages = EXCLUDED.feedback_messages,
        comment_text = EXCLUDED.comment_text,
        skipped = EXCLUDED.skipped,
        submitted_at = EXCLUDED.submitted_at,
        updated_at = EXCLUDED.updated_at
    `);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    const missingMessagesColumn =
      /feedback_messages/i.test(message) &&
      (/does not exist|unknown column/i.test(message) || /column/i.test(message));
    if (!missingMessagesColumn) {
      console.error("[submitRiderCustomerDeliveryFeedback] insert failed:", err);
      throw err;
    }

    console.warn(
      "[submitRiderCustomerDeliveryFeedback] feedback_messages column missing — run migration 0330; saving legacy row"
    );
    await db.execute(sql`
      INSERT INTO rider_customer_delivery_feedback (
        order_core_id,
        rider_id,
        order_id_text,
        rating,
        feedback_tags,
        comment_text,
        skipped,
        submitted_at,
        created_at,
        updated_at
      ) VALUES (
        ${meta.coreId},
        ${riderId},
        ${orderIdText},
        ${skipped ? null : rating},
        ${skipped ? sql`NULL::jsonb` : sql`${JSON.stringify(normalizedTagIds)}::jsonb`},
        ${skipped ? null : commentText},
        ${skipped},
        ${submittedAt != null ? sql`${submittedAt}::timestamptz` : sql`NULL`},
        ${now.toISOString()}::timestamptz,
        ${now.toISOString()}::timestamptz
      )
      ON CONFLICT (order_core_id, rider_id) DO UPDATE SET
        rating = EXCLUDED.rating,
        feedback_tags = EXCLUDED.feedback_tags,
        comment_text = EXCLUDED.comment_text,
        skipped = EXCLUDED.skipped,
        submitted_at = EXCLUDED.submitted_at,
        updated_at = EXCLUDED.updated_at
    `);
  }

  return getFoodOrderForRider(riderId, orderRef);
}

export async function getMilestoneGeoFenceForRiderOrder(
  riderId: number,
  orderRef: string,
  gps?: RiderGpsPayload
): Promise<{
  orderId: string;
  serviceType: "food" | "parcel" | "person_ride";
  milestones: Awaited<ReturnType<typeof getOrderMilestoneGeoFenceStatuses>>;
}> {
  const db = getDb();
  const [row] = await db
    .select({
      id: ordersCore.id,
      orderId: ordersCore.orderId,
      orderType: ordersCore.orderType,
      riderId: ordersCore.riderId,
    })
    .from(ordersCore)
    .where(orderRefWhere(orderRef))
    .limit(1);

  if (!row?.id || !row.orderId) {
    throw Object.assign(new Error("Order not found"), { statusCode: 404 });
  }
  if (row.riderId !== riderId) {
    throw Object.assign(new Error("Order not assigned to you"), { statusCode: 403 });
  }

  const serviceType = String(row.orderType ?? "").trim() as "food" | "parcel" | "person_ride";
  if (serviceType !== "food" && serviceType !== "parcel" && serviceType !== "person_ride") {
    throw Object.assign(new Error("Unsupported order type"), { statusCode: 409 });
  }

  const milestones = await getOrderMilestoneGeoFenceStatuses({
    riderId,
    orderCorePk: row.id,
    serviceType,
    gps,
  });

  return {
    orderId: row.orderId.trim(),
    serviceType,
    milestones,
  };
}
