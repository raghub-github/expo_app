/**
 * D-01 — order detail / list store fields read from PostgreSQL, same shape as the Data API read,
 * Data API fallback on error, kill switch.
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

Object.assign(process.env, {
  NODE_ENV: process.env.NODE_ENV ?? "test",
  DATABASE_URL: process.env.DATABASE_URL ?? "postgres://u:p@127.0.0.1:9/none",
  SUPABASE_URL: process.env.SUPABASE_URL ?? "http://127.0.0.1:9",
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "dev-placeholder-service",
  SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET ?? "dev-jwt-secret-for-local-tests-only-0123456789",
});

const { loadStoresForOrders, loadStoreForOrder, mapOrderStoreRow } = await import("./order-store-lookup.js");

afterEach(() => {
  delete process.env.ORDER_STORE_LOOKUP_PG;
});

// What postgres.js returns: int8 and numeric as strings.
const pgRow = {
  id: "41",
  parent_id: "7",
  store_id: "GMMS0041",
  full_address: "Synthetic Road 1",
  banner_url: "https://example.invalid/b.webp",
  store_name: "Fixture Store",
  store_display_name: "Fixture",
  latitude: "22.5726000",
  longitude: "88.3639000",
  is_accepting_orders: true,
  store_type: "RESTAURANT",
};

// What the Data API path produces for the same row (merchants module mapping).
const dataApiShape = {
  parentId: 7,
  storeId: "GMMS0041",
  fullAddress: "Synthetic Road 1",
  bannerUrl: "https://example.invalid/b.webp",
  storeName: "Fixture Store",
  storeDisplayName: "Fixture",
  latitude: 22.5726,
  longitude: 88.3639,
  is_accepting_orders: true,
  storeType: "RESTAURANT",
};

test("PostgreSQL rows map to exactly the Data API shape", async () => {
  const calls: number[][] = [];
  const map = await loadStoresForOrders([41, 41, 0, -3, Number.NaN], {
    readPg: async (ids) => {
      calls.push(ids);
      return [pgRow];
    },
    readDataApi: async () => {
      throw new Error("Data API must not be called");
    },
  });
  assert.deepEqual(calls, [[41]], "ids deduplicated and filtered, one statement");
  assert.deepEqual(map.get(41), dataApiShape);
  assert.deepEqual(mapOrderStoreRow({ ...pgRow, parent_id: null, latitude: null, longitude: null, is_accepting_orders: null }), {
    ...dataApiShape,
    parentId: null,
    latitude: null,
    longitude: null,
    is_accepting_orders: false,
  });
});

test("a PostgreSQL failure falls back to the Data API read (behaviour before D-01)", async () => {
  const fallback = new Map([[41, dataApiShape]]);
  const store = await loadStoreForOrder(41, {
    readPg: async () => {
      throw new Error("connection refused");
    },
    readDataApi: async (ids) => {
      assert.deepEqual(ids, [41]);
      return fallback;
    },
  });
  assert.deepEqual(store, dataApiShape);
});

test("kill switch ORDER_STORE_LOOKUP_PG=off uses the Data API only", async () => {
  process.env.ORDER_STORE_LOOKUP_PG = "off";
  let pgCalled = false;
  const map = await loadStoresForOrders([41], {
    readPg: async () => {
      pgCalled = true;
      return [pgRow];
    },
    readDataApi: async () => new Map([[41, dataApiShape]]),
  });
  assert.equal(pgCalled, false);
  assert.deepEqual(map.get(41), dataApiShape);
});

test("no ids: no read at all; unknown id: null", async () => {
  const none = await loadStoresForOrders([], {
    readPg: async () => assert.fail("no read expected"),
    readDataApi: async () => assert.fail("no read expected"),
  });
  assert.equal(none.size, 0);
  const missing = await loadStoreForOrder(99, { readPg: async () => [], readDataApi: async () => new Map() });
  assert.equal(missing, null);
});
