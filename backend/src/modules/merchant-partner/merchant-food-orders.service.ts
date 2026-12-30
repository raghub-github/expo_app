import type { Sql } from "postgres";
import {
  merchantBillPartsFromItems,
  type BillLineItem,
} from "@gatimitra/bill-print";
import {
  annotateMerchantItemsWithItemOffers,
  merchantFundedDiscountFromBilling,
} from "../../lib/merchant-billing-discount.js";
import { emitEvent } from "../notifications/eventBus.js";
import {
  applyMerchantBaseToOrderItems,
  loadSnapshotsByOrderTexts,
  scaleMerchantOrderItemBreakdown,
  type ItemCommissionSnapshot,
} from "../../lib/merchant-visible-pricing.js";
import { resolveStoreCommission } from "../commission/commission.resolver.js";
import { resolvePartnerPipeline } from "../../lib/partner-orders-unify.js";
import { toAbsoluteClientMediaUrl } from "../../utils/publicAttachmentUrl.js";
import {
  labelsForStatusUpdate,
  normalizeActionMode,
  normalizeActionSource,
  orderAcceptanceSourceFromAction,
  type MerchantOrderActionMode,
  type MerchantOrderActionSource,
} from "../../lib/merchant-order-food-action-labels.js";
import { recordAcceptanceTimeline } from "../../lib/order-acceptance-timeline.js";
import { recordCancellationTimeline } from "../../lib/order-cancellation-timeline.js";
import { resolveStorePrepWithBuffer } from "../../lib/order-prep-time.js";
import { applyPaymentCancellationPayment } from "../../lib/apply-cancellation-payment.js";
import {
  executeOrderCancellationFinancials,
  executeRtoFinancials,
  lookupOrderContext,
} from "../../lib/financial-rule-executor.js";
import {
  refundFieldsFromEngineResult,
  resolvePostCancelAutoRefundPolicy,
} from "../../lib/order-cancellation-refund.js";
import { recordOrderCancellation } from "../../lib/record-order-cancellation.js";
import {
  refundStatusFromAutoRefundOutcome,
  triggerOrderAutoRefundAfterCancel,
} from "../../lib/trigger-order-auto-refund.js";
import { creditMerchantOrderEarningOnDelivered } from "../../lib/credit-merchant-order-on-delivered.js";
import { applyMerchantOrderCancellationLedger } from "../../lib/apply-merchant-cancellation-ledger.js";
import {
  clearMerchantStoreOrderNotifications,
  shouldClearOrderNotifications,
} from "../../lib/clear-merchant-order-notifications.js";
import {
  PENDING_DECISION_STATUSES,
  normalizeOrderStatusForTransition,
} from "../../lib/merchant-order-decision-outcome.js";
import { recordReadyTimeline } from "../../lib/order-food-status-timeline.js";
import { maybeStartOrderDispatch } from "../../lib/order-dispatch.service.js";
import { fetchFoodRiderAcceptFlow } from "../../lib/food-rider-accept-flow.js";
import { loadMerchantOrderLineItemsByTextIds, loadMerchantOrderItemMenuMetaByTextIds } from "../../lib/load-merchant-order-line-items.js";
import { resolveMerchantCancellationFields } from "../../lib/merchant-cancellation-fields.js";
import {
  resolveOrderCancellationCompensationDisplay,
  type MerchantCancellationCompensationDisplay,
} from "../../lib/merchant-cancellation-compensation-display.js";
import { recordRiderAssignmentDeliveredIfActive } from "../../lib/order-rider-assignment-history.js";
import {
  resolveReachedMerchantAt,
  resolveRiderDisplayVariant,
  resolveRiderStoreWaitState,
  type RiderDisplayVariant,
} from "../../lib/rider-merchant-display-state.js";
import { resolveRiderFreeWaitSnapshot } from "../../lib/food-rider-free-wait.js";

export type MerchantFoodOrderItem = {
  qty: number;
  name: string;
  price: number;
  menu_item_id?: number | null;
  /** Live menu primary image (null/empty → show Add photo on preparing cards). */
  item_image_url?: string | null;
  veg_nonveg?: string | null;
  customizations?: string[];
  variant_tag?: string | null;
  category_name?: string | null;
  customization_lines?: Array<{
    name: string;
    amount: number;
    kind: "variant" | "addon" | "note";
  }>;
  base_amount?: number;
  customizations_total?: number;
  captured_base_amount?: number;
  captured_addon_amount?: number;
  has_customizations?: boolean;
  /** Menu/catalog line total before item Boost (same as price after merchant-base rewrite). */
  catalog_line_total?: number;
  /** Line total after allocating restaurant item-offer discount. */
  net_line_total?: number;
  offer_discount?: number;
  offer_label?: string | null;
  is_item_promo?: boolean;
  applied_offer_type?: string | null;
  /** Frozen from merchant_ctm_pricing_snapshot â€” do not rescale from live menu. */
  ctm_from_snapshot?: boolean;
  special_instructions?: string | null;
  specialInstructions?: string | null;
};

export type MerchantOrderPricing = {
  subtotal: number;
  packaging: number;
  taxes: number;
  discount: number;
  total: number;
};

export type MerchantStoreOrderRating = {
  review_id: number;
  rating: number;
  review_text: string | null;
  review_title: string | null;
  created_at: string;
  reply_text: string | null;
  replied_at: string | null;
};

export type MerchantFoodOrderDto = {
  orders_food_id: number;
  orders_core_id: number;
  core_only: boolean;
  formatted_order_id: string | null;
  /** Tax invoice number from orders_core (GST compliance). */
  tax_invoice_number?: string | null;
  order_status: string;
  customer_name: string | null;
  customer_phone: string | null;
  created_at: string;
  delivery_type: string;
  rider_id: number | null;
  rider_name: string | null;
  rider_mobile: string | null;
  rider_selfie_url: string | null;
  rider_assignment_status: string | null;
  rider_reached_at: string | null;
  /** Canonical rider phase for merchant UI â€” computed server-side. */
  rider_display_variant: RiderDisplayVariant;
  core_status: string | null;
  current_status: string | null;
  reached_merchant_at: string | null;
  rider_reached_pickup_at: string | null;
  pickup_wait_seconds: number | null;
  rider_store_wait_live: boolean;
  rider_store_wait_anchor_at: string | null;
  /** Free wait after rider arrives (seconds). */
  rider_free_wait_seconds: number;
  /** True when free wait elapsed and rider still at store. */
  rider_wait_priority: boolean;
  grand_total: number;
  food_items_total_value?: number | null;
  /** Frozen merchant CTM from orders_core.total_ctm (payout engine / Partner Site SSOT). */
  total_ctm?: number | null;
  pricing: MerchantOrderPricing;
  /** Frozen merchant precision discount (orders_core.merchant_precision_discount) â€” SSOT, pass-through. */
  merchant_precision_discount: number;
  /** Full checkout breakdown (orders_core.billing_snapshot). */
  billing_snapshot: Record<string, unknown> | null;
  payment_status: string | null;
  items: MerchantFoodOrderItem[];
  pickup_otp: string | null;
  /** Secure QR token from order_pickup_tokens (merchant/partner print only). */
  pickup_token: string | null;
  /** Backend-generated store-scoped KOT number. */
  kot_number: string | null;
  rto_otp: string | null;
  payment_method: string | null;
  accepted_at: string | null;
  preparing_at: string | null;
  prepared_at: string | null;
  handed_over_to_rider_at: string | null;
  rider_picked_up_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  rejected_reason: string | null;
  accepted_by_label: string | null;
  cancelled_by_label: string | null;
  cancelled_by_type: string | null;
  /** Zomato-style compensation message from penalty engine (cancelled orders). */
  cancellation_compensation: MerchantCancellationCompensationDisplay | null;
  customer_email: string | null;
  drop_address: string | null;
  distance_km: number | null;
  /** 1-based: customer's Nth order at this store (Partner Site ordinal). */
  customer_store_order_ordinal: number | null;
  customer_store_orders_total: number | null;
  customer_platform_orders_total: number | null;
  is_bulk_order: boolean;
  veg_non_veg: string | null;
  requires_utensils: boolean | null;
  delivery_instructions: string | null;
  merchant_instructions_list: unknown;
  is_scheduled_order?: boolean;
  scheduled_delivery_summary?: string | null;
  preparation_time_minutes: number | null;
  prep_ready_by_at: string | null;
  expected_ready_at: string | null;
  prep_delay_minutes: number | null;
  prep_delay_use_count: number | null;
  last_prep_delay_minutes_added: number | null;
  prepared_late_minutes: number | null;
  merchant_response_deadline_at: string | null;
  merchant_response_timeout_seconds: number | null;
  /** Customer store rating for this order, if submitted. */
  store_rating: MerchantStoreOrderRating | null;
};

function num(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const n = parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toIsoOrNull(v: unknown): string | null {
  if (v == null || v === "") return null;
  try {
    const d = new Date(v as string | number | Date);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  } catch {
    return null;
  }
}

function computePreparedLateMinutes(
  preparedAtIso: string,
  prepReadyByAtIso: string | null | undefined
): number {
  if (!prepReadyByAtIso) return 0;
  const lateMs = new Date(preparedAtIso).getTime() - new Date(prepReadyByAtIso).getTime();
  if (lateMs <= 0) return 0;
  return Math.max(1, Math.ceil(lateMs / 60_000));
}

type TimelineMilestoneSnapshot = {
  accepted_at: string | null;
  preparing_at: string | null;
  prepared_at: string | null;
  handed_over_to_rider_at: string | null;
  rider_picked_up_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
};

function emptyTimelineSnapshot(): TimelineMilestoneSnapshot {
  return {
    accepted_at: null,
    preparing_at: null,
    prepared_at: null,
    handed_over_to_rider_at: null,
    rider_picked_up_at: null,
    dispatched_at: null,
    delivered_at: null,
    cancelled_at: null,
  };
}

function mapTimelineStatusToMilestone(status: string): keyof TimelineMilestoneSnapshot | null {
  const u = String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (!u) return null;
  if (u.includes("accept")) return "accepted_at";
  if (u.includes("prepar")) return "preparing_at";
  if (
    u.includes("ready_for_pickup") ||
    u === "dispatch_ready" ||
    (u.includes("ready") && !u.includes("prepar"))
  ) {
    return "prepared_at";
  }
  if (u.includes("handover") || u.includes("handed")) return "handed_over_to_rider_at";
  if (
    u === "dispatched" ||
    u === "despatched" ||
    u.includes("picked") ||
    u.includes("pick_up") ||
    u.includes("out_for") ||
    (u.includes("dispatch") && !u.includes("ready"))
  ) {
    return "dispatched_at";
  }
  if (u.includes("deliver")) return "delivered_at";
  if (u.includes("cancel")) return "cancelled_at";
  if (u === "rto" || u.includes("return")) return "cancelled_at";
  return null;
}

function absorbTimelineRow(
  snap: TimelineMilestoneSnapshot,
  status: string,
  occurredAt: unknown
): void {
  const field = mapTimelineStatusToMilestone(status);
  const at = toIsoOrNull(occurredAt);
  if (!field || !at) return;
  const prev = snap[field];
  if (!prev || new Date(at).getTime() > new Date(prev).getTime()) {
    snap[field] = at;
  }
}

/** Postgres bigint/numeric often arrives as string â€” normalize for Map keys and IN lists. */
function coerceCustomerId(raw: unknown): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "bigint" ? Number(raw) : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

type CustomerRow = {
  full_name: string | null;
  primary_mobile: string | null;
};

function pickCustomerDisplayName(cust: CustomerRow | undefined): string | null {
  if (!cust) return null;
  const full = (cust.full_name ?? "").trim();
  return full || null;
}

function mergeDbItemFields(
  it: MerchantFoodOrderItem,
  db?: MerchantFoodOrderItem
): MerchantFoodOrderItem {
  if (!db) return it;
  return {
    ...it,
    name: db.name || it.name,
    customizations: db.customizations ?? it.customizations,
    variant_tag: db.variant_tag ?? it.variant_tag,
    category_name: db.category_name ?? it.category_name,
    customization_lines: db.customization_lines ?? it.customization_lines,
    base_amount: db.base_amount ?? it.base_amount,
    customizations_total: db.customizations_total ?? it.customizations_total,
    captured_base_amount: db.captured_base_amount ?? it.captured_base_amount,
    captured_addon_amount: db.captured_addon_amount ?? it.captured_addon_amount,
    has_customizations: db.has_customizations ?? it.has_customizations,
    menu_item_id: db.menu_item_id ?? it.menu_item_id,
    item_image_url: db.item_image_url ?? it.item_image_url,
    catalog_line_total: db.catalog_line_total ?? it.catalog_line_total,
    net_line_total: db.net_line_total ?? it.net_line_total,
    offer_discount: db.offer_discount ?? it.offer_discount,
    offer_label: db.offer_label ?? it.offer_label,
    is_item_promo: db.is_item_promo ?? it.is_item_promo,
    applied_offer_type: db.applied_offer_type ?? it.applied_offer_type,
    ctm_from_snapshot: db.ctm_from_snapshot === true || it.ctm_from_snapshot === true,
    special_instructions: db.special_instructions ?? it.special_instructions ?? null,
    specialInstructions: db.specialInstructions ?? it.specialInstructions ?? db.special_instructions ?? it.special_instructions ?? null,
  };
}

function normalizeItems(raw: unknown): MerchantFoodOrderItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MerchantFoodOrderItem[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const qty = Number(r.quantity ?? r.qty ?? 1) || 1;
    const name = String(r.item_name ?? r.name ?? "Item");
    const price = num(r.total_price ?? r.price ?? r.base_price ?? 0);
    const vegRaw = r.veg_nonveg ?? r.vegNonveg ?? r.food_type ?? null;
    const veg_nonveg =
      vegRaw != null && String(vegRaw).trim() !== "" ? String(vegRaw).trim() : null;
    let customizations: string[] | undefined;
    if (Array.isArray(r.customizations)) {
      customizations = (r.customizations as unknown[])
        .map((c) => String(c).trim())
        .filter(Boolean);
    } else if (Array.isArray(r.addons)) {
      customizations = (r.addons as Record<string, unknown>[])
        .map((a) => {
          const n = String(a.addon_name ?? a.name ?? "Add-on").trim();
          const q = Number(a.quantity) || 1;
          return q > 1 ? `${n} Ã—${q}` : n;
        })
        .filter(Boolean);
    }
    const custText = r.customization ?? r.customisation;
    if ((!customizations || customizations.length === 0) && custText != null) {
      const t = String(custText).trim();
      if (t) customizations = t.split(/[,;|â€¢]+/).map((s) => s.trim()).filter(Boolean);
    }
    const instructionRaw =
      r.item_instructions ?? r.special_instructions ?? r.specialInstructions ?? null;
    const specialInstructions =
      instructionRaw != null && String(instructionRaw).trim()
        ? String(instructionRaw).trim().slice(0, 100)
        : null;
    const menuItemRaw = r.menu_item_id ?? r.menuItemId ?? r.item_id ?? null;
    const menu_item_id =
      menuItemRaw != null && Number.isFinite(Number(menuItemRaw)) && Number(menuItemRaw) > 0
        ? Number(menuItemRaw)
        : null;
    const imageRaw = r.item_image_url ?? r.itemImageUrl ?? r.image_url ?? null;
    const item_image_url =
      imageRaw != null && String(imageRaw).trim() ? String(imageRaw).trim() : null;
    out.push({
      qty,
      name,
      price,
      menu_item_id,
      item_image_url,
      veg_nonveg,
      customizations: customizations?.length ? customizations : undefined,
      has_customizations: (customizations?.length ?? 0) > 0,
      special_instructions: specialInstructions,
      specialInstructions,
    });
  }
  return out;
}

function mapDeliveryType(
  deliveryType: string | null | undefined,
  riderId: number | null,
  selfDeliveryEnabled: boolean
): "GATIMITRA_RIDER" | "SELF_DELIVERY" | "SELF_PICKUP" {
  const dt = String(deliveryType ?? "delivery").toLowerCase();
  if (dt === "self_pickup" || dt.includes("pickup")) return "SELF_PICKUP";
  if (riderId != null && riderId > 0) return "GATIMITRA_RIDER";
  if (selfDeliveryEnabled) return "SELF_DELIVERY";
  return "GATIMITRA_RIDER";
}

export function merchantFoodItemToBillLine(it: MerchantFoodOrderItem): BillLineItem {
  return {
    name: it.name,
    quantity: Math.max(1, it.qty || 1),
    price: it.price,
    total: it.price,
    variantTag: it.variant_tag ?? null,
    customizationLines: it.customization_lines?.map((l) => ({
      kind: l.kind,
      name: l.name,
      amount: l.amount,
      quantity: null,
    })),
    customizations: it.customizations,
    customizationsTotal: it.customizations_total ?? null,
    baseAmount: it.base_amount ?? null,
    capturedBaseAmount: it.captured_base_amount ?? null,
    capturedAddonAmount: it.captured_addon_amount ?? null,
    hasCustomizations: it.has_customizations ?? null,
    catalogLineTotal: it.catalog_line_total ?? null,
    netLineTotal: it.net_line_total ?? null,
    offerDiscount: it.offer_discount ?? null,
    offerLabel: it.offer_label ?? null,
    isItemPromo: it.is_item_promo ?? null,
    appliedOfferType: it.applied_offer_type ?? null,
    ctmFromSnapshot: it.ctm_from_snapshot === true,
  };
}

