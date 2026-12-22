/**
 * Direct-SQL reads of `merchant_stores` for customer hot paths (store list, nearby list, menu).
 *
 * These used to go through Supabase REST (PostgREST). From the API host each REST call costs
 * several hundred ms more than a query on the already-warm Postgres pool, and the menu path
 * made up to five of them in sequence. The helpers here return rows in exactly the JSON shape
 * PostgREST produced, so callers do not change:
 *   - bigint ids          → JS number   (postgres.js would return a string)
 *   - numeric columns     → JS number   (postgres.js would return a string)
 *   - timestamptz columns → PostgREST's ISO-8601 string, via to_json() in the SELECT
 *   - enums / text / text[] / boolean / integer → unchanged
 */
import { getSql } from "../../db/client.js";

/** bigint + numeric columns PostgREST serialised as JSON numbers. */
const NUMBER_KEYS = new Set([
  "id",
  "parent_id",
  "latitude",
  "longitude",
  "packaging_charge_amount",
  "delivery_charge_per_km",
  "delivery_radius_km",
]);

/**
 * Convert a postgres.js row into the PostgREST JSON shape (see file comment). Pure; exported
 * for tests.
 */
export function toRestShape<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) {
      out[key] = Number.isNaN(value.getTime()) ? null : value.toISOString();
    } else if (NUMBER_KEYS.has(key) && value != null && typeof value !== "number") {
      const n = Number(value);
      out[key] = Number.isFinite(n) ? n : null;
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

/** timestamptz columns: rendered by Postgres' own JSON encoder, exactly as PostgREST did. */
const TIMESTAMPTZ_COLUMNS = new Set([
  "created_at",
  "next_open_at",
  "next_close_at",
  "live_status_updated_at",
]);

/**
 * SELECT list for constant column names. timestamptz columns go through `to_json(col) #>> '{}'`
 * so they read "2026-12-19T18:29:00+00:00" — the same string PostgREST returned — instead of
 * the driver's text form ("2026-12-19 18:29:00+00") or a Date.
 */
export function restShapedSelectList(columns: readonly string[]): string {
  return columns
    .map((c) => {
      if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`invalid column name: ${c}`);
      return TIMESTAMPTZ_COLUMNS.has(c) ? `to_json("${c}") #>> '{}' AS "${c}"` : `"${c}"`;
    })
    .join(", ");
}

/** Columns returned by `getStoreByStoreId` (unchanged from the REST select). */
export const STORE_DETAIL_COLUMNS = [
  "id",
  "store_id",
  "store_name",
  "store_display_name",
  "store_description",
  "full_address",
  "postal_code",
  "banner_url",
  "banner_video_url",
  "gallery_images",
  "cuisine_types",
  "city",
  "latitude",
  "longitude",
  "operational_status",
  "avg_preparation_time_minutes",
  "is_active",
  "is_available",
  "is_accepting_orders",
  "status",
  "created_at",
  "parent_id",
  "packaging_charge_amount",
  "delivery_charge_per_km",
  "delivery_radius_km",
  "store_phones",
  "has_customer_visible_menu",
  "store_type",
  "public_slug",
] as const;

/**
 * Store row by public store code, falling back to the public slug (same precedence as the
 * REST version: an exact store_id match wins). Returns null when neither matches.
 * Throws on database errors — callers decide whether to fall back.
 */
export async function selectStoreRowByPublicIdSql(
  id: string
): Promise<Record<string, unknown> | null> {
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT ${pg.unsafe(restShapedSelectList(STORE_DETAIL_COLUMNS))}
    FROM merchant_stores
    WHERE store_id = ${id} OR public_slug = ${id}
    ORDER BY (store_id = ${id}) DESC
    LIMIT 1
  `;
  const row = rows[0];
  return row ? toRestShape(row) : null;
}

/** Columns read by the home "nearby stores" engine (unchanged from the REST select). */
export const NEARBY_BASE_COLUMNS = [
  "id",
  "store_id",
  "store_name",
  "store_display_name",
  "full_address",
  "latitude",
  "longitude",
  "delivery_radius_km",
  "status",
  "is_active",
  "is_available",
  "is_accepting_orders",
  "operational_status",
  "live_schedule_phase",
  "next_open_at",
  "next_close_at",
  "manual_override_active",
  "live_status_updated_at",
] as const;

/** Active stores inside a lat/lng box (uses merchant_stores_location_idx). */
export async function selectActiveStoresInBoxSql(box: {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  limit: number;
}): Promise<Record<string, unknown>[]> {
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT ${pg.unsafe(restShapedSelectList(NEARBY_BASE_COLUMNS))}
    FROM merchant_stores
    WHERE status = 'ACTIVE'
      AND is_active = TRUE
      AND latitude BETWEEN ${box.minLat} AND ${box.maxLat}
      AND longitude BETWEEN ${box.minLng} AND ${box.maxLng}
    LIMIT ${box.limit}
  `;
  return rows.map((r) => toRestShape(r));
}

