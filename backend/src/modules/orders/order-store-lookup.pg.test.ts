/**
 * D-01 — the PostgreSQL store read used by the order detail and my-orders list, on REAL
 * PostgreSQL with the synthetic order fixtures (local development database only).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  cleanupOrderFixtures,
  createOrderFixtures,
  orderFixtureTables,
  type FixtureKind,
  type FixtureState,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const KINDS: FixtureKind[] = ["food", "grocery"];
const STATES: FixtureState[] = ["preparing"];
const skip = await pgTestSkip(URL_, orderFixtureTables({ kinds: KINDS, states: STATES }));

let sql: postgres.Sql;
let lockConn: postgres.ReservedSql | null = null;
let set: OrderFixtureSet | null = null;

before(async () => {
  if (skip) return;
  sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
  lockConn = await sql.reserve();
  await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:9",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  });
  delete process.env.ORDER_STORE_LOOKUP_PG;
  set = await createOrderFixtures(sql, { kinds: KINDS, states: STATES });
});

after(async () => {
  if (skip) return;
  try {
    const { resetDbPoolAsync } = await import("../../db/client.js");
    await resetDbPoolAsync().catch(() => undefined);
    if (set) await cleanupOrderFixtures(sql, set);
  } finally {
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 5 });
  }
});

test("store fields for orders come from PostgreSQL in one statement, mapped like the Data API", { skip }, async () => {
  const { loadStoresForOrders } = await import("./order-store-lookup.js");
  const pks = [set!.stores.food.pk, set!.stores.grocery.pk];
  const rows = await sql<Record<string, unknown>[]>`
    SELECT id, parent_id, store_id, full_address, banner_url, store_name, store_display_name,
           latitude, longitude, is_accepting_orders, store_type::text AS store_type
    FROM merchant_stores WHERE id = ANY(${pks}::bigint[])`;
  assert.equal(rows.length, 2);
  const map = await loadStoresForOrders([...pks, 2_000_000_000]);
  assert.equal(map.size, 2, "unknown ids are simply absent");
  for (const r of rows) {
    const got = map.get(Number(r.id));
    assert.ok(got);
    assert.equal(got.storeId, r.store_id);
    assert.equal(got.storeName, r.store_name);
    assert.equal(got.parentId, Number(r.parent_id));
    assert.equal(typeof got.latitude, "number");
    assert.equal(got.latitude, Number(r.latitude));
    assert.equal(got.longitude, Number(r.longitude));
    assert.equal(got.storeType, r.store_type);
    assert.equal(got.is_accepting_orders, r.is_accepting_orders === true);
  }
  assert.equal(map.get(set!.stores.food.pk)?.storeType, "RESTAURANT");
  assert.equal(map.get(set!.stores.grocery.pk)?.storeType, "GROCERY");
});