/** Cart precision already allocated on CTM lines — remainder applied once on the bill. */
function precisionDiscountOnLines(items: MerchantFoodOrderItem[]): number {
  return items.reduce((s, it) => {
    const t = String(it.applied_offer_type ?? "")
      .toUpperCase()
      .replace(/[-\s]+/g, "_");
    if (t === "PRECISION" || t === "CART_PERCENTAGE" || t === "CART_FLAT") {
      return s + (num(it.offer_discount) || 0);
    }
    if (
      it.is_item_promo !== true &&
      (num(it.offer_discount) || 0) > 0.005 &&
      !/BOOST|BOGO|BUY_/.test(t)
    ) {
      return s + (num(it.offer_discount) || 0);
    }
    return s;
  }, 0);
}

/**
 * Partner Site food-orders GET parity — items + packaging − precision (taxes: 0).
 * Uses @gatimitra/bill-print merchantBillPartsFromItems (same as PartnerIncomingOrderModal).
 */
function assembleMerchantOrderPricing(
  items: MerchantFoodOrderItem[],
  opts: {
    packaging: number;
    merchantDiscount: number;
    precisionFromCore: number;
    allCtmFrozen: boolean;
    frozenCtm?: number;
  }
): MerchantOrderPricing {
  const { packaging, merchantDiscount, precisionFromCore, allCtmFrozen } = opts;
  const billItems = items.map(merchantFoodItemToBillLine);
  const merchantSubtotal = round2(items.reduce((s, it) => s + num(it.price), 0));
  const ctmNetSum = round2(
    items.reduce((s, it) => s + num(it.net_line_total ?? it.price), 0)
  );
  const precisionOnLines = allCtmFrozen ? precisionDiscountOnLines(items) : 0;
  const missingPrecision = allCtmFrozen
    ? Math.max(0, precisionFromCore - precisionOnLines)
    : 0;
  const resolvedDisc = allCtmFrozen ? precisionFromCore : merchantDiscount;
  const frozenCtm = num(opts.frozenCtm);
  const resolvedTotal =
    frozenCtm > 0
      ? round2(frozenCtm)
      : allCtmFrozen
        ? round2(Math.max(0, ctmNetSum - missingPrecision + packaging))
        : 0;

  const bill = merchantBillPartsFromItems(billItems, {
    subtotal: merchantSubtotal,
    packaging,
    discount: resolvedDisc,
    total: resolvedTotal,
  });

  return {
    subtotal: bill.itemsSubtotal,
    packaging: bill.packaging,
    taxes: 0,
    discount: resolvedDisc,
    total: bill.total,
  };
}

type CoreRow = {
  id: number;
  order_id: string | null;
  formatted_order_id: string | null;
  customer_full_name: string | null;
  customer_primary_mobile: string | null;
  status: string;
  current_status: string | null;
  delivery_type: string | null;
  grand_total: unknown;
  item_total: unknown;
  addon_total: unknown;
  billing_snapshot: unknown;
  merchant_precision_discount: unknown;
  /** Frozen merchant CTM (orders_core.total_ctm) — payout engine SSOT when present. */
  total_ctm: unknown;
  payment_status: string | null;
  created_at: Date | string;
  customer_id: number | null;
  rider_id: number | null;
  payment_method: string | null;
  items: unknown;
  drop_address_raw: string | null;
  drop_address_normalized: string | null;
  distance_km: unknown;
  cancelled_at: string | null;
  is_bulk_order: boolean | null;
  merchant_instructions_list: unknown;
  tax_invoice_number?: string | null;
  checkout_metadata: unknown;
};

type FoodRow = {
  id: number;
  order_id: number | null;
  core_order_id: string | null;
  merchant_store_id: number | null;
  customer_id: number | null;
  order_status: string | null;
  food_items_total_value: unknown;
  customer_name: string | null;
  customer_phone: string | null;
  customer_email: string | null;
  items: unknown;
  formatted_order_id: string | null;
  accepted_at: string | null;
  preparing_at: string | null;
  prepared_at: string | null;
  handed_over_to_rider_at: string | null;
  rider_picked_up_at: string | null;
  rider_reached_pickup_at: string | null;
  pickup_wait_seconds: number | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  rejected_reason: string | null;
  accepted_by_label: string | null;
  cancelled_by_label: string | null;
  veg_non_veg: string | null;
  pickup_otp: string | null;
  rto_otp: string | null;
  requires_utensils: boolean | null;
  delivery_instructions: string | null;
  merchant_instructions_list: unknown;
  preparation_time_minutes: number | null;
  prep_ready_by_at: string | null;
  expected_ready_at: string | null;
  prep_delay_minutes: number | null;
  prep_delay_use_count: number | null;
  last_prep_delay_minutes_added: number | null;
  prepared_late_minutes: number | null;
  merchant_acceptance_deadline_at: string | null;
  merchant_acceptance_window_seconds: number | null;
};

export type MerchantFoodOrderRiderLogEntry = {
  rider_id: number;
  rider_name: string | null;
  rider_mobile: string | null;
  selfie_url: string | null;
  assignment_status: string;
  assigned_at: string | null;
  accepted_at: string | null;
  rejected_at: string | null;
  reached_merchant_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
};

/** orders_core.customer_id â†’ customers (join + map); then orders_food.customer_name. */
function resolveCustomerName(
  core: CoreRow,
  food: FoodRow | null,
  cust: CustomerRow | undefined
): string | null {
  const fromJoin = pickCustomerDisplayName({
    full_name: core.customer_full_name,
    primary_mobile: core.customer_primary_mobile,
  });
  if (fromJoin) return fromJoin;
  const fromCustomers = pickCustomerDisplayName(cust);
  if (fromCustomers) return fromCustomers;
  const fromFood = (food?.customer_name ?? "").trim();
  if (fromFood && !/^(customer|guest)$/i.test(fromFood)) return fromFood;
  return fromFood || null;
}

function resolveCustomerId(core: CoreRow, food: FoodRow | null): number | null {
  return coerceCustomerId(core.customer_id) ?? coerceCustomerId(food?.customer_id);
}

function resolveFormattedOrderId(core: CoreRow, food: FoodRow | null): string | null {
  const coreFmt = core.formatted_order_id?.trim();
  if (coreFmt) return coreFmt;
  const foodFmt = food?.formatted_order_id?.trim();
  if (foodFmt) return foodFmt;
  const textOid = String(core.order_id ?? "").trim();
  return textOid.length > 0 ? textOid : null;
}

function matchFoodToCore(core: CoreRow, foodByCorePk: Map<number, FoodRow>, foodByTextId: Map<string, FoodRow>): FoodRow | null {
  const byPk = foodByCorePk.get(core.id);
  if (byPk) return byPk;
  const textId = String(core.order_id ?? "").trim();
  if (textId) return foodByTextId.get(textId) ?? null;
  return null;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function resolveScheduledMeta(core: CoreRow): { isScheduled: boolean; summary: string | null } {
  const checkout = readRecord(core.checkout_metadata);
  const summary =
    typeof checkout?.scheduledDeliverySummary === "string"
      ? checkout.scheduledDeliverySummary.trim()
      : null;
  const isScheduled =
    Boolean(summary) || checkout?.isScheduled === true || checkout?.scheduled === true;
  return { isScheduled, summary: summary || null };
}

async function loadCoreRows(
  sql: Sql,
  storeId: number,
  limit: number,
  ordersFoodId?: number,
  /** When set, Past Orders / history uses this window instead of the live 7-day board cap. */
  createdRange?: { fromIso: string; toIso: string } | null
): Promise<CoreRow[]> {
  if (ordersFoodId != null && Number.isFinite(ordersFoodId)) {
    try {
      const rows = await sql<CoreRow[]>`
        SELECT
          oc.id,
          oc.order_id,
          oc.formatted_order_id,
          cust.full_name AS customer_full_name,
          cust.primary_mobile AS customer_primary_mobile,
          oc.status,
          oc.current_status,
          oc.delivery_type,
          oc.grand_total,
          oc.item_total,
          oc.addon_total,
          oc.billing_snapshot,
          oc.merchant_precision_discount,
          oc.total_ctm,
          oc.checkout_metadata,
          oc.payment_status,
          oc.created_at,
          oc.customer_id,
          oc.rider_id,
          oc.payment_method,
          oc.items,
          oc.drop_address_normalized,
          oc.drop_address_raw,
          oc.distance_km,
          oc.cancelled_at,
          oc.is_bulk_order,
          oc.merchant_instructions_list,
          oc.tax_invoice_number
        FROM orders_food of
        LEFT JOIN orders_core oc
          ON oc.id = of.order_id
          OR (of.core_order_id IS NOT NULL AND oc.order_id = of.core_order_id)
        LEFT JOIN customers cust ON cust.id = oc.customer_id
        WHERE of.id = ${ordersFoodId}
          AND (
            oc.merchant_store_id = ${storeId}
            OR of.merchant_store_id = ${storeId}
          )
        LIMIT 1
      `;
      return rows.filter((r) => Number.isFinite(Number(r.id)));
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code !== "42703") throw err;
      // 0412 not applied yet â€” load without merchant_precision_discount.
      const rows = await sql<CoreRow[]>`
        SELECT
          oc.id,
          oc.order_id,
          oc.formatted_order_id,
          cust.full_name AS customer_full_name,
          cust.primary_mobile AS customer_primary_mobile,
          oc.status,
          oc.current_status,
          oc.delivery_type,
          oc.grand_total,
          oc.item_total,
          oc.addon_total,
          oc.billing_snapshot,
          oc.checkout_metadata,
          oc.payment_status,
          oc.created_at,
          oc.customer_id,
          oc.rider_id,
          oc.payment_method,
          oc.items,
          oc.drop_address_normalized,
          oc.drop_address_raw,
          oc.distance_km,
          oc.cancelled_at,
          oc.is_bulk_order,
          oc.merchant_instructions_list,
          oc.tax_invoice_number
        FROM orders_food of
        LEFT JOIN orders_core oc
          ON oc.id = of.order_id
          OR (of.core_order_id IS NOT NULL AND oc.order_id = of.core_order_id)
        LEFT JOIN customers cust ON cust.id = oc.customer_id
        WHERE of.id = ${ordersFoodId}
          AND (
            oc.merchant_store_id = ${storeId}
            OR of.merchant_store_id = ${storeId}
          )
        LIMIT 1
      `;
      return rows.filter((r) => Number.isFinite(Number(r.id)));
    }
  }

  const fromIso = createdRange?.fromIso ?? null;
  const toIso = createdRange?.toIso ?? null;
  const useHistoryWindow = fromIso != null && toIso != null;

  const selectList = async (history: boolean, lookback: "7 days" | "48 hours", rowLimit: number) => {
    if (history && fromIso && toIso) {
      return sql<CoreRow[]>`
        SELECT
          oc.id,
          oc.order_id,
          oc.formatted_order_id,
          cust.full_name AS customer_full_name,
          cust.primary_mobile AS customer_primary_mobile,
          oc.status,
          oc.current_status,
          oc.delivery_type,
          oc.grand_total,
          oc.item_total,
          oc.addon_total,
          oc.billing_snapshot,
          oc.merchant_precision_discount,
          oc.total_ctm,
          oc.checkout_metadata,
          oc.payment_status,
          oc.created_at,
          oc.customer_id,
          oc.rider_id,
          oc.payment_method,
          oc.items,
          oc.drop_address_normalized,
          oc.drop_address_raw,
          oc.distance_km,
          oc.cancelled_at,
          oc.is_bulk_order,
          oc.merchant_instructions_list,
          oc.tax_invoice_number
        FROM orders_core oc
        LEFT JOIN customers cust ON cust.id = oc.customer_id
        WHERE oc.merchant_store_id = ${storeId}
          AND oc.created_at >= ${fromIso}::timestamptz
          AND oc.created_at <= ${toIso}::timestamptz
        ORDER BY oc.created_at DESC
        LIMIT ${rowLimit}
      `;
    }
    if (lookback === "48 hours") {
      return sql<CoreRow[]>`
        SELECT
          oc.id,
          oc.order_id,
          oc.formatted_order_id,
          cust.full_name AS customer_full_name,
          cust.primary_mobile AS customer_primary_mobile,
          oc.status,
          oc.current_status,
          oc.delivery_type,
          oc.grand_total,
          oc.item_total,
          oc.addon_total,
          oc.billing_snapshot,
          oc.merchant_precision_discount,
          oc.total_ctm,
          oc.checkout_metadata,
          oc.payment_status,
          oc.created_at,
          oc.customer_id,
          oc.rider_id,
          oc.payment_method,
          oc.items,
          oc.drop_address_normalized,
          oc.drop_address_raw,
          oc.distance_km,
          oc.cancelled_at,
          oc.is_bulk_order,
          oc.merchant_instructions_list,
          oc.tax_invoice_number
        FROM orders_core oc
        LEFT JOIN customers cust ON cust.id = oc.customer_id
        WHERE oc.merchant_store_id = ${storeId}
          AND oc.created_at >= NOW() - INTERVAL '48 hours'
        ORDER BY oc.created_at DESC
        LIMIT ${rowLimit}
      `;
    }
    return sql<CoreRow[]>`
      SELECT
        oc.id,
        oc.order_id,
        oc.formatted_order_id,
        cust.full_name AS customer_full_name,
        cust.primary_mobile AS customer_primary_mobile,
        oc.status,
        oc.current_status,
        oc.delivery_type,
        oc.grand_total,
        oc.item_total,
        oc.addon_total,
        oc.billing_snapshot,
        oc.merchant_precision_discount,
        oc.total_ctm,
        oc.checkout_metadata,
        oc.payment_status,
        oc.created_at,
        oc.customer_id,
        oc.rider_id,
        oc.payment_method,
        oc.items,
        oc.drop_address_normalized,
        oc.drop_address_raw,
        oc.distance_km,
        oc.cancelled_at,
        oc.is_bulk_order,
        oc.merchant_instructions_list,
        oc.tax_invoice_number
      FROM orders_core oc
      LEFT JOIN customers cust ON cust.id = oc.customer_id
      WHERE oc.merchant_store_id = ${storeId}
        AND oc.created_at >= NOW() - INTERVAL '7 days'
      ORDER BY oc.created_at DESC
      LIMIT ${rowLimit}
    `;
  };

  try {
    // Live board: 48h first (merchant app polls every few seconds). 7d was starving
    // the pool under partner-status/schedule-tick and hanging past the route race.
    if (!useHistoryWindow) {
      try {
        return await Promise.race([
          selectList(false, "48 hours", Math.min(limit, 60)),
          new Promise<CoreRow[]>((_, reject) => {
            setTimeout(() => reject(new Error("core_rows_timeout")), 4_000);
          }),
        ]);
      } catch {
        return [];
      }
    }
    // Past Orders uses from/to history window.
    return await selectList(useHistoryWindow, "7 days", limit);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    // 57014 = statement_timeout — fall back to a smaller capped window
    if (code === "57014") {
      try {
        return await Promise.race([
          selectList(useHistoryWindow, "48 hours", Math.min(limit, useHistoryWindow ? 80 : 25)),
          new Promise<CoreRow[]>((resolve) => {
            setTimeout(() => resolve([]), 2_000);
          }),
        ]);
      } catch {
        return [];
      }
    }
    if (code !== "42703") throw err;
    // 0412 not applied — retry without merchant_precision_discount / total_ctm.
    if (useHistoryWindow && fromIso && toIso) {
      return await sql<CoreRow[]>`
        SELECT
          oc.id,
          oc.order_id,
          oc.formatted_order_id,
          cust.full_name AS customer_full_name,
          cust.primary_mobile AS customer_primary_mobile,
          oc.status,
          oc.current_status,
          oc.delivery_type,
          oc.grand_total,
          oc.item_total,
          oc.addon_total,
          oc.billing_snapshot,
          oc.checkout_metadata,
          oc.payment_status,
          oc.created_at,
          oc.customer_id,
          oc.rider_id,
          oc.payment_method,
          oc.items,
          oc.drop_address_normalized,
          oc.drop_address_raw,
          oc.distance_km,
          oc.cancelled_at,
          oc.is_bulk_order,
          oc.merchant_instructions_list,
          oc.tax_invoice_number
        FROM orders_core oc
        LEFT JOIN customers cust ON cust.id = oc.customer_id
        WHERE oc.merchant_store_id = ${storeId}
          AND oc.created_at >= ${fromIso}::timestamptz
          AND oc.created_at <= ${toIso}::timestamptz
        ORDER BY oc.created_at DESC
        LIMIT ${limit}
      `;
    }
    return await sql<CoreRow[]>`
      SELECT
        oc.id,
        oc.order_id,
        oc.formatted_order_id,
        cust.full_name AS customer_full_name,
        cust.primary_mobile AS customer_primary_mobile,
        oc.status,
        oc.current_status,
        oc.delivery_type,
        oc.grand_total,
        oc.item_total,
        oc.addon_total,
        oc.billing_snapshot,
        oc.checkout_metadata,
        oc.payment_status,
        oc.created_at,
        oc.customer_id,
        oc.rider_id,
        oc.payment_method,
        oc.items,
        oc.drop_address_normalized,
        oc.drop_address_raw,
        oc.distance_km,
        oc.cancelled_at,
        oc.is_bulk_order,
        oc.merchant_instructions_list,
        oc.tax_invoice_number
      FROM orders_core oc
      LEFT JOIN customers cust ON cust.id = oc.customer_id
      WHERE oc.merchant_store_id = ${storeId}
        AND oc.created_at >= NOW() - INTERVAL '7 days'
      ORDER BY oc.created_at DESC
      LIMIT ${limit}
    `;
  }
}

