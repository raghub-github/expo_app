/**
 * Public offer listing for customers browsing stores.
 * No auth required — used on store detail screen and home banner before checkout.
 *
 * GET /v1/offers/store/:storeId
 *   Returns active merchant offers for the store + platform offers effective
 *   for the customer's location (resolved via pincode → geo hierarchy).
 *
 * GET /v1/offers/featured
 *   Active merchant + geo/platform store offers near the customer (home carousel).
 */

import { z } from "zod";
import type { FastifyInstance } from "fastify";
import { eq, and, or, lte, gte, asc, inArray } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { getDb, getSql, withSqlRetry, withDbSlot } from "../../db/client.js";
import {
  merchantOffers,
  billingPlatformOffers,
} from "../../db/schema.js";
import { listStores } from "../merchants/merchant.service.js";
import { computeLiveStatus } from "../merchants/merchant.types.js";
import { listActiveCustomerCoupons } from "../billing/billing.repository.js";
import {
  resolveCheckoutCouponGeoBindingEffectiveIds,
  resolveDropGeoRefsFromPincode,
  resolvePlatformOfferGeoBindingEffectiveIds,
} from "../billing/geoRefFromPincode.js";
import { resolveGeoLocation, resolveGeoRefs } from "../billing/geoLocationResolver.js";
import {
  getSharedFeaturedPart,
  keyHash,
  nextBoundary,
  noteFeaturedBypass,
  readFeaturedOffersVersion,
  type TimedValue,
} from "./featured-offers.cache.js";
import { PLATFORM_OFFER_CHECKOUT_SERVICE_TYPES } from "../billing/platformOfferServiceTypes.js";
import { resolveCustomerPkForRequest } from "../../lib/customer-auth.js";
import { usedFoodFlashOfferIdsForCustomerStore } from "../billing/flashSaleRedemption.service.js";
import { getStoreByStoreId, getStoreByIdForOrder } from "../merchants/merchant.service.js";
import { toAbsoluteClientMediaUrl } from "../../utils/publicAttachmentUrl.js";
import {
  resolveOfferDisplaySurface,
  parseMenuItemIdsFromMeta,
  parseConditionsModeFromMeta,
} from "./offer-display-surface.js";
import {
  parseRideParcelPromoConfig,
  rideParcelPromoPreviewTitle,
  type RideParcelPromoConfig,
} from "../billing/rideParcelPromo.js";
import {
  countDeliveredFoodOrdersForCustomer,
  countFirstOrderFreeDeliveryUsagesForCustomer,
  platformOfferRequiresFirstOrderFreeDelivery,
} from "../billing/platformOfferFirstOrderFood.js";
import type { PlatformOfferRow } from "../billing/types.js";

/** Minimal row for first-order FREE_DELIVERY detection (banner / store listing). */
function isFirstOrderFreeDeliveryCampaign(o: {
  offerKind?: string | null;
  customerSegment?: string | null;
  conditions?: unknown;
}): boolean {
  const conditions =
    o.conditions && typeof o.conditions === "object" && !Array.isArray(o.conditions)
      ? (o.conditions as Record<string, unknown>)
      : {};
  return platformOfferRequiresFirstOrderFreeDelivery({
    offerKind: String(o.offerKind ?? "DISCOUNT"),
    customerSegment: String(o.customerSegment ?? "ALL"),
    conditions,
  } as PlatformOfferRow);
}

/**
 * Same gates as checkout: zero delivered FOOD orders + no prior first-order FD redemption.
 * Fail closed when the customer is unknown or usage history cannot be evaluated.
 */
async function customerEligibleForFirstOrderFreeDelivery(
  customerPk: number | null | undefined
): Promise<boolean> {
  if (customerPk == null || !(customerPk > 0)) return false;
  const db = getDb();
  const [foodCount, familyUses] = await Promise.all([
    countDeliveredFoodOrdersForCustomer(db, customerPk),
    countFirstOrderFreeDeliveryUsagesForCustomer(db, customerPk),
  ]);
  if (foodCount > 0) return false;
  if (familyUses == null || familyUses > 0) return false;
  return true;
}

/** Merchant upload is stored in merchant_offers.offer_image_url (R2 proxy path or https URL). */
function resolveMerchantOfferImageUrl(
  offerImageUrl: string | null | undefined,
  offerMetadata: unknown
): string | null {
  const direct = typeof offerImageUrl === "string" ? offerImageUrl.trim() : "";
  if (direct) return toAbsoluteClientMediaUrl(direct);

  if (offerMetadata && typeof offerMetadata === "object") {
    const meta = offerMetadata as Record<string, unknown>;
    const legacy =
      (typeof meta.image_url === "string" ? meta.image_url.trim() : "") ||
      (typeof meta.offer_image_url === "string" ? meta.offer_image_url.trim() : "");
    if (legacy) return toAbsoluteClientMediaUrl(legacy);
  }
  return null;
}

type MerchantBannerRow = {
  id: number;
  storeId: number;
  offerTitle: string | null;
  offerType: string | null;
  offerSubType?: string | null;
  couponCode: string | null;
  discountValue: unknown;
  discountPercentage: unknown;
  maxDiscountAmount: unknown;
  minOrderAmount: unknown;
  firstOrderOnly: boolean | null;
  newUserOnly: boolean | null;
  displayPriority: number | null;
  offerImageUrl: string | null;
  offerMetadata: unknown;
  validTill: Date | null;
};

function isBogoOfferType(type: string | null | undefined): boolean {
  const t = String(type ?? "").toUpperCase();
  return t === "BOGO" || t === "BUY_X_GET_Y" || t === "BUY_N_GET_M";
}

function isCheckoutCartOfferType(type: string | null | undefined): boolean {
  const t = String(type ?? "").toUpperCase();
  return (
    t === "COUPON" ||
    t === "CART_PERCENTAGE" ||
    t === "CART_FLAT" ||
    t === "FREE_DELIVERY" ||
    t === "TIERED" ||
    t === "BUNDLE"
  );
}

/** Home "Offers for you" — store Boost / BOGO / Precision only, never checkout coupons. */
function isStoreRibbonMerchantRow(row: MerchantBannerRow): boolean {
  if (isCheckoutCartOfferType(row.offerType)) return false;
  if (isBogoOfferType(row.offerType)) return true;
  const meta =
    row.offerMetadata && typeof row.offerMetadata === "object"
      ? (row.offerMetadata as Record<string, unknown>)
      : null;
  const mode = parseConditionsModeFromMeta(meta);
  if (mode === "boost" || mode === "precision") return true;
  const t = String(row.offerType ?? "").toUpperCase();
  return t === "PERCENTAGE" || t === "FLAT" || t === "BOOST" || t === "PRECISION";
}

/** One carousel card per store — prefer the offer that has a custom banner image. */
function pickBestMerchantOfferPerStore(rows: MerchantBannerRow[]): MerchantBannerRow[] {
  const byStore = new Map<number, MerchantBannerRow>();
  for (const row of rows) {
    const storeId = Number(row.storeId);
    const current = byStore.get(storeId);
    const rowHasImage = !!resolveMerchantOfferImageUrl(row.offerImageUrl, row.offerMetadata);
    const currentHasImage = current
      ? !!resolveMerchantOfferImageUrl(current.offerImageUrl, current.offerMetadata)
      : false;
    const rowPriority = Number(row.displayPriority ?? 0);
    const currentPriority = current ? Number(current.displayPriority ?? 0) : -1;

    if (
      !current ||
      (rowHasImage && !currentHasImage) ||
      (rowHasImage === currentHasImage && rowPriority > currentPriority) ||
      (rowHasImage === currentHasImage &&
        rowPriority === currentPriority &&
        Number(row.id) > Number(current.id))
    ) {
      byStore.set(storeId, row);
    }
  }

  return Array.from(byStore.values()).sort((a, b) => {
    const aImg = resolveMerchantOfferImageUrl(a.offerImageUrl, a.offerMetadata) ? 1 : 0;
    const bImg = resolveMerchantOfferImageUrl(b.offerImageUrl, b.offerMetadata) ? 1 : 0;
    if (bImg !== aImg) return bImg - aImg;
    return Number(b.displayPriority ?? 0) - Number(a.displayPriority ?? 0);
  });
}

