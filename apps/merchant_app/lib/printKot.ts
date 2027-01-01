/**
 * Kitchen Order Ticket (KOT) for the Merchant App.
 * HTML template is owned by @gatimitra/kot-print (single source of truth).
 * Matches Partner Site: always prints KOT NUMBER + pickup QR when backend provides them.
 */

import {
  buildKotHtml as buildSharedKotHtml,
  buildKotTicketsHtml,
  deriveCrnFromOrderId,
  formatKotRestaurantAddress,
  getUtensilsCustomerLabel,
  isKotSelfPickupOrderType,
  normalizeThermalPrinterWidthMm,
  resolveKotPrintSpec,
  type KotHtmlTicket,
  type KotLineItem,
  type KotPrintPayload,
  type ThermalPrinterWidthMm,
} from "@gatimitra/kot-print";
import type { ApiFoodOrder, ApiFoodOrderItem } from "@/services/ordersApi";
import { fetchFoodOrder } from "@/services/ordersApi";
import type { OrderRecord } from "@/lib/orderRecord";
import { mapApiOrder } from "@/lib/orderRecord";
import { parseMerchantInstructionsList } from "@/lib/merchant-order-instructions";
import { printHtml } from "@/lib/printHtml";
import { getConfig } from "@/config/env";
import { authFetch } from "@/services/authFetch";

export type KotPrintContext = {
  storeName?: string | null;
  restaurantAddress?: string | null;
  printerWidthMm?: ThermalPrinterWidthMm | number | null;
  /** Used to refresh pickup_token / kot_number before print when missing. */
  storeId?: number | null;
  authToken?: string | null;
};