async function loadFoodRowsForCores(sql: Sql, storeId: number, cores: CoreRow[]): Promise<FoodRow[]> {
  if (cores.length === 0) return [];

  const corePks = cores.map((c) => c.id).filter((n) => Number.isFinite(n));
  const textIds = [
    ...new Set(cores.map((c) => String(c.order_id ?? "").trim()).filter((s) => s.length > 0)),
  ];

  if (corePks.length === 0 && textIds.length === 0) return [];

  let rows: FoodRow[];
  // Prefer PK join only — `OR core_order_id` prevents index use and stalls under load.
  if (corePks.length > 0) {
    rows = await sql<FoodRow[]>`
      SELECT
        of.id,
        of.order_id,
        of.core_order_id,
        of.merchant_store_id,
        of.customer_id,
        of.order_status,
        of.food_items_total_value,
        of.customer_name,
        of.customer_phone,
        of.customer_email,
        of.items,
        of.formatted_order_id,
        of.accepted_at,
        of.preparing_at,
        of.prepared_at,
        of.handed_over_to_rider_at,
        of.rider_picked_up_at,
        of.rider_reached_pickup_at,
        of.pickup_wait_seconds,
        of.dispatched_at,
        of.delivered_at,
        of.cancelled_at,
        of.rejected_reason,
        of.accepted_by_label,
        of.cancelled_by_label,
        of.veg_non_veg,
        of.pickup_otp,
        of.rto_otp,
        of.requires_utensils,
        of.delivery_instructions,
        of.merchant_instructions_list,
        of.preparation_time_minutes,
        of.prep_ready_by_at,
        of.expected_ready_at,
        of.prep_delay_minutes,
        of.prep_delay_use_count,
        of.last_prep_delay_minutes_added,
        of.prepared_late_minutes,
        of.merchant_acceptance_deadline_at,
        of.merchant_acceptance_window_seconds
      FROM orders_food of
      WHERE of.merchant_store_id = ${storeId}
        AND of.order_id IN ${sql(corePks)}
    `;
    const matchedCore = new Set(
      rows.map((r) => Number(r.order_id)).filter((n) => Number.isFinite(n))
    );
    const missingTextIds = cores
      .filter((c) => !matchedCore.has(c.id))
      .map((c) => String(c.order_id ?? "").trim())
      .filter((s) => s.length > 0);
    if (missingTextIds.length > 0) {
      const extra = await sql<FoodRow[]>`
        SELECT
          of.id,
          of.order_id,
          of.core_order_id,
          of.merchant_store_id,
          of.customer_id,
          of.order_status,
          of.food_items_total_value,
          of.customer_name,
          of.customer_phone,
          of.customer_email,
          of.items,
          of.formatted_order_id,
          of.accepted_at,
          of.preparing_at,
          of.prepared_at,
          of.handed_over_to_rider_at,
          of.rider_picked_up_at,
          of.rider_reached_pickup_at,
          of.pickup_wait_seconds,
          of.dispatched_at,
          of.delivered_at,
          of.cancelled_at,
          of.rejected_reason,
          of.accepted_by_label,
          of.cancelled_by_label,
          of.veg_non_veg,
          of.pickup_otp,
          of.rto_otp,
          of.requires_utensils,
          of.delivery_instructions,
          of.merchant_instructions_list,
          of.preparation_time_minutes,
          of.prep_ready_by_at,
          of.expected_ready_at,
          of.prep_delay_minutes,
          of.prep_delay_use_count,
          of.last_prep_delay_minutes_added,
          of.prepared_late_minutes,
          of.merchant_acceptance_deadline_at,
          of.merchant_acceptance_window_seconds
        FROM orders_food of
        WHERE of.merchant_store_id = ${storeId}
          AND of.core_order_id IN ${sql(missingTextIds)}
      `;
      rows = [...rows, ...extra];
    }
  } else if (textIds.length > 0) {
    rows = await sql<FoodRow[]>`
      SELECT
        of.id,
        of.order_id,
        of.core_order_id,
        of.merchant_store_id,
        of.customer_id,
        of.order_status,
        of.food_items_total_value,
        of.customer_name,
        of.customer_phone,
        of.customer_email,
        of.items,
        of.formatted_order_id,
        of.accepted_at,
        of.preparing_at,
        of.prepared_at,
        of.handed_over_to_rider_at,
        of.rider_picked_up_at,
        of.rider_reached_pickup_at,
        of.pickup_wait_seconds,
        of.dispatched_at,
        of.delivered_at,
        of.cancelled_at,
        of.rejected_reason,
        of.accepted_by_label,
        of.cancelled_by_label,
        of.veg_non_veg,
        of.pickup_otp,
        of.rto_otp,
        of.requires_utensils,
        of.delivery_instructions,
        of.merchant_instructions_list,
        of.preparation_time_minutes,
        of.prep_ready_by_at,
        of.expected_ready_at,
        of.prep_delay_minutes,
        of.prep_delay_use_count,
        of.last_prep_delay_minutes_added,
        of.prepared_late_minutes,
        of.merchant_acceptance_deadline_at,
        of.merchant_acceptance_window_seconds
      FROM orders_food of
      WHERE of.merchant_store_id = ${storeId}
        AND of.core_order_id IN ${sql(textIds)}
    `;
  } else {
    return [];
  }
  return rows;
}

function indexFoodRows(foods: FoodRow[]): {
  byCorePk: Map<number, FoodRow>;
  byTextId: Map<string, FoodRow>;
} {
  const byCorePk = new Map<number, FoodRow>();
  const byTextId = new Map<string, FoodRow>();
  for (const f of foods) {
    if (f.order_id != null && Number.isFinite(Number(f.order_id))) {
      byCorePk.set(Number(f.order_id), f);
    }
    const textId = String(f.core_order_id ?? "").trim();
    if (textId) byTextId.set(textId, f);
  }
  return { byCorePk, byTextId };
}

function resolveCancelledAt(food: FoodRow | null, core: CoreRow): string | null {
  const fromFood = food?.cancelled_at;
  if (fromFood) return new Date(fromFood).toISOString();
  if (core.cancelled_at) return new Date(core.cancelled_at).toISOString();
  return null;
}

type ActiveRiderSnapshot = {
  rider_id: number;
  rider_name: string | null;
  rider_mobile: string | null;
  rider_selfie_url: string | null;
  rider_assignment_status: string | null;
  rider_reached_at: string | null;
  picked_up_at: string | null;
};

async function loadActiveRidersByCoreIds(
  sql: Sql,
  coreIds: number[]
): Promise<Map<number, ActiveRiderSnapshot>> {
  const result = new Map<number, ActiveRiderSnapshot>();
  const ids = [
    ...new Set(coreIds.map((id) => coerceCustomerId(id)).filter((n): n is number => n != null)),
  ];
  if (ids.length === 0) return result;

  const assignments = await sql<
    Array<{
      core_id: number;
      rider_id: number;
      rider_name: string | null;
      rider_mobile: string | null;
      assignment_status: string | null;
      is_active: boolean | null;
      assignment_sequence: number | null;
      assigned_at: string | null;
      reached_merchant_at: string | null;
      picked_up_at: string | null;
      delivered_at: string | null;
      cancelled_at: string | null;
      unassigned_at: string | null;
    }>
  >`
    SELECT
      COALESCE(ora.order_core_id, ora.order_id) AS core_id,
      ora.rider_id,
      ora.rider_name,
      ora.rider_mobile,
      ora.assignment_status,
      ora.is_active,
      ora.assignment_sequence,
      ora.assigned_at,
      ora.reached_merchant_at,
      ora.picked_up_at,
      ora.delivered_at,
      ora.cancelled_at,
      ora.unassigned_at
    FROM order_rider_assignments ora
    WHERE (ora.order_core_id IN ${sql(ids)} OR ora.order_id IN ${sql(ids)})
      AND ora.cancelled_at IS NULL
      AND (
        ora.unassigned_at IS NULL
        OR ora.delivered_at IS NOT NULL
        OR UPPER(COALESCE(ora.assignment_status::text, '')) = 'DELIVERED'
      )
      AND UPPER(COALESCE(ora.assignment_status::text, '')) NOT IN ('CANCELLED', 'REJECTED', 'UNASSIGNED')
    ORDER BY
      COALESCE(ora.order_core_id, ora.order_id),
      CASE WHEN ora.delivered_at IS NOT NULL THEN 0 ELSE 1 END,
      CASE WHEN ora.is_active THEN 0 ELSE 1 END,
      ora.assignment_sequence DESC NULLS LAST,
      ora.assigned_at DESC NULLS LAST
  `;

  const byCore = new Map<number, (typeof assignments)[number]>();
  for (const row of assignments) {
    const coreId = coerceCustomerId(row.core_id);
    if (coreId == null || byCore.has(coreId)) continue;
    byCore.set(coreId, row);
  }

  const missingCoreIds = ids.filter((id) => !byCore.has(id));
  if (missingCoreIds.length > 0) {
    const coreRiderRows = await sql<Array<{ id: number; rider_id: number | null }>>`
      SELECT id, rider_id FROM orders_core
      WHERE id IN ${sql(missingCoreIds)}
        AND rider_id IS NOT NULL
    `;
    for (const row of coreRiderRows) {
      const coreId = coerceCustomerId(row.id);
      const riderId = coerceCustomerId(row.rider_id);
      if (coreId == null || riderId == null || byCore.has(coreId)) continue;
      byCore.set(coreId, {
        core_id: coreId,
        rider_id: riderId,
        rider_name: null,
        rider_mobile: null,
        assignment_status: "DELIVERED",
        is_active: false,
        assignment_sequence: null,
        assigned_at: null,
        reached_merchant_at: null,
        picked_up_at: null,
        delivered_at: null,
        cancelled_at: null,
        unassigned_at: null,
      });
    }
  }

  if (byCore.size === 0) return result;

  const riderIds = [
    ...new Set(
      [...byCore.values()]
        .map((a) => coerceCustomerId(a.rider_id))
        .filter((n): n is number => n != null)
    ),
  ];
  const riders = await sql<
    Array<{ id: number; name: string | null; mobile: string | null; selfie_url: string | null }>
  >`
    SELECT id, name, mobile, selfie_url FROM riders WHERE id IN ${sql(riderIds)}
  `;
  const riderMap = new Map(riders.map((r) => [Number(r.id), r]));

  for (const [coreId, assignment] of byCore) {
    const rider = riderMap.get(Number(assignment.rider_id));
    result.set(coreId, {
      rider_id: Number(assignment.rider_id),
      rider_name: rider?.name?.trim() || assignment.rider_name?.trim() || null,
      rider_mobile: assignment.rider_mobile ?? rider?.mobile ?? null,
      rider_selfie_url: toAbsoluteClientMediaUrl(rider?.selfie_url ?? null),
      rider_assignment_status: assignment.assignment_status ?? null,
      rider_reached_at: assignment.reached_merchant_at ?? null,
      picked_up_at: assignment.picked_up_at ?? null,
    });
  }

  return result;
}

async function buildOrderDto(
  core: CoreRow,
  food: FoodRow | null,
  opts: {
    storeId: number;
    commissionPercent?: number;
    snapshotsByOrderText: Map<string, ItemCommissionSnapshot[]>;
    selfDeliveryEnabled: boolean;
    customerById: Map<number, CustomerRow>;
    storeOrdinalByCoreId: Map<number, number>;
    customerStoreOrdersTotalById: Map<number, number>;
    customerPlatformOrdersTotalById: Map<number, number>;
    timelineSnapByCoreId: Map<number, TimelineMilestoneSnapshot>;
    itemsByOrderTextId: Map<string, MerchantFoodOrderItem[]>;
    /** Board-only: menu_item_id + item_image_url without replacing JSON line items. */
    menuMetaByOrderTextId?: Map<
      string,
      Array<{ menu_item_id: number | null; item_image_url: string | null }>
    >;
    otpByCoreId: Map<number, { pickup: string | null; rto: string | null }>;
    activeRiderByCoreId: Map<number, ActiveRiderSnapshot>;
    pickupTokenByCoreId: Map<number, { token: string | null; kot_number: string | null }>;
    /** Payout-engine SSOT: order_settlement_breakdown.merchant_gross by core id. */
    settlementGrossByCoreId: Map<number, number>;
    storeRatingByCoreId?: Map<number, MerchantStoreOrderRating>;
    /** Board list path — skip heavy per-row commission rescale. */
    boardList?: boolean;
  }
): Promise<MerchantFoodOrderDto> {
  const corePk = coerceCustomerId(core.id);
  const otps = corePk != null ? opts.otpByCoreId.get(corePk) : undefined;
  const pickupMeta = corePk != null ? opts.pickupTokenByCoreId.get(corePk) : undefined;
  const coreOnly = food == null;
  const tl = corePk != null ? opts.timelineSnapByCoreId?.get(corePk) : undefined;
  const scheduledMeta = resolveScheduledMeta(core);
  const activeRider =
    corePk != null ? opts.activeRiderByCoreId.get(corePk) ?? undefined : undefined;
  const resolvedRiderId =
    core.rider_id != null && Number.isFinite(Number(core.rider_id))
      ? Number(core.rider_id)
      : activeRider?.rider_id ?? null;

  const riderPickedUpAt =
    toIsoOrNull(food?.rider_picked_up_at) ??
    tl?.rider_picked_up_at ??
    toIsoOrNull(activeRider?.picked_up_at) ??
    null;
  const pipeline = resolvePartnerPipeline(
    food?.order_status ?? null,
    core.status,
    core.current_status,
    riderPickedUpAt
  );
  const customerId = resolveCustomerId(core, food);
  const cust = customerId != null ? opts.customerById.get(customerId) : undefined;
  const textOid = String(core.order_id ?? "").trim();
  let items = normalizeItems(food?.items ?? core.items);
  const fromDb = textOid ? opts.itemsByOrderTextId.get(textOid) : undefined;
  if (fromDb?.length) {
    if (items.length === 0) {
      items = fromDb;
    } else {
      items = items.map((it, i) => mergeDbItemFields(it, fromDb[i]));
      if (fromDb.length > items.length) items = fromDb;
    }
  }

  const menuMeta = textOid ? opts.menuMetaByOrderTextId?.get(textOid) : undefined;
  if (menuMeta?.length && items.length > 0) {
    items = items.map((it, i) => {
      const meta = menuMeta[i];
      if (!meta) return it;
      return {
        ...it,
        menu_item_id: it.menu_item_id ?? meta.menu_item_id,
        item_image_url: it.item_image_url ?? meta.item_image_url,
      };
    });
  } else if (menuMeta?.length && items.length === 0) {
    // JSON missing — still expose names from core items load is preferred;
    // without names, skip empty stubs so the card does not show blank rows.
  }

  const snaps = textOid ? opts.snapshotsByOrderText.get(textOid) ?? [] : [];
  const itemsBeforeBase = items.map((it) => ({ ...it }));
  const allCtmFrozen =
    items.length > 0 && items.every((it) => it.ctm_from_snapshot === true);
  if (allCtmFrozen) {
    // Merchant CTM snapshot — display net CTM on lines (Partner Site parity); keep catalog for strike.
    items = items.map((it) => ({
      ...it,
      price: num(it.net_line_total ?? it.catalog_line_total ?? it.price),
    }));
  } else if (opts.boardList && snaps.length === 0) {
    // Board poll: skip per-row commission rescale (was N× resolveStoreCommission).
    // Card totals still use orders_core.total_ctm below.
  } else {
    // Detail (or board with snapshots): merchant line math as Partner Site food-orders.
    const { items: merchantItems, merchantSubtotal } = await applyMerchantBaseToOrderItems(
      items,
      snaps,
      { storeId: opts.storeId, commissionPercent: opts.commissionPercent }
    );
    items = itemsBeforeBase.map((it, i) => {
      if (it.ctm_from_snapshot === true) {
        return {
          ...it,
          price: num(it.net_line_total ?? it.catalog_line_total ?? it.price),
        };
      }
      const mapped = merchantItems[i];
      const lineTotal = num(mapped?.price ?? it.price);
      return scaleMerchantOrderItemBreakdown(it, lineTotal) as MerchantFoodOrderItem;
    });
    void merchantSubtotal;
  }

  const billingSnap =
    core.billing_snapshot && typeof core.billing_snapshot === "object"
      ? (core.billing_snapshot as Record<string, unknown>)
      : null;
  // CTM snapshot is immutable SSOT — skip recompute. Legacy orders still annotate.
  if (!allCtmFrozen) {
    items = annotateMerchantItemsWithItemOffers(items, billingSnap);
  }

  const packaging = num(billingSnap?.packaging_fee ?? 0);
  const merchantDiscount = merchantFundedDiscountFromBilling(billingSnap);
  const precisionFromCore = Math.max(0, num(core.merchant_precision_discount));
  const fromCoreCtm = num(core.total_ctm);
  const pricing = assembleMerchantOrderPricing(items, {
    packaging,
    merchantDiscount,
    precisionFromCore,
    allCtmFrozen,
    frozenCtm: fromCoreCtm,
  });
  // orders_core.total_ctm is payout / Partner Site SSOT — never let a recompute drift the card total.
  if (fromCoreCtm > 0) {
    pricing.total = round2(fromCoreCtm);
  }
  const merchantTotal = fromCoreCtm > 0 ? round2(fromCoreCtm) : pricing.total;
  const riderReachedPickupAt = toIsoOrNull(food?.rider_reached_pickup_at);
  const riderDisplayInput = {
    order_status: pipeline,
    core_status: core.status != null ? String(core.status) : null,
    current_status: core.current_status ?? null,
    reached_merchant_at: activeRider?.rider_reached_at ?? null,
    rider_reached_pickup_at: riderReachedPickupAt,
    rider_picked_up_at: riderPickedUpAt,
    pickup_wait_seconds:
      food?.pickup_wait_seconds != null && Number.isFinite(Number(food.pickup_wait_seconds))
        ? Math.max(0, Math.floor(Number(food.pickup_wait_seconds)))
        : null,
    rider_assignment_status: activeRider?.rider_assignment_status ?? null,
  };
  const reachedMerchantAt = resolveReachedMerchantAt(riderDisplayInput);
  const riderDisplayVariant = resolveRiderDisplayVariant(riderDisplayInput);
  const storeWait = resolveRiderStoreWaitState(riderDisplayInput);
  const freeWaitSnap = resolveRiderFreeWaitSnapshot({
    arrived: riderDisplayVariant === "arrived",
    live: storeWait.live,
    anchorAt: storeWait.anchorAt,
    finalizedSeconds: storeWait.finalizedSeconds,
  });

  return {
    orders_food_id: food != null ? Number(food.id) : core.id,
    orders_core_id: core.id,
    core_only: coreOnly,
    formatted_order_id: resolveFormattedOrderId(core, food),
    tax_invoice_number:
      typeof core.tax_invoice_number === "string"
        ? core.tax_invoice_number.trim() || null
        : null,
    order_status: pipeline,
    customer_name: resolveCustomerName(core, food, cust),
    customer_phone:
      food?.customer_phone ?? cust?.primary_mobile ?? core.customer_primary_mobile ?? null,
    customer_email: food?.customer_email ?? null,
    created_at: new Date(core.created_at).toISOString(),
    delivery_type: mapDeliveryType(
      core.delivery_type,
      resolvedRiderId,
      opts.selfDeliveryEnabled
    ),
    rider_id: resolvedRiderId,
    rider_name: activeRider?.rider_name ?? null,
    rider_mobile: activeRider?.rider_mobile ?? null,
    rider_selfie_url: activeRider?.rider_selfie_url ?? null,
    rider_assignment_status: activeRider?.rider_assignment_status ?? null,
    rider_reached_at: reachedMerchantAt,
    rider_display_variant: riderDisplayVariant,
    core_status: riderDisplayInput.core_status,
    current_status: riderDisplayInput.current_status,
    reached_merchant_at: reachedMerchantAt,
    rider_reached_pickup_at: riderReachedPickupAt,
    pickup_wait_seconds: riderDisplayInput.pickup_wait_seconds,
    rider_store_wait_live: storeWait.live,
    rider_store_wait_anchor_at: storeWait.anchorAt,
    rider_free_wait_seconds: freeWaitSnap.freeWaitSeconds,
    rider_wait_priority: freeWaitSnap.priority,
    grand_total: merchantTotal,
    food_items_total_value: merchantTotal,
    total_ctm: fromCoreCtm > 0 ? round2(fromCoreCtm) : merchantTotal > 0 ? merchantTotal : null,
    pricing,
    merchant_precision_discount: Math.max(0, num(core.merchant_precision_discount)),
    billing_snapshot: billingSnap,
    payment_status: core.payment_status ?? null,
    items,
    pickup_otp: food?.pickup_otp ?? otps?.pickup ?? null,
    pickup_token: pickupMeta?.token ?? null,
    kot_number: pickupMeta?.kot_number ?? null,
    rto_otp: food?.rto_otp ?? otps?.rto ?? null,
    payment_method: core.payment_method,
    accepted_at: toIsoOrNull(food?.accepted_at) ?? tl?.accepted_at ?? null,
    preparing_at: toIsoOrNull(food?.preparing_at) ?? tl?.preparing_at ?? null,
    prepared_at: toIsoOrNull(food?.prepared_at) ?? tl?.prepared_at ?? null,
    handed_over_to_rider_at:
      toIsoOrNull(food?.handed_over_to_rider_at) ?? tl?.handed_over_to_rider_at ?? null,
    rider_picked_up_at: riderPickedUpAt,
    dispatched_at: toIsoOrNull(food?.dispatched_at) ?? tl?.dispatched_at ?? null,
    delivered_at: toIsoOrNull(food?.delivered_at) ?? tl?.delivered_at ?? null,
    cancelled_at: resolveCancelledAt(food, core) ?? tl?.cancelled_at ?? null,
    rejected_reason: food?.rejected_reason ?? null,
    accepted_by_label: food?.accepted_by_label ?? null,
    cancelled_by_label: food?.cancelled_by_label ?? null,
    cancelled_by_type:
      (food as { cancelled_by_type?: string | null } | null)?.cancelled_by_type ??
      (core as { cancelled_by_type?: string | null }).cancelled_by_type ??
      null,
    drop_address:
      (core.drop_address_normalized as string | null)?.trim() ||
      (core.drop_address_raw as string | null)?.trim() ||
      null,
    distance_km:
      core.distance_km != null && core.distance_km !== "" ? num(core.distance_km) : null,
    customer_store_order_ordinal: opts.storeOrdinalByCoreId?.get(core.id) ?? null,
    customer_store_orders_total:
      customerId != null
        ? opts.customerStoreOrdersTotalById?.get(customerId) ?? null
        : null,
    customer_platform_orders_total:
      customerId != null
        ? opts.customerPlatformOrdersTotalById?.get(customerId) ?? null
        : null,
    is_bulk_order: Boolean(core.is_bulk_order),
    veg_non_veg: food?.veg_non_veg != null ? String(food.veg_non_veg) : null,
    requires_utensils: food?.requires_utensils ?? null,
    delivery_instructions: food?.delivery_instructions ?? null,
    merchant_instructions_list:
      food?.merchant_instructions_list ?? core.merchant_instructions_list ?? [],
    is_scheduled_order: scheduledMeta.isScheduled,
    scheduled_delivery_summary: scheduledMeta.summary,
    preparation_time_minutes:
      food?.preparation_time_minutes != null ? Number(food.preparation_time_minutes) : null,
    prep_ready_by_at: toIsoOrNull(food?.prep_ready_by_at),
    expected_ready_at: toIsoOrNull(food?.expected_ready_at),
    prep_delay_minutes:
      food?.prep_delay_minutes != null ? Number(food.prep_delay_minutes) : null,
    prep_delay_use_count:
      food?.prep_delay_use_count != null ? Number(food.prep_delay_use_count) : null,
    last_prep_delay_minutes_added:
      food?.last_prep_delay_minutes_added != null
        ? Number(food.last_prep_delay_minutes_added)
        : null,
    prepared_late_minutes:
      food?.prepared_late_minutes != null ? Number(food.prepared_late_minutes) : null,
    merchant_response_deadline_at: toIsoOrNull(food?.merchant_acceptance_deadline_at),
    merchant_response_timeout_seconds:
      food?.merchant_acceptance_window_seconds != null &&
      Number.isFinite(Number(food.merchant_acceptance_window_seconds))
        ? Math.max(0, Math.floor(Number(food.merchant_acceptance_window_seconds)))
        : null,
    cancellation_compensation: null,
    store_rating: (() => {
      const pk = coerceCustomerId(core.id);
      return pk != null ? opts.storeRatingByCoreId?.get(pk) ?? null : null;
    })(),
  };
}