/** First targeted menu-item photo per offer; store-wide offers get a popular in-stock photo. */
async function resolveAppliedItemImageUrls(
  rows: MerchantBannerRow[]
): Promise<Map<number, { url: string | null; urls: string[]; names: string[]; name: string | null }>> {
  const out = new Map<number, { url: string | null; urls: string[]; names: string[]; name: string | null }>();
  if (rows.length === 0) return out;

  const targeted: { offerId: number; storeId: number; itemKeys: string[] }[] = [];
  const storeIdsNeedingFallback = new Set<number>();

  for (const row of rows) {
    const meta =
      row.offerMetadata && typeof row.offerMetadata === "object"
        ? (row.offerMetadata as Record<string, unknown>)
        : null;
    const ids = parseMenuItemIdsFromMeta(meta) ?? [];
    if (ids.length > 0) {
      targeted.push({ offerId: Number(row.id), storeId: Number(row.storeId), itemKeys: ids });
    } else {
      storeIdsNeedingFallback.add(Number(row.storeId));
    }
  }

  const sqlClient = getSql();
  const allKeys = [...new Set(targeted.flatMap((t) => t.itemKeys))];

  type ItemImgRow = {
    store_id: number;
    pk: string;
    item_id: string | null;
    item_name: string | null;
    item_image_url: string | null;
  };

  if (allKeys.length > 0) {
    const itemRows = (await sqlClient`
      SELECT
        m.store_id,
        m.id::text AS pk,
        m.item_id,
        m.item_name,
        COALESCE(
          NULLIF(TRIM(m.item_image_url), ''),
          (
            SELECT img.image_url FROM merchant_menu_item_images img
            WHERE img.menu_item_id = m.id AND img.is_primary = true
            ORDER BY img.id ASC LIMIT 1
          ),
          (
            SELECT img.image_url FROM merchant_menu_item_images img
            WHERE img.menu_item_id = m.id
            ORDER BY img.display_order ASC NULLS LAST, img.id ASC LIMIT 1
          )
        ) AS item_image_url
      FROM merchant_menu_items m
      WHERE (m.is_deleted IS NULL OR m.is_deleted = false)
        AND (
          m.id::text = ANY(${allKeys}::text[])
          OR CAST(m.item_id AS text) = ANY(${allKeys}::text[])
        )
    `) as ItemImgRow[];

    const byKey = new Map<string, ItemImgRow[]>();
    for (const r of itemRows) {
      const url = typeof r.item_image_url === "string" ? r.item_image_url.trim() : "";
      const storeId = Number(r.store_id);
      const keys = [String(r.pk ?? "").trim(), String(r.item_id ?? "").trim()].filter(Boolean);
      for (const key of keys) {
        const list = byKey.get(key) ?? [];
        list.push({ ...r, store_id: storeId, item_image_url: url || null });
        byKey.set(key, list);
      }
    }

    for (const t of targeted) {
      const urls: string[] = [];
      const names: string[] = [];
      const seenItem = new Set<string>();
      for (const key of t.itemKeys) {
        const matches = byKey.get(key) ?? [];
        const row = matches.find((m) => Number(m.store_id) === t.storeId) ?? matches[0];
        if (!row) continue;
        const itemKey = String(row.pk || row.item_id || key).trim();
        if (itemKey && seenItem.has(itemKey)) continue;
        if (itemKey) seenItem.add(itemKey);
        const abs = row.item_image_url
          ? toAbsoluteClientMediaUrl(row.item_image_url) ?? row.item_image_url
          : "";
        const itemName = typeof row.item_name === "string" ? row.item_name.trim() || "" : "";
        if (!abs && !itemName) continue;
        urls.push(abs);
        names.push(itemName);
      }
      out.set(t.offerId, {
        url: urls.find(Boolean) ?? null,
        urls,
        names,
        name: names.find(Boolean) ?? null,
      });
    }
  }

  if (storeIdsNeedingFallback.size > 0) {
    const storeIds = [...storeIdsNeedingFallback];
    const fallbackRows = (await sqlClient`
      SELECT
        m.store_id,
        m.item_name,
        COALESCE(
          NULLIF(TRIM(m.item_image_url), ''),
          (
            SELECT img.image_url FROM merchant_menu_item_images img
            WHERE img.menu_item_id = m.id AND img.is_primary = true
            ORDER BY img.id ASC LIMIT 1
          ),
          (
            SELECT img.image_url FROM merchant_menu_item_images img
            WHERE img.menu_item_id = m.id
            ORDER BY img.display_order ASC NULLS LAST, img.id ASC LIMIT 1
          )
        ) AS item_image_url
      FROM merchant_menu_items m
      WHERE m.store_id = ANY(${storeIds}::int[])
        AND (m.is_deleted IS NULL OR m.is_deleted = false)
        AND COALESCE(m.is_active, true) = true
      ORDER BY
        m.store_id,
        m.is_popular DESC NULLS LAST,
        m.is_recommended DESC NULLS LAST,
        m.id ASC
    `) as Array<{ store_id: number; item_name: string | null; item_image_url: string | null }>;

    const byStore = new Map<number, { url: string; name: string | null }[]>();
    for (const r of fallbackRows) {
      const url = typeof r.item_image_url === "string" ? r.item_image_url.trim() : "";
      const name = typeof r.item_name === "string" ? r.item_name.trim() || null : null;
      if (!url && !name) continue;
      const sid = Number(r.store_id);
      const abs = url ? toAbsoluteClientMediaUrl(url) ?? url : "";
      const list = byStore.get(sid) ?? [];
      if (abs && list.some((x) => x.url === abs)) continue;
      if (!abs && name && list.some((x) => !x.url && x.name === name)) continue;
      if (list.length >= 8) continue;
      list.push({ url: abs, name });
      byStore.set(sid, list);
    }
    for (const row of rows) {
      if (out.has(Number(row.id))) continue;
      const hits = byStore.get(Number(row.storeId)) ?? [];
      const urls = hits.map((h) => h.url);
      const names = hits.map((h) => h.name ?? "");
      out.set(Number(row.id), {
        url: urls[0] ?? null,
        urls,
        names,
        name: names.find(Boolean) ?? null,
      });
    }
  }

  return out;
}

function n(v: unknown): number | null {
  if (v == null) return null;
  const x = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(x) ? x : null;
}

function geoBoundHas(bound: ReadonlySet<number>, id: unknown): boolean {
  const nId = typeof id === "number" ? id : Number(id);
  return Number.isInteger(nId) && nId > 0 && bound.has(nId);
}

function buildOfferLabel(
  type: string,
  discountPct: number | null,
  discountVal: number | null,
  maxDiscount: number | null,
  buyQty?: number | null,
  getQty?: number | null,
): string {
  const t = String(type ?? "").toUpperCase();
  if ((t === "PERCENTAGE" || t === "CART_PERCENTAGE") && discountPct != null && discountPct > 0) {
    return `${Math.round(discountPct)}% OFF`;
  }
  if ((t === "FLAT" || t === "CART_FLAT") && discountVal != null && discountVal > 0) {
    return `₹${Math.round(discountVal)} OFF`;
  }
  if (t === "FREE_DELIVERY") return "Free Delivery";
  if (t === "BOGO" || t === "BUY_X_GET_Y" || t === "BUY_N_GET_M") {
    const buy = buyQty != null && buyQty > 0 ? Math.round(buyQty) : 1;
    const get = getQty != null && getQty > 0 ? Math.round(getQty) : 1;
    return `Buy ${buy} Get ${get}`;
  }
  if (t === "BUNDLE") return "Bundle Deal";
  if (t === "TIERED") return "Spend More Save More";
  if (t === "COUPON") return "Coupon";
  if (t === "FREE_ITEM") return "Free Item";
  if (maxDiscount != null && maxDiscount > 0) return `Up to ₹${Math.round(maxDiscount)} OFF`;
  return "Special Offer";
}

function buildCarouselOfferTitle(input: {
  customTitle: string;
  type: string;
  discountPct: number | null;
  discountVal: number | null;
  itemName: string | null;
}): string {
  const custom = input.customTitle.trim();
  const item = input.itemName?.trim() || "";
  if (
    custom &&
    custom.length >= 8 &&
    !/^(offer|special offer|flat deals nearby)$/i.test(custom)
  ) {
    return custom;
  }
  const label = buildOfferLabel(input.type, input.discountPct, input.discountVal, null);
  if (item && !/free delivery/i.test(label)) {
    if (/%\s*OFF/i.test(label) || /₹/.test(label)) return `${label} on ${item}`;
  }
  if (label === "Free Delivery") return "Enjoy FREE delivery";
  return label.startsWith("Flat ") ? label : `Flat ${label}`;
}

function buildCarouselOfferSub(input: {
  minOrder: number | null;
  firstOrderOnly: boolean;
  newUserOnly: boolean;
  storeName: string | null;
}): string {
  const min = input.minOrder != null && input.minOrder > 0 ? Math.round(input.minOrder) : null;
  if (input.firstOrderOnly || input.newUserOnly) {
    return min != null ? `On your first order above ₹${min}` : "On your first order";
  }
  if (min != null) return `On orders above ₹${min}`;
  if (input.storeName?.trim()) return `At ${input.storeName.trim()}`;
  return "Explore this deal on GatiMitra";
}

function buildOfferSublabel(minOrder: number | null, maxDiscount: number | null, firstOrderOnly: boolean, newUserOnly: boolean): string {
  const parts: string[] = [];
  if (firstOrderOnly || newUserOnly) parts.push("New users");
  if (minOrder != null && minOrder > 0) parts.push(`on orders above ₹${Math.round(minOrder)}`);
  if (maxDiscount != null && maxDiscount > 0) parts.push(`up to ₹${Math.round(maxDiscount)}`);
  return parts.join(" · ");
}

function buildPlatformLabel(offerKind: string, discountType: string | null, value: number | null, maxDiscount: number | null): string {
  const kind = String(offerKind ?? "DISCOUNT").toUpperCase();
  if (kind === "FREE_DELIVERY") return "Free Delivery";
  if (kind === "FLASH_SALE") return "Flash Sale";
  if (kind === "BUY_X_GET_Y") return "Buy More Save More";
  if (kind === "CASHBACK" && value != null && value > 0) {
    return discountType === "PERCENTAGE" ? `${Math.round(value)}% Cashback` : `₹${Math.round(value)} Cashback`;
  }
  if (value != null && value > 0) {
    return discountType === "PERCENTAGE"
      ? `${Math.round(value)}% OFF`
      : `₹${Math.round(value)} OFF`;
  }
  if (maxDiscount != null && maxDiscount > 0) return `Up to ₹${Math.round(maxDiscount)} OFF`;
  return "Platform Offer";
}

function buildPlatformBannerTitle(
  name: string | null,
  offerKind: string,
  discountType: string | null,
  value: number | null,
  maxDiscount: number | null,
): string {
  const trimmedName = name?.trim();
  if (trimmedName) return trimmedName;
  return buildPlatformLabel(offerKind, discountType, value, maxDiscount);
}

function buildPlatformBannerSub(
  minOrder: number | null,
  maxDiscount: number | null,
  customerSegment: string | null,
  discountType?: string | null,
  value?: number | null,
  serviceType?: string | null,
): string {
  const parts: string[] = [];
  const seg = String(customerSegment ?? "ALL").toUpperCase();
  const type = String(discountType ?? "").toUpperCase();
  const st = String(serviceType ?? "").toUpperCase();
  const isRideLike = st === "RIDE" || st === "PARCEL";
  if (seg === "NEW") parts.push(isRideLike ? "on your first ride" : "on your first order");
  if (minOrder != null && minOrder > 0) {
    parts.push(isRideLike ? `on rides above ₹${Math.round(minOrder)}` : `on orders above ₹${Math.round(minOrder)}`);
  }
  const amt = value != null && Number.isFinite(value) && value > 0 ? value : null;
  if (type === "PERCENTAGE") {
    if (amt != null) parts.push(`${Math.round(amt)}% off`);
    if (maxDiscount != null && maxDiscount > 0) parts.push(`save up to ₹${Math.round(maxDiscount)}`);
  } else if (amt != null) {
    // FIXED/CASHBACK: show the mapped discount amount, not max_discount_amount.
    parts.push(`₹${Math.round(amt)} off`);
  } else if (maxDiscount != null && maxDiscount > 0) {
    parts.push(`save up to ₹${Math.round(maxDiscount)}`);
  }
  return parts.join(" · ") || "Great deals across GatiMitra";
}

const RIDE_FLAT_PROMO_TYPES = new Set(["FLAT_OFF", "PERCENT_OFF", "COUPON", "PEAK_HOUR"]);

function ridePromoUsesFlatValue(promo: RideParcelPromoConfig | null): boolean {
  const t = promo?.promo_type;
  return !t || RIDE_FLAT_PROMO_TYPES.has(t);
}

function buildRideFeaturedBannerTitle(
  name: string | null,
  offerKind: string,
  discountType: string | null,
  value: number | null,
  maxDiscount: number | null,
  promo: RideParcelPromoConfig | null,
): string {
  if (promo?.promo_type === "FREE_UP_TO_KM" || promo?.promo_type === "FREE_FIRST_N") {
    const n = promo.first_n_completed;
    if (n == null || n <= 1) return "FREE RIDE ✨";
  }
  if (promo && !ridePromoUsesFlatValue(promo)) {
    return rideParcelPromoPreviewTitle(promo, "RIDE", discountType, value);
  }
  return buildPlatformBannerTitle(name, offerKind, discountType, value, maxDiscount);
}

