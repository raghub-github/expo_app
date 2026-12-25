/**
 * Lightweight catalog autocomplete suggestions (smaller payload than full search).
 */

import { getSql } from "../../db/client.js";
import { normalizeSearchQuery } from "./searchNormalize.js";
import { suggestTypoCorrection } from "./searchTypo.js";
import { customerListStoreTypesForSql } from "./merchantStoreTypeFilters.js";
import { FOOD_TYPO_MAP } from "./searchTypo.js";
import { filterServiceableStoreIds } from "./searchServiceability.js";

export type SearchSuggestion = {
  type: "query" | "store" | "item";
  text: string;
  storeId?: string;
  itemId?: string;
};

const SUGGEST_MAX = 8;
/** Store suggestions per call (unchanged). */
const STORE_SUGGEST_MAX = 4;
/** The air ceiling search and the store lists use (merchant.service MAX_RADIUS_KM). */
const SUGGEST_MAX_RADIUS_KM = 15;

type SuggestStoreRow = {
  id: number;
  public_id: string;
  store_name: string | null;
  store_display_name: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  delivery_radius_km: number | string | null;
};

/**
 * Stores of the allowed types that deliver to (lat, lng): the same rule as location
 * search (straight-line distance within the store's delivery radius, capped at 15 km).
 */