const PREP_DELAY_OPTIONS = [5, 10, 15] as const;

export async function patchMerchantFoodOrderPrepDelay(
  sql: Sql,
  storeId: number,
  ordersFoodId: number,
  additionalMinutes: number
): Promise<MerchantFoodOrderDto> {
  if (
    !PREP_DELAY_OPTIONS.includes(additionalMinutes as (typeof PREP_DELAY_OPTIONS)[number])
  ) {
    throw new Error("invalid_prep_delay_minutes");
  }

  const existingRows = await sql`
    SELECT
      of.id,
      of.order_id,
      of.order_status,
      of.prep_ready_by_at,
      of.prep_delay_minutes,
      of.prep_delay_use_count,
      of.merchant_store_id,
      COALESCE(oc.is_bulk_order, false) AS is_bulk_order
    FROM orders_food of
    LEFT JOIN orders_core oc ON oc.id = of.order_id
    WHERE of.id = ${ordersFoodId}
    LIMIT 1
  `;
  const existing = existingRows[0] as
    | {
        id: number;
        order_id: number | null;
        order_status: string | null;
        prep_ready_by_at: string | null;
        prep_delay_minutes: number | null;
        prep_delay_use_count: number | null;
        merchant_store_id: number;
        is_bulk_order: boolean;
      }
    | undefined;
  if (!existing) throw new Error("order_not_found");
  if (Number(existing.merchant_store_id) !== storeId) throw new Error("store_mismatch");

  const st = String(existing.order_status || "").toUpperCase();
  if (st !== "PREPARING" && st !== "ACCEPTED") {
    throw new Error("prep_delay_not_allowed");
  }

  const prevUseCount = Number(existing.prep_delay_use_count) || 0;
  const maxUses = existing.is_bulk_order ? 2 : 1;
  if (prevUseCount >= maxUses) {
    throw new Error("prep_delay_limit_reached");
  }

  const now = new Date().toISOString();
  const prevDelay = Number(existing.prep_delay_minutes) || 0;
  const newDelayTotal = prevDelay + additionalMinutes;
  const newUseCount = prevUseCount + 1;
  const { computeExpectedReadyAtFromNow } = await import("../../lib/order-prep-time.js");
  const newExpectedReadyAt = computeExpectedReadyAtFromNow(additionalMinutes, now);

  await sql`
    UPDATE orders_food
    SET expected_ready_at = ${newExpectedReadyAt}::timestamptz,
        prep_delay_minutes = ${newDelayTotal},
        prep_delay_use_count = ${newUseCount},
        last_prep_delay_minutes_added = ${additionalMinutes},
        updated_at = ${now}::timestamptz
    WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
  `;

  if (existing.order_id != null && Number.isFinite(Number(existing.order_id))) {
    try {
      await sql`
        UPDATE orders_core
        SET expected_ready_at = ${newExpectedReadyAt}::timestamptz,
            prep_delay_minutes = ${newDelayTotal},
            prep_delay_use_count = ${newUseCount},
            updated_at = ${now}::timestamptz
        WHERE id = ${Number(existing.order_id)}
      `;
    } catch {
      /* non-fatal */
    }
  }

  try {
    await sql`
      INSERT INTO merchant_order_food_actions (
        orders_food_id, orders_core_id, merchant_store_id,
        from_status, to_status, action_source, actor_type, actor_label, metadata
      )
      VALUES (
        ${ordersFoodId},
        ${existing.order_id != null ? Number(existing.order_id) : null},
        ${storeId},
        ${st},
        ${st},
        ${"app"},
        ${"merchant"},
        ${"Store"},
        ${JSON.stringify({
          prep_delay_minutes_added: additionalMinutes,
          prep_delay_minutes_total: newDelayTotal,
          expected_ready_at: newExpectedReadyAt,
          prep_ready_by_at: existing.prep_ready_by_at,
        })}
      )
    `;
  } catch {
    /* non-fatal */
  }

  if (existing.order_id != null && Number.isFinite(Number(existing.order_id))) {
    try {
      const { applyPrepDelayCustomerEffects } = await import(
        "../../lib/customer-prep-delay-effects.js"
      );
      await applyPrepDelayCustomerEffects(sql, {
        ordersCoreId: Number(existing.order_id),
        additionalMinutes,
        expectedReadyAt: newExpectedReadyAt,
      });
    } catch {
      /* non-fatal â€” prep delay DB update already committed */
    }
  }

  const orders = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId });
  const updated = orders[0];
  if (!updated) throw new Error("order_not_found");
  return updated;
}

const SELF_PICKUP_OTP_MAX_ATTEMPTS = 5;
const SELF_PICKUP_OTP_LOCK_MINUTES = 15;

function isSelfPickupDeliveryType(raw: string | null | undefined): boolean {
  const dt = String(raw ?? "")
    .toUpperCase()
    .replace(/-/g, "_")
    .replace(/\s+/g, "_");
  return (
    dt === "SELF_PICKUP" ||
    dt === "SELF_PICK_UP" ||
    dt === "CUSTOMER_PICKUP" ||
    dt.includes("SELF_PICKUP")
  );
}

/**
 * Store collects customer Pickup OTP → Ready → OUT_FOR_DELIVERY → DELIVERED.
 * Mirrors partnersite `/complete-self-pickup`.
 */
export async function completeMerchantSelfPickupWithOtp(
  sql: Sql,
  storeId: number,
  ordersFoodId: number,
  otpInput: string
): Promise<MerchantFoodOrderDto> {
  const inputOtp = String(otpInput ?? "").trim();
  if (!/^\d{4}$/.test(inputOtp)) {
    throw new Error("otp_required");
  }

  const existingRows = await sql`
    SELECT
      of.id,
      of.order_id,
      of.order_status,
      of.merchant_store_id,
      oc.delivery_type AS core_delivery_type,
      oc.billing_snapshot
    FROM orders_food of
    LEFT JOIN orders_core oc ON oc.id = of.order_id
    WHERE of.id = ${ordersFoodId}
    LIMIT 1
  `;
  const existing = existingRows[0] as
    | {
        id: number;
        order_id: number | null;
        order_status: string | null;
        merchant_store_id: number;
        core_delivery_type: string | null;
        billing_snapshot: { isSelfPickup?: boolean; delivery_type?: string } | null;
      }
    | undefined;
  if (!existing) throw new Error("order_not_found");
  if (Number(existing.merchant_store_id) !== storeId) throw new Error("store_mismatch");

  // delivery_type lives on orders_core (see 0222_delivery_type_columns.sql) — not orders_food.
  const deliveryType = String(existing.core_delivery_type ?? "").toUpperCase();
  const snap = existing.billing_snapshot;
  if (
    !isSelfPickupDeliveryType(deliveryType) &&
    snap?.isSelfPickup !== true &&
    !isSelfPickupDeliveryType(snap?.delivery_type)
  ) {
    throw new Error("not_self_pickup");
  }

  let status = normalizeOrderStatusForTransition(existing.order_status);
  if (status !== "READY_FOR_PICKUP" && status !== "OUT_FOR_DELIVERY") {
    throw new Error(`invalid_status:${status}`);
  }

  const corePk =
    existing.order_id != null && Number.isFinite(Number(existing.order_id))
      ? Number(existing.order_id)
      : null;
  if (corePk == null) throw new Error("core_order_not_found");

  const otpRows = await sql`
    SELECT id, otp_code, verified_at, attempt_count, locked_until
    FROM order_food_otps
    WHERE order_id = ${corePk} AND otp_type = 'PICKUP'
    LIMIT 1
  `;
  const otpRow = otpRows[0] as
    | {
        id: number;
        otp_code: string;
        verified_at: string | null;
        attempt_count: number | null;
        locked_until: string | null;
      }
    | undefined;
  if (!otpRow) throw new Error("pickup_otp_not_found");

  const nowDate = new Date();
  const now = nowDate.toISOString();
  const alreadyVerified = !!otpRow.verified_at;

  if (!alreadyVerified) {
    if (otpRow.locked_until && new Date(otpRow.locked_until) > nowDate) {
      throw new Error("otp_locked");
    }
    if (String(otpRow.otp_code) !== inputOtp) {
      const newAttempts = (Number(otpRow.attempt_count) || 0) + 1;
      const lockUntil =
        newAttempts >= SELF_PICKUP_OTP_MAX_ATTEMPTS
          ? new Date(nowDate.getTime() + SELF_PICKUP_OTP_LOCK_MINUTES * 60_000).toISOString()
          : null;
      await sql`
        UPDATE order_food_otps
        SET attempt_count = ${newAttempts},
            locked_until = ${lockUntil}::timestamptz,
            updated_at = ${now}::timestamptz
        WHERE id = ${otpRow.id}
      `;
      try {
        await sql`
          INSERT INTO order_food_otp_audit (order_id, action, otp_type)
          VALUES (${corePk}, 'VALIDATE_FAIL', 'PICKUP')
        `;
      } catch {
        /* non-fatal */
      }
      throw new Error("invalid_otp");
    }

    await sql`
      UPDATE order_food_otps
      SET verified_at = ${now}::timestamptz,
          verified_by = 'merchant',
          attempt_count = 0,
          locked_until = NULL,
          updated_at = ${now}::timestamptz
      WHERE id = ${otpRow.id}
    `;
    try {
      await sql`
        INSERT INTO order_food_otp_audit (order_id, action, otp_type)
        VALUES (${corePk}, 'VALIDATE_SUCCESS', 'PICKUP')
      `;
    } catch {
      /* non-fatal */
    }

    await sql`
      UPDATE orders_food
      SET handed_over_to_rider_at = COALESCE(handed_over_to_rider_at, ${now}::timestamptz),
          updated_at = ${now}::timestamptz
      WHERE id = ${ordersFoodId}
    `;
    await sql`
      UPDATE orders_core
      SET handed_over_to_rider_at = COALESCE(handed_over_to_rider_at, ${now}::timestamptz),
          updated_at = ${now}::timestamptz
      WHERE id = ${corePk}
    `;
  } else if (String(otpRow.otp_code) !== inputOtp) {
    throw new Error("invalid_otp");
  }

  if (status === "READY_FOR_PICKUP") {
    await patchMerchantFoodOrderStatus(sql, storeId, ordersFoodId, "OUT_FOR_DELIVERY", null, {
      actionSource: "app",
      actionMode: "manual",
    });
    status = "OUT_FOR_DELIVERY";
  }

  if (status === "OUT_FOR_DELIVERY") {
    return patchMerchantFoodOrderStatus(sql, storeId, ordersFoodId, "DELIVERED", null, {
      actionSource: "app",
      actionMode: "manual",
    });
  }

  const orders = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId });
  const updated = orders[0];
  if (!updated) throw new Error("order_not_found");
  return updated;
}