function buildRideFeaturedBannerSub(
  minOrder: number | null,
  maxDiscount: number | null,
  customerSegment: string | null,
  discountType: string | null,
  value: number | null,
  promo: RideParcelPromoConfig | null,
): string {
  const parts: string[] = [];
  const n = promo?.first_n_completed;
  const promoType = promo?.promo_type;
  if (promoType === "FREE_UP_TO_KM" || promoType === "FREE_FIRST_N") {
    if (n != null && n > 1) return `on your first ${n} rides`;
    return "on your first ride";
  }
  if (n === 1) parts.push("on your first ride");
  else if (n != null && n > 1) parts.push(`on your first ${n} rides`);
  if (ridePromoUsesFlatValue(promo)) {
    const type = String(discountType ?? "").toUpperCase();
    if (type === "PERCENTAGE" && value != null && value > 0) {
      parts.push(`${Math.round(value)}% off`);
      if (maxDiscount != null && maxDiscount > 0) parts.push(`save up to ₹${Math.round(maxDiscount)}`);
    }
    // Skip repeating ₹X off — banner title already has "Flat ₹X Off".
  }
  if (minOrder != null && minOrder > 0) parts.push(`on rides above ₹${Math.round(minOrder)}`);
  if (promoType !== "FLAT_OFF") {
    const vehicles = (promo?.vehicle_types ?? []).map((v) => v.trim()).filter(Boolean);
    if (vehicles.length > 0 && vehicles.length <= 4) {
      parts.push(vehicles.map((v) => v.replace(/-/g, " ")).join(", "));
    }
  }
  if (parts.length > 0) return parts.join(" · ");
  if (promoType === "FLAT_OFF") return "";
  return buildPlatformBannerSub(minOrder, maxDiscount, customerSegment, discountType, value, "RIDE");
}

async function resolveStoreInternalId(storeId: string): Promise<number | null> {
  const parsed = parseInt(String(storeId).trim(), 10);
  if (!Number.isNaN(parsed) && parsed >= 1) {
    const s = await getStoreByIdForOrder(parsed);
    return s ? parsed : null;
  }
  const s = await getStoreByStoreId(storeId);
  return s ? Number(s.id) : null;
}

async function fetchMerchantOffers(storeInternalId: number) {
  const db = getDb();
  const sqlClient = getSql();
  const now = new Date();
  const rows = await db
    .select({
      id:                  merchantOffers.id,
      offerId:             merchantOffers.offerId,
      offerTitle:          merchantOffers.offerTitle,
      offerType:           merchantOffers.offerType,
      offerSubType:        merchantOffers.offerSubType,
      discountValue:       merchantOffers.discountValue,
      discountPercentage:  merchantOffers.discountPercentage,
      maxDiscountAmount:   merchantOffers.maxDiscountAmount,
      minOrderAmount:      merchantOffers.minOrderAmount,
      buyQuantity:         merchantOffers.buyQuantity,
      getQuantity:         merchantOffers.getQuantity,
      couponCode:          merchantOffers.couponCode,
      firstOrderOnly:      merchantOffers.firstOrderOnly,
      newUserOnly:         merchantOffers.newUserOnly,
      autoApply:           merchantOffers.autoApply,
      displayPriority:     merchantOffers.displayPriority,
      priority:            merchantOffers.priority,
      offerMetadata:       merchantOffers.offerMetadata,
      lifecycleStatus:     merchantOffers.lifecycleStatus,
    })
    .from(merchantOffers)
    .where(
      and(
        eq(merchantOffers.storeId, storeInternalId),
        eq(merchantOffers.isActive, true),
        lte(merchantOffers.validFrom, now),
        gte(merchantOffers.validTill, now),
        // Prefer ACTIVE/SCHEDULED when lifecycle column is populated; allow legacy null/empty.
        sql`COALESCE(${merchantOffers.lifecycleStatus}, 'ACTIVE') IN ('ACTIVE', 'SCHEDULED')`,
      )
    )
    .orderBy(sql`${merchantOffers.displayPriority} DESC NULLS LAST`, asc(merchantOffers.id));

  // Applicability table holds resolved menu PKs — merge so client can match item_id OR pk.
  const offerPks = rows.map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
  const idsByOfferPk = new Map<number, string[]>();
  if (offerPks.length > 0) {
    try {
      const appRows = await sqlClient`
        SELECT
          a.offer_id,
          a.menu_item_id,
          m.item_id
        FROM merchant_offer_applicability a
        LEFT JOIN merchant_menu_items m ON m.id = a.menu_item_id
        WHERE a.offer_id = ANY(${offerPks})
          AND a.menu_item_id IS NOT NULL
      `;
      // See billing.repository.ts:484 for the same double-cast pattern.
      const typedAppRows = appRows as unknown as Array<{
        offer_id: number | string;
        menu_item_id: number | string | null;
        item_id: string | null;
      }>;
      for (const row of typedAppRows) {
        const oid = Number(row.offer_id);
        if (!Number.isFinite(oid)) continue;
        const list = idsByOfferPk.get(oid) ?? [];
        if (row.menu_item_id != null) list.push(String(row.menu_item_id));
        if (row.item_id) list.push(String(row.item_id).trim());
        idsByOfferPk.set(oid, list);
      }
    } catch {
      // Table may be missing on older DBs — metadata-only fallback.
    }
  }

  return rows.map((r) => {
    const discPct  = n(r.discountPercentage);
    const discVal  = n(r.discountValue);
    const maxDisc  = n(r.maxDiscountAmount);
    const minOrder = n(r.minOrderAmount);
    const buyQty   = r.buyQuantity != null ? Number(r.buyQuantity) : null;
    const getQty   = r.getQuantity != null ? Number(r.getQuantity) : null;
    const type     = String(r.offerType ?? "PERCENTAGE");
    const meta =
      r.offerMetadata && typeof r.offerMetadata === "object"
        ? (r.offerMetadata as Record<string, unknown>)
        : {};
    const fromMeta = parseMenuItemIdsFromMeta(meta) ?? [];
    const fromApp = idsByOfferPk.get(Number(r.id)) ?? [];
    const mergedIds = [...new Set([...fromMeta, ...fromApp].map((x) => String(x).trim()).filter(Boolean))];
    const menuItemIds = mergedIds.length > 0 ? mergedIds : null;

    let conditionsMode = parseConditionsModeFromMeta(meta);
    const offerSubType =
      r.offerSubType ??
      (menuItemIds?.length ? "SPECIFIC_ITEM" : "ALL_ORDERS");

    // Respect stored Boost / Precision / create_path. Legacy null: item-scoped → boost, else precision.
    const isPctOrFlat = type === "PERCENTAGE" || type === "FLAT";
    if (isPctOrFlat && conditionsMode == null) {
      const createPath = String(meta.create_path ?? "").toLowerCase();
      if (createPath === "boost" || createPath === "precision") {
        conditionsMode = createPath;
      } else {
        conditionsMode = menuItemIds?.length ? "boost" : "precision";
      }
    }

    const displaySurface = resolveOfferDisplaySurface({
      offerType: type,
      offerSubType,
      menuItemIds,
      conditionsMode,
    });
    return {
      id:           r.id,
      offer_id:     r.offerId ?? null,
      title:        r.offerTitle,
      offer_type:   type,
      offer_sub_type: offerSubType,
      coupon_code:  r.couponCode ?? null,
      auto_apply:   r.autoApply ?? true,
      label:        buildOfferLabel(type, discPct, discVal, maxDisc, buyQty, getQty),
      sub_label:    buildOfferSublabel(minOrder, maxDisc, r.firstOrderOnly ?? false, r.newUserOnly ?? false),
      discount_percentage: discPct,
      discount_value:      discVal,
      max_discount_amount: maxDisc,
      min_order_amount:    minOrder,
      buy_quantity: buyQty,
      get_quantity: getQty,
      menu_item_ids: menuItemIds,
      conditions_mode: conditionsMode,
      display_surface: displaySurface,
    };
  });
}

async function fetchPlatformOffers(
  pincode: string | null,
  serviceType: string,
  stateName?: string | null,
  cityName?: string | null,
  latitude?: number | null,
  longitude?: number | null,
  storeInternalId?: number | null,
  customerPk: number | null = null,
): Promise<Array<{
  id: number; name: string | null; offer_kind: string;
  label: string; sub_label: string; is_geo_bound: boolean;
  coupon_code: string | null;
  discount_type: string | null;
  value: number | null;
  max_discount_amount: number | null;
  min_order_amount: number | null;
}>> {
  const db = getDb();
  const st = serviceType.toUpperCase();
  const now = new Date();

  // Master geo resolver: live values → reverse-geocode lat/lng → state-name fallback.
  // Caller passes pincode/state/city as "live" since these are public unauthenticated
  // endpoints (no saved address — caller is the customer app's location store).
  const geo = await resolveGeoLocation({
    livePincode: pincode,
    liveState: stateName,
    liveCity: cityName,
    latitude,
    longitude,
  });
  const geoBoundIds = geo.geoBoundOfferIds;

  // Load all active platform offers matching service type + customer audience
  const rows = await db
    .select({
      id:                 billingPlatformOffers.id,
      name:               billingPlatformOffers.name,
      couponCode:         billingPlatformOffers.couponCode,
      serviceType:        billingPlatformOffers.serviceType,
      offerKind:          billingPlatformOffers.offerKind,
      discountType:       billingPlatformOffers.discountType,
      valueNumeric:       billingPlatformOffers.valueNumeric,
      maxDiscountAmount:  billingPlatformOffers.maxDiscountAmount,
      minOrderAmount:     billingPlatformOffers.minOrderAmount,
      targetScope:        billingPlatformOffers.targetScope,
      offerAudience:      billingPlatformOffers.offerAudience,
      customerSegment:    billingPlatformOffers.customerSegment,
      merchantIds:        billingPlatformOffers.merchantIds,
      startsAt:           billingPlatformOffers.startsAt,
      endsAt:             billingPlatformOffers.endsAt,
      priority:           billingPlatformOffers.priority,
      conditions:         billingPlatformOffers.conditions,
    })
    .from(billingPlatformOffers)
    .where(and(eq(billingPlatformOffers.isActive, true), eq(billingPlatformOffers.isHidden, false)))
    .orderBy(asc(billingPlatformOffers.priority));

  const hasFirstOrderFd = rows.some((o) =>
    isFirstOrderFreeDeliveryCampaign({
      offerKind: o.offerKind,
      customerSegment: o.customerSegment,
      conditions: o.conditions,
    })
  );
  const eligibleFirstOrderFd = hasFirstOrderFd
    ? await customerEligibleForFirstOrderFreeDelivery(customerPk)
    : false;

  const result: Array<{
    id: number; name: string | null; offer_kind: string;
    label: string; sub_label: string; is_geo_bound: boolean;
    coupon_code: string | null;
    discount_type: string | null;
    value: number | null;
    max_discount_amount: number | null;
    min_order_amount: number | null;
  }> = [];

  for (const o of rows) {
    // Service type gate
    const oSt = String(o.serviceType ?? "FOOD").toUpperCase();
    if (oSt !== st && oSt !== "ALL") continue;

    // Customer audience gate
    const audience = String(o.offerAudience ?? "CUSTOMER").toUpperCase();
    if (audience !== "CUSTOMER") continue;

    // Time window gate
    if (o.startsAt && new Date() < o.startsAt) continue;
    if (o.endsAt && new Date() > o.endsAt) continue;

    if (
      isFirstOrderFreeDeliveryCampaign({
        offerKind: o.offerKind,
        customerSegment: o.customerSegment,
        conditions: o.conditions,
      }) &&
      !eligibleFirstOrderFd
    ) {
      continue;
    }

    // Geo gate: platform offers are customer-visible only with an effective
    // geo_platform_offer_bindings match at the customer's location.
    // Unmapped GLOBAL / MERCHANT offers must NOT appear.
    const scope = String(o.targetScope ?? "GLOBAL").toUpperCase();
    if (scope === "MERCHANT") {
      const kind = String(o.offerKind ?? "DISCOUNT").toUpperCase();
      if (kind === "FLASH_SALE" && storeInternalId != null && storeInternalId > 0) {
        const rawIds = Array.isArray(o.merchantIds) ? o.merchantIds : [];
        const hit = rawIds
          .map((x) => (typeof x === "number" ? x : parseInt(String(x), 10)))
          .some((id) => Number.isFinite(id) && id === storeInternalId);
        if (hit) {
          const value = n(o.valueNumeric);
          const maxDisc = n(o.maxDiscountAmount);
          const minOrder = n(o.minOrderAmount);
          const couponCode = String(o.couponCode ?? "").trim() || null;
          result.push({
            id: o.id,
            name: o.name ?? null,
            offer_kind: kind,
            label: (o.name && String(o.name).trim()) || "Flash Sale",
            sub_label: minOrder != null && minOrder > 0 ? `on orders above ₹${Math.round(minOrder)}` : "",
            is_geo_bound: geoBoundHas(geoBoundIds, o.id),
            coupon_code: couponCode,
            discount_type: o.discountType ?? null,
            value,
            max_discount_amount: maxDisc,
            min_order_amount: minOrder,
          });
        }
      }
      continue;
    }
    if (!geoBoundHas(geoBoundIds, o.id)) continue;
    const isGeoBound = true;

    const kind     = String(o.offerKind ?? "DISCOUNT").toUpperCase();
    const value    = n(o.valueNumeric);
    const maxDisc  = n(o.maxDiscountAmount);
    const minOrder = n(o.minOrderAmount);
    const couponCode = String(o.couponCode ?? "").trim() || null;

    result.push({
      id:         o.id,
      name:       o.name ?? null,
      offer_kind: kind,
      // Prefer configured Offer name so store/checkout copy matches Bill Summary.
      label:
        (o.name && String(o.name).trim()) ||
        buildPlatformLabel(kind, o.discountType, value, maxDisc),
      sub_label:  minOrder != null && minOrder > 0 ? `on orders above ₹${Math.round(minOrder)}` : "",
      is_geo_bound: isGeoBound,
      coupon_code: couponCode,
      discount_type: o.discountType ?? null,
      value,
      max_discount_amount: maxDisc,
      min_order_amount: minOrder,
    });
  }

  return result;
}

