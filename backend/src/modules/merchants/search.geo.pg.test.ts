/**
 * Customer search with a location, on REAL PostgreSQL.
 *
 * The location search now calls search_stores_nearby / search_dishes_nearby on
 * the Postgres pool (it went over REST) and no longer runs a second store-type
 * query: its serviceability query already keeps only the requested store types.
 * These tests pin both: a food search never shows a grocery store or its items
 * (and the other way round), and the rows read as the REST JSON did (numeric
 * ids and prices as numbers, so a price reads "120.5", not "120.50").
 *
 * Migration 0665 repairs both functions (they fail in production today on
 * missing columns); the last test puts the failing definitions back for a
 * moment and checks the search still answers from its other queries, as it
 * does in production now, and says so in the log.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table — and only writes synthetic rows it creates and
 * deletes itself. Skipped otherwise, and when the database has no
 * search_dishes_nearby function.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const drizzleFile = (name: string) => readFileSync(fileURLToPath(new URL(`../../../drizzle/${name}`, import.meta.url)), "utf8");

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `sg${Date.now().toString(36)}`;
// Open sea west of the Lakshadweep islands: no real or other synthetic store nearby.
const HOME = { lat: 8.4, lng: 71.2 };
// A word no real dish or store uses, so only the synthetic rows match.
const WORD = `zq${RUN}`;

describe("location search on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let M: typeof import("./merchant.service.js");
  let X: typeof import("./merchant-store-sql.js");
  let available = true;
  const ids = { parent: 0, food: 0, grocery: 0 };

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m,
      to_regprocedure('public.search_dishes_nearby(text, double precision, double precision, integer)') AS f`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    available = Boolean(marker[0]?.f);
    if (!available) return;
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      // No REST server here: a REST fallback would read as "no rows" and fail the tests.
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    M = await import("./merchant.service.js");
    X = await import("./merchant-store-sql.js");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMSG-${RUN}`}, 'SG parent', 'SG owner', ${`+9196${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    for (const [key, type, dlat] of [["food", "FOOD", 0.01], ["grocery", "GROCERY", 0.02]] as const) {
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, delivery_radius_km, store_type, onboarding_completed, approval_status, has_customer_visible_menu,
          is_active, is_available, is_accepting_orders)
        VALUES (${`GMSG-${RUN}-${key}`}, ${ids.parent}, ${`${WORD} ${key} house`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          ${HOME.lat + dlat}, ${HOME.lng}, 8, ${type}, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE)
        RETURNING id`;
      ids[key] = Number(s.id);
      await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
        VALUES (${ids[key]}, ${`${RUN}-${key}`}, ${`${WORD} ${key} special`}, 120.5, 120.5, 'APPROVED', TRUE)`;
    }
  });

  after(async () => {
    if (!sql) return;
    for (const s of [ids.food, ids.grocery]) {
      if (s) await sql`DELETE FROM merchant_menu_items WHERE store_id = ${s}`.catch(() => undefined);
    }
    if (ids.parent) await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined);
    if (M) {
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
    }
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("search functions on the pool read as the REST JSON did", async (t) => {
    if (!available) return t.skip("search_dishes_nearby is not in this database");
    const dishes = await X.callSearchDishesNearbySql({ q: WORD, lat: HOME.lat, lng: HOME.lng, lim: 10 });
    const mine = dishes.filter((d) => [ids.food, ids.grocery].includes(d.store_id as number));
    assert.equal(mine.length, 2, "both synthetic dishes found");
    for (const d of mine) {
      assert.equal(typeof d.store_id, "number");
      assert.equal(d.selling_price, 120.5);
      assert.equal(String(d.selling_price), "120.5");
      assert.equal(typeof d.distance_km, "number");
    }
    const stores = await X.callSearchStoresNearbySql({ q: WORD, lat: HOME.lat, lng: HOME.lng, lim: 10 });
    const myStores = stores.filter((s) => [ids.food, ids.grocery].includes(s.id as number));
    assert.equal(myStores.length, 2, "both synthetic stores found");
    for (const s of myStores) assert.equal(typeof s.id, "number");
  });

  test("a food search shows only the food store and its dish; a grocery search only the grocery's", async (t) => {
    if (!available) return t.skip("search_dishes_nearby is not in this database");
    for (const [storeType, want, other] of [
      ["FOOD", ids.food, ids.grocery],
      ["GROCERY", ids.grocery, ids.food],
    ] as const) {
      const r = await M.search({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType, limit: 20 });
      const storeIds = r.stores.map((s) => Number(s.id));
      const dishStores = r.dishes.map((d) => Number(d.store_id));
      assert.ok(storeIds.includes(want), `${storeType}: its store is listed`);
      assert.ok(dishStores.includes(want), `${storeType}: its dish is listed`);
      assert.ok(!storeIds.includes(other), `${storeType}: the other type's store is not listed`);
      assert.ok(!dishStores.includes(other), `${storeType}: the other type's dish is not listed`);
      const dish = r.dishes.find((d) => Number(d.store_id) === want)!;
      assert.equal(dish.selling_price, "120.5", "price text as before");
      const store = r.stores.find((s) => Number(s.id) === want) as { store_type?: string | null };
      assert.equal(store.store_type, storeType, "store type attached by the location query");
    }
  });

  test("with today's production definitions (before 0665) the search still answers from its other queries, and logs it", async (t) => {
    if (!available) return t.skip("search_dishes_nearby is not in this database");
    await sql.unsafe(drizzleFile("0665_search_functions_missing_columns_rollback.sql"));
    t.after(async () => {
      await sql.unsafe(drizzleFile("0665_search_functions_missing_columns.sql"));
    });
    const warnings: string[] = [];
    t.mock.method(console, "warn", (...a: unknown[]) => void warnings.push(a.map(String).join(" ")));
    const r = await M.search({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType: "FOOD", limit: 20 });
    assert.ok(r.stores.some((s) => Number(s.id) === ids.food), "the food store is still found by name");
    assert.ok(!r.stores.some((s) => Number(s.id) === ids.grocery), "type gate still applies");
    assert.equal(r.dishes.filter((d) => [ids.food, ids.grocery].includes(Number(d.store_id))).length, 0, "no dishes: the function fails");
    assert.ok(warnings.some((w) => w.includes("search_dishes_nearby failed (42703)")), "the failure is logged");
    assert.ok(warnings.some((w) => w.includes("search_stores_nearby failed (42703)")), "the failure is logged");
    const before = warnings.length;
    await M.search({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType: "FOOD", limit: 20 });
    assert.equal(warnings.length, before, "logged at most once per interval");
  });
});