export async function loadMerchantFoodOrderRidersLog(
  sql: Sql,
  storeId: number,
  ordersFoodId: number
): Promise<MerchantFoodOrderRiderLogEntry[]> {
  const foodRows = await sql<
    Array<{ order_id: number | null; core_order_id: string | null }>
  >`
    SELECT order_id, core_order_id FROM orders_food
    WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    LIMIT 1
  `;
  const food = foodRows[0];
  if (!food) return [];

  let coreOrderId: number | null =
    food.order_id != null && Number.isFinite(Number(food.order_id))
      ? Number(food.order_id)
      : null;
  if (coreOrderId == null) {
    const textId = String(food.core_order_id ?? "").trim();
    if (textId) {
      const coreRows = await sql<{ id: number }[]>`
        SELECT id FROM orders_core WHERE order_id = ${textId} LIMIT 1
      `;
      const id = coreRows[0]?.id;
      if (id != null && Number.isFinite(Number(id))) coreOrderId = Number(id);
    }
  }
  if (coreOrderId == null) return [];

  const orderIdText = String(food.core_order_id ?? "").trim();

  const assignments = await sql<
    Array<{
      rider_id: number;
      rider_name: string | null;
      rider_mobile: string | null;
      assignment_status: string | null;
      assigned_at: string | null;
      accepted_at: string | null;
      rejected_at: string | null;
      reached_merchant_at: string | null;
      picked_up_at: string | null;
      delivered_at: string | null;
      cancelled_at: string | null;
      unassigned_at: string | null;
    }>
  >`
    SELECT rider_id, rider_name, rider_mobile, assignment_status,
      assignment_sequence, is_active,
      assigned_at, accepted_at, rejected_at, reached_merchant_at,
      picked_up_at, delivered_at, cancelled_at, unassigned_at
    FROM order_rider_assignments
    WHERE order_core_id = ${coreOrderId}
       OR order_id = ${coreOrderId}
       OR (
         ${orderIdText} <> ''
         AND order_id_text = ${orderIdText}
       )
    ORDER BY assignment_sequence DESC NULLS LAST, assigned_at DESC NULLS LAST
  `;
  if (!assignments.length) return [];

  const riderIds = [...new Set(assignments.map((a) => a.rider_id))];
  const riders = await sql<
    Array<{ id: number; name: string | null; mobile: string | null; selfie_url: string | null }>
  >`
    SELECT id, name, mobile, selfie_url FROM riders WHERE id IN ${sql(riderIds)}
  `;
  const riderMap = new Map(riders.map((r) => [Number(r.id), r]));

  return assignments.map((a) => {
    const r = riderMap.get(Number(a.rider_id));
    const deliveredAt = toIsoOrNull(a.delivered_at);
    const endedAt = a.cancelled_at ?? (deliveredAt ? null : a.unassigned_at) ?? null;
    let status = a.assignment_status ?? "pending";
    if (
      endedAt &&
      !deliveredAt &&
      !["CANCELLED", "REJECTED", "UNASSIGNED", "DELIVERED"].includes(
        String(status).toUpperCase()
      )
    ) {
      status = "CANCELLED";
    } else if (deliveredAt && String(status).toUpperCase() !== "DELIVERED") {
      status = "DELIVERED";
    }
    return {
      rider_id: a.rider_id,
      rider_name: r?.name?.trim() || a.rider_name?.trim() || null,
      rider_mobile: a.rider_mobile ?? r?.mobile ?? null,
      selfie_url: toAbsoluteClientMediaUrl(r?.selfie_url ?? null),
      assignment_status: status,
      assigned_at: toIsoOrNull(a.assigned_at),
      accepted_at: toIsoOrNull(a.accepted_at),
      rejected_at: toIsoOrNull(a.rejected_at),
      reached_merchant_at: toIsoOrNull(a.reached_merchant_at),
      picked_up_at: toIsoOrNull(a.picked_up_at),
      delivered_at: toIsoOrNull(a.delivered_at),
      cancelled_at: toIsoOrNull(endedAt),
    };
  });
}

/** Per-order store/platform ordinal — one query for the whole batch (Partner Site parity). */
async function loadCustomerOrderOrdinalsForCores(
  sql: Sql,
  storeId: number,
  cores: Array<{ id: number; customer_id: unknown; created_at: unknown }>,
  opts?: { includePlatform?: boolean }
): Promise<{
  storeOrdinalByCoreId: Map<number, number>;
  customerStoreOrdersTotalById: Map<number, number>;
  customerPlatformOrdersTotalById: Map<number, number>;
}> {
  const storeOrdinalByCoreId = new Map<number, number>();
  const customerStoreOrdersTotalById = new Map<number, number>();
  const customerPlatformOrdersTotalById = new Map<number, number>();
  const coreIds = cores.map((c) => Number(c.id)).filter((n) => Number.isFinite(n) && n > 0);
  const customerIds = [
    ...new Set(
      cores
        .map((c) => coerceCustomerId(c.customer_id))
        .filter((id): id is number => id != null)
    ),
  ];
  if (coreIds.length === 0 || customerIds.length === 0) {
    return { storeOrdinalByCoreId, customerStoreOrdersTotalById, customerPlatformOrdersTotalById };
  }

  const includePlatform = opts?.includePlatform !== false;

  // Window ranks for the store's customers once — correlated COUNT(*) per core
  // was 2–6s on the merchant board poll (17 rows → 17 subquery scans).
  const [ordinalRows, storeTotals, platformTotals] = await Promise.all([
    sql<Array<{ id: number; store_ordinal: number }>>`
      WITH ranked AS (
        SELECT
          id,
          ROW_NUMBER() OVER (
            PARTITION BY customer_id
            ORDER BY created_at ASC, id ASC
          )::int AS store_ordinal
        FROM orders_core
        WHERE merchant_store_id = ${storeId}
          AND customer_id IN ${sql(customerIds)}
      )
      SELECT id, store_ordinal
      FROM ranked
      WHERE id IN ${sql(coreIds)}
    `,
    sql<Array<{ customer_id: number; cnt: number }>>`
      SELECT customer_id, COUNT(*)::int AS cnt
      FROM orders_core
      WHERE merchant_store_id = ${storeId}
        AND customer_id IN ${sql(customerIds)}
      GROUP BY customer_id
    `,
    includePlatform
      ? sql<Array<{ customer_id: number; cnt: number }>>`
          SELECT customer_id, COUNT(*)::int AS cnt
          FROM orders_core
          WHERE customer_id IN ${sql(customerIds)}
          GROUP BY customer_id
        `
      : Promise.resolve([] as Array<{ customer_id: number; cnt: number }>),
  ]);

  for (const r of ordinalRows) {
    const coreId = Number(r.id);
    const storeOrd = Number(r.store_ordinal);
    if (Number.isFinite(coreId) && storeOrd > 0) {
      storeOrdinalByCoreId.set(coreId, storeOrd);
    }
  }
  for (const r of storeTotals) {
    const cid = Number(r.customer_id);
    const cnt = Number(r.cnt);
    if (Number.isFinite(cid) && cnt > 0) {
      customerStoreOrdersTotalById.set(cid, cnt);
    }
  }
  for (const r of platformTotals) {
    const cid = Number(r.customer_id);
    const cnt = Number(r.cnt);
    if (Number.isFinite(cid) && cnt > 0) {
      customerPlatformOrdersTotalById.set(cid, cnt);
    }
  }

  return { storeOrdinalByCoreId, customerStoreOrdersTotalById, customerPlatformOrdersTotalById };
}

export async function loadMerchantFoodOrders(
  sql: Sql,
  storeId: number,
  options: {
    limit?: number;
    ordersFoodId?: number;
    /** Inclusive created_at window for Past Orders (ISO). */
    createdFrom?: string | null;
    createdTo?: string | null;
  } = {}
): Promise<MerchantFoodOrderDto[]> {
  const historyWindow =
    typeof options.createdFrom === "string" &&
    options.createdFrom.length > 0 &&
    typeof options.createdTo === "string" &&
    options.createdTo.length > 0
      ? { fromIso: options.createdFrom, toIso: options.createdTo }
      : null;
  const limit = Math.min(options.limit ?? 200, historyWindow ? 300 : 500);
  const ordersFoodId = options.ordersFoodId;

  const cores = await loadCoreRows(sql, storeId, limit, ordersFoodId, historyWindow);
  if (cores.length === 0) return [];

  const isBoardList = ordersFoodId == null;
  const foods = isBoardList
    ? await (async () => {
        try {
          return await Promise.race([
            loadFoodRowsForCores(sql, storeId, cores),
            new Promise<FoodRow[]>((resolve) => {
              setTimeout(() => resolve([]), 2_000);
            }),
          ]);
        } catch {
          return [] as FoodRow[];
        }
      })()
    : await loadFoodRowsForCores(sql, storeId, cores);
  const { byCorePk, byTextId } = indexFoodRows(foods);

  const customerIds = [
    ...new Set(
      [
        ...cores.map((c) => coerceCustomerId(c.customer_id)),
        ...foods.map((f) => coerceCustomerId(f.customer_id)),
      ].filter((id): id is number => id != null)
    ),
  ];
  const textOrderIds = [
    ...new Set(cores.map((c) => String(c.order_id ?? "").trim()).filter((s) => s.length > 0)),
  ];
  const coreIds = cores.map((c) => c.id);

  /**
   * Board list: run independent lookups in parallel and skip mint/CTM/settlement work.
   * Sequential enrich + KOT mint was starving the pool and tripping the 18s route race.
   */
  let selfDeliveryEnabled = false;
  const customerById = new Map<number, CustomerRow>();
  let itemsByOrderTextId = new Map<string, MerchantFoodOrderItem[]>();
  let menuMetaByOrderTextId = new Map<
    string,
    Array<{ menu_item_id: number | null; item_image_url: string | null }>
  >();
  const otpByCoreId = new Map<number, { pickup: string | null; rto: string | null }>();
  const pickupTokenByCoreId = new Map<
    number,
    { token: string | null; kot_number: string | null }
  >();
  const storeOrdinalByCoreId = new Map<number, number>();
  const timelineSnapByCoreId = new Map<number, TimelineMilestoneSnapshot>();
  const customerStoreOrdersTotalById = new Map<number, number>();
  const customerPlatformOrdersTotalById = new Map<number, number>();
  let snapshotsByOrderText = new Map<string, ItemCommissionSnapshot[]>();
  const settlementGrossByCoreId = new Map<number, number>();
  let commissionPercent: number | undefined;
  let activeRiderByCoreId = new Map<number, ActiveRiderSnapshot>();
  let storeRatingByCoreId = new Map<number, MerchantStoreOrderRating>();

  const ingestTokenRows = (
    rows: Array<{ order_id: number; token: string | null; kot_number?: string | null }>
  ) => {
    for (const t of rows) {
      const cid = Number(t.order_id);
      if (!Number.isFinite(cid)) continue;
      pickupTokenByCoreId.set(cid, {
        token: t.token != null ? String(t.token) : null,
        kot_number: t.kot_number != null ? String(t.kot_number) : null,
      });
    }
  };

  const withTimeout = async <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> => {
    try {
      return await Promise.race([
        p,
        new Promise<T>((resolve) => {
          setTimeout(() => resolve(fallback), ms);
        }),
      ]);
    } catch {
      return fallback;
    }
  };

  if (isBoardList) {
    /**
     * Board must stay under ~few seconds. Nth-order counts run in parallel
     * (store-scoped correlated COUNTs) so cards get "Nth order by …".
     */
    const emptyOrdinals = {
      storeOrdinalByCoreId: new Map<number, number>(),
      customerStoreOrdersTotalById: new Map<number, number>(),
      customerPlatformOrdersTotalById: new Map<number, number>(),
    };
    const [
      settingsRows,
      custs,
      lineItems,
      menuMeta,
      otpRows,
      tokPack,
      riders,
      ratings,
      ordinals,
    ] = await Promise.all([
      withTimeout(
        sql`SELECT self_delivery FROM merchant_store_settings WHERE store_id = ${storeId} LIMIT 1`.then(
          (r) => r as Array<{ self_delivery?: boolean }>
        ),
        800,
        [] as Array<{ self_delivery?: boolean }>
      ),
      customerIds.length > 0
        ? withTimeout(
            sql`
              SELECT id, full_name, primary_mobile
              FROM customers
              WHERE id IN ${sql(customerIds)}
            `.then((r) => r as unknown as Array<CustomerRow & { id: number | string | bigint }>),
            1_000,
            [] as Array<CustomerRow & { id: number | string | bigint }>
          )
        : Promise.resolve([] as Array<CustomerRow & { id: number | string | bigint }>),
      textOrderIds.length > 0
        ? withTimeout(loadMerchantOrderLineItemsByTextIds(sql, textOrderIds), 2_000, new Map())
        : Promise.resolve(new Map() as typeof itemsByOrderTextId),
      textOrderIds.length > 0
        ? withTimeout(loadMerchantOrderItemMenuMetaByTextIds(sql, textOrderIds), 1_500, new Map())
        : Promise.resolve(new Map() as typeof menuMetaByOrderTextId),
      coreIds.length > 0
        ? withTimeout(
            sql`
              SELECT order_id, otp_code, otp_type
              FROM order_food_otps
              WHERE order_id IN ${sql(coreIds)}
            `.then(
              (r) =>
                r as unknown as Array<{ order_id: number; otp_code: string; otp_type: string }>
            ),
            800,
            [] as Array<{ order_id: number; otp_code: string; otp_type: string }>
          )
        : Promise.resolve([] as Array<{ order_id: number; otp_code: string; otp_type: string }>),
      coreIds.length > 0
        ? withTimeout(
            (async () => {
              try {
                return (await sql`
                  SELECT order_id, token, kot_number
                  FROM order_pickup_tokens
                  WHERE order_id IN ${sql(coreIds)}
                `) as unknown as Array<{
                  order_id: number;
                  token: string | null;
                  kot_number: string | null;
                }>;
              } catch {
                try {
                  return (await sql`
                    SELECT order_id, token
                    FROM order_pickup_tokens
                    WHERE order_id IN ${sql(coreIds)}
                  `) as unknown as Array<{
                    order_id: number;
                    token: string | null;
                    kot_number?: string | null;
                  }>;
                } catch {
                  return [] as Array<{
                    order_id: number;
                    token: string | null;
                    kot_number?: string | null;
                  }>;
                }
              }
            })(),
            1_200,
            [] as Array<{ order_id: number; token: string | null; kot_number?: string | null }>
          )
        : Promise.resolve(
            [] as Array<{ order_id: number; token: string | null; kot_number?: string | null }>
          ),
      coreIds.length > 0
        ? withTimeout(loadActiveRidersByCoreIds(sql, coreIds), 1_000, new Map())
        : Promise.resolve(new Map() as Map<number, ActiveRiderSnapshot>),
      withTimeout(loadStoreRatingsForOrders(sql, storeId, cores, foods), 800, new Map()),
      // Skip Nth-order COUNTs on the live poll — they contended the pool and hung
      // food-orders past the route deadline (Partner Site uses skip_heavy_enrich).
      Promise.resolve(emptyOrdinals),
    ]);

    selfDeliveryEnabled = settingsRows[0]?.self_delivery === true;
    for (const c of custs) {
      const id = coerceCustomerId(c.id);
      if (id == null) continue;
      customerById.set(id, {
        full_name: c.full_name,
        primary_mobile: c.primary_mobile,
      });
    }
    itemsByOrderTextId = lineItems;
    menuMetaByOrderTextId = menuMeta;
    for (const o of otpRows) {
      const cid = Number(o.order_id);
      const entry = otpByCoreId.get(cid) ?? { pickup: null, rto: null };
      const t = String(o.otp_type ?? "").toUpperCase();
      if (t === "RTO") entry.rto = String(o.otp_code);
      else if (t === "PICKUP") entry.pickup = String(o.otp_code);
      otpByCoreId.set(cid, entry);
    }
    ingestTokenRows(tokPack);
    activeRiderByCoreId = riders;
    storeRatingByCoreId = ratings;
    for (const [k, v] of ordinals.storeOrdinalByCoreId) storeOrdinalByCoreId.set(k, v);
    for (const [k, v] of ordinals.customerStoreOrdersTotalById) {
      customerStoreOrdersTotalById.set(k, v);
    }
    for (const [k, v] of ordinals.customerPlatformOrdersTotalById) {
      customerPlatformOrdersTotalById.set(k, v);
    }
  } else {
    // ── Single-order detail: parallel lite enrich (no ordinal / KOT mint / hung COUNTs) ──
    const [
      settingsRows,
      custs,
      lineItems,
      otpRows,
      tokPack,
      riders,
      tlRows,
      snapMap,
      ratings,
    ] = await Promise.all([
      withTimeout(
        sql`SELECT self_delivery FROM merchant_store_settings WHERE store_id = ${storeId} LIMIT 1`.then(
          (r) => r as Array<{ self_delivery?: boolean }>
        ),
        1_000,
        [] as Array<{ self_delivery?: boolean }>
      ),
      customerIds.length > 0
        ? withTimeout(
            sql`
              SELECT id, full_name, primary_mobile
              FROM customers
              WHERE id IN ${sql(customerIds)}
            `.then((r) => r as unknown as Array<CustomerRow & { id: number | string | bigint }>),
            1_500,
            [] as Array<CustomerRow & { id: number | string | bigint }>
          )
        : Promise.resolve([] as Array<CustomerRow & { id: number | string | bigint }>),
      textOrderIds.length > 0
        ? withTimeout(loadMerchantOrderLineItemsByTextIds(sql, textOrderIds), 2_500, new Map())
        : Promise.resolve(new Map() as typeof itemsByOrderTextId),
      coreIds.length > 0
        ? withTimeout(
            sql`
              SELECT order_id, otp_code, otp_type
              FROM order_food_otps
              WHERE order_id IN ${sql(coreIds)}
            `.then(
              (r) =>
                r as unknown as Array<{ order_id: number; otp_code: string; otp_type: string }>
            ),
            1_000,
            [] as Array<{ order_id: number; otp_code: string; otp_type: string }>
          )
        : Promise.resolve([] as Array<{ order_id: number; otp_code: string; otp_type: string }>),
      coreIds.length > 0
        ? withTimeout(
            (async () => {
              try {
                return (await sql`
                  SELECT order_id, token, kot_number
                  FROM order_pickup_tokens
                  WHERE order_id IN ${sql(coreIds)}
                `) as unknown as Array<{
                  order_id: number;
                  token: string | null;
                  kot_number: string | null;
                }>;
              } catch {
                return [] as Array<{
                  order_id: number;
                  token: string | null;
                  kot_number?: string | null;
                }>;
              }
            })(),
            1_000,
            [] as Array<{ order_id: number; token: string | null; kot_number?: string | null }>
          )
        : Promise.resolve(
            [] as Array<{ order_id: number; token: string | null; kot_number?: string | null }>
          ),
      coreIds.length > 0
        ? withTimeout(loadActiveRidersByCoreIds(sql, coreIds), 1_500, new Map())
        : Promise.resolve(new Map() as Map<number, ActiveRiderSnapshot>),
      coreIds.length > 0
        ? withTimeout(
            sql`
              SELECT order_id, status, occurred_at
              FROM order_timelines
              WHERE order_id IN ${sql(coreIds)}
              ORDER BY occurred_at ASC, id ASC
            `.then(
              (r) =>
                r as unknown as Array<{
                  order_id: number;
                  status: string;
                  occurred_at: unknown;
                }>
            ),
            1_500,
            [] as Array<{ order_id: number; status: string; occurred_at: unknown }>
          )
        : Promise.resolve([] as Array<{ order_id: number; status: string; occurred_at: unknown }>),
      textOrderIds.length > 0
        ? withTimeout(loadSnapshotsByOrderTexts(sql, textOrderIds, storeId), 1_500, new Map())
        : Promise.resolve(new Map() as Map<string, ItemCommissionSnapshot[]>),
      loadStoreRatingsForOrders(sql, storeId, cores, foods),
    ]);

    selfDeliveryEnabled = settingsRows[0]?.self_delivery === true;
    for (const c of custs) {
      const id = coerceCustomerId(c.id);
      if (id == null) continue;
      customerById.set(id, {
        full_name: c.full_name,
        primary_mobile: c.primary_mobile,
      });
    }
    itemsByOrderTextId = lineItems;
    for (const o of otpRows) {
      const cid = Number(o.order_id);
      const entry = otpByCoreId.get(cid) ?? { pickup: null, rto: null };
      const t = String(o.otp_type ?? "").toUpperCase();
      if (t === "RTO") entry.rto = String(o.otp_code);
      else if (t === "PICKUP") entry.pickup = String(o.otp_code);
      otpByCoreId.set(cid, entry);
    }
    ingestTokenRows(tokPack);
    activeRiderByCoreId = riders;
    for (const row of tlRows) {
      const cid = Number(row.order_id);
      if (!Number.isFinite(cid)) continue;
      let snap = timelineSnapByCoreId.get(cid);
      if (!snap) {
        snap = emptyTimelineSnapshot();
        timelineSnapByCoreId.set(cid, snap);
      }
      absorbTimelineRow(snap, String(row.status ?? ""), row.occurred_at);
    }
    snapshotsByOrderText = snapMap;
    storeRatingByCoreId = ratings;

    try {
      commissionPercent = await withTimeout(
        resolveStoreCommission(storeId).then((c) => c.percent),
        800,
        undefined as unknown as number
      );
    } catch {
      commissionPercent = undefined;
    }
  }

  if (!isBoardList && coreIds.length > 0) {
    try {
      const ordinals = await withTimeout(
        loadCustomerOrderOrdinalsForCores(sql, storeId, cores, { includePlatform: true }),
        4_000,
        {
          storeOrdinalByCoreId: new Map<number, number>(),
          customerStoreOrdersTotalById: new Map<number, number>(),
          customerPlatformOrdersTotalById: new Map<number, number>(),
        }
      );
      for (const [k, v] of ordinals.storeOrdinalByCoreId) storeOrdinalByCoreId.set(k, v);
      for (const [k, v] of ordinals.customerStoreOrdersTotalById) {
        customerStoreOrdersTotalById.set(k, v);
      }
      for (const [k, v] of ordinals.customerPlatformOrdersTotalById) {
        customerPlatformOrdersTotalById.set(k, v);
      }
    } catch {
      /* Ordinal is enrichment only — incoming UI still works without it. */
    }
  }

  const buildOpts = {
    storeId,
    commissionPercent,
    snapshotsByOrderText,
    selfDeliveryEnabled,
    customerById,
    storeOrdinalByCoreId,
    customerStoreOrdersTotalById,
    customerPlatformOrdersTotalById,
    timelineSnapByCoreId,
    itemsByOrderTextId,
    menuMetaByOrderTextId,
    otpByCoreId,
    activeRiderByCoreId,
    pickupTokenByCoreId,
    settlementGrossByCoreId,
    storeRatingByCoreId,
    boardList: ordersFoodId == null,
  };

  type CancelCatalogRow = {
    order_id: number;
    reason_text: string | null;
    metadata: unknown;
    refund_reason: string | null;
    food_rejected_reason: string | null;
    food_cancelled_by_label: string | null;
    cancelled_by_type: string | null;
    cancellation_details: unknown;
    display_reason: string | null;
    ocr_cancelled_by_label: string | null;
    ocr_cancelled_by_type: string | null;
    attribute: string | null;
    rejection_label: string | null;
  };
  const cancelCatalogByCore = new Map<number, CancelCatalogRow>();
  /**
   * Board list: skip cancel-catalog entirely.
   * Detail: lite join only (no correlated order_refunds subquery — that stalled 10s+).
   */
  if (coreIds.length > 0 && ordersFoodId != null) {
    const rows = await withTimeout(
      (async () => {
        try {
          return await sql<CancelCatalogRow[]>`
            SELECT
              c.id AS order_id,
              f.rejected_reason AS food_rejected_reason,
              f.cancelled_by_label AS food_cancelled_by_label,
              COALESCE(f.cancelled_by_type, c.cancelled_by_type) AS cancelled_by_type,
              COALESCE(f.cancellation_details, c.cancellation_details) AS cancellation_details,
              ocr.reason_text,
              ocr.metadata,
              ocr.display_reason,
              ocr.cancelled_by_label AS ocr_cancelled_by_label,
              ocr.cancelled_by_type AS ocr_cancelled_by_type,
              ocr.attribute,
              ocr.rejection_label,
              NULL::text AS refund_reason
            FROM orders_core c
            LEFT JOIN orders_food f ON f.order_id = c.id
            LEFT JOIN LATERAL (
              SELECT
                reason_text,
                metadata,
                display_reason,
                cancelled_by_label,
                cancelled_by_type,
                attribute,
                rejection_label
              FROM order_cancellation_reasons
              WHERE id = c.cancellation_reason_id
                 OR (c.cancellation_reason_id IS NULL AND order_id = c.id)
              ORDER BY created_at DESC
              LIMIT 1
            ) ocr ON TRUE
            WHERE c.id IN ${sql(coreIds)}
          `;
        } catch {
          return [] as CancelCatalogRow[];
        }
      })(),
      1_500,
      [] as CancelCatalogRow[]
    );
    for (const row of rows) {
      cancelCatalogByCore.set(Number(row.order_id), row);
    }
  }


  const built = await Promise.all(
    cores.map(async (core) => {
      try {
        const food = matchFoodToCore(core, byCorePk, byTextId);
        const dto = await buildOrderDto(core, food, buildOpts);
        const catalog = cancelCatalogByCore.get(core.id);
        const isCancelledOrder =
          dto.order_status === "CANCELLED" || dto.order_status === "REJECTED";
        if (!isCancelledOrder) return dto;

        const meta =
          catalog?.metadata && typeof catalog.metadata === "object" && !Array.isArray(catalog.metadata)
            ? (catalog.metadata as Record<string, unknown>)
            : null;
        const resolved = resolveMerchantCancellationFields({
          rejected_reason: catalog?.food_rejected_reason ?? dto.rejected_reason,
          cancelled_by_label: catalog?.food_cancelled_by_label ?? dto.cancelled_by_label,
          cancelled_by_type: catalog?.cancelled_by_type ?? dto.cancelled_by_type,
          cancellation_details: catalog?.cancellation_details,
          catalog_attribute:
            catalog?.attribute ??
            (meta && typeof meta.attribute === "string" ? meta.attribute : null),
          catalog_rejection:
            catalog?.rejection_label ??
            (meta && typeof meta.rejection === "string" ? meta.rejection : null),
          reason_text: catalog?.reason_text,
          refund_reason: catalog?.refund_reason,
          ocr_display_reason: catalog?.display_reason,
          ocr_cancelled_by_label: catalog?.ocr_cancelled_by_label,
          ocr_cancelled_by_type: catalog?.ocr_cancelled_by_type,
        });

        const netOrderValue =
          num(dto.pricing?.total) > 0
            ? num(dto.pricing.total)
            : num(dto.food_items_total_value) > 0
              ? num(dto.food_items_total_value)
              : num(dto.grand_total);

        let cancellation_compensation: MerchantCancellationCompensationDisplay | null = null;
        /** Detail only — compensation engine is too heavy for the board list; hard-cap wait. */
        if (ordersFoodId != null) {
          cancellation_compensation = await withTimeout(
            resolveOrderCancellationCompensationDisplay(sql, {
              orderCoreId: core.id,
              merchantStoreId: storeId,
              cancelledByType: resolved.cancelled_by_type,
              cancelledByLabel: resolved.cancelled_by_label,
              rejectedReason: resolved.rejected_reason,
              orderCreatedAt: dto.created_at,
              cancelledAt: dto.cancelled_at,
              preparedAt: dto.prepared_at,
              riderPickedUpAt: dto.rider_picked_up_at,
              netOrderValue,
            }).catch(() => null),
            1_200,
            null
          );
        }

        return {
          ...dto,
          rejected_reason: resolved.rejected_reason,
          cancelled_by_label: resolved.cancelled_by_label,
          cancelled_by_type: resolved.cancelled_by_type,
          cancellation_compensation,
        };
      } catch {
        /* One bad row must never blank the whole merchant order board / incoming sheet. */
        return null;
      }
    })
  );
  return built.filter((o): o is MerchantFoodOrderDto => o != null);
}