function kotOrderId(order: ApiFoodOrder): string {
  return (order.formatted_order_id?.trim() || String(order.orders_core_id) || "").replace(/^#/, "");
}

function mapApiItems(items: ApiFoodOrderItem[]): KotLineItem[] {
  return (items ?? []).map((item) => ({
    name: item.name,
    quantity: item.qty || 1,
    variantName: item.variant_tag ?? null,
    variantTag: item.variant_tag ?? null,
    specialInstructions: item.specialInstructions ?? item.special_instructions ?? null,
    customizationLines: (item.customization_lines ?? []).map((l) => ({
      kind: l.kind,
      name: l.name,
      quantity: null,
    })),
  }));
}

function withPrintContext(
  payload: KotPrintPayload,
  ctx?: KotPrintContext | null
): KotPrintPayload {
  return {
    ...payload,
    restaurantName: ctx?.storeName?.trim() || payload.restaurantName,
    restaurantAddress: ctx?.restaurantAddress?.trim() || payload.restaurantAddress || null,
    printerWidthMm: normalizeThermalPrinterWidthMm(
      ctx?.printerWidthMm ?? payload.printerWidthMm ?? 80
    ),
  };
}

export function apiOrderToKotPayload(
  order: ApiFoodOrder,
  ctx?: KotPrintContext | null
): KotPrintPayload {
  const orderId = kotOrderId(order);
  const packaging = getUtensilsCustomerLabel(order)?.trim() || null;
  const specialInstructions = parseMerchantInstructionsList(order.merchant_instructions_list);
  const orderType = order.delivery_type ?? "food";
  const selfPickup = isKotSelfPickupOrderType(orderType);

  return withPrintContext(
    {
      kotNumber: order.kot_number?.trim() || null,
      orderId,
      crn: deriveCrnFromOrderId(orderId),
      internalReferenceId: order.orders_core_id,
      restaurantName: ctx?.storeName?.trim() || null,
      restaurantPhone: null,
      customerName: order.customer_name?.trim() || null,
      customerPhone: order.customer_phone?.trim() || null,
      orderCreatedAt: order.created_at ?? null,
      printTimestamp: new Date().toISOString(),
      orderType,
      paymentMode: order.payment_method ?? null,
      pickupToken: selfPickup ? null : order.pickup_token?.trim() || null,
      pickupOtp: selfPickup ? null : order.pickup_otp?.trim() || null,
      items: mapApiItems(order.items ?? []),
      specialInstructions,
      packagingInstructions: packaging,
    },
    ctx
  );
}

function mapRecordItems(order: OrderRecord): KotLineItem[] {
  return (order.lineItems ?? []).map((item) => ({
    name: item.name,
    quantity: item.qty || 1,
    variantName: item.variant_tag ?? null,
    variantTag: item.variant_tag ?? null,
    specialInstructions: item.specialInstructions ?? item.special_instructions ?? null,
    customizationLines: (item.customization_lines ?? []).map((l) => ({
      kind: l.kind,
      name: l.name,
      quantity: null,
    })),
  }));
}

export function orderRecordToKotPayload(
  order: OrderRecord,
  ctx?: KotPrintContext | null
): KotPrintPayload {
  const orderId = (order.formattedOrderId?.trim() || String(order.ordersCoreId) || "").replace(
    /^#/,
    ""
  );
  const packaging = getUtensilsCustomerLabel(order)?.trim() || null;
  const specialInstructions = parseMerchantInstructionsList(order.merchantInstructionsList);
  const orderType = order.deliveryType ?? "food";
  const selfPickup = isKotSelfPickupOrderType(orderType);

  return withPrintContext(
    {
      kotNumber: order.kotNumber?.trim() || null,
      orderId,
      crn: deriveCrnFromOrderId(orderId),
      internalReferenceId: order.ordersCoreId,
      restaurantName: ctx?.storeName?.trim() || null,
      restaurantPhone: null,
      customerName: order.customerName?.trim() || null,
      customerPhone: order.customerPhone?.trim() || null,
      orderCreatedAt: order.createdAt ?? null,
      printTimestamp: new Date().toISOString(),
      orderType,
      paymentMode: order.paymentMethod ?? null,
      pickupToken: selfPickup ? null : order.pickupToken?.trim() || null,
      pickupOtp: selfPickup ? null : order.pickupOtp?.trim() || null,
      items: mapRecordItems(order),
      specialInstructions,
      packagingInstructions: packaging,
    },
    ctx
  );
}

export function buildKotHtml(
  order: ApiFoodOrder,
  ctx?: KotPrintContext | null
): string {
  return buildSharedKotHtml(apiOrderToKotPayload(order, ctx));
}

export { formatKotRestaurantAddress };

function auditKotPrint(args: {
  storeId?: number | null;
  authToken?: string | null;
  orderCoreId: number;
  kotNumber?: string | null;
}): void {
  const storeId = Number(args.storeId);
  const token = args.authToken?.trim();
  const orderCoreId = Number(args.orderCoreId);
  if (!token || !Number.isFinite(storeId) || storeId < 1 || !Number.isFinite(orderCoreId) || orderCoreId < 1) {
    return;
  }
  const base = getConfig().apiBaseUrl.replace(/\/+$/, "");
  void authFetch(`${base}/v1/merchant-partner/stores/${storeId}/food-orders/kot-print`, token, {
    method: "POST",
    body: JSON.stringify({
      order_id: orderCoreId,
      kot_number: args.kotNumber ?? null,
      printed_by: "merchant_app",
      print_channel: "expo_print",
    }),
  }).catch(() => {
    /* best-effort audit */
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type KotPrintFields = {
  pickup_token: string | null;
  kot_number: string | null;
};

async function fetchKotPrintFields(
  storeId: number,
  token: string,
  args: { foodId?: number | null; coreId?: number | null }
): Promise<KotPrintFields | null> {
  const base = getConfig().apiBaseUrl.replace(/\/+$/, "");
  const foodId = Number(args.foodId);
  const coreId = Number(args.coreId);
  const attempts: Array<{ id: number; byCore: boolean }> = [];
  if (Number.isFinite(foodId) && foodId > 0) attempts.push({ id: foodId, byCore: false });
  if (Number.isFinite(coreId) && coreId > 0 && coreId !== foodId) {
    attempts.push({ id: coreId, byCore: true });
  } else if (Number.isFinite(coreId) && coreId > 0 && attempts.length === 0) {
    attempts.push({ id: coreId, byCore: true });
  }

  for (const attempt of attempts) {
    try {
      const qs = attempt.byCore ? "?by=core" : "";
      const res = await authFetch(
        `${base}/v1/merchant-partner/stores/${storeId}/food-orders/${attempt.id}/kot-fields${qs}`,
        token
      );
      if (!res.ok) continue;
      const data = (await res.json()) as Partial<KotPrintFields>;
      const pickup_token = data.pickup_token?.trim() || null;
      const kot_number = data.kot_number?.trim() || null;
      if (pickup_token || kot_number) return { pickup_token, kot_number };
    } catch {
      /* try next id */
    }
  }
  return null;
}

/**
 * The backend mints the pickup token and KOT number on read, so one retry is
 * enough to cover a first call that raced that write or dropped on the network.
 * Every KOT must carry both.
 */
async function fetchFoodOrderForPrint(
  storeId: number,
  foodId: number,
  token: string
): Promise<ApiFoodOrder | null> {
  let last: ApiFoodOrder | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fresh = await fetchFoodOrder(storeId, foodId, token);
      last = fresh ?? last;
      if (fresh?.pickup_token?.trim() && fresh?.kot_number?.trim()) return fresh;
    } catch {
      /* retried below */
    }
    if (attempt === 0) await delay(400);
  }
  return last;
}

/** Refresh order so KOT number + pickup QR always match Partner Site. */
export async function ensureOrderKotPrintFields(
  order: OrderRecord,
  ctx?: KotPrintContext | null
): Promise<OrderRecord> {
  const storeId = Number(ctx?.storeId ?? order.merchantStoreId);
  const token = ctx?.authToken?.trim();
  if (!token || !Number.isFinite(storeId) || storeId < 1) {
    return order;
  }

  const foodIdRaw = Number.parseInt(String(order.id), 10);
  const foodId =
    !String(order.id).startsWith("core-") && Number.isFinite(foodIdRaw) && foodIdRaw > 0
      ? foodIdRaw
      : null;
  const coreId = Number(order.ordersCoreId);

  let next = order;

  if (foodId != null) {
    try {
      const fresh = await fetchFoodOrderForPrint(storeId, foodId, token);
      if (fresh) {
        const mapped = mapApiOrder(fresh, {
          storeId,
          storeName: order.merchantStoreName ?? ctx?.storeName ?? null,
          storeLocality: order.merchantStoreLocality ?? null,
        });
        next = {
          ...order,
          ...mapped,
          kotNumber: mapped.kotNumber?.trim() || order.kotNumber?.trim() || null,
          pickupToken: mapped.pickupToken?.trim() || order.pickupToken?.trim() || null,
          pickupOtp: mapped.pickupOtp?.trim() || order.pickupOtp?.trim() || undefined,
        };
      }
    } catch {
      /* fall through to dedicated kot-fields */
    }
  }

  const fields = await fetchKotPrintFields(storeId, token, { foodId, coreId });
  if (!fields) return next;
  return {
    ...next,
    kotNumber: fields.kot_number || next.kotNumber?.trim() || null,
    pickupToken: fields.pickup_token || next.pickupToken?.trim() || null,
  };
}

export async function ensureApiOrderKotPrintFields(
  order: ApiFoodOrder,
  ctx?: KotPrintContext | null
): Promise<ApiFoodOrder> {
  const storeId = Number(ctx?.storeId);
  const token = ctx?.authToken?.trim();
  if (!token || !Number.isFinite(storeId) || storeId < 1) {
    return order;
  }
  const foodId = Number(order.orders_food_id);
  const coreId = Number(order.orders_core_id);
  let next = order;

  if (Number.isFinite(foodId) && foodId > 0) {
    try {
      const fresh = await fetchFoodOrderForPrint(storeId, foodId, token);
      if (fresh) {
        next = {
          ...order,
          ...fresh,
          kot_number: fresh.kot_number?.trim() || order.kot_number?.trim() || null,
          pickup_token: fresh.pickup_token?.trim() || order.pickup_token?.trim() || null,
          pickup_otp: fresh.pickup_otp?.trim() || order.pickup_otp?.trim() || null,
        };
      }
    } catch {
      /* fall through */
    }
  }

  const fields = await fetchKotPrintFields(storeId, token, {
    foodId: Number.isFinite(foodId) && foodId > 0 ? foodId : null,
    coreId,
  });
  if (!fields) return next;
  return {
    ...next,
    kot_number: fields.kot_number || next.kot_number?.trim() || null,
    pickup_token: fields.pickup_token || next.pickup_token?.trim() || null,
  };
}

/** Open the system print dialog with the production KOT. */
export async function printKot(
  order: ApiFoodOrder,
  ctx?: KotPrintContext | null
): Promise<void> {
  if (!order) return;
  const ready = await ensureApiOrderKotPrintFields(order, ctx);
  const payload = apiOrderToKotPayload(ready, ctx);
  auditKotPrint({
    storeId: ctx?.storeId,
    authToken: ctx?.authToken,
    orderCoreId: ready.orders_core_id,
    kotNumber: payload.kotNumber,
  });
  await printHtml(buildSharedKotHtml(payload), {
    pageWidthMm: resolveKotPrintSpec(payload.printerWidthMm).paperMm,
  });
}

export async function printKotFromRecord(
  order: OrderRecord,
  ctx?: KotPrintContext | null,
  /** Auto Print KOT: the claim already recorded the print; `tickets` are the ones the store chose. */
  opts?: { alreadyRecorded?: boolean; tickets?: readonly KotHtmlTicket[] }
): Promise<void> {
  if (!order) return;
  const ready = await ensureOrderKotPrintFields(order, ctx);
  const payload = orderRecordToKotPayload(ready, ctx);
  // Auto Print KOT: the server claim already counted and recorded this print.
  if (!opts?.alreadyRecorded) {
    auditKotPrint({
      storeId: ctx?.storeId,
      authToken: ctx?.authToken,
      orderCoreId: ready.ordersCoreId,
      kotNumber: payload.kotNumber,
    });
  }
  await printHtml(opts?.tickets ? buildKotTicketsHtml(payload, opts.tickets) : buildSharedKotHtml(payload), {
    pageWidthMm: resolveKotPrintSpec(payload.printerWidthMm).paperMm,
    waitForTurn: opts?.alreadyRecorded === true,
  });
}