async function serviceableSuggestStores(
  lat: number,
  lng: number,
  allowed: string[] | null
): Promise<SuggestStoreRow[]> {
  const pg = getSql();
  const latDelta = SUGGEST_MAX_RADIUS_KM / 111.32;
  const lngDelta = SUGGEST_MAX_RADIUS_KM / (111.32 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  const rows = (await pg`
    SELECT s.id, s.store_id AS public_id, s.store_name, s.store_display_name,
      s.latitude, s.longitude, s.delivery_radius_km
    FROM merchant_stores s
    WHERE s.is_active = true
      AND s.has_customer_visible_menu = true
      AND s.latitude BETWEEN ${lat - latDelta} AND ${lat + latDelta}
      AND s.longitude BETWEEN ${lng - lngDelta} AND ${lng + lngDelta}
      ${allowed == null ? pg`` : pg`AND upper(trim(s.store_type::text)) = ANY(${allowed}::text[])`}
    ORDER BY s.id
    LIMIT 500
  `) as unknown as SuggestStoreRow[];
  const served = filterServiceableStoreIds(
    rows.map((r) => ({ ...r, id: Number(r.id) })),
    lat,
    lng,
    SUGGEST_MAX_RADIUS_KM
  );
  return rows.filter((r) => served.has(Number(r.id)));
}

/** Name match and order as the SQL store query: exact name, then prefix, then contains. */
function matchStoresByName(rows: SuggestStoreRow[], normalized: string): Array<{ public_id: string; name: string }> {
  const ranked: Array<{ rank: number; public_id: string; name: string }> = [];
  for (const r of rows) {
    const names = [r.store_name, r.store_display_name].filter((n): n is string => Boolean(n)).map((n) => n.toLowerCase());
    if (!names.some((n) => n.includes(normalized))) continue;
    const name = r.store_display_name || r.store_name || "";
    const shown = name.toLowerCase();
    ranked.push({ rank: shown === normalized ? 0 : shown.startsWith(normalized) ? 1 : 2, public_id: r.public_id, name });
  }
  return ranked.sort((a, b) => a.rank - b.rank).slice(0, STORE_SUGGEST_MAX);
}

/**
 * Query expansions from typo map + top matching store/item names (ILIKE).
 * With lat/lng, only stores that deliver there (and their items) are suggested,
 * by the location search rule; without, every visible store of the type.
 */
export async function suggestCatalogSearch(params: {
  q: string;
  lat?: number;
  lng?: number;
  storeType?: string | null;
  limit?: number;
}): Promise<SearchSuggestion[]> {
  const { normalized, original } = normalizeSearchQuery(params.q);
  if (!normalized || normalized.length < 1) return [];

  const limit = Math.min(Math.max(params.limit ?? SUGGEST_MAX, 1), SUGGEST_MAX);
  const out: SearchSuggestion[] = [];
  const seen = new Set<string>();

  const push = (s: SearchSuggestion) => {
    const key = `${s.type}:${s.text.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(s);
  };

  const typo = suggestTypoCorrection(original);
  if (typo?.applied) {
    push({ type: "query", text: typo.correctedQuery });
  }

  // Prefix expansions from typo map values
  for (const canon of new Set(Object.values(FOOD_TYPO_MAP))) {
    if (canon.startsWith(normalized) && canon !== normalized) {
      push({ type: "query", text: canon });
    }
    if (out.length >= 3) break;
  }

  const allowed = customerListStoreTypesForSql(params.storeType ?? "FOOD");
  const pattern = `${normalized}%`;
  const contains = `%${normalized}%`;
  const pg = getSql();
  const hasGeo =
    params.lat != null &&
    params.lng != null &&
    Number.isFinite(params.lat) &&
    Number.isFinite(params.lng);

  try {
    // With a location: the serviceable stores first, then their items only.
    const served = hasGeo ? await serviceableSuggestStores(params.lat!, params.lng!, allowed) : null;
    if (served && served.length === 0) return out.slice(0, limit);
    const storeRows = served ? matchStoresByName(served, normalized) : await pg`
      SELECT
        s.store_id AS public_id,
        COALESCE(s.store_display_name, s.store_name) AS name
      FROM merchant_stores s
      WHERE s.is_active = true
        AND s.has_customer_visible_menu = true
        AND (
          s.store_name ILIKE ${pattern}
          OR s.store_display_name ILIKE ${pattern}
          OR s.store_name ILIKE ${contains}
          OR s.store_display_name ILIKE ${contains}
        )
        ${
          allowed == null
            ? pg``
            : pg`AND upper(trim(s.store_type::text)) = ANY(${allowed}::text[])`
        }
      ORDER BY
        CASE
          WHEN lower(COALESCE(s.store_display_name, s.store_name)) = ${normalized} THEN 0
          WHEN lower(COALESCE(s.store_display_name, s.store_name)) LIKE ${pattern} THEN 1
          ELSE 2
        END
      LIMIT ${STORE_SUGGEST_MAX}
    `;
    for (const r of (storeRows ?? []) as unknown as Array<{ public_id: string; name: string }>) {
      push({ type: "store", text: r.name, storeId: r.public_id });
      if (out.length >= limit) break;
    }

    if (out.length < limit) {
      const itemRows = await pg`
        SELECT m.item_id, m.item_name, s.store_id AS public_id
        FROM merchant_menu_items m
        INNER JOIN merchant_stores s ON s.id = m.store_id
        WHERE m.is_active = true
          AND m.in_stock = true
          AND s.is_active = true
          AND s.has_customer_visible_menu = true
          AND m.item_name ILIKE ${contains}
          ${
            served
              ? pg`AND m.store_id = ANY(${served.map((r) => Number(r.id))}::bigint[])`
              : allowed == null
                ? pg``
                : pg`AND upper(trim(s.store_type::text)) = ANY(${allowed}::text[])`
          }
        ORDER BY
          CASE WHEN lower(m.item_name) LIKE ${pattern} THEN 0 ELSE 1 END,
          m.item_name ASC
        LIMIT ${Math.max(2, limit - out.length)}
      `;
      for (const r of (itemRows ?? []) as unknown as Array<{
        item_id: string;
        item_name: string;
        public_id: string;
      }>) {
        push({
          type: "item",
          text: r.item_name,
          itemId: r.item_id,
          storeId: r.public_id,
        });
        if (out.length >= limit) break;
      }
    }
  } catch {
    // Suggest is best-effort; return what we have.
  }

  return out.slice(0, limit);
}