function validStoreStars(value: unknown): number | null {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1 || n > 5) return null;
  return n;
}

function resolveBoardStoreStars(row: {
  rating: unknown;
  food_rating: unknown;
  service_rating: unknown;
  review_text: unknown;
  review_title: unknown;
}): number | null {
  const foodStars = validStoreStars(row.food_rating);
  if (foodStars != null) return foodStars;
  const overallStars = validStoreStars(row.rating);
  if (overallStars == null) return null;
  const serviceStars = validStoreStars(row.service_rating);
  const hasStoreCopy =
    String(row.review_text ?? "").trim().length > 0 ||
    String(row.review_title ?? "").trim().length > 0;
  // Rider-only rows copy delivery stars into `rating` with no store copy.
  if (serviceStars != null && !hasStoreCopy) return null;
  return overallStars;
}

function ratingPublicId(value: unknown): string | null {
  const text = String(value ?? "").trim().toUpperCase();
  return text.length > 0 ? text : null;
}

/**
 * Same source as merchant Reviews: `merchant_store_ratings` by store_id.
 * Ratings.order_id may be orders_core.id, orders_food.id, or a formatted id join.
 * Map keys are always numeric core PKs so bigint/string core.id lookups still hit.
 */
async function loadStoreRatingsForOrders(
  sql: Sql,
  storeId: number,
  cores: CoreRow[],
  foods: FoodRow[]
): Promise<Map<number, MerchantStoreOrderRating>> {
  const result = new Map<number, MerchantStoreOrderRating>();
  if (cores.length === 0) return result;

  const coreIdSet = new Set<number>();
  const formattedToCoreId = new Map<string, number>();
  for (const core of cores) {
    const pk = coerceCustomerId(core.id);
    if (pk == null) continue;
    coreIdSet.add(pk);
    const formatted = ratingPublicId(core.formatted_order_id);
    if (formatted) formattedToCoreId.set(formatted, pk);
    const textId = ratingPublicId(core.order_id);
    if (textId) formattedToCoreId.set(textId, pk);
  }
  if (coreIdSet.size === 0) return result;

  const foodIdToCoreId = new Map<number, number>();
  for (const food of foods) {
    const foodId = coerceCustomerId(food.id);
    const corePk =
      coerceCustomerId(food.order_id) ??
      (ratingPublicId(food.core_order_id)
        ? formattedToCoreId.get(ratingPublicId(food.core_order_id) as string) ?? null
        : null);
    if (foodId != null && corePk != null && coreIdSet.has(corePk)) {
      foodIdToCoreId.set(foodId, corePk);
      const foodFormatted = ratingPublicId(food.formatted_order_id);
      if (foodFormatted) formattedToCoreId.set(foodFormatted, corePk);
    }
  }

  try {
    const rows = (await sql`
      SELECT
        msr.id,
        msr.order_id,
        msr.rating,
        msr.food_rating,
        msr.service_rating,
        msr.review_text,
        msr.review_title,
        msr.merchant_response,
        msr.merchant_responded_at,
        msr.created_at,
        oc.formatted_order_id AS core_formatted_order_id,
        oc.order_id AS core_order_text_id,
        ofd.order_id AS food_core_order_id,
        ofd.core_order_id AS food_core_order_text,
        ofd.formatted_order_id AS food_formatted_order_id
      FROM merchant_store_ratings msr
      LEFT JOIN orders_core oc ON oc.id = msr.order_id
      LEFT JOIN orders_food ofd ON ofd.id = msr.order_id
      WHERE msr.store_id = ${storeId}
        AND coalesce(msr.is_flagged, false) = false
      ORDER BY msr.created_at DESC
      LIMIT 250
    `) as unknown as Array<{
      id: number;
      order_id: number | null;
      rating: number | null;
      food_rating: number | null;
      service_rating: number | null;
      review_text: string | null;
      review_title: string | null;
      merchant_response: string | null;
      merchant_responded_at: Date | string | null;
      created_at: Date | string;
      core_formatted_order_id: string | null;
      core_order_text_id: string | null;
      food_core_order_id: number | null;
      food_core_order_text: string | null;
      food_formatted_order_id: string | null;
    }>;

    for (const r of rows) {
      const storeStars = resolveBoardStoreStars(r);
      if (storeStars == null) continue;

      const ratingOrderId = coerceCustomerId(r.order_id);
      const foodCorePk = coerceCustomerId(r.food_core_order_id);
      const coreId =
        (ratingOrderId != null && coreIdSet.has(ratingOrderId) ? ratingOrderId : null) ??
        (ratingOrderId != null ? foodIdToCoreId.get(ratingOrderId) ?? null : null) ??
        (foodCorePk != null && coreIdSet.has(foodCorePk) ? foodCorePk : null) ??
        formattedToCoreId.get(ratingPublicId(r.core_formatted_order_id) ?? "") ??
        formattedToCoreId.get(ratingPublicId(r.core_order_text_id) ?? "") ??
        formattedToCoreId.get(ratingPublicId(r.food_formatted_order_id) ?? "") ??
        formattedToCoreId.get(ratingPublicId(r.food_core_order_text) ?? "") ??
        null;
      if (coreId == null || result.has(coreId)) continue;

      result.set(coreId, {
        review_id: Number(r.id),
        rating: storeStars,
        review_text: r.review_text != null ? String(r.review_text) : null,
        review_title: r.review_title != null ? String(r.review_title) : null,
        created_at: toIsoOrNull(r.created_at) ?? new Date().toISOString(),
        reply_text: r.merchant_response != null ? String(r.merchant_response) : null,
        replied_at: toIsoOrNull(r.merchant_responded_at),
      });
    }
  } catch {
    return result;
  }
  return result;
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  CREATED: ["ACCEPTED", "CANCELLED"],
  NEW: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["PREPARING", "READY_FOR_PICKUP", "CANCELLED"],
  PREPARING: ["READY_FOR_PICKUP", "CANCELLED", "RTO"],
  READY_FOR_PICKUP: ["OUT_FOR_DELIVERY", "CANCELLED", "RTO"],
  OUT_FOR_DELIVERY: ["DELIVERED", "RTO"],
  DELIVERED: [],
  CANCELLED: [],
  RTO: [],
};

/**
 * The same normalisation as {@link normalizeOrderStatusForTransition}, in SQL,
 * so a compare-and-swap guard and the status TypeScript read can never disagree.
 * UPPER runs first and the match is exact.
 */
function normalizedFoodStatusSql(sql: Sql) {
  return sql`
    (CASE
       WHEN UPPER(TRIM(COALESCE(order_status, 'CREATED'))) = ANY(${PENDING_DECISION_STATUSES}::text[])
         THEN 'CREATED'
       WHEN TRIM(COALESCE(order_status, '')) = '' THEN 'CREATED'
       ELSE UPPER(TRIM(order_status))
     END)
  `;
}

/**
 * Record which store device won the decision.
 *
 * Kept out of the accept/cancel compare-and-swap on purpose. Those guards are
 * the thing that makes a multi-device store safe, and they are proven; widening
 * them to carry audit fields would put a schema dependency on the one query
 * that must never fail. This runs only after a decision has already been won,
 * is keyed by primary key, and swallows a missing column so the app is safe to
 * deploy whether or not migration 0646 has been applied yet.
 */