/** Card media + schedule columns for the Food list (unchanged from the REST select). */
export const LIST_MEDIA_COLUMNS = [
  "id",
  "banner_url",
  "gallery_images",
  "packaging_charge_amount",
  "live_schedule_phase",
  "next_open_at",
  "next_close_at",
  "manual_override_active",
  "store_type",
  "delivery_radius_km",
] as const;

export async function selectStoreListMediaSql(
  storeIds: number[]
): Promise<Record<string, unknown>[]> {
  if (storeIds.length === 0) return [];
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT ${pg.unsafe(restShapedSelectList(LIST_MEDIA_COLUMNS))}
    FROM merchant_stores
    WHERE id = ANY(${storeIds}::bigint[])
  `;
  return rows.map((r) => toRestShape(r));
}

/**
 * `get_nearby_merchant_stores` RPC called on the Postgres pool instead of over REST.
 * The function returns double precision / integer / text / text[] / boolean / bigint columns;
 * only the bigint ids need converting to match the REST JSON.
 */
export async function callNearbyMerchantStoresSql(args: {
  lat: number;
  lng: number;
  radiusKm: number;
  maxLimit: number;
}): Promise<Record<string, unknown>[]> {
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT * FROM public.get_nearby_merchant_stores(
      ${args.lat}::double precision,
      ${args.lng}::double precision,
      ${args.radiusKm}::double precision,
      ${args.maxLimit}::integer,
      FALSE
    )
  `;
  return rows.map((r) => toRestShape(r));
}

/** A numeric column as the REST JSON gave it: a number (bigint and numeric come back as strings here). */
function restNumber(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * `search_stores_nearby` on the Postgres pool instead of over REST. Rows as the REST
 * JSON had them: `id` (bigint) as a number; the double precision columns already are.
 */
export async function callSearchStoresNearbySql(args: {
  q: string;
  lat: number;
  lng: number;
  lim: number;
}): Promise<Record<string, unknown>[]> {
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT * FROM public.search_stores_nearby(
      ${args.q}::text,
      ${args.lat}::double precision,
      ${args.lng}::double precision,
      ${args.lim}::integer
    )
  `;
  return rows.map((r) => ({ ...r, id: restNumber(r.id) }));
}

/**
 * `search_dishes_nearby` on the Postgres pool instead of over REST. Rows as the REST
 * JSON had them: `store_id` (bigint) and `selling_price` (numeric) as numbers, so
 * `String(selling_price)` reads "120", not the driver's "120.00".
 */
export async function callSearchDishesNearbySql(args: {
  q: string;
  lat: number;
  lng: number;
  lim: number;
}): Promise<Record<string, unknown>[]> {
  const pg = getSql();
  const rows = await pg<Record<string, unknown>[]>`
    SELECT * FROM public.search_dishes_nearby(
      ${args.q}::text,
      ${args.lat}::double precision,
      ${args.lng}::double precision,
      ${args.lim}::integer
    )
  `;
  return rows.map((r) => ({ ...r, store_id: restNumber(r.store_id), selling_price: restNumber(r.selling_price) }));
}

/**
 * Short-lived memo for read paths that look up the same store several times while building one
 * response (menu: version check, menu, live status). Keyed by the public id; 2 s TTL; also
 * coalesces concurrent lookups. Not for order placement or billing.
 */
const STORE_MEMO_TTL_MS = 2_000;
const storeMemo = new Map<string, { at: number; value: Promise<Record<string, unknown> | null> }>();

export function memoStoreRow(
  id: string,
  load: () => Promise<Record<string, unknown> | null>
): Promise<Record<string, unknown> | null> {
  const now = Date.now();
  const hit = storeMemo.get(id);
  if (hit && now - hit.at < STORE_MEMO_TTL_MS) return hit.value;
  const value = load().catch((err) => {
    storeMemo.delete(id);
    throw err;
  });
  storeMemo.set(id, { at: now, value });
  if (storeMemo.size > 500) {
    for (const [k, v] of storeMemo) {
      if (now - v.at >= STORE_MEMO_TTL_MS) storeMemo.delete(k);
    }
  }
  return value;
}

/** Test helper. */
export function __resetStoreMemo(): void {
  storeMemo.clear();
}