export type HomeBannerOffer = {
  id: string;
  store_id: string;
  store_name: string | null;
  title: string;
  sub: string;
  kind: "merchant" | "platform";
  source_offer_id: number;
  offer_type?: string | null;
  coupon_code?: string | null;
  min_order_amount?: number | null;
  max_discount_amount?: number | null;
  discount_percentage?: number | null;
  discount_value?: number | null;
  offer_image_url?: string | null;
  /** Menu item photo the offer applies to (first targeted item, else a store item). */
  item_image_url?: string | null;
  item_image_urls?: string[] | null;
  item_names?: string[] | null;
  menu_item_ids?: string[] | null;
  conditions_mode?: "boost" | "precision" | null;
  /** ISO timestamp — offer expires at this time. */
  valid_till?: string | null;
  /** Ride promo: empty = all vehicles. */
  vehicle_types?: string[] | null;
  /** Ride promo peak windows; empty = always. */
  peak_slots?: string[] | null;
  /** Ride/parcel promo_config.promo_type (FREE_UP_TO_KM, FLAT_OFF, …). */
  promo_type?: string | null;
  first_n_completed?: number | null;
  max_km?: number | null;
  auto_apply?: boolean;
  /** True only when this platform offer has an effective geo_platform_offer_bindings hit. */
  is_geo_bound?: boolean;
};

type NearbyStoreRef = {
  internalId: number;
  storeId: string;
  name: string;
};

async function resolveNearbyStores(
  lat: number | null,
  lng: number | null,
  limit: number
): Promise<NearbyStoreRef[]> {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return [];
  }
  const { items } = await listStores({ lat, lng, limit, distanceMode: "air" });
  const out: NearbyStoreRef[] = [];
  for (const row of items) {
    const internalId = Number((row as { id?: number }).id);
    const storeId = String((row as { store_id?: string }).store_id ?? "").trim();
    if (!Number.isFinite(internalId) || internalId < 1 || !storeId) continue;
    // Single source of truth: a CLOSED store must never occupy a "Recommended with
    // Deals" slot. Gate with the SAME operational formula the customer app + merchant
    // dashboard use (merchant_stores flags, kept fresh by the schedule tick). Closed
    // stores still appear in "Restaurants Near You" etc. with a "Closed · Opens…" label —
    // that's a different feed; only the recommendation surface excludes them here.
    if (computeLiveStatus(row as Parameters<typeof computeLiveStatus>[0]) !== "OPEN") continue;
    const name =
      String((row as { store_display_name?: string | null }).store_display_name ?? "").trim() ||
      String((row as { store_name?: string }).store_name ?? "").trim() ||
      "Restaurant";
    out.push({ internalId, storeId, name });
  }
  return out;
}

function merchantBannerColumns() {
  return {
      id: merchantOffers.id,
      storeId: merchantOffers.storeId,
      offerTitle: merchantOffers.offerTitle,
      offerType: merchantOffers.offerType,
      offerSubType: merchantOffers.offerSubType,
      couponCode: merchantOffers.couponCode,
      discountValue: merchantOffers.discountValue,
      discountPercentage: merchantOffers.discountPercentage,
      maxDiscountAmount: merchantOffers.maxDiscountAmount,
      minOrderAmount: merchantOffers.minOrderAmount,
      firstOrderOnly: merchantOffers.firstOrderOnly,
      newUserOnly: merchantOffers.newUserOnly,
      displayPriority: merchantOffers.displayPriority,
      offerImageUrl: merchantOffers.offerImageUrl,
      offerMetadata: merchantOffers.offerMetadata,
      validTill: merchantOffers.validTill,
  };
}

async function fetchMerchantBannerOffers(nearby: NearbyStoreRef[]): Promise<HomeBannerOffer[]> {
  if (nearby.length === 0) return [];
  const db = getDb();
  const now = new Date();
  const internalIds = nearby.map((s) => s.internalId);

  const rows = await db
    .select(merchantBannerColumns())
    .from(merchantOffers)
    .where(
      and(
        inArray(merchantOffers.storeId, internalIds),
        eq(merchantOffers.isActive, true),
        lte(merchantOffers.validFrom, now),
        gte(merchantOffers.validTill, now),
        sql`COALESCE(${merchantOffers.lifecycleStatus}, 'ACTIVE') IN ('ACTIVE', 'SCHEDULED')`
      )
    )
    .orderBy(sql`${merchantOffers.displayPriority} DESC NULLS LAST`, asc(merchantOffers.id));

  return buildMerchantBanners(rows as MerchantBannerRow[], nearby);
}

/**
 * Shared-cache variant of fetchMerchantBannerOffers: also reads offers that start
 * later (filtered here instead of in SQL) so the entry knows when it must expire —
 * the next start or end among them. Same banners as fetchMerchantBannerOffers.
 */
async function fetchMerchantBannerOffersTimed(nearby: NearbyStoreRef[]): Promise<TimedValue<HomeBannerOffer[]>> {
  if (nearby.length === 0) return { value: [], nextChangeAt: null };
  const db = getDb();
  const now = new Date();
  const nowMs = now.getTime();
  const internalIds = nearby.map((s) => s.internalId);

  const rows = await db
    .select({ ...merchantBannerColumns(), validFrom: merchantOffers.validFrom })
    .from(merchantOffers)
    .where(
      and(
        inArray(merchantOffers.storeId, internalIds),
        eq(merchantOffers.isActive, true),
        gte(merchantOffers.validTill, now),
        sql`COALESCE(${merchantOffers.lifecycleStatus}, 'ACTIVE') IN ('ACTIVE', 'SCHEDULED')`
      )
    )
    .orderBy(sql`${merchantOffers.displayPriority} DESC NULLS LAST`, asc(merchantOffers.id));

  const boundaries: number[] = [];
  const live: MerchantBannerRow[] = [];
  for (const r of rows) {
    const till = r.validTill ? new Date(r.validTill).getTime() : NaN;
    // gte(valid_till, now) stops holding 1 ms after valid_till.
    if (Number.isFinite(till)) boundaries.push(till + 1);
    const from = r.validFrom ? new Date(r.validFrom).getTime() : NaN;
    // lte(valid_from, now): a NULL valid_from never qualifies; a later one starts then.
    if (!Number.isFinite(from)) continue;
    if (from > nowMs) {
      boundaries.push(from);
      continue;
    }
    const { validFrom: _validFrom, ...row } = r;
    live.push(row as MerchantBannerRow);
  }
  return { value: await buildMerchantBanners(live, nearby), nextChangeAt: nextBoundary(nowMs, boundaries) };
}

async function buildMerchantBanners(rows: MerchantBannerRow[], nearby: NearbyStoreRef[]): Promise<HomeBannerOffer[]> {
  const meta = new Map(nearby.map((s) => [s.internalId, s]));
  const ribbonRows = rows.filter(isStoreRibbonMerchantRow);
  const pickedRows = pickBestMerchantOfferPerStore(ribbonRows);
  let itemImages = new Map<number, { url: string | null; urls: string[]; names: string[]; name: string | null }>();
  try {
    itemImages = await resolveAppliedItemImageUrls(pickedRows);
  } catch {
    itemImages = new Map();
  }
  const banners: HomeBannerOffer[] = [];
  for (const r of pickedRows) {
    const store = meta.get(Number(r.storeId));
    if (!store) continue;
    const discPct = n(r.discountPercentage);
    const discVal = n(r.discountValue);
    const maxDisc = n(r.maxDiscountAmount);
    const minOrder = n(r.minOrderAmount);
    const type = String(r.offerType ?? "PERCENTAGE");
    const metaObj =
      r.offerMetadata && typeof r.offerMetadata === "object"
        ? (r.offerMetadata as Record<string, unknown>)
        : null;
    const itemHit = itemImages.get(Number(r.id));
    banners.push({
      id: `merchant-${r.id}-${store.storeId}`,
      store_id: store.storeId,
      store_name: store.name,
      title: buildCarouselOfferTitle({
        customTitle: String(r.offerTitle ?? "").trim(),
        type,
        discountPct: discPct,
        discountVal: discVal,
        itemName: null,
      }),
      sub: buildCarouselOfferSub({
        minOrder,
        firstOrderOnly: r.firstOrderOnly ?? false,
        newUserOnly: r.newUserOnly ?? false,
        storeName: store.name,
      }),
      kind: "merchant",
      source_offer_id: r.id,
      offer_type: type,
      coupon_code: r.couponCode ? String(r.couponCode).trim() || null : null,
      min_order_amount: minOrder,
      max_discount_amount: maxDisc,
      discount_percentage: discPct,
      discount_value: discVal,
      offer_image_url: resolveMerchantOfferImageUrl(r.offerImageUrl, r.offerMetadata),
      item_image_url: itemHit?.url ?? null,
      item_image_urls: itemHit?.urls?.length ? itemHit.urls : null,
      item_names: itemHit?.names?.length ? itemHit.names : null,
      menu_item_ids: parseMenuItemIdsFromMeta(metaObj),
      conditions_mode: parseConditionsModeFromMeta(metaObj),
      valid_till: r.validTill ? new Date(r.validTill).toISOString() : null,
    });
  }
  return banners;
}