async function stampDecisionDevice(
  sql: Sql,
  ordersFoodId: number,
  deviceId: string | null | undefined,
  actorUserId: string | null | undefined
): Promise<void> {
  const device = String(deviceId ?? "").trim();
  const user = String(actorUserId ?? "").trim();
  if (!device && !user) return;
  try {
    await sql`
      UPDATE orders_food
      SET decision_device_id = ${device || null},
          decision_user_id = ${user || null}
      WHERE id = ${ordersFoodId}
    `;
  } catch (err) {
    const msg = String((err as { message?: string })?.message ?? err).toLowerCase();
    // Migration 0646 not applied yet — the decision itself already succeeded.
    if (!msg.includes("decision_device_id") && !msg.includes("decision_user_id")) {
      console.warn("[merchant-decision] device stamp failed", msg.slice(0, 160));
    }
  }
}

async function resolveCoreIdForFood(
  sql: Sql,
  food: { id: number; order_id: number | null; core_order_id: string | null }
): Promise<number | null> {
  if (food.order_id != null && Number.isFinite(Number(food.order_id))) {
    return Number(food.order_id);
  }
  const textId = String(food.core_order_id ?? "").trim();
  if (!textId) return null;
  const rows = await sql`SELECT id FROM orders_core WHERE order_id = ${textId} LIMIT 1`;
  const row = rows[0] as { id?: number } | undefined;
  return row?.id != null ? Number(row.id) : null;
}

export async function patchMerchantFoodOrderStatus(
  sql: Sql,
  storeId: number,
  ordersFoodId: number,
  newStatus: string,
  rejectedReason?: string | null,
  opts?: {
    actionSource?: MerchantOrderActionSource;
    actionMode?: MerchantOrderActionMode;
    preparationTimeMinutes?: number | null;
    /** Store device that sent this decision, for the multi-device audit trail. */
    deviceId?: string | null;
    /** Authenticated merchant user behind the decision. */
    actorUserId?: string | null;
  }
): Promise<MerchantFoodOrderDto> {
  const status = String(newStatus || "").toUpperCase();
  if (!status) throw new Error("status_required");

  const existingRows = await sql`
    SELECT id, order_id, core_order_id, order_status, merchant_store_id, food_items_total_value, rider_picked_up_at
    FROM orders_food
    WHERE id = ${ordersFoodId}
    LIMIT 1
  `;
  const existing = existingRows[0] as
    | {
        id: number;
        order_id: number | null;
        core_order_id: string | null;
        order_status: string | null;
        merchant_store_id: number;
        food_items_total_value: unknown;
        rider_picked_up_at: string | null;
      }
    | undefined;
  if (!existing) throw new Error("order_not_found");
  if (Number(existing.merchant_store_id) !== storeId) throw new Error("store_mismatch");

  const corePk = await resolveCoreIdForFood(sql, existing);
  if (corePk == null) throw new Error("core_order_not_found");

  let currentStatus = normalizeOrderStatusForTransition(existing.order_status);

  if (status === currentStatus) {
    const loaded = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId, limit: 1 });
    if (loaded[0]) return loaded[0];
  } else {
    const allowed = VALID_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(status)) {
      throw new Error(`invalid_transition:${currentStatus}:${status}`);
    }
  }

  const now = new Date().toISOString();
  const actionSource = normalizeActionSource(opts?.actionSource ?? "app");
  const actionMode = normalizeActionMode(opts?.actionMode);
  const actionLabels = labelsForStatusUpdate({
    newStatus: status,
    actionSource,
    actionMode,
    rejectedReason,
  });

  /** Populated on CANCELLED for context-aware customer cancel notifications. */
  let cancelNotifyRefund: {
    refundEligible: boolean;
    refundStatus: string | null;
    refundAmount: number | null;
  } | null = null;

  if (status === "ACCEPTED") {
    const storeRows = await sql<{
      avg_preparation_time_minutes: number | null;
      preparation_buffer_minutes: number | null;
    }[]>`
      SELECT ms.avg_preparation_time_minutes, COALESCE(ss.preparation_buffer_minutes, 0) AS preparation_buffer_minutes
      FROM merchant_stores ms
      LEFT JOIN merchant_store_settings ss ON ss.store_id = ms.id
      WHERE ms.id = ${storeId}
      LIMIT 1
    `;
    const { resolveAcceptPrepCommitment } = await import("../../lib/order-prep-time.js");
    const storeRow = storeRows[0];
    const storeDefaultWithBuffer = resolveStorePrepWithBuffer(
      storeRow?.avg_preparation_time_minutes,
      storeRow?.preparation_buffer_minutes
    );
    const prep = resolveAcceptPrepCommitment({
      acceptedAtIso: now,
      storeDefaultMinutes: storeDefaultWithBuffer,
      bodyPrepMinutes: opts?.preparationTimeMinutes,
    });

    const acceptanceSource = orderAcceptanceSourceFromAction(actionSource);
    // postgres.js returns a readonly RowList, so keep the type readonly (only read via
    // Array.isArray + .length below).
    let acceptRows: readonly unknown[] = [];
    try {
      acceptRows = await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, accepted_at = ${now}::timestamptz,
          accepted_by_label = ${actionLabels.accepted_by_label ?? null},
          acceptance_source = ${acceptanceSource},
          preparation_time_minutes = ${prep.prepMinutes},
          prep_ready_by_at = ${prep.prepReadyByAt}::timestamptz,
          expected_ready_at = ${prep.prepReadyByAt}::timestamptz,
          prep_time_source = ${prep.prepTimeSource}
      WHERE id = ${ordersFoodId}
        AND merchant_store_id = ${storeId}
        AND ${normalizedFoodStatusSql(sql)} = 'CREATED'
      RETURNING id
    `;
    } catch (acceptErr) {
      const msg = String((acceptErr as { message?: string })?.message ?? acceptErr).toLowerCase();
      if (!msg.includes("acceptance_source")) throw acceptErr;
      acceptRows = await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, accepted_at = ${now}::timestamptz,
          accepted_by_label = ${actionLabels.accepted_by_label ?? null},
          preparation_time_minutes = ${prep.prepMinutes},
          prep_ready_by_at = ${prep.prepReadyByAt}::timestamptz,
          expected_ready_at = ${prep.prepReadyByAt}::timestamptz,
          prep_time_source = ${prep.prepTimeSource}
      WHERE id = ${ordersFoodId}
        AND merchant_store_id = ${storeId}
        AND ${normalizedFoodStatusSql(sql)} = 'CREATED'
      RETURNING id
    `;
    }
    if (!Array.isArray(acceptRows) || acceptRows.length === 0) {
      const again = await sql<{ order_status: string | null }[]>`
        SELECT order_status FROM orders_food WHERE id = ${ordersFoodId} LIMIT 1
      `;
      const st = normalizeOrderStatusForTransition(again[0]?.order_status);
      if (st !== "ACCEPTED") {
        throw new Error(`invalid_transition:${currentStatus}:${status}`);
      }
      // Already ACCEPTED by another device — that device owns the decision, so
      // do not overwrite its stamp with this one's.
    } else {
      await stampDecisionDevice(sql, ordersFoodId, opts?.deviceId, opts?.actorUserId);
    }
    try {
      await sql`
        UPDATE orders_core
        SET
          prep_ready_by_at = ${prep.prepReadyByAt}::timestamptz,
          prep_time_minutes = ${prep.prepMinutes},
          expected_ready_at = ${prep.prepReadyByAt}::timestamptz,
          current_status = 'ACCEPTED',
          updated_at = ${now}::timestamptz
        WHERE id = ${corePk}
      `;
    } catch {
      /* non-fatal */
    }
    try {
      await recordAcceptanceTimeline(sql, {
        orderCorePk: corePk,
        previousStatus: currentStatus,
        actionSource,
        acceptMode: actionMode,
        acceptedByLabel: actionLabels.accepted_by_label ?? null,
      });
    } catch {
      /* non-fatal */
    }
    try {
      const preview = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId, limit: 1 });
      const ctmOrder = preview[0];
      const ctm =
        num(ctmOrder?.pricing?.total) > 0
          ? num(ctmOrder?.pricing?.total)
          : num(existing.food_items_total_value);
      if (ctm > 0) {
        await sql`
          UPDATE orders_food
          SET food_items_total_value = ${ctm}, updated_at = ${now}::timestamptz
          WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
        `;
      }
    } catch {
      /* non-fatal */
    }
    try {
      const flow = await fetchFoodRiderAcceptFlow();
      if (flow === "after_merchant_accept") {
        void maybeStartOrderDispatch(corePk);
      }
    } catch {
      /* non-fatal */
    }
    try {
      const idRows = await sql<{ order_id: string | null }[]>`
        SELECT order_id FROM orders_core WHERE id = ${corePk} LIMIT 1
      `;
      const orderIdText = idRows[0]?.order_id?.trim();
      if (orderIdText) {
        void import("../eta/eta.live-engine.js")
          .then(({ runLiveEtaForOrder }) => runLiveEtaForOrder(orderIdText, "STATUS_CHANGE"))
          .catch(() => undefined);
      }
    } catch {
      /* non-fatal */
    }
  } else if (status === "PREPARING") {
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, preparing_at = ${now}::timestamptz, prepared_at = NULL
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
  } else if (status === "READY_FOR_PICKUP") {
    const prepRows = await sql<{ prep_ready_by_at: string | null }[]>`
      SELECT prep_ready_by_at FROM orders_food WHERE id = ${ordersFoodId} LIMIT 1
    `;
    const prepReadyByAt = prepRows[0]?.prep_ready_by_at ?? null;
    const lateMins = computePreparedLateMinutes(now, prepReadyByAt);
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz,
          preparing_at = COALESCE(preparing_at, ${now}::timestamptz),
          prepared_at = ${now}::timestamptz,
          prepared_late_minutes = ${lateMins}
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
    try {
      await sql`
        UPDATE orders_core
        SET prepared_late_minutes = ${lateMins}, updated_at = ${now}::timestamptz
        WHERE id = ${corePk}
      `;
    } catch {
      /* non-fatal */
    }
    try {
      await recordReadyTimeline(sql, {
        orderCorePk: corePk,
        previousStatus: currentStatus,
        preparedAt: now,
        actionSource,
      });
    } catch {
      /* non-fatal */
    }
    try {
      const riderRows = await sql<
        { rider_id: number | null; current_status: string | null }[]
      >`
        SELECT rider_id, current_status
        FROM orders_core
        WHERE id = ${corePk}
        LIMIT 1
      `;
      const assignedRiderId = Number(riderRows[0]?.rider_id ?? 0);
      const coreCurrent = String(riderRows[0]?.current_status ?? "").trim().toUpperCase();
      if (assignedRiderId > 0 && coreCurrent === "RIDER_ASSIGNED") {
        await sql`
          UPDATE orders_core
          SET current_status = 'OUT_FOR_DELIVERY', updated_at = ${now}::timestamptz
          WHERE id = ${corePk} AND rider_id = ${assignedRiderId}
        `;
        await sql`
          UPDATE orders_food
          SET
            order_status = 'OUT_FOR_DELIVERY',
            dispatched_at = ${now}::timestamptz,
            updated_at = ${now}::timestamptz
          WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
        `;
      }
    } catch {
      /* non-fatal â€” rider may still dispatch via pool after ready */
    }
    void maybeStartOrderDispatch(corePk);

    try {
      const idRows = await sql<{ order_id: string | null; prep_time_minutes: number | null; preparing_at: string | null }[]>`
        SELECT oc.order_id, oc.prep_time_minutes, of.preparing_at::text
        FROM orders_core oc
        JOIN orders_food of ON of.order_id = oc.id
        WHERE oc.id = ${corePk}
        LIMIT 1
      `;
      const orderIdText = idRows[0]?.order_id?.trim();
      if (orderIdText) {
        void import("../eta/eta.live-engine.js")
          .then(({ runLiveEtaForOrder }) => runLiveEtaForOrder(orderIdText, "STATUS_CHANGE"))
          .catch(() => undefined);

        const expectedPrep = Number(idRows[0]?.prep_time_minutes) || 15;
        const preparingAt = idRows[0]?.preparing_at ? new Date(idRows[0].preparing_at) : null;
        const actualPrep =
          preparingAt && Number.isFinite(preparingAt.getTime())
            ? Math.max(1, Math.round((new Date(now).getTime() - preparingAt.getTime()) / 60_000))
            : expectedPrep;

        void import("../eta/eta.merchant-prep-stats.js")
          .then(({ recordMerchantPrepCompletion }) =>
            recordMerchantPrepCompletion({
              merchantStoreId: storeId,
              expectedPrepMinutes: expectedPrep,
              actualPrepMinutes: actualPrep,
              wasLate: (lateMins ?? 0) > 0,
              lateMinutes: lateMins ?? 0,
            })
          )
          .catch(() => undefined);
      }
    } catch {
      /* non-fatal */
    }
  } else if (status === "OUT_FOR_DELIVERY") {
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, dispatched_at = ${now}::timestamptz
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
  } else if (status === "DELIVERED") {
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, delivered_at = ${now}::timestamptz
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
    try {
      const orderText = String(existing.core_order_id ?? "").trim();
      if (orderText) {
        await recordRiderAssignmentDeliveredIfActive({
          orderCorePk: corePk,
          orderIdText: orderText,
          occurredAt: new Date(now),
          statusMessage: "Order delivered",
        });
      }
    } catch {
      /* non-fatal */
    }
  } else if (status === "CANCELLED") {
    const cancelLabel = actionLabels.cancelled_by_label ?? null;
    const cancelledByTypeForDb =
      actionSource === "admin" ? "admin" : actionSource === "system" ? "system" : "store";
    // Optimistic concurrency: only cancel if status is still the expected previous state.
    // Prevents double-accept/reject races across devices.
    const cancelRows = rejectedReason
      ? await sql`
          UPDATE orders_food
          SET order_status = ${status}, updated_at = ${now}::timestamptz, cancelled_at = ${now}::timestamptz,
              rejected_reason = ${rejectedReason}, cancelled_by_label = ${cancelLabel},
              cancelled_by_type = ${cancelledByTypeForDb}
          WHERE id = ${ordersFoodId}
            AND merchant_store_id = ${storeId}
            AND ${normalizedFoodStatusSql(sql)} = ${currentStatus}
          RETURNING id
        `
      : await sql`
          UPDATE orders_food
          SET order_status = ${status}, updated_at = ${now}::timestamptz, cancelled_at = ${now}::timestamptz,
              cancelled_by_label = ${cancelLabel},
              cancelled_by_type = ${cancelledByTypeForDb}
          WHERE id = ${ordersFoodId}
            AND merchant_store_id = ${storeId}
            AND ${normalizedFoodStatusSql(sql)} = ${currentStatus}
          RETURNING id
        `;
    if (!Array.isArray(cancelRows) || cancelRows.length === 0) {
      throw new Error(`invalid_transition:${currentStatus}:${status}`);
    }
    // Past the guard means this device's reject is the one that landed.
    await stampDecisionDevice(sql, ordersFoodId, opts?.deviceId, opts?.actorUserId);
    // Sync core status immediately so customer refund can start without waiting on rule engine.
    try {
      await sql`
        UPDATE orders_core
        SET current_status = ${status},
            status = 'cancelled',
            updated_at = ${now}::timestamptz,
            cancelled_at = ${now}::timestamptz
        WHERE id = ${corePk}
      `;
    } catch {
      /* non-fatal — retried after food row updates */
    }
    try {
      await recordCancellationTimeline(sql, {
        orderCorePk: corePk,
        previousStatus: currentStatus,
        rejectedReason: rejectedReason ?? null,
        actorType: actionSource === "admin" ? "admin" : actionSource === "system" ? "system" : "store",
        cancelMode: actionMode,
      });
    } catch {
      /* non-fatal */
    }
    const displayReason = (rejectedReason ?? "").trim() || "Order cancelled";
    const coreMoney = await sql`
      SELECT grand_total, accepted_at FROM orders_core WHERE id = ${corePk} LIMIT 1
    `;
    const coreRow = coreMoney[0] as { grand_total?: unknown; accepted_at?: string | null } | undefined;
    const cancelledByType =
      actionSource === "admin" ? "admin" : actionSource === "system" ? "system" : "store";
    const orderCtx = await lookupOrderContext(corePk, sql);
    const orderGross = num(
      coreRow?.grand_total ?? existing.food_items_total_value ?? orderCtx.grandTotal
    );
    // Engine first — admin rules decide amount / approval. Then auto-refund immediately.
    const engineResult = await executeOrderCancellationFinancials({
      orderCoreId: corePk,
      ordersFoodId,
      coreOrderId: orderCtx.coreOrderId,
      merchantStoreId: storeId,
      previousStatus: currentStatus,
      cancelledByType,
      orderGross,
      serviceType: orderCtx.serviceType,
      cancellationReasonId: null,
    });
    const refund = refundFieldsFromEngineResult(engineResult.raw);
    const refundPolicy = resolvePostCancelAutoRefundPolicy({
      actorRole: cancelledByType,
      engineRefund: refund,
      orderGross,
      forceCustomerRefundWhenEngineSilent: cancelledByType === "system",
    });
    try {
      await recordOrderCancellation(sql, {
        orderCorePk: corePk,
        cancelledBy: "merchant",
        reasonText: displayReason,
        displayReason,
        cancelledByType,
        cancelledByLabel: cancelLabel ?? actionLabels.cancelled_by_label ?? "Cancelled",
        actionSource,
        cancelMode: actionMode,
        previousStatus: currentStatus,
        acceptedAt: coreRow?.accepted_at ?? null,
        grandTotal: coreRow?.grand_total ?? 0,
        refundStatus: refundPolicy.refundStatus,
        refundAmount: refundPolicy.refundAmountForLedger,
        metadata: engineResult.raw ? { financial_rule_engine: engineResult.raw } : undefined,
      });
    } catch {
      /* non-fatal */
    }
    let autoRefundOutcome: Awaited<ReturnType<typeof triggerOrderAutoRefundAfterCancel>> | null =
      null;
    if (refundPolicy.shouldAutoExecute) {
      try {
        autoRefundOutcome = await triggerOrderAutoRefundAfterCancel(
          {
            orderCoreId: corePk,
            reason: displayReason || "Order cancelled by merchant",
            actorRole: cancelledByType,
            amount: refundPolicy.executeAmount,
            orderGrandTotal: orderGross,
          },
          sql
        );
      } catch (refundErr) {
        console.error(
          "[merchant-cancel] auto_refund failed",
          corePk,
          (refundErr as Error).message
        );
      }
    } else {
      console.info(
        "[merchant-cancel] auto_refund skipped",
        JSON.stringify({
          corePk,
          actor: cancelledByType,
          skip: refundPolicy.skipReason ?? null,
          status: refundPolicy.refundStatus,
        })
      );
    }
    cancelNotifyRefund = {
      refundEligible:
        refundPolicy.shouldAutoExecute ||
        (refundPolicy.refundAmountForLedger != null &&
          refundPolicy.refundAmountForLedger > 0.005 &&
          refundPolicy.refundStatus !== "no_refund"),
      refundStatus: autoRefundOutcome
        ? refundStatusFromAutoRefundOutcome(autoRefundOutcome, refundPolicy.refundStatus)
        : refundPolicy.refundStatus,
      refundAmount:
        refundPolicy.refundAmountForLedger != null &&
        refundPolicy.refundAmountForLedger > 0.005
          ? refundPolicy.refundAmountForLedger
          : refundPolicy.shouldAutoExecute
            ? orderGross
            : null,
    };
    if (!engineResult.applied) {
      try {
        await applyPaymentCancellationPayment({
          orderCoreId: corePk,
          ordersFoodId,
          merchantStoreId: storeId,
          previousStatus: currentStatus,
          cancelledByType,
          orderGross: num(coreRow?.grand_total ?? existing.food_items_total_value),
          coreOrderId: orderCtx.coreOrderId,
          serviceType: orderCtx.serviceType,
        });
      } catch {
        /* non-fatal */
      }
    }
  } else if (status === "RTO") {
    try {
      await sql`SELECT convert_food_order_otp_to_rto(${corePk})`;
    } catch {
      /* optional RPC */
    }
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz, is_rto = true, rto_at = ${now}::timestamptz
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
    try {
      const orderCtx = await lookupOrderContext(corePk, sql);
      await executeRtoFinancials({
        orderCoreId: corePk,
        ordersFoodId,
        coreOrderId: orderCtx.coreOrderId,
        merchantStoreId: storeId,
        previousStatus: currentStatus,
        triggeredByType: actionSource === "admin" ? "admin" : "merchant",
        orderGross: num(orderCtx.grandTotal),
        cancellationReasonId: null,
      }, sql);
    } catch {
      /* non-fatal */
    }
  } else {
    await sql`
      UPDATE orders_food
      SET order_status = ${status}, updated_at = ${now}::timestamptz
      WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    `;
  }

  try {
    if (status === "DELIVERED") {
      // Keep lifecycle enum in sync with food pipeline (Coredash / GMV use status='delivered').
      // Self-pickup completion only went through current_status before and left status='assigned'.
      await sql`
        UPDATE orders_core
        SET current_status = ${status},
            status = 'delivered',
            actual_delivery_time = COALESCE(actual_delivery_time, ${now}::timestamptz),
            updated_at = ${now}::timestamptz
        WHERE id = ${corePk}
      `;
    } else {
      await sql`
        UPDATE orders_core SET current_status = ${status}, updated_at = ${now}::timestamptz
        WHERE id = ${corePk}
      `;
    }
  } catch {
    /* non-fatal */
  }

  try {
    const meta = JSON.stringify({
      ...(rejectedReason ? { rejected_reason: rejectedReason } : {}),
      ...(status === "ACCEPTED"
        ? {
            accept_mode: actionMode,
            acceptance_source: orderAcceptanceSourceFromAction(actionSource),
          }
        : {}),
      ...(status === "CANCELLED" ? { cancel_mode: actionMode } : {}),
      // Attributes every attempt, including one a second device lost, without
      // needing a column — metadata is already jsonb on this table.
      ...(opts?.deviceId ? { device_id: String(opts.deviceId).trim() } : {}),
      ...(opts?.actorUserId ? { actor_user_id: String(opts.actorUserId).trim() } : {}),
    });
    await sql`
      INSERT INTO merchant_order_food_actions (
        orders_food_id, orders_core_id, merchant_store_id,
        from_status, to_status, action_source, actor_type, actor_label, metadata
      ) VALUES (
        ${ordersFoodId}, ${corePk}, ${storeId},
        ${currentStatus}, ${status}, ${actionSource}, ${"merchant"}, ${actionLabels.actor_label},
        ${meta}::text::jsonb
      )
    `;
  } catch {
    /* non-fatal */
  }

  const loaded = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId, limit: 1 }).catch(
    () => [] as MerchantFoodOrderDto[]
  );
  const order =
    loaded[0] ??
    ({
      orders_food_id: ordersFoodId,
      orders_core_id: corePk,
      core_only: false,
      formatted_order_id: null,
      order_status: status,
      customer_name: null,
      customer_phone: null,
      created_at: now,
      delivery_type: "DELIVERY",
      rider_id: null,
      rider_name: null,
      rider_mobile: null,
      rider_selfie_url: null,
      rider_assignment_status: null,
      rider_reached_at: null,
      rider_display_variant: "on_the_way",
      core_status: null,
      current_status: status,
      reached_merchant_at: null,
      rider_reached_pickup_at: null,
      pickup_wait_seconds: null,
      rider_store_wait_live: false,
      rider_store_wait_anchor_at: null,
      rider_free_wait_seconds: 0,
      rider_wait_priority: false,
      grand_total: num(existing.food_items_total_value),
      food_items_total_value: num(existing.food_items_total_value),
      merchant_precision_discount: 0,
      billing_snapshot: null,
      payment_status: null,
      items: [],
      pickup_otp: null,
      pickup_token: null,
      kot_number: null,
      rto_otp: null,
      payment_method: null,
      accepted_at: status === "ACCEPTED" ? now : null,
      preparing_at: null,
      prepared_at: null,
      handed_over_to_rider_at: null,
      rider_picked_up_at: toIsoOrNull(existing.rider_picked_up_at),
      dispatched_at: null,
      delivered_at: null,
      cancelled_at: status === "CANCELLED" ? now : null,
      rejected_reason: rejectedReason ?? null,
      accepted_by_label: actionLabels.accepted_by_label ?? null,
      cancelled_by_label: actionLabels.cancelled_by_label ?? null,
      cancelled_by_type: null,
      cancellation_compensation: null,
      customer_email: null,
      drop_address: null,
      distance_km: null,
      customer_store_order_ordinal: null,
      customer_store_orders_total: null,
      customer_platform_orders_total: null,
      is_bulk_order: false,
      veg_non_veg: null,
      requires_utensils: null,
      delivery_instructions: null,
      merchant_instructions_list: null,
      preparation_time_minutes: null,
      prep_ready_by_at: null,
      expected_ready_at: null,
      prep_delay_minutes: null,
      prep_delay_use_count: null,
      last_prep_delay_minutes_added: null,
      prepared_late_minutes: null,
      merchant_response_deadline_at: null,
      merchant_response_timeout_seconds: null,
      store_rating: null,
      pricing: {
        subtotal: num(existing.food_items_total_value),
        packaging: 0,
        taxes: 0,
        discount: 0,
        total: num(existing.food_items_total_value),
      },
    } as MerchantFoodOrderDto);

  // Merchant CTM snapshot (net of merchant-funded offers) is the source of truth â€”
  // order_settlement_breakdown.merchant_gross is written from it at placement time.
  const settlementRows = await sql`
    SELECT merchant_gross FROM order_settlement_breakdown WHERE order_id = ${corePk} LIMIT 1
  `;
  const fromCtm = num((settlementRows[0] as { merchant_gross?: unknown } | undefined)?.merchant_gross);
  const merchantGross =
    fromCtm > 0
      ? fromCtm
      : num(order.pricing?.total) > 0
        ? num(order.pricing?.total)
        : num(existing.food_items_total_value);

  await creditMerchantOrderEarningOnDelivered({
    merchantStoreId: storeId,
    ordersFoodId,
    ordersCoreId: corePk,
    amount: merchantGross,
    newStatus: status,
    previousStatus: currentStatus,
  });

  if (status === "CANCELLED") {
    const cancelledByType =
      actionSource === "admin" ? "admin" : actionSource === "system" ? "system" : "store";
    const cancelledByLabel = actionLabels.cancelled_by_label ?? null;
    try {
      await applyMerchantOrderCancellationLedger(
        {
          orderCoreId: corePk,
          source: actionSource === "admin" ? "admin_cancel" : "merchant_cancel",
          cancelledByType,
          cancelledByLabel,
        },
        sql
      );
    } catch (ledgerErr) {
      console.warn("[patchMerchantFoodOrderStatus] cancellation ledger failed:", ledgerErr);
    }
  }

  if (shouldClearOrderNotifications(status)) {
    try {
      await clearMerchantStoreOrderNotifications(sql, {
        merchantStoreId: storeId,
        ordersFoodId,
        orderCoreId: corePk,
        formattedOrderId:
          (order as { formatted_order_id?: string | null }).formatted_order_id ??
          existing.core_order_id ??
          null,
      });
    } catch {
      /* non-fatal */
    }
  }

  // Emit domain event so notifications module can send status pushes to
  // customer / merchant / rider without this file knowing anything about
  // the notification pipeline.
  try {
    const orderIdText = existing.core_order_id ?? String(existing.order_id ?? "");
    const ownerRows = (await sql`
      SELECT
        c.customer_id AS customer_user_id,
        mp.parent_merchant_id AS merchant_user_id,
        s.store_display_name AS store_name,
        oc.rider_id AS rider_id,
        r.name AS rider_name
      FROM public.orders_core oc
      LEFT JOIN public.customers c ON c.id = oc.customer_id
      LEFT JOIN public.merchant_stores s ON s.id = ${storeId}
      LEFT JOIN public.merchant_parents mp ON mp.id = s.parent_id
      LEFT JOIN public.riders r ON r.id = oc.rider_id
      WHERE oc.id = ${corePk}
      LIMIT 1
    `) as unknown as Array<{
      customer_user_id: string | null;
      merchant_user_id: string | null;
      store_name: string | null;
      rider_id: number | null;
      rider_name: string | null;
    }>;
    const owner = ownerRows[0];
    const assignedRiderId = Number(owner?.rider_id ?? 0);
    emitEvent("order.status_changed", {
      orderId: orderIdText,
      orderShortId: order.formatted_order_id ?? orderIdText,
      fromStatus: currentStatus,
      toStatus: status,
      customerId: owner?.customer_user_id ?? null,
      merchantUserId: owner?.merchant_user_id ?? null,
      merchantStoreId: storeId,
      merchantName: owner?.store_name ?? null,
      riderUserId:
        Number.isInteger(assignedRiderId) && assignedRiderId > 0
          ? `usr_${assignedRiderId}`
          : null,
      riderName: owner?.rider_name ?? null,
      reason: rejectedReason ?? undefined,
      ...(status === "CANCELLED" && cancelNotifyRefund
        ? {
            refundEligible: cancelNotifyRefund.refundEligible,
            refundStatus: cancelNotifyRefund.refundStatus,
            refundAmount: cancelNotifyRefund.refundAmount,
          }
        : {}),
    });
    try {
      const { publishOrderEvent } = await import("../realtime/publish.js");
      const channels = [orderIdText, order.formatted_order_id].filter(
        (v): v is string => Boolean(String(v ?? "").trim())
      );
      await Promise.all(
        [...new Set(channels)].map((id) =>
          publishOrderEvent(String(id).trim(), {
            type: "status_changed",
            status: String(status).toUpperCase(),
            orderId: String(id).trim(),
            orderIdText: String(id).trim(),
            source: "merchant",
          })
        )
      );
    } catch {
      /* tolerated */
    }
    if (status === "ACCEPTED" || status === "CANCELLED") {
      void import("../../lib/merchant-incoming-resolved-broadcast.js")
        .then(({ broadcastMerchantIncomingResolved }) =>
          broadcastMerchantIncomingResolved({
            storeId,
            coreId: corePk,
            foodId: ordersFoodId,
            status,
          })
        )
        .catch(() => undefined);
    }
  } catch { /* tolerated */ }

  return order;
}

