import { createHash } from "node:crypto";
import { getOrLoad } from "@gatimitra/redis";
import { getSql } from "../../db/client.js";
import {
  getCustomerVisibleApprovalExpr,
  getCustomerVisibleItemImageExpr,
} from "../../lib/customer-menu-item-visibility.js";
import { haversineDistanceKm } from "../distance/distance.service.js";
import { effectiveServiceRadiusKm } from "./merchant.service.js";
import { toAbsoluteClientMediaUrl } from "../../utils/publicAttachmentUrl.js";

const GLOBAL_LIST_RADIUS_KM = 15;
const MAX_CATEGORIES = 24;
const KM_PER_DEGREE_LAT = 111.32;
/** Grocery stores read per request (nearest first when a location is given). */
const MAX_GEO_STORES = 80;
const MAX_EXPLICIT_STORES = 40;

export type GroceryHomeMenuCategory = {
  id: string;
  name: string;
  slug: string;
  imageUrl: string | null;
};

function menuCategorySlug(name: string): string {
  return `mcat--${encodeURIComponent(name.trim())}`;
}

function validCoord(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

function normalizeCategoryKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/* ------------------------------------------------------------------------- */
/* Shared entry: categories for an exact set of stores at their menu versions  */
/* ------------------------------------------------------------------------- */

/**
 * The chips depend only on WHICH stores qualify (decided per request from the
 * stores' own rows: type, visibility, veg, air distance) and on those stores'
 * items, categories and photos. The latter are versioned per store by migration
 * 0666 (store_menu_config_versions: every insert, update and delete, whoever
 * writes). So the answer is shared, across customers and locations, per
 * (store set, versions) — no coordinates and nothing per customer in the key.
 * Without 0666 nothing is shared. Kill switch GROCERY_CATEGORIES_CACHE=off;
 * Redis L2 only with GROCERY_CATEGORIES_REDIS=true (and REDIS_CACHE_ENABLED).
 */
export function groceryCategoriesCacheEnabled(): boolean {
  const v = (process.env.GROCERY_CATEGORIES_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

/**
 * GROCERY_CATEGORIES_NEAREST_FIRST=true reads the nearest MAX_GEO_STORES candidates inside
 * a box around the 15 km cap. Unset (the default) keeps the previous read: any
 * MAX_GEO_STORES active grocery stores, in no particular order. The two answers are the
 * same while at most MAX_GEO_STORES grocery stores match; past that, the previous read can
 * leave out nearby stores (owner question Q6, docs/redis-integration/WAVE3_DISCOVERY.md §9).
 * The air-radius gate after the read is the same either way.
 */
export function groceryCategoriesNearestFirst(): boolean {
  const v = (process.env.GROCERY_CATEGORIES_NEAREST_FIRST ?? "").trim().toLowerCase();
  return v === "true" || v === "1" || v === "on";
}

function groceryCategoriesTtlMs(): number {
  const raw = Number((process.env.GROCERY_CATEGORIES_CACHE_TTL_MS ?? "").trim() || NaN);
  return Number.isFinite(raw) ? Math.min(3_600_000, Math.max(1_000, Math.floor(raw))) : 300_000;
}

const GROCERY_CATEGORIES_SCHEMA = 1;
const VERSION_TABLE_RECHECK_MS = 60_000;
let versionsMissingUntil = 0;
const stats = { loads: 0, bypass: 0 };

export function groceryCategoriesStats(): typeof stats {
  return { ...stats };
}

export function __resetGroceryCategoriesForTests(): void {
  versionsMissingUntil = 0;
  stats.loads = 0;
  stats.bypass = 0;
}

function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

/**
 * Degrees box holding every point within `km` of (lat, lng); null where a box
 * would wrap the antimeridian or reach a pole (then no box is applied).
 */
export function boundingBoxDegrees(
  lat: number,
  lng: number,
  km: number
): { minLat: number; maxLat: number; minLng: number; maxLng: number } | null {
  const dLat = km / KM_PER_DEGREE_LAT;
  const cos = Math.cos((lat * Math.PI) / 180);
  if (!(cos > 0.01) || Math.abs(lat) + dLat >= 89.9) return null;
  // Haversine on a 6371 km sphere vs 111.32 km/degree: pad 1 % so the box is a strict superset.
  const dLng = (km / (KM_PER_DEGREE_LAT * cos)) * 1.01;
  const padLat = dLat * 1.01;
  if (lng - dLng < -180 || lng + dLng > 180) return null;
  return { minLat: lat - padLat, maxLat: lat + padLat, minLng: lng - dLng, maxLng: lng + dLng };
}

type StoreRow = {
  id: number;
  public_id: string;
  latitude: number | string | null;
  longitude: number | string | null;
  delivery_radius_km: number | string | null;
  config_version: string | null;
};

/** Candidate grocery stores, with each store's menu version when `withVersions`. One statement. */
async function loadGroceryStores(
  input: { explicitIds: string[]; lat: number | null; lng: number | null; vegMode: boolean },
  withVersions: boolean
): Promise<StoreRow[]> {
  const pg = getSql();
  const version = withVersions
    ? pg`(SELECT (EXTRACT(EPOCH FROM v.changed_at) * 1000)::bigint::text
          FROM store_menu_config_versions v WHERE v.store_id = s.id)`
    : pg`NULL::text`;
  if (input.explicitIds.length > 0) {
    return pg<StoreRow[]>`
      SELECT s.id, s.store_id AS public_id, s.latitude, s.longitude, s.delivery_radius_km, ${version} AS config_version
      FROM merchant_stores s
      WHERE s.is_active = true
        AND s.has_customer_visible_menu = true
        AND upper(trim(s.store_type::text)) = 'GROCERY'
        AND s.store_id = ANY(${input.explicitIds}::text[])
        ${input.vegMode ? pg`AND s.is_pure_veg = true` : pg``}
      LIMIT ${MAX_EXPLICIT_STORES}
    `;
  }
  if (!groceryCategoriesNearestFirst()) {
    // The previous read (default): no order, so past MAX_GEO_STORES matches the set is arbitrary.
    return pg<StoreRow[]>`
      SELECT s.id, s.store_id AS public_id, s.latitude, s.longitude, s.delivery_radius_km, ${version} AS config_version
      FROM merchant_stores s
      WHERE s.is_active = true
        AND s.has_customer_visible_menu = true
        AND upper(trim(s.store_type::text)) = 'GROCERY'
        ${input.vegMode ? pg`AND s.is_pure_veg = true` : pg``}
      LIMIT ${MAX_GEO_STORES}
    `;
  }
  const lat = input.lat!;
  const lng = input.lng!;
  // Only stores that can be within the 15 km cap; nearest first, so the row
  // limit can never drop a nearby store in favour of a far one.
  const box = boundingBoxDegrees(lat, lng, GLOBAL_LIST_RADIUS_KM);
  const cos = Math.cos((lat * Math.PI) / 180);
  return pg<StoreRow[]>`
    SELECT s.id, s.store_id AS public_id, s.latitude, s.longitude, s.delivery_radius_km, ${version} AS config_version
    FROM merchant_stores s
    WHERE s.is_active = true
      AND s.has_customer_visible_menu = true
      AND upper(trim(s.store_type::text)) = 'GROCERY'
      ${input.vegMode ? pg`AND s.is_pure_veg = true` : pg``}
      ${
        box
          ? pg`AND s.latitude BETWEEN ${box.minLat} AND ${box.maxLat}
               AND s.longitude BETWEEN ${box.minLng} AND ${box.maxLng}`
          : pg``
      }
    ORDER BY power(s.latitude - ${lat}, 2) + power((s.longitude - ${lng}) * ${cos}, 2) ASC NULLS LAST, s.id
    LIMIT ${MAX_GEO_STORES}
  `;
}

/**
 * Nearby grocery stores → menu categories from store menus.
 * De-duped by normalized category name across stores.
 * Category image: first visible item image in that category, else category_image_url.
 */
export async function listGroceryHomeMenuCategories(params: {
  lat?: number | null;
  lng?: number | null;
  vegMode?: boolean;
  storeIds?: string[];
}): Promise<GroceryHomeMenuCategory[]> {
  const vegMode = params.vegMode === true;
  const hasGeo = validCoord(params.lat ?? NaN, params.lng ?? NaN);
  const lat = hasGeo ? params.lat! : null;
  const lng = hasGeo ? params.lng! : null;

  const explicitIds = (params.storeIds ?? [])
    .map((id) => id.trim())
    .filter((id) => id.length > 0);

  if (explicitIds.length === 0 && !(hasGeo && lat != null && lng != null)) return [];

  const input = { explicitIds, lat, lng, vegMode };
  let withVersions = groceryCategoriesCacheEnabled() && Date.now() >= versionsMissingUntil;
  let storeRows: StoreRow[];
  try {
    storeRows = await loadGroceryStores(input, withVersions);
  } catch (err) {
    if (!withVersions || !isMissingTable(err)) throw err;
    // Migration 0666 not applied: nothing is shared (re-checked every minute).
    versionsMissingUntil = Date.now() + VERSION_TABLE_RECHECK_MS;
    withVersions = false;
    storeRows = await loadGroceryStores(input, false);
  }

  const nearby: { pk: number; version: string }[] = [];
  const clientCuratedStores = explicitIds.length > 0;

  for (const row of storeRows ?? []) {
    const entry = { pk: Number(row.id), version: String(row.config_version ?? "0") };
    if (clientCuratedStores) {
      nearby.push(entry);
      continue;
    }
    if (!hasGeo || lat == null || lng == null) {
      nearby.push(entry);
      continue;
    }
    const slat = Number(row.latitude);
    const slng = Number(row.longitude);
    if (!validCoord(slat, slng)) continue;
    const distanceKm = haversineDistanceKm({ lat, lng }, { lat: slat, lng: slng });
    const storeRadius = (() => {
      const raw = row.delivery_radius_km;
      const n = typeof raw === "number" ? raw : Number(raw);
      return Number.isFinite(n) && n > 0 ? n : null;
    })();
    if (distanceKm <= effectiveServiceRadiusKm(GLOBAL_LIST_RADIUS_KM, storeRadius)) {
      nearby.push(entry);
    }
  }

  if (nearby.length === 0) return [];
  const nearbyStorePks = nearby.map((s) => s.pk);
  if (!withVersions) {
    stats.bypass += 1;
    return buildGroceryHomeCategories(nearbyStorePks);
  }

  // A store with no version row has had no menu write since 0666: version "0".
  const keyParts = [...nearby].sort((a, b) => a.pk - b.pk).map((s) => `${s.pk}@${s.version}`);
  const key = `gcat:${createHash("sha256").update(keyParts.join(",")).digest("hex").slice(0, 32)}`;
  const ttlMs = groceryCategoriesTtlMs();
  const shared = await getOrLoad<GroceryHomeMenuCategory[]>(
    key,
    async () => {
      stats.loads += 1;
      return buildGroceryHomeCategories(nearbyStorePks);
    },
    {
      ttlSec: Math.max(1, Math.ceil(ttlMs / 1000)),
      l1TtlMs: ttlMs,
      family: "grocery-categories",
      schema: GROCERY_CATEGORIES_SCHEMA,
      redis: (process.env.GROCERY_CATEGORIES_REDIS ?? "").trim().toLowerCase() === "true",
      clone: true,
    }
  );
  return shared ?? buildGroceryHomeCategories(nearbyStorePks);
}

/** The chips for these stores (any order). Three statements (four when no item qualifies). */
async function buildGroceryHomeCategories(nearbyStorePks: number[]): Promise<GroceryHomeMenuCategory[]> {
  const pg = getSql();
  const approval = getCustomerVisibleApprovalExpr(pg, "m");
  const visibleImage = getCustomerVisibleItemImageExpr(pg, "m");

  type CatRow = {
    category_name: string;
    item_image_url: string | null;
    category_image_url: string | null;
    display_order: number | null;
    item_id: number;
  };

  const catRows = await pg<CatRow[]>`
    SELECT
      trim(c.category_name) AS category_name,
      ${visibleImage} AS item_image_url,
      NULLIF(trim(c.category_image_url), '') AS category_image_url,
      c.display_order,
      m.id AS item_id
    FROM merchant_menu_items m
    INNER JOIN merchant_menu_categories c
      ON c.id = m.category_id
      AND c.store_id = m.store_id
    WHERE m.store_id = ANY(${nearbyStorePks}::bigint[])
      AND COALESCE(m.is_deleted, FALSE) = FALSE
      AND COALESCE(c.is_deleted, FALSE) = FALSE
      AND m.is_active = TRUE
      AND COALESCE(c.is_active, TRUE) = TRUE
      AND COALESCE(m.is_locked_by_plan, FALSE) = FALSE
      AND ${approval}
      AND trim(c.category_name) <> ''
    ORDER BY c.display_order NULLS LAST, lower(trim(c.category_name)), m.id
    LIMIT 500
  `;

  type CategoryOnlyRow = {
    category_name: string;
    category_image_url: string | null;
    display_order: number | null;
  };

  const categoryOnlyRows = await pg<CategoryOnlyRow[]>`
    SELECT
      trim(c.category_name) AS category_name,
      NULLIF(trim(c.category_image_url), '') AS category_image_url,
      c.display_order
    FROM merchant_menu_categories c
    WHERE c.store_id = ANY(${nearbyStorePks}::bigint[])
      AND COALESCE(c.is_deleted, FALSE) = FALSE
      AND COALESCE(c.is_active, TRUE) = TRUE
      AND trim(c.category_name) <> ''
    ORDER BY c.display_order NULLS LAST, lower(trim(c.category_name))
    LIMIT 120
  `;

  type RelaxedCatRow = {
    category_name: string;
    item_image_url: string | null;
    display_order: number | null;
    item_id: number;
  };

  const relaxedCatRows =
    (catRows?.length ?? 0) > 0
      ? []
      : await pg<RelaxedCatRow[]>`
          SELECT
            trim(c.category_name) AS category_name,
            ${visibleImage} AS item_image_url,
            c.display_order,
            m.id AS item_id
          FROM merchant_menu_items m
          INNER JOIN merchant_menu_categories c
            ON c.id = m.category_id
            AND c.store_id = m.store_id
          WHERE m.store_id = ANY(${nearbyStorePks}::bigint[])
            AND COALESCE(m.is_deleted, FALSE) = FALSE
            AND COALESCE(c.is_deleted, FALSE) = FALSE
            AND m.is_active = TRUE
            AND COALESCE(c.is_active, TRUE) = TRUE
            AND trim(c.category_name) <> ''
          ORDER BY c.display_order NULLS LAST, lower(trim(c.category_name)), m.id
          LIMIT 500
        `;

  type Acc = {
    name: string;
    displayOrder: number;
    itemImageUrl: string | null;
    categoryImageUrl: string | null;
  };

  const byKey = new Map<string, Acc>();

  for (const row of catRows ?? []) {
    const name = String(row.category_name ?? "").trim();
    if (!name) continue;
    const key = normalizeCategoryKey(name);
    const displayOrder =
      row.display_order != null && Number.isFinite(Number(row.display_order))
        ? Number(row.display_order)
        : 9999;
    const itemImg = row.item_image_url?.trim() || null;
    const catImg = row.category_image_url?.trim() || null;

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        name,
        displayOrder,
        itemImageUrl: itemImg,
        categoryImageUrl: catImg,
      });
      continue;
    }

    if (existing.displayOrder > displayOrder) {
      existing.displayOrder = displayOrder;
      existing.name = name;
    }
    if (!existing.itemImageUrl && itemImg) {
      existing.itemImageUrl = itemImg;
    }
    if (!existing.categoryImageUrl && catImg) {
      existing.categoryImageUrl = catImg;
    }
  }

  for (const row of relaxedCatRows ?? []) {
    const name = String(row.category_name ?? "").trim();
    if (!name) continue;
    const key = normalizeCategoryKey(name);
    if (byKey.has(key)) continue;
    const displayOrder =
      row.display_order != null && Number.isFinite(Number(row.display_order))
        ? Number(row.display_order)
        : 9999;
    const itemImg = row.item_image_url?.trim() || null;
    byKey.set(key, {
      name,
      displayOrder,
      itemImageUrl: itemImg,
      categoryImageUrl: null,
    });
  }

  for (const row of categoryOnlyRows ?? []) {
    const name = String(row.category_name ?? "").trim();
    if (!name) continue;
    const key = normalizeCategoryKey(name);
    if (byKey.has(key)) continue;
    const displayOrder =
      row.display_order != null && Number.isFinite(Number(row.display_order))
        ? Number(row.display_order)
        : 9999;
    const catImg = row.category_image_url?.trim() || null;
    byKey.set(key, {
      name,
      displayOrder,
      itemImageUrl: null,
      categoryImageUrl: catImg,
    });
  }

  const out: GroceryHomeMenuCategory[] = [];

  for (const entry of byKey.values()) {
    const rawImage = entry.itemImageUrl || entry.categoryImageUrl || "";
    const imageUrl = rawImage
      ? (toAbsoluteClientMediaUrl(rawImage) ?? rawImage)
      : null;

    out.push({
      id: menuCategorySlug(entry.name),
      name: entry.name,
      slug: menuCategorySlug(entry.name),
      imageUrl,
    });
  }

  out.sort(
    (a, b) => {
      const aOrder = byKey.get(normalizeCategoryKey(a.name))?.displayOrder ?? 9999;
      const bOrder = byKey.get(normalizeCategoryKey(b.name))?.displayOrder ?? 9999;
      if (aOrder !== bOrder) return aOrder - bOrder;
      return a.name.localeCompare(b.name);
    }
  );

  return out.slice(0, MAX_CATEGORIES);
}

export { menuCategorySlug };