async function fetchPlatformBannerOffers(
  pincode: string | null,
  serviceType: string,
  stateName: string | null,
  cityName: string | null,
  latitude: number | null,
  longitude: number | null,
  nearby: NearbyStoreRef[],
  customerPk: number | null = null,
  /** Already resolved for this request (the caller also needs it): skips a second resolve. */
  resolvedGeo?: Awaited<ReturnType<typeof resolveGeoLocation>>
): Promise<HomeBannerOffer[]> {
  const db = getDb();
  const st = serviceType.toUpperCase();
  const now = new Date();
  const nearbyInternal = new Set(nearby.map((s) => s.internalId));
  const storeByInternal = new Map(nearby.map((s) => [s.internalId, s]));

  const geo =
    resolvedGeo ??
    (await resolveGeoLocation({
      livePincode: pincode,
      liveState: stateName,
      liveCity: cityName,
      latitude,
      longitude,
    }));
  const geoBoundIds = geo.geoBoundOfferIds;

  const rows = await db
    .select({
      id: billingPlatformOffers.id,
      name: billingPlatformOffers.name,
      couponCode: billingPlatformOffers.couponCode,
      serviceType: billingPlatformOffers.serviceType,
      offerKind: billingPlatformOffers.offerKind,
      discountType: billingPlatformOffers.discountType,
      valueNumeric: billingPlatformOffers.valueNumeric,
      maxDiscountAmount: billingPlatformOffers.maxDiscountAmount,
      minOrderAmount: billingPlatformOffers.minOrderAmount,
      targetScope: billingPlatformOffers.targetScope,
      offerAudience: billingPlatformOffers.offerAudience,
      customerSegment: billingPlatformOffers.customerSegment,
      merchantIds: billingPlatformOffers.merchantIds,
      startsAt: billingPlatformOffers.startsAt,
      endsAt: billingPlatformOffers.endsAt,
      priority: billingPlatformOffers.priority,
      conditions: billingPlatformOffers.conditions,
    })
    .from(billingPlatformOffers)
    .where(and(eq(billingPlatformOffers.isActive, true), eq(billingPlatformOffers.isHidden, false)))
    .orderBy(asc(billingPlatformOffers.priority));

  const hasFirstOrderFd = rows.some((o) =>
    isFirstOrderFreeDeliveryCampaign({
      offerKind: o.offerKind,
      customerSegment: o.customerSegment,
      conditions: o.conditions,
    })
  );
  const eligibleFirstOrderFd = hasFirstOrderFd
    ? await customerEligibleForFirstOrderFreeDelivery(customerPk)
    : false;

  const banners: HomeBannerOffer[] = [];

  for (const o of rows) {
    const oSt = String(o.serviceType ?? "FOOD").toUpperCase();
    if (oSt !== st && oSt !== "ALL") continue;
    if (String(o.offerAudience ?? "CUSTOMER").toUpperCase() !== "CUSTOMER") continue;
    if (o.startsAt && new Date() < o.startsAt) continue;
    if (o.endsAt && new Date() > o.endsAt) continue;

    if (
      isFirstOrderFreeDeliveryCampaign({
        offerKind: o.offerKind,
        customerSegment: o.customerSegment,
        conditions: o.conditions,
      }) &&
      !eligibleFirstOrderFd
    ) {
      continue;
    }

    // Every customer-facing platform banner requires an effective geo binding.
    // MERCHANT / GEO_MERCHANT also need a nearby mapped store (below).
    if (!geoBoundHas(geoBoundIds, o.id)) continue;

    const banner = platformBannerForRow(o, oSt, nearbyInternal, storeByInternal);
    if (banner) banners.push(banner);
  }

  return banners;
}

/** The platform offer fields a home banner is built from (a database row or a shared candidate). */
type PlatformBannerSource = {
  id: number;
  name: string | null;
  couponCode: string | null;
  offerKind: string | null;
  discountType: string | null;
  valueNumeric: unknown;
  maxDiscountAmount: unknown;
  minOrderAmount: unknown;
  targetScope: string | null;
  customerSegment: string | null;
  merchantIds: unknown;
  endsAt: Date | string | null;
};

/**
 * Banner for a platform offer that already passed the service, audience, time,
 * first-order and geo-binding checks: GLOBAL/GEO always; MERCHANT/GEO_MERCHANT only
 * with a nearby mapped store; any other scope none.
 */
function platformBannerForRow(
  o: PlatformBannerSource,
  oSt: string,
  nearbyInternal: ReadonlySet<number>,
  storeByInternal: ReadonlyMap<number, NearbyStoreRef>
): HomeBannerOffer | null {
  const scope = String(o.targetScope ?? "GLOBAL").toUpperCase();
  const platformCoupon = String(o.couponCode ?? "").trim() || null;

  if (scope === "GLOBAL" || scope === "GEO") {
    const kind = String(o.offerKind ?? "DISCOUNT").toUpperCase();
    const value = n(o.valueNumeric);
    const maxDisc = n(o.maxDiscountAmount);
    const minOrder = n(o.minOrderAmount);
    return {
      id: scope === "GEO" ? `platform-geo-${o.id}` : `platform-global-${o.id}`,
      store_id: "",
      store_name: null,
      title: buildPlatformBannerTitle(o.name, kind, o.discountType, value, maxDisc),
      sub: buildPlatformBannerSub(minOrder, maxDisc, o.customerSegment, o.discountType, value, oSt),
      kind: "platform",
      source_offer_id: o.id,
      offer_type: kind,
      coupon_code: platformCoupon,
      min_order_amount: minOrder,
      max_discount_amount: maxDisc,
      discount_percentage: o.discountType === "PERCENTAGE" ? value : null,
      discount_value: o.discountType !== "PERCENTAGE" ? value : null,
      valid_till: o.endsAt ? new Date(o.endsAt).toISOString() : null,
      is_geo_bound: true,
    };
  }

  if (scope !== "MERCHANT" && scope !== "GEO_MERCHANT") return null;

  const rawIds = Array.isArray(o.merchantIds) ? o.merchantIds : [];
  const merchantInternalIds = rawIds
    .map((x) => (typeof x === "number" ? x : parseInt(String(x), 10)))
    .filter((id) => Number.isFinite(id) && id > 0);

  let store: NearbyStoreRef | null = null;
  if (scope === "MERCHANT" || scope === "GEO_MERCHANT") {
    const matchId = merchantInternalIds.find((id) => nearbyInternal.has(id));
    if (matchId == null) return null;
    store = storeByInternal.get(matchId) ?? null;
    if (!store) return null;
  }

  const kind = String(o.offerKind ?? "DISCOUNT").toUpperCase();
  const value = n(o.valueNumeric);
  const maxDisc = n(o.maxDiscountAmount);
  const minOrder = n(o.minOrderAmount);
  const bannerSub =
    buildPlatformBannerSub(minOrder, maxDisc, o.customerSegment, o.discountType, value, oSt) ||
    (store && minOrder != null && minOrder > 0
      ? `on orders above ₹${Math.round(minOrder)} · ${store.name}`
      : store?.name ?? "Tap to explore deals");

  return {
    id: store ? `platform-${o.id}-${store.storeId}` : `platform-geo-${o.id}`,
    store_id: store?.storeId ?? "",
    store_name: store?.name ?? null,
    title: buildPlatformBannerTitle(o.name, kind, o.discountType, value, maxDisc),
    sub: bannerSub,
    kind: "platform",
    source_offer_id: o.id,
    offer_type: kind,
    coupon_code: platformCoupon,
    min_order_amount: minOrder,
    max_discount_amount: maxDisc,
    discount_percentage: o.discountType === "PERCENTAGE" ? value : null,
    discount_value: o.discountType !== "PERCENTAGE" ? value : null,
    valid_till: o.endsAt ? new Date(o.endsAt).toISOString() : null,
    is_geo_bound: true,
  };
}

async function fetchCouponBannerOffers(
  serviceType: string,
  geoBoundCouponIds?: ReadonlySet<number> | null
): Promise<HomeBannerOffer[]> {
  // Unmapped / unknown-location coupons must never appear on Home.
  if (geoBoundCouponIds == null || geoBoundCouponIds.size === 0) return [];
  const db = getDb();
  const coupons = await listActiveCustomerCoupons(db, serviceType, { geoBoundCouponIds });
  return coupons.map(couponBannerFromRow);
}

/** The coupon fields a home banner shows. `idx` is its position in the listed coupons. */
type CouponBannerSource = {
  code: string;
  discountType: string | null;
  valueNumeric: number | null;
  maxDiscountCap: number | null;
};

function couponBannerFromRow(coupon: CouponBannerSource, idx: number): HomeBannerOffer {
  const value = coupon.valueNumeric;
  const isPct = String(coupon.discountType).toUpperCase() === "PERCENTAGE";
  const title =
    isPct && value != null && value > 0
      ? `Flat ${Math.round(value)}% OFF`
      : value != null && value > 0
        ? `Flat ₹${Math.round(value)} OFF`
        : String(coupon.code);
  const maxCap = coupon.maxDiscountCap;
  const amountLine =
    isPct && value != null && value > 0
      ? maxCap != null && maxCap > 0
        ? `${Math.round(value)}% off · save up to ₹${Math.round(maxCap)}`
        : `${Math.round(value)}% off`
      : value != null && value > 0
        ? `₹${Math.round(value)} off`
        : null;
  return {
    id: `coupon-${String(coupon.code).toLowerCase()}`,
    store_id: "",
    store_name: null,
    title,
    sub: amountLine ? `${amountLine} · Use code ${coupon.code}` : `Use code ${coupon.code}`,
    kind: "platform",
    source_offer_id: -(idx + 1),
    offer_type: "COUPON",
    coupon_code: coupon.code,
    min_order_amount: null,
    max_discount_amount: maxCap,
    discount_percentage: isPct ? value : null,
    discount_value: !isPct ? value : null,
    valid_till: null,
    is_geo_bound: true,
  };
}

const RIDE_EXCLUDED_PLATFORM_OFFER_KINDS = new Set([
  "TIERED",
  "BUY_X_GET_Y",
  "BUY_N_GET_M",
  "BOGO",
  "BUNDLE",
  "FREE_DELIVERY",
  "FREE_ITEM",
]);

function isRideFeaturedBannerEligible(banner: HomeBannerOffer): boolean {
  if (banner.kind === "merchant") return false;
  const type = String(banner.offer_type ?? "").toUpperCase();
  if (RIDE_EXCLUDED_PLATFORM_OFFER_KINDS.has(type)) return false;
  const title = banner.title?.trim() ?? "";
  if (/spend more save more|buy more save more|buy 1 get 1|bundle deal|free delivery/i.test(title)) {
    return false;
  }
  if (banner.store_id?.trim()) return false;
  return true;
}