export type MerchantOrderTimelineEntry = {
  id: number;
  status: string;
  previous_status: string | null;
  status_message: string | null;
  actor_type: string | null;
  occurred_at: string;
  expected_by_at: string | null;
  metadata: Record<string, unknown> | null;
};

/** Timeline rows from order_timelines for a store food order. */
export async function loadMerchantFoodOrderTimeline(
  sql: Sql,
  storeId: number,
  ordersFoodId: number
): Promise<MerchantOrderTimelineEntry[]> {
  const ownerRows = await sql`
    SELECT order_id, core_order_id
    FROM orders_food
    WHERE id = ${ordersFoodId} AND merchant_store_id = ${storeId}
    LIMIT 1
  `;
  const owner = ownerRows[0] as { order_id?: number | null; core_order_id?: string | null } | undefined;
  let coreId = Number(owner?.order_id);
  if (!Number.isFinite(coreId) || coreId < 1) {
    const textId = String(owner?.core_order_id ?? "").trim();
    if (textId) {
      const coreRows = await sql`
        SELECT id FROM orders_core WHERE order_id = ${textId} LIMIT 1
      `;
      coreId = Number((coreRows[0] as { id?: number } | undefined)?.id);
    }
  }
  if (!Number.isFinite(coreId) || coreId < 1) return [];

  const rows = await sql`
    SELECT
      id,
      status,
      previous_status,
      status_message,
      actor_type,
      occurred_at,
      expected_by_at,
      metadata
    FROM order_timelines
    WHERE order_id = ${coreId}
    ORDER BY occurred_at ASC, id ASC
  `;
  return rows as unknown as MerchantOrderTimelineEntry[];
}

export type MerchantKotPrintFields = {
  pickup_token: string | null;
  kot_number: string | null;
  orders_core_id: number | null;
};

/**
 * Partner Site parity: KOT print always needs the pickup QR token + store KOT number.
 * Board list may drop these under timeout — this path has no short-circuit.
 */
export async function ensureMerchantKotPrintFields(
  sql: Sql,
  storeId: number,
  opts: { ordersFoodId?: number | null; ordersCoreId?: number | null }
): Promise<MerchantKotPrintFields> {
  const empty: MerchantKotPrintFields = {
    pickup_token: null,
    kot_number: null,
    orders_core_id: null,
  };

  let coreId =
    opts.ordersCoreId != null && Number.isFinite(Number(opts.ordersCoreId))
      ? Number(opts.ordersCoreId)
      : null;

  if (coreId == null && opts.ordersFoodId != null && Number.isFinite(Number(opts.ordersFoodId))) {
    const foodId = Number(opts.ordersFoodId);
    const foodRows = await sql`
      SELECT order_id
      FROM orders_food
      WHERE id = ${foodId} AND merchant_store_id = ${storeId}
      LIMIT 1
    `;
    const fromFood = Number((foodRows[0] as { order_id?: number } | undefined)?.order_id);
    coreId = Number.isFinite(fromFood) && fromFood > 0 ? fromFood : null;
  }

  if (coreId == null || coreId < 1) return empty;

  const owned = await sql`
    SELECT id FROM orders_core
    WHERE id = ${coreId} AND merchant_store_id = ${storeId}
    LIMIT 1
  `;
  if (!owned[0]) return empty;

  const readFields = async (): Promise<MerchantKotPrintFields> => {
    try {
      const rows = await sql`
        SELECT token, kot_number
        FROM order_pickup_tokens
        WHERE order_id = ${coreId}
        LIMIT 1
      `;
      const row = rows[0] as { token?: string | null; kot_number?: string | null } | undefined;
      return {
        pickup_token: row?.token != null ? String(row.token).trim() || null : null,
        kot_number: row?.kot_number != null ? String(row.kot_number).trim() || null : null,
        orders_core_id: coreId,
      };
    } catch {
      try {
        const rows = await sql`
          SELECT token
          FROM order_pickup_tokens
          WHERE order_id = ${coreId}
          LIMIT 1
        `;
        const row = rows[0] as { token?: string | null } | undefined;
        return {
          pickup_token: row?.token != null ? String(row.token).trim() || null : null,
          kot_number: null,
          orders_core_id: coreId,
        };
      } catch {
        return { ...empty, orders_core_id: coreId };
      }
    }
  };

  let fields = await readFields();

  if (!fields.pickup_token) {
    try {
      await sql`
        INSERT INTO order_pickup_tokens (
          order_id, merchant_id, store_id, token, status, generated_at, expires_at, kot_number, kot_version
        )
        SELECT
          oc.id,
          oc.merchant_parent_id,
          oc.merchant_store_id,
          gm_generate_pickup_token(),
          'ACTIVE',
          now(),
          NULL,
          gm_allocate_kot_number(oc.merchant_store_id),
          1
        FROM orders_core oc
        WHERE oc.id = ${coreId} AND oc.merchant_store_id = ${storeId}
        ON CONFLICT (order_id) DO NOTHING
      `;
    } catch {
      /* trigger / functions may already have minted the row */
    }
    fields = await readFields();
  }

  if (fields.pickup_token && !fields.kot_number) {
    try {
      await sql`
        UPDATE order_pickup_tokens
        SET kot_number = gm_allocate_kot_number(${storeId}), updated_at = now()
        WHERE order_id = ${coreId} AND kot_number IS NULL
      `;
    } catch {
      /* older DBs without gm_allocate_kot_number */
    }
    fields = await readFields();
  }

  return fields;
}
