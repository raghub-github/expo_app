/**
 * D-01 — store fields for the customer order detail and my-orders list, read straight from
 * PostgreSQL.
 *
 * `getStoresByIdsForOrder` (merchants module) reads the same columns through the Supabase Data API
 * (PostgREST over HTTPS). The order detail and list are the endpoints an open live-order screen
 * polls, so that was one extra HTTPS round trip to Supabase on every poll, outside the backend's
 * own database pool and query gate. This module reads the identical columns by primary key with one
 * indexed statement on the backend pool and maps them exactly as the merchants module does.
 *
 * Failure behaviour is unchanged: if the PostgreSQL read fails, the Data API read runs as before
 * (which itself returns an empty map on error). Kill switch ORDER_STORE_LOOKUP_PG=off restores the
 * Data API read for every call. No cache: store state (accepting orders) is read fresh each time.
 */
import { getSql } from "../../db/client.js";
import { getStoresByIdsForOrder, type StoreForOrder } from "../merchants/merchant.service.js";

export function orderStoreLookupPgEnabled(): boolean {
  const raw = (process.env.ORDER_STORE_LOOKUP_PG ?? "").trim().toLowerCase();
  return !(raw === "off" || raw === "false" || raw === "0");
}

type StoreRow = {
  id: number | string;
  parent_id: number | string | null;
  store_id: string | null;
  full_address: string | null;
  banner_url: string | null;
  store_name: string | null;
  store_display_name: string | null;
  latitude: number | string | null;
  longitude: number | string | null;
  is_accepting_orders: boolean | null;
  store_type: string | null;
};

/** Same mapping as merchants/merchant.service `mapStoreForOrderRow`. */
export function mapOrderStoreRow(row: Omit<StoreRow, "id">): StoreForOrder {
  return {
    parentId: row.parent_id != null ? Number(row.parent_id) : null,
    storeId: row.store_id ?? null,
    fullAddress: row.full_address ?? null,
    bannerUrl: row.banner_url ?? null,
    storeName: row.store_name ?? null,
    storeDisplayName: row.store_display_name ?? null,
    latitude: row.latitude != null ? Number(row.latitude) : null,
    longitude: row.longitude != null ? Number(row.longitude) : null,
    is_accepting_orders: row.is_accepting_orders === true,
    storeType: row.store_type ?? null,
  };
}

export type OrderStoreLookupDeps = {
  readPg?: (ids: number[]) => Promise<StoreRow[]>;
  readDataApi?: (ids: number[]) => Promise<Map<number, StoreForOrder>>;
};

async function readStoresPg(ids: number[]): Promise<StoreRow[]> {
  const sql = getSql();
  return (await sql`
    SELECT id, parent_id, store_id, full_address, banner_url, store_name, store_display_name,
           latitude, longitude, is_accepting_orders, store_type::text AS store_type
    FROM merchant_stores
    WHERE id = ANY(${ids}::bigint[])
  `) as unknown as StoreRow[];
}

export async function loadStoresForOrders(
  merchantStoreIds: number[],
  deps: OrderStoreLookupDeps = {},
): Promise<Map<number, StoreForOrder>> {
  const unique = [...new Set(merchantStoreIds.filter((id) => Number.isFinite(id) && id > 0))];
  const result = new Map<number, StoreForOrder>();
  if (unique.length === 0) return result;
  const readDataApi = deps.readDataApi ?? getStoresByIdsForOrder;
  if (!orderStoreLookupPgEnabled()) return readDataApi(unique);
  let rows: StoreRow[];
  try {
    rows = await (deps.readPg ?? readStoresPg)(unique);
  } catch {
    return readDataApi(unique);
  }
  for (const row of rows) {
    const id = Number(row.id);
    if (!Number.isFinite(id) || id < 1) continue;
    result.set(id, mapOrderStoreRow(row));
  }
  return result;
}

export async function loadStoreForOrder(
  merchantStoreId: number,
  deps: OrderStoreLookupDeps = {},
): Promise<StoreForOrder | null> {
  const map = await loadStoresForOrders([merchantStoreId], deps);
  return map.get(merchantStoreId) ?? null;
}