/** RIDE/PARCEL featured: geo-mapped platform offers only (same binding model as FOOD). */
async function fetchRideFeaturedOffersFast(params: {
  pincode: string | null;
  stateName: string | null;
  cityName: string | null;
  latitude: number | null;
  longitude: number | null;
  limit: number;
  serviceType?: "RIDE" | "PARCEL";
}): Promise<HomeBannerOffer[]> {
  const db = getDb();
  const now = new Date();
  const serviceType = (params.serviceType ?? "RIDE").toUpperCase() === "PARCEL" ? "PARCEL" : "RIDE";

  const geo = await resolveGeoLocation({
    livePincode: params.pincode,
    liveState: params.stateName,
    liveCity: params.cityName,
    latitude: params.latitude,
    longitude: params.longitude,
  });
  const geoBoundIds = geo.geoBoundOfferIds;
  const geoBoundCouponIds = geo.geoBoundCouponIds;

  // Unmapped location → no platform offers (food already uses the same fail-closed set).
  if (geoBoundIds.size === 0 && geoBoundCouponIds.size === 0) {
    return [];
  }

  const platformRows = await selectRidePlatformRows(db, serviceType);
  const couponBanners = await fetchCouponBannerOffers(serviceType, geoBoundCouponIds);
  const platformBanners = ridePlatformBanners(platformRows, geoBoundIds, now).banners;
  return mergeRideBanners(platformBanners, couponBanners, params.limit);
}

function selectRidePlatformRows(db: ReturnType<typeof getDb>, serviceType: "RIDE" | "PARCEL") {
  return db
      .select({
        id: billingPlatformOffers.id,
        name: billingPlatformOffers.name,
        couponCode: billingPlatformOffers.couponCode,
        serviceType: billingPlatformOffers.serviceType,
        offerKind: billingPlatformOffers.offerKind,
        discountType: billingPlatformOffers.discountType,
        valueNumeric: billingPlatformOffers.valueNumeric,
        maxDiscountAmount: billingPlatformOffers.maxDiscountAmount,
        minOrderAmount: billingPlatformOffers.minOrderAmount,
        targetScope: billingPlatformOffers.targetScope,
        offerAudience: billingPlatformOffers.offerAudience,
        customerSegment: billingPlatformOffers.customerSegment,
        startsAt: billingPlatformOffers.startsAt,
        endsAt: billingPlatformOffers.endsAt,
        priority: billingPlatformOffers.priority,
        promoConfig: billingPlatformOffers.promoConfig,
      })
      .from(billingPlatformOffers)
      .where(
        and(
          eq(billingPlatformOffers.isActive, true),
          eq(billingPlatformOffers.isHidden, false),
          or(eq(billingPlatformOffers.serviceType, serviceType), eq(billingPlatformOffers.serviceType, "ALL"))
        )
      )
      .orderBy(asc(billingPlatformOffers.priority));
}

/**
 * RIDE/PARCEL platform banners at `now`, plus every instant at which a row's
 * start/end window opens or closes (for shared-entry expiry).
 */
function ridePlatformBanners(
  platformRows: Awaited<ReturnType<typeof selectRidePlatformRows>>,
  geoBoundIds: ReadonlySet<number>,
  now: Date
): { banners: HomeBannerOffer[]; boundaries: number[] } {
  const platformBanners: HomeBannerOffer[] = [];
  const boundaries: number[] = [];
  for (const o of platformRows) {
    if (String(o.offerAudience ?? "CUSTOMER").toUpperCase() !== "CUSTOMER") continue;
    if (o.startsAt) boundaries.push(o.startsAt.getTime());
    if (o.endsAt) boundaries.push(o.endsAt.getTime() + 1);
    if (o.startsAt && now < o.startsAt) continue;
    if (o.endsAt && now > o.endsAt) continue;

    const scope = String(o.targetScope ?? "GLOBAL").toUpperCase();
    if (scope === "MERCHANT" || scope === "GEO_MERCHANT") continue;
    // Unmapped platform offers must never appear on ride featured surfaces.
    // GLOBAL with zero geo_platform_offer_bindings is not customer-visible.
    const offerId = Number(o.id);
    if (!Number.isInteger(offerId) || offerId < 1 || !geoBoundHas(geoBoundIds, offerId)) continue;

    const kind = String(o.offerKind ?? "DISCOUNT").toUpperCase();
    if (RIDE_EXCLUDED_PLATFORM_OFFER_KINDS.has(kind)) continue;

    const value = n(o.valueNumeric);
    const maxDisc = n(o.maxDiscountAmount);
    const minOrder = n(o.minOrderAmount);
    const promo = parseRideParcelPromoConfig(o.promoConfig ?? null);
    const rawPromo =
      o.promoConfig && typeof o.promoConfig === "object" && !Array.isArray(o.promoConfig)
        ? (o.promoConfig as Record<string, unknown>)
        : null;
    const vehicleTypes = (
      promo?.vehicle_types?.length
        ? promo.vehicle_types
        : Array.isArray(rawPromo?.vehicle_types)
          ? (rawPromo.vehicle_types as unknown[]).map((v) => String(v).trim())
          : []
    ).filter(Boolean);
    const peakSlots = (
      promo?.peak_slots?.length
        ? promo.peak_slots
        : Array.isArray(rawPromo?.peak_slots)
          ? (rawPromo.peak_slots as unknown[]).map((v) => String(v).trim())
          : []
    ).filter(Boolean);
    const usesFlat = ridePromoUsesFlatValue(promo);
    platformBanners.push({
      id: `platform-geo-${o.id}`,
      store_id: "",
      store_name: null,
      title: buildRideFeaturedBannerTitle(o.name, kind, o.discountType, value, maxDisc, promo),
      sub: buildRideFeaturedBannerSub(minOrder, maxDisc, o.customerSegment, o.discountType, value, promo),
      kind: "platform",
      source_offer_id: o.id,
      offer_type: kind,
      coupon_code: String(o.couponCode ?? "").trim() || null,
      min_order_amount: minOrder,
      max_discount_amount: usesFlat ? maxDisc : null,
      discount_percentage: usesFlat && o.discountType === "PERCENTAGE" ? value : null,
      discount_value: usesFlat && o.discountType !== "PERCENTAGE" ? value : null,
      valid_till: o.endsAt ? new Date(o.endsAt).toISOString() : null,
      vehicle_types: vehicleTypes.length > 0 ? vehicleTypes : null,
      peak_slots: peakSlots.length > 0 ? peakSlots : null,
      promo_type: promo?.promo_type ?? null,
      first_n_completed: promo?.first_n_completed ?? null,
      max_km: promo?.max_km ?? null,
      auto_apply: promo?.auto_apply !== false,
      is_geo_bound: true,
    });
  }
  return { banners: platformBanners, boundaries };
}

