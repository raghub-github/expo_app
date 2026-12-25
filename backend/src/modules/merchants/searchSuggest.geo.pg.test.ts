/**
 * Search suggestions with a location, on REAL PostgreSQL.
 *
 * With a location, suggestions name only stores that deliver there (and their
 * items), by the location search rule: straight-line distance within the store's
 * delivery radius, capped at 15 km, and the requested store types. Without a
 * location they are unchanged: every visible store of the type.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table — and only writes synthetic rows it creates and
 * deletes itself.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `ss${Date.now().toString(36)}`;
// Open sea west of the Lakshadweep islands: no real or other synthetic store nearby.
const HOME = { lat: 8.7, lng: 70.9 };
const WORD = `zq${RUN}`;

type Key = "exact" | "near" | "far" | "short" | "grocer";
const STORES: Array<{ key: Key; name: string; type: string; dlat: number; radius: number }> = [
  { key: "exact", name: WORD, type: "FOOD", dlat: 0.005, radius: 8 },
  { key: "near", name: `${WORD} near kitchen`, type: "FOOD", dlat: 0.01, radius: 8 },
  { key: "far", name: `${WORD} far kitchen`, type: "FOOD", dlat: 1.0, radius: 15 }, // ~111 km away
  { key: "short", name: `${WORD} short kitchen`, type: "FOOD", dlat: 0.02, radius: 1 }, // ~2.2 km, delivers 1 km
  { key: "grocer", name: `${WORD} grocer`, type: "GROCERY", dlat: 0.01, radius: 8 },
];

describe("search suggestions with a location on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let S: typeof import("./searchSuggest.js");
  let parent = 0;
  const publicId = (k: Key) => `GMSS-${RUN}-${k}`;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    S = await import("./searchSuggest.js");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMSS-${RUN}`}, 'SS parent', 'SS owner', ${`+9193${String(Date.now()).slice(-8)}`}) RETURNING id`;
    parent = Number(p.id);
    for (const st of STORES) {
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, delivery_radius_km, store_type, onboarding_completed, approval_status, has_customer_visible_menu,
          is_active, is_available, is_accepting_orders)
        VALUES (${publicId(st.key)}, ${parent}, ${st.name}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          ${HOME.lat + st.dlat}, ${HOME.lng}, ${st.radius}, ${st.type}, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE)
        RETURNING id`;
      await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active, in_stock)
        VALUES (${Number(s.id)}, ${`${RUN}-${st.key}`}, ${`${WORD} dish ${st.key}`}, 100, 100, 'APPROVED', TRUE, TRUE)`;
    }
  });

  after(async () => {
    if (!sql) return;
    if (parent) {
      await sql`DELETE FROM merchant_menu_items WHERE store_id IN (SELECT id FROM merchant_stores WHERE parent_id = ${parent})`.catch(() => undefined);
      await sql`DELETE FROM merchant_parents WHERE id = ${parent}`.catch(() => undefined);
    }
    if (S) {
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
    }
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  const storeKeys = (r: Awaited<ReturnType<typeof S.suggestCatalogSearch>>) =>
    r.filter((s) => s.type === "store").map((s) => s.storeId?.replace(`GMSS-${RUN}-`, ""));
  const itemKeys = (r: Awaited<ReturnType<typeof S.suggestCatalogSearch>>) =>
    r.filter((s) => s.type === "item").map((s) => s.itemId?.replace(`${RUN}-`, "")).sort();

  test("with a location: only stores that deliver there, and their items; exact name first", async () => {
    const r = await S.suggestCatalogSearch({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType: "FOOD" });
    assert.deepEqual(storeKeys(r), ["exact", "near"], "the far store, the store out of its own radius and the grocery are not suggested");
    assert.deepEqual(itemKeys(r), ["exact", "near"], "items only from stores that deliver here");
    const g = await S.suggestCatalogSearch({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType: "GROCERY" });
    assert.deepEqual(storeKeys(g), ["grocer"]);
    assert.deepEqual(itemKeys(g), ["grocer"]);
  });

  test("with a location no store delivers to: no store or item suggestions", async () => {
    const r = await S.suggestCatalogSearch({ q: WORD, lat: HOME.lat - 3, lng: HOME.lng, storeType: "FOOD" });
    assert.deepEqual(storeKeys(r), []);
    assert.deepEqual(itemKeys(r), []);
  });

  test("without a location: unchanged, every visible store of the type", async () => {
    const r = await S.suggestCatalogSearch({ q: WORD, storeType: "FOOD" });
    const keys = storeKeys(r);
    assert.equal(keys[0], "exact", "exact name first");
    assert.deepEqual([...keys].sort(), ["exact", "far", "near", "short"], "all food stores, no grocery");
  });
});
