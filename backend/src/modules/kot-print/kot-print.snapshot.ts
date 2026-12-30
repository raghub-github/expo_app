/**
 * Builds the immutable KOT ticket snapshot (version 1) for a print job.
 *
 * Shape: packages/kot-print/src/engine/snapshot.ts (KotSnapshotV1). The backend does not import
 * that package at runtime (it is not in the backend image); kot-print.snapshot.test.ts checks this
 * builder's output against the package validator and the shared sample fixture.
 *
 * Sources, so both tickets match what merchants already see:
 *   - order, items, pricing, payment: loadMerchantFoodOrders (same DTO as the merchant app / partner
 *     site order screens);
 *   - per-line amounts: @gatimitra/bill-print merchantItemCatalogAndNet (same as the merchant bill);
 *   - KOT number + pickup token: ensureMerchantKotPrintFields (same as the current KOT print);
 *   - store name + address: merchant_stores.
 */
import type { Sql } from "postgres";
import { merchantItemCatalogAndNet } from "@gatimitra/bill-print";
import {
  ensureMerchantKotPrintFields,
  loadMerchantFoodOrders,
  merchantFoodItemToBillLine,
  type MerchantFoodOrderDto,
  type MerchantFoodOrderItem,
} from "../merchant-partner/merchant-food-orders.service.js";

export type KotSnapshotV1 = {
  v: 1;
  builtAt: string;
  store: { name: string | null; address: string | null };
  order: {
    ordersCoreId: number;
    ordersFoodId: number | null;
    publicOrderId: string;
    crn: string;
    kotNumber: string | null;
    orderType: string | null;
    placedAt: string | null;
    acceptedAt: string | null;
    scheduledSummary: string | null;
    vegNonVeg: string | null;
    customerName: string | null;
  };
  items: Array<{
    name: string;
    quantity: number;
    variants: string[];
    addons: Array<{ name: string; quantity: number | null }>;
    notes: string[];
  }>;
  orderNotes: string[];
  packaging: string | null;
  contact: { customerPhone: string | null };
  handover: { selfPickup: boolean; pickupOtp: string | null; pickupToken: string | null };
  money: {
    currency: "INR";
    lines: Array<{ itemIndex: number; amountPaise: number; catalogPaise: number | null; offerLabel: string | null }>;
    subtotalPaise: number;
    packagingPaise: number;
    discountPaise: number;
    taxesPaise: number;
    totalPaise: number;
    paymentMethod: string | null;
    paymentStatus: string | null;
  };
};

export type KotStoreInfo = {
  storeName: string | null;
  displayName: string | null;
  fullAddress: string | null;
  landmark: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
};

const MAX_TEXT = 400;
const clip = (s: string) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s);
const text = (v: unknown): string | null => {
  const t = v == null ? "" : String(v).trim();
  return t ? clip(t) : null;
};
const paise = (rupees: unknown): number => {
  const n = typeof rupees === "number" ? rupees : parseFloat(String(rupees ?? "0"));
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
};

/** Same as kot-print formatKotRestaurantAddress. */
export function formatStoreAddress(s: KotStoreInfo): string | null {
  const line = (s.fullAddress ?? "").trim();
  const locality = [s.landmark, s.city, s.state].map((x) => (x ?? "").trim()).filter(Boolean).join(", ");
  const tail = [locality, (s.postalCode ?? "").trim()].filter(Boolean).join(" - ");
  const out = line && tail ? `${line}, ${tail}` : line || tail;
  return out ? clip(out) : null;
}

/** Same as kot-print deriveCrnFromOrderId. */
export function deriveCrn(orderId: string): string {
  const digits = orderId.replace(/\D/g, "");
  return digits ? digits.slice(-4).padStart(4, "0") : orderId.slice(-4) || "-";
}

export function isSelfPickup(raw: string | null | undefined): boolean {
  const dt = String(raw ?? "").toUpperCase().replace(/-/g, "_").replace(/\s+/g, "_");
  return dt === "SELF_PICKUP" || dt === "SELF_PICK_UP" || dt === "CUSTOMER_PICKUP" || dt.includes("SELF_PICKUP");
}

/** Same as the merchant app's parseMerchantInstructionsList, minus cutlery lines (they go to packaging). */
export function orderNotesFrom(raw: unknown): string[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!t) return [];
    try {
      parsed = JSON.parse(t);
    } catch {
      parsed = [t];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of parsed) {
    if (typeof e !== "string") continue;
    const line = e.trim();
    if (!line || /cutlery|utensil/i.test(line)) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clip(line));
  }
  return out;
}

/** Same as kot-print getUtensilsCustomerLabel. */
export function packagingFrom(o: { requires_utensils: boolean | null; delivery_instructions: string | null }): string | null {
  const instr = (o.delivery_instructions ?? "").trim();
  if (/no cutlery/i.test(instr) || o.requires_utensils === false) return "Don't send cutlery";
  const segment = instr
    .split("|")
    .map((p) => p.trim())
    .find((p) => /cutlery|utensil/i.test(p));
  if (o.requires_utensils === true) return segment ? clip(segment) : "Send cutlery & utensils";
  return segment ? clip(segment) : null;
}