function mergeRideBanners(
  platformBanners: HomeBannerOffer[],
  couponBanners: HomeBannerOffer[],
  limit: number
): HomeBannerOffer[] {
  const seen = new Set<string>();
  const merged: HomeBannerOffer[] = [];
  const push = (b: HomeBannerOffer) => {
    if (!isRideFeaturedBannerEligible(b)) return;
    const key = `${b.kind}::${b.source_offer_id}::${b.store_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(b);
  };

  const platformCouponCodes = new Set(
    platformBanners
      .map((b) => b.coupon_code?.trim().toUpperCase())
      .filter((code): code is string => Boolean(code))
  );
  for (const b of platformBanners) push(b);
  for (const b of couponBanners) {
    const code = b.coupon_code?.trim().toUpperCase();
    if (code && platformCouponCodes.has(code)) continue;
    push(b);
  }

  return merged.slice(0, limit);
}

export async function fetchHomeFeaturedOffers(params: {
  pincode: string | null;
  stateName: string | null;
  cityName: string | null;
  latitude: number | null;
  longitude: number | null;
  serviceType: string;
  limit: number;
  customerPk?: number | null;
}): Promise<HomeBannerOffer[]> {
  // Shared entries need the offer configuration version (migration 0667); without
  // it (or with FEATURED_OFFERS_CACHE=off) everything is read for this request.
  const version = await readFeaturedOffersVersion();
  if (version != null) return fetchHomeFeaturedOffersShared(params, version);
  noteFeaturedBypass();

  if (params.serviceType.toUpperCase() === "RIDE") {
    return fetchRideFeaturedOffersFast({
      pincode: params.pincode,
      stateName: params.stateName,
      cityName: params.cityName,
      latitude: params.latitude,
      longitude: params.longitude,
      limit: params.limit,
      serviceType: "RIDE",
    });
  }

  if (params.serviceType.toUpperCase() === "PARCEL") {
    return fetchRideFeaturedOffersFast({
      pincode: params.pincode,
      stateName: params.stateName,
      cityName: params.cityName,
      latitude: params.latitude,
      longitude: params.longitude,
      limit: params.limit,
      serviceType: "PARCEL",
    });
  }

  // One geo resolve for the platform and coupon banners (it was done twice), and
  // in parallel with the nearby-store lookup, which does not depend on it. The
  // banner loads stay one after another (DB-01: few connections per request).
  const [nearby, geo] = await Promise.all([
    resolveNearbyStores(params.latitude, params.longitude, 30),
    resolveGeoLocation({
      livePincode: params.pincode,
      liveState: params.stateName,
      liveCity: params.cityName,
      latitude: params.latitude,
      longitude: params.longitude,
    }),
  ]);
  const merchantBanners = await fetchMerchantBannerOffers(nearby);
  const platformBanners = await fetchPlatformBannerOffers(
    params.pincode,
    params.serviceType,
    params.stateName,
    params.cityName,
    params.latitude,
    params.longitude,
    nearby,
    params.customerPk ?? null,
    geo
  );
  const couponBanners = await fetchCouponBannerOffers(params.serviceType, geo.geoBoundCouponIds);

  return mergeHomeBanners(platformBanners, couponBanners, merchantBanners, params.serviceType, params.limit);
}

function mergeHomeBanners(
  platformBanners: HomeBannerOffer[],
  couponBanners: HomeBannerOffer[],
  merchantBanners: HomeBannerOffer[],
  serviceType: string,
  limit: number
): HomeBannerOffer[] {
  const seen = new Set<string>();
  const merged: HomeBannerOffer[] = [];
  const push = (b: HomeBannerOffer) => {
    const key = `${b.kind}::${b.source_offer_id}::${b.store_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(b);
  };

  const isRide = serviceType.toUpperCase() === "RIDE";
  const rideEligible = (b: HomeBannerOffer) => !isRide || isRideFeaturedBannerEligible(b);

  const globalPlatform = platformBanners.filter((b) => b.id.startsWith("platform-global-"));
  const scopedPlatform = platformBanners.filter((b) => !b.id.startsWith("platform-global-"));

  for (const b of globalPlatform) {
    if (rideEligible(b)) push(b);
  }
  for (const b of scopedPlatform) {
    if (rideEligible(b)) push(b);
  }
  for (const b of couponBanners) {
    if (rideEligible(b)) push(b);
  }
  if (!isRide) {
    for (const b of merchantBanners) push(b);
  }

  return merged.slice(0, limit);
}

/* ------------------------------------------------------------------------- */
/* Shared (cross-customer) path — see featured-offers.cache.ts                */
/* ------------------------------------------------------------------------- */

/** A checkout coupon as the carousel shows it; `limited` = has a usage limit (re-checked per request). */
type SharedCoupon = CouponBannerSource & { id: number; limited: boolean };

/** A platform offer that passed every check except first-order eligibility and the nearby-store match. */
type PlatformCandidate = Omit<PlatformBannerSource, "endsAt"> & {
  endsAt: string | null;
  oSt: string;
  isFd: boolean;
};

type FoodPlatformShared = { candidates: PlatformCandidate[]; coupons: SharedCoupon[] };
type RideShared = { platform: HomeBannerOffer[]; coupons: SharedCoupon[] };

/** Geo-bound coupons as listed now, and when that list can next change by time alone. */
async function loadSharedCoupons(
  serviceType: string,
  geoBoundCouponIds: ReadonlySet<number>
): Promise<{ coupons: SharedCoupon[]; boundaries: number[] }> {
  if (geoBoundCouponIds.size === 0) return { coupons: [], boundaries: [] };
  const rows = await listActiveCustomerCoupons(getDb(), serviceType, { geoBoundCouponIds });
  const boundaries: number[] = [];
  for (const r of rows) {
    const until = r.validUntil ? new Date(r.validUntil).getTime() : NaN;
    if (Number.isFinite(until)) boundaries.push(until + 1);
  }
  // A coupon that starts later is not listed yet: the entry ends when the next one starts.
  const [next] = await getSql()<{ ms: string | null }[]>`
    SELECT (EXTRACT(EPOCH FROM MIN(valid_from)) * 1000)::bigint::text AS ms
    FROM billing_discounts
    WHERE is_active = true AND is_hidden = false AND valid_from > now()
  `;
  if (next?.ms) boundaries.push(Number(next.ms));
  return {
    coupons: rows.map((r) => ({
      id: Number(r.id),
      code: r.code,
      discountType: r.discountType,
      valueNumeric: r.valueNumeric,
      maxDiscountCap: r.maxDiscountCap,
      limited: r.usageLimit != null,
    })),
    boundaries,
  };
}

/**
 * Coupons with a usage limit may reach it on any order (not versioned): drop those
 * that have, exactly as the listing query would now. One statement, only when the
 * list holds a limited coupon.
 */
async function couponsStillUnderLimit(coupons: SharedCoupon[]): Promise<SharedCoupon[]> {
  const limited = coupons.filter((c) => c.limited).map((c) => c.id);
  if (limited.length === 0) return coupons;
  const rows = await getSql()<{ id: string }[]>`
    SELECT id::text AS id
    FROM billing_discounts
    WHERE id = ANY(${limited}::bigint[])
      AND (usage_limit IS NULL OR used_count < usage_limit)
  `;
  const open = new Set(rows.map((r) => Number(r.id)));
  return coupons.filter((c) => !c.limited || open.has(c.id));
}

async function loadFoodPlatformShared(
  serviceType: string,
  refs: Awaited<ReturnType<typeof resolveGeoRefs>>["refs"]
): Promise<TimedValue<FoodPlatformShared>> {
  const st = serviceType.toUpperCase();
  const now = new Date();
  const nowMs = now.getTime();
  const [geoBoundIds, geoBoundCouponIds] = await Promise.all([
    resolvePlatformOfferGeoBindingEffectiveIds(refs),
    resolveCheckoutCouponGeoBindingEffectiveIds(refs),
  ]);
  const rows = await getDb()
    .select({
      id: billingPlatformOffers.id,
      name: billingPlatformOffers.name,
      couponCode: billingPlatformOffers.couponCode,
      serviceType: billingPlatformOffers.serviceType,
      offerKind: billingPlatformOffers.offerKind,
      discountType: billingPlatformOffers.discountType,
      valueNumeric: billingPlatformOffers.valueNumeric,
      maxDiscountAmount: billingPlatformOffers.maxDiscountAmount,
      minOrderAmount: billingPlatformOffers.minOrderAmount,
      targetScope: billingPlatformOffers.targetScope,
      offerAudience: billingPlatformOffers.offerAudience,
      customerSegment: billingPlatformOffers.customerSegment,
      merchantIds: billingPlatformOffers.merchantIds,
      startsAt: billingPlatformOffers.startsAt,
      endsAt: billingPlatformOffers.endsAt,
      priority: billingPlatformOffers.priority,
      conditions: billingPlatformOffers.conditions,
    })
    .from(billingPlatformOffers)
    .where(and(eq(billingPlatformOffers.isActive, true), eq(billingPlatformOffers.isHidden, false)))
    .orderBy(asc(billingPlatformOffers.priority));

  const boundaries: number[] = [];
  const candidates: PlatformCandidate[] = [];
  for (const o of rows) {
    const oSt = String(o.serviceType ?? "FOOD").toUpperCase();
    if (oSt !== st && oSt !== "ALL") continue;
    if (String(o.offerAudience ?? "CUSTOMER").toUpperCase() !== "CUSTOMER") continue;
    if (o.startsAt) boundaries.push(o.startsAt.getTime());
    if (o.endsAt) boundaries.push(o.endsAt.getTime() + 1);
    if (o.startsAt && now < o.startsAt) continue;
    if (o.endsAt && now > o.endsAt) continue;
    if (!geoBoundHas(geoBoundIds, o.id)) continue;
    const scope = String(o.targetScope ?? "GLOBAL").toUpperCase();
    if (scope !== "GLOBAL" && scope !== "GEO" && scope !== "MERCHANT" && scope !== "GEO_MERCHANT") continue;
    candidates.push({
      id: o.id,
      name: o.name,
      couponCode: o.couponCode,
      offerKind: o.offerKind,
      discountType: o.discountType,
      valueNumeric: o.valueNumeric,
      maxDiscountAmount: o.maxDiscountAmount,
      minOrderAmount: o.minOrderAmount,
      targetScope: o.targetScope,
      customerSegment: o.customerSegment,
      merchantIds: o.merchantIds,
      endsAt: o.endsAt ? o.endsAt.toISOString() : null,
      oSt,
      isFd: isFirstOrderFreeDeliveryCampaign({
        offerKind: o.offerKind,
        customerSegment: o.customerSegment,
        conditions: o.conditions,
      }),
    });
  }
  const c = await loadSharedCoupons(serviceType, geoBoundCouponIds);
  return {
    value: { candidates, coupons: c.coupons },
    nextChangeAt: nextBoundary(nowMs, [...boundaries, ...c.boundaries]),
  };
}

async function loadRideShared(
  serviceType: "RIDE" | "PARCEL",
  refs: Awaited<ReturnType<typeof resolveGeoRefs>>["refs"]
): Promise<TimedValue<RideShared>> {
  const now = new Date();
  const [geoBoundIds, geoBoundCouponIds] = await Promise.all([
    resolvePlatformOfferGeoBindingEffectiveIds(refs),
    resolveCheckoutCouponGeoBindingEffectiveIds(refs),
  ]);
  if (geoBoundIds.size === 0 && geoBoundCouponIds.size === 0) {
    return { value: { platform: [], coupons: [] }, nextChangeAt: null };
  }
  const platformRows = await selectRidePlatformRows(getDb(), serviceType);
  const c = await loadSharedCoupons(serviceType, geoBoundCouponIds);
  const p = ridePlatformBanners(platformRows, geoBoundIds, now);
  return {
    value: { platform: p.banners, coupons: c.coupons },
    nextChangeAt: nextBoundary(now.getTime(), [...p.boundaries, ...c.boundaries]),
  };
}

/**
 * fetchHomeFeaturedOffers from shared entries: the location's platform offers and
 * coupons and the nearby stores' merchant banners are reused across customers;
 * the nearby list, first-order eligibility and coupon usage limits are read for
 * this request. Same banners, same order as the direct path.
 */
async function fetchHomeFeaturedOffersShared(
  params: Parameters<typeof fetchHomeFeaturedOffers>[0],
  version: string
): Promise<HomeBannerOffer[]> {
  const st = params.serviceType.toUpperCase();
  const geoInput = {
    livePincode: params.pincode,
    liveState: params.stateName,
    liveCity: params.cityName,
    latitude: params.latitude,
    longitude: params.longitude,
  };

  if (st === "RIDE" || st === "PARCEL") {
    const geo = await resolveGeoRefs(geoInput);
    const part = await getSharedFeaturedPart(`r:${st}:${keyHash(geo.refs ?? null)}:${version}`, () =>
      loadRideShared(st, geo.refs)
    );
    const coupons = await couponsStillUnderLimit(part.value.coupons);
    return mergeRideBanners(part.value.platform, coupons.map(couponBannerFromRow), params.limit);
  }

  const [nearby, geo] = await Promise.all([
    resolveNearbyStores(params.latitude, params.longitude, 30),
    resolveGeoRefs(geoInput),
  ]);
  const plat = await getSharedFeaturedPart(`p:${st}:${keyHash(geo.refs ?? null)}:${version}`, () =>
    loadFoodPlatformShared(params.serviceType, geo.refs)
  );
  // Merchant banners depend only on which stores are nearby (and their names), not on their order.
  const nearbyKey = keyHash(
    [...nearby].sort((a, b) => a.internalId - b.internalId).map((s) => [s.internalId, s.storeId, s.name])
  );
  const merch = await getSharedFeaturedPart(`m:${nearbyKey}:${version}`, () => fetchMerchantBannerOffersTimed(nearby));

  // Per customer: first-order free delivery eligibility, only when such a banner is on offer.
  const fdEligible = plat.value.candidates.some((c) => c.isFd)
    ? await customerEligibleForFirstOrderFreeDelivery(params.customerPk ?? null)
    : false;
  const nearbyInternal = new Set(nearby.map((s) => s.internalId));
  const storeByInternal = new Map(nearby.map((s) => [s.internalId, s]));
  const platformBanners: HomeBannerOffer[] = [];
  for (const c of plat.value.candidates) {
    if (c.isFd && !fdEligible) continue;
    const banner = platformBannerForRow(c, c.oSt, nearbyInternal, storeByInternal);
    if (banner) platformBanners.push(banner);
  }
  const coupons = await couponsStillUnderLimit(plat.value.coupons);
  return mergeHomeBanners(
    platformBanners,
    coupons.map(couponBannerFromRow),
    merch.value,
    params.serviceType,
    params.limit
  );
}

export async function offersRoutes(app: FastifyInstance) {
  // GET /v1/offers/store/:storeId
  app.get(
    "/store/:storeId",
    {
      schema: {
        description: "Active offers for a store — merchant offers + platform geo/global offers. No auth required.",
        params: z.object({ storeId: z.string().min(1) }),
        querystring: z.object({
          pincode:     z.string().optional(),
          state:       z.string().optional(),
          city:        z.string().optional(),
          lat:         z.coerce.number().optional(),
          lng:         z.coerce.number().optional(),
          serviceType: z.enum(PLATFORM_OFFER_CHECKOUT_SERVICE_TYPES).optional().default("FOOD"),
        }),
        response: {
          200: z.object({
            merchant_offers: z.array(z.object({
              id:                  z.number(),
              offer_id:            z.string().nullable(),
              title:               z.string(),
              offer_type:          z.string(),
              offer_sub_type:      z.string().nullable().optional(),
              coupon_code:         z.string().nullable(),
              auto_apply:          z.boolean(),
              label:               z.string(),
              sub_label:           z.string(),
              discount_percentage: z.number().nullable(),
              discount_value:      z.number().nullable(),
              max_discount_amount: z.number().nullable(),
              min_order_amount:    z.number().nullable(),
              buy_quantity:        z.number().nullable().optional(),
              get_quantity:        z.number().nullable().optional(),
              menu_item_ids:       z.array(z.string()).nullable().optional(),
              conditions_mode:     z.enum(["boost", "precision"]).nullable().optional(),
              display_surface:     z.enum(["item", "sheet", "both"]).optional(),
            })),
            platform_offers: z.array(z.object({
              id:           z.number(),
              name:         z.string().nullable(),
              offer_kind:   z.string(),
              label:        z.string(),
              sub_label:    z.string(),
              is_geo_bound: z.boolean(),
              coupon_code:  z.string().nullable().optional(),
              discount_type: z.string().nullable().optional(),
              value: z.number().nullable().optional(),
              max_discount_amount: z.number().nullable().optional(),
              min_order_amount: z.number().nullable().optional(),
            })),
          }),
          404: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const { storeId } = req.params as { storeId: string };
      const q = req.query as { pincode?: string; state?: string; city?: string; lat?: number; lng?: number; serviceType?: string };
      const pincode     = q.pincode?.trim() || null;
      const stateName   = q.state?.trim() || null;
      const cityName    = q.city?.trim() || null;
      const latitude    = q.lat ?? null;
      const longitude   = q.lng ?? null;
      const serviceType = q.serviceType ?? "FOOD";

      const storeInternalId = await resolveStoreInternalId(storeId);
      if (storeInternalId == null) {
        return reply.status(404).send({ error: "Store not found" });
      }

      const customerPk =
        req.auth?.role === "customer"
          ? await resolveCustomerPkForRequest(req.auth, req)
          : null;
      const [merchant_offers, platform_offers_raw] = [
        await fetchMerchantOffers(storeInternalId),
        await fetchPlatformOffers(
          pincode,
          serviceType,
          stateName,
          cityName,
          latitude,
          longitude,
          storeInternalId,
          customerPk
        ),
      ];

      let platform_offers = platform_offers_raw;
      if (customerPk != null && customerPk > 0) {
        const flashIds = platform_offers
          .filter((o) => String(o.offer_kind ?? "").toUpperCase() === "FLASH_SALE")
          .map((o) => o.id);
        if (flashIds.length > 0) {
          const used = await usedFoodFlashOfferIdsForCustomerStore(
            customerPk,
            storeInternalId,
            flashIds
          );
          if (used.size > 0) {
            platform_offers = platform_offers.filter((o) => !used.has(o.id));
          }
        }
      }

      return reply.send({ merchant_offers, platform_offers });
    }
  );

  const featuredOfferItem = z.object({
    id:              z.string(),
    store_id:        z.string(),
    store_name:      z.string().nullable(),
    title:           z.string(),
    sub:             z.string(),
    kind:            z.enum(["merchant", "platform"]),
    source_offer_id: z.number(),
    offer_type:            z.string().nullable().optional(),
    coupon_code:           z.string().nullable().optional(),
    min_order_amount:      z.number().nullable().optional(),
    max_discount_amount:   z.number().nullable().optional(),
    discount_percentage:   z.number().nullable().optional(),
    discount_value:        z.number().nullable().optional(),
    offer_image_url:       z.string().nullable().optional(),
    item_image_url:        z.string().nullable().optional(),
    item_image_urls:       z.array(z.string()).nullable().optional(),
    item_names:            z.array(z.string()).nullable().optional(),
    menu_item_ids:         z.array(z.string()).nullable().optional(),
    conditions_mode:       z.enum(["boost", "precision"]).nullable().optional(),
    valid_till:            z.string().nullable().optional(),
    vehicle_types:         z.array(z.string()).nullable().optional(),
    peak_slots:            z.array(z.string()).nullable().optional(),
    promo_type:            z.string().nullable().optional(),
    first_n_completed:     z.number().nullable().optional(),
    max_km:                z.number().nullable().optional(),
    auto_apply:            z.boolean().optional(),
    is_geo_bound:          z.boolean().optional(),
  });

  // GET /v1/offers/featured — home banners: active merchant + geo/platform store offers near customer
  app.get(
    "/featured",
    {
      schema: {
        description:
          "Active merchant and platform offers for the home promo carousel (location-scoped). Each item includes store_id for navigation.",
        querystring: z.object({
          pincode:     z.string().optional(),
          state:       z.string().optional(),
          city:        z.string().optional(),
          lat:         z.coerce.number().optional(),
          lng:         z.coerce.number().optional(),
          serviceType: z.enum(PLATFORM_OFFER_CHECKOUT_SERVICE_TYPES).optional().default("FOOD"),
          limit:       z.coerce.number().int().positive().max(12).optional().default(6),
        }),
        response: {
          200: z.object({
            offers: z.array(featuredOfferItem),
          }),
        },
      },
    },
    async (req, reply) => {
      const q = req.query as { pincode?: string; state?: string; city?: string; lat?: number; lng?: number; serviceType?: string; limit?: number };
      const pincode     = q.pincode?.trim() || null;
      const stateName   = q.state?.trim() || null;
      const cityName    = q.city?.trim() || null;
      const latitude    = q.lat ?? null;
      const longitude   = q.lng ?? null;
      const serviceType = q.serviceType ?? "FOOD";
      const limit       = Number(q.limit ?? 6);
      const customerPk =
        req.auth?.role === "customer"
          ? await resolveCustomerPkForRequest(req.auth, req)
          : null;

      const offers = await withDbSlot(
        () =>
          withSqlRetry(() =>
            fetchHomeFeaturedOffers({
              pincode,
              stateName,
              cityName,
              latitude,
              longitude,
              serviceType,
              limit,
              customerPk,
            })
          ),
        req
      );
      return reply.send({ offers });
    }
  );

  // GET /v1/offers/featured/batch?types=FOOD:6,GROCERY:3,PARCEL:3,RIDE:10 — several
  // `/featured` answers in one request (discovery rank 14). Each entry is exactly what
  // `/featured?serviceType=<type>&limit=<n>` returns for the same location and customer;
  // one customer lookup serves all. A type whose load fails is listed in `failed` (the
  // others still answer) so the client can retry that type alone.
  app.get(
    "/featured/batch",
    {
      schema: {
        description:
          "Several /v1/offers/featured answers (one per service type, each with its own limit) in one request.",
        querystring: z.object({
          types:       z.string().min(1).max(200),
          pincode:     z.string().optional(),
          state:       z.string().optional(),
          city:        z.string().optional(),
          lat:         z.coerce.number().optional(),
          lng:         z.coerce.number().optional(),
        }),
        response: {
          200: z.object({
            results: z.record(z.string(), z.array(featuredOfferItem)),
            failed: z.array(z.string()),
          }),
          400: z.object({ error: z.string() }),
        },
      },
    },
    async (req, reply) => {
      const q = req.query as { types: string; pincode?: string; state?: string; city?: string; lat?: number; lng?: number };
      const parsed = parseFeaturedBatchTypes(q.types);
      if (!parsed.ok) return reply.status(400).send({ error: parsed.error });
      const base = {
        pincode:   q.pincode?.trim() || null,
        stateName: q.state?.trim() || null,
        cityName:  q.city?.trim() || null,
        latitude:  q.lat ?? null,
        longitude: q.lng ?? null,
      };
      const customerPk =
        req.auth?.role === "customer"
          ? await resolveCustomerPkForRequest(req.auth, req)
          : null;
      const one = (e: { serviceType: string; limit: number }) =>
        withDbSlot(
          () =>
            withSqlRetry(() =>
              fetchHomeFeaturedOffers({ ...base, serviceType: e.serviceType, limit: e.limit, customerPk })
            ),
          req
        );
      // Each type takes its own DB slot, as separate requests would. When the request
      // already holds one (DATABASE_REQUEST_SLOTS=1), run them one after another so a
      // single slot never covers concurrent statements.
      const settled: PromiseSettledResult<HomeBannerOffer[]>[] = [];
      if (req.dbSlotHeld) {
        for (const e of parsed.entries) settled.push(...(await Promise.allSettled([one(e)])));
      } else {
        settled.push(...(await Promise.allSettled(parsed.entries.map(one))));
      }
      const results: Record<string, HomeBannerOffer[]> = {};
      const failed: string[] = [];
      parsed.entries.forEach((e, i) => {
        const r = settled[i]!;
        if (r.status === "fulfilled") results[e.serviceType] = r.value;
        else {
          failed.push(e.serviceType);
          req.log.warn({ serviceType: e.serviceType, err: (r.reason as Error)?.message }, "featured batch: one type failed");
        }
      });
      return reply.send({ results, failed });
    }
  );
}

/** Per-entry limit of `/featured/batch`: same default and cap as `/featured`. */
const FEATURED_BATCH_DEFAULT_LIMIT = 6;
const FEATURED_BATCH_MAX_LIMIT = 12;

/**
 * `types` for `/featured/batch`: comma-separated `TYPE` or `TYPE:limit`, types from
 * PLATFORM_OFFER_CHECKOUT_SERVICE_TYPES (case-insensitive), limit 1–12 (default 6, as
 * `/featured`). A repeated type is an error, not a silent pick.
 */
export function parseFeaturedBatchTypes(
  raw: string
):
  | { ok: true; entries: Array<{ serviceType: string; limit: number }> }
  | { ok: false; error: string } {
  const allowed = new Set<string>(PLATFORM_OFFER_CHECKOUT_SERVICE_TYPES);
  const entries: Array<{ serviceType: string; limit: number }> = [];
  for (const part of String(raw ?? "").split(",")) {
    const token = part.trim();
    if (!token) continue;
    const m = /^([A-Za-z_]+)(?::(\d{1,3}))?$/.exec(token);
    if (!m) return { ok: false, error: `bad entry: ${token.slice(0, 40)}` };
    const serviceType = m[1]!.toUpperCase();
    if (!allowed.has(serviceType)) return { ok: false, error: `unknown service type: ${serviceType}` };
    if (entries.some((e) => e.serviceType === serviceType)) {
      return { ok: false, error: `repeated service type: ${serviceType}` };
    }
    const limit = m[2] == null ? FEATURED_BATCH_DEFAULT_LIMIT : Number(m[2]);
    if (!Number.isInteger(limit) || limit < 1 || limit > FEATURED_BATCH_MAX_LIMIT) {
      return { ok: false, error: `limit must be 1-${FEATURED_BATCH_MAX_LIMIT}: ${token}` };
    }
    entries.push({ serviceType, limit });
  }
  if (entries.length === 0) return { ok: false, error: "types is empty" };
  return { ok: true, entries };
}