function itemFrom(it: MerchantFoodOrderItem): KotSnapshotV1["items"][number] {
  const lines = it.customization_lines ?? [];
  const variants = lines.filter((l) => l.kind === "variant").map((l) => (l.name ?? "").trim()).filter(Boolean);
  if (variants.length === 0 && (it.variant_tag ?? "").trim()) variants.push(String(it.variant_tag).trim());
  const addons = lines
    .filter((l) => l.kind === "addon")
    .map((l) => ({ name: (l.name ?? "").trim(), quantity: null }))
    .filter((a) => a.name);
  const notes: string[] = [];
  const seen = new Set<string>();
  for (const raw of [it.specialInstructions ?? it.special_instructions ?? null, ...lines.filter((l) => l.kind === "note").map((l) => l.name)]) {
    const n = String(raw ?? "").trim();
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    notes.push(clip(n));
  }
  return {
    name: clip(String(it.name ?? "").trim() || "Item"),
    quantity: Math.max(1, Math.floor(Number(it.qty) || 1)),
    variants: variants.map(clip),
    addons: addons.map((a) => ({ name: clip(a.name), quantity: a.quantity })),
    notes,
  };
}

/** Pure: DTO + store + KOT fields → snapshot. */
export function buildKotSnapshot(input: {
  order: MerchantFoodOrderDto;
  store: KotStoreInfo;
  kotNumber: string | null;
  pickupToken: string | null;
  builtAt: Date;
}): KotSnapshotV1 {
  const o = input.order;
  const publicOrderId = (String(o.formatted_order_id ?? "").trim() || String(o.orders_core_id)).replace(/^#/, "");
  const selfPickup = isSelfPickup(o.delivery_type);
  const items = (o.items ?? []).map(itemFrom);
  const lines = (o.items ?? []).map((it, itemIndex) => {
    const m = merchantItemCatalogAndNet(merchantFoodItemToBillLine(it));
    return {
      itemIndex,
      amountPaise: paise(m.net),
      catalogPaise: m.showStrike ? paise(m.catalog) : null,
      offerLabel: m.showStrike ? text(m.offerBadge) : null,
    };
  });
  return {
    v: 1,
    builtAt: input.builtAt.toISOString(),
    store: {
      name: text(input.store.displayName) ?? text(input.store.storeName),
      address: formatStoreAddress(input.store),
    },
    order: {
      ordersCoreId: Number(o.orders_core_id),
      ordersFoodId: o.core_only ? null : Number(o.orders_food_id) || null,
      publicOrderId,
      crn: deriveCrn(publicOrderId),
      kotNumber: text(input.kotNumber ?? o.kot_number),
      orderType: text(o.delivery_type),
      placedAt: text(o.created_at),
      acceptedAt: text(o.accepted_at),
      scheduledSummary: o.is_scheduled_order ? text(o.scheduled_delivery_summary) : null,
      vegNonVeg: text(o.veg_non_veg),
      customerName: text(o.customer_name),
    },
    items,
    orderNotes: orderNotesFrom(o.merchant_instructions_list),
    packaging: packagingFrom({ requires_utensils: o.requires_utensils, delivery_instructions: o.delivery_instructions }),
    contact: { customerPhone: text(o.customer_phone) },
    handover: {
      selfPickup,
      pickupOtp: selfPickup ? null : text(o.pickup_otp),
      pickupToken: selfPickup ? null : text(input.pickupToken ?? o.pickup_token),
    },
    money: {
      currency: "INR",
      lines,
      subtotalPaise: paise(o.pricing?.subtotal),
      packagingPaise: paise(o.pricing?.packaging),
      discountPaise: paise(o.pricing?.discount),
      taxesPaise: paise(o.pricing?.taxes),
      totalPaise: paise(o.pricing?.total),
      paymentMethod: text(o.payment_method),
      paymentStatus: text(o.payment_status),
    },
  };
}

/** Loads everything for one order and builds its snapshot; null when the order is not this store's. */
export async function loadKotSnapshot(
  sql: Sql,
  storeId: number,
  ordersFoodId: number,
  now: Date = new Date(),
): Promise<KotSnapshotV1 | null> {
  const [order] = await loadMerchantFoodOrders(sql, storeId, { ordersFoodId, limit: 1 });
  if (!order || Number(order.orders_food_id) !== ordersFoodId) return null;
  const storeRows = (await sql`
    SELECT store_name, store_display_name, full_address, landmark, city, state, postal_code
    FROM merchant_stores WHERE id = ${storeId} LIMIT 1`) as unknown as Array<Record<string, string | null>>;
  const s = storeRows[0];
  if (!s) return null;
  const fields = await ensureMerchantKotPrintFields(sql, storeId, { ordersFoodId, ordersCoreId: order.orders_core_id });
  return buildKotSnapshot({
    order,
    store: {
      storeName: s.store_name ?? null,
      displayName: s.store_display_name ?? null,
      fullAddress: s.full_address ?? null,
      landmark: s.landmark ?? null,
      city: s.city ?? null,
      state: s.state ?? null,
      postalCode: s.postal_code ?? null,
    },
    kotNumber: fields.kot_number,
    pickupToken: fields.pickup_token,
    builtAt: now,
  });
}
