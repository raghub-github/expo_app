/**
 * Store list (GET /v1/merchants) and food rails use of Mapbox Matrix (B-04), on
 * REAL PostgreSQL with a fake Matrix provider (global fetch; nothing leaves the host).
 *
 * Pins:
 *   - the list asks Matrix only for rows that pass the store-type and air-radius
 *     gates (a grocery store in the food list, or a store outside its own
 *     delivery radius, never costs an element), and shows the same stores in
 *     the same road-km order as gating a road-sorted list;
 *   - concurrent lists from one ~110 m cell ask each pair once;
 *   - provider timeout, partial answer and error: the list still answers, with
 *     air km for every row (one distance type), within the budget;
 *   - Redis configured but refusing connections changes nothing;
 *   - "meals under ₹X" asks Matrix nothing (it shows no distance); the grouped
 *     rails ask only for the stores they show.
 *
 * Local database with `gm_local_dev_marker` only; synthetic stores in the
 * Arabian Sea, deleted afterwards. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `lm${Date.now().toString(36)}`;
const LAT = 8.2;
const LNG = 69.9;
const KM_LAT = 1 / 111.32;

type Mode = "ok" | "partial" | "error" | "hang";

describe("store list Matrix use on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let app: FastifyInstance;
  let D: typeof import("../distance/distance.service.js");
  let parent = 0;
  const stores: Record<string, { pk: number; publicId: string; km: number }> = {};
  const realFetch = globalThis.fetch;
  let mode: Mode = "ok";
  let matrixDestinations: string[][] = [];

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    delete process.env.OSRM_BASE_URL;
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
      MAPBOX_ACCESS_TOKEN: "pk.fake-token-for-local-tests",
      REDIS_KEY_PREFIX: `test:${RUN}:`,
    });
    // Fake Mapbox Matrix: road metres = 1300 × the destination's straight-line km from the
    // user, rounded, so road order = air order and each pair has one stable answer.
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
      if (url.hostname !== "api.mapbox.com") throw new Error(`unexpected outbound request to ${url.hostname}`);
      const coords = decodeURIComponent(url.pathname.split("/").pop() ?? "").split(";");
      const [oLng, oLat] = coords[0]!.split(",").map(Number);
      const dests = coords.slice(1);
      matrixDestinations.push(dests);
      if (mode === "hang") {
        await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
      }
      if (mode === "error") return new Response("{}", { status: 429 });
      const distances = [
        dests.map((c, i) => {
          if (mode === "partial" && i === 0) return null;
          const [lng, lat] = c.split(",").map(Number);
          const km = Math.hypot((lat! - oLat!) * 111.32, (lng! - oLng!) * 111.32 * Math.cos((oLat! * Math.PI) / 180));
          return Math.round(km * 1300);
        }),
      ];
      return new Response(JSON.stringify({ distances, durations: [dests.map(() => 300)] }), { status: 200 });
    }) as typeof fetch;

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMLM-${RUN}`}, 'LM parent', 'LM owner', ${`+9196${String(Date.now()).slice(-8)}`}) RETURNING id`;
    parent = Number(p.id);
    const add = async (key: string, km: number, type: string, radius: number | null) => {
      const publicId = `GMLM-${RUN}-${key}`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, delivery_radius_km, store_type, status, operational_status, onboarding_completed, approval_status,
          has_customer_visible_menu, is_active, is_available, is_accepting_orders)
        VALUES (${publicId}, ${parent}, ${`LM ${key}`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          ${LAT + km * KM_LAT}, ${LNG}, ${radius}, ${type}, 'ACTIVE', 'OPEN', TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE) RETURNING id`;
      stores[key] = { pk: Number(s.id), publicId, km };
      await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active, in_stock, food_type)
        VALUES (${s.id}, ${`${RUN}-${key}`}, ${`LM dish ${key}`}, 120, 120, 'APPROVED', TRUE, TRUE, 'veg')`;
    };
    await add("f1", 1, "RESTAURANT", null);
    await add("f2", 2, "RESTAURANT", 5);
    await add("f3", 3.5, "RESTAURANT", null);
    await add("g1", 1.5, "GROCERY", null); // wrong type for the food list
    await add("g2", 2.5, "GROCERY", null);
    await add("tight1", 4, "RESTAURANT", 2); // outside its own 2 km radius
    await add("tight2", 6, "RESTAURANT", 3);

    D = await import("../distance/distance.service.js");
    const { merchantRoutes } = await import("./merchant.routes.js");
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(merchantRoutes, { prefix: "/v1" });
    await app.ready();
  });

  after(async () => {
    globalThis.fetch = realFetch;
    if (app) await app.close().catch(() => undefined);
    if (!sql) return;
    if (parent) {
      const ids = Object.values(stores).map((s) => s.pk);
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ANY(${ids}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_stores WHERE parent_id = ${parent}`.catch(() => undefined);
      await sql`DELETE FROM merchant_parents WHERE id = ${parent}`.catch(() => undefined);
    }
    try {
      const R = await import("@gatimitra/redis");
      await R.closeRedis();
    } catch {
      /* not loaded */
    }
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  const ours = <T extends { id: string }>(items: T[]) => items.filter((i) => i.id.startsWith(`GMLM-${RUN}-`));
  async function list(storeType = "FOOD", at = { lat: LAT, lng: LNG }) {
    const r = await app.inject({ method: "GET", url: `/v1/merchants?lat=${at.lat}&lng=${at.lng}&storeType=${storeType}&limit=40` });
    assert.equal(r.statusCode, 200, r.body.slice(0, 300));
    return ours((r.json() as { items: Array<{ id: string; distanceKm?: number }> }).items);
  }
  function reset(m: Mode = "ok") {
    mode = m;
    matrixDestinations = [];
    D.__resetMatrixPairCache();
  }
  const key = (k: string) => stores[k]!.publicId;

  test("Matrix is asked only for rows that pass the type and air-radius gates", async () => {
    reset();
    const food = await list("FOOD");
    assert.deepEqual(food.map((s) => s.id), [key("f1"), key("f2"), key("f3")], "road order, gated");
    assert.equal(D.matrixStats().elements, 3, "three elements: the three visible food stores");
    assert.deepEqual(food.map((s) => s.distanceKm), [1.3, 2.6, 4.55], "road km shown");
    reset();
    const grocery = await list("GROCERY");
    assert.deepEqual(grocery.map((s) => s.id), [key("g1"), key("g2")]);
    assert.equal(D.matrixStats().elements, 2);
  });

  test("concurrent lists from one cell ask each pair once", async () => {
    reset();
    const lists = await Promise.all(Array.from({ length: 6 }, (_, i) => list("FOOD", { lat: LAT + i * 0.00001, lng: LNG })));
    for (const l of lists) assert.deepEqual(l.map((s) => s.id), [key("f1"), key("f2"), key("f3")]);
    assert.equal(D.matrixStats().elements, 3, "each pair asked once across six concurrent lists");
  });

  for (const m of ["hang", "partial", "error"] as const) {
    test(`provider ${m}: the list answers with air km for every row`, async () => {
      reset(m);
      const t0 = Date.now();
      const food = await list("FOOD");
      assert.ok(Date.now() - t0 < 6_000, "answered within the budget, not the provider timeout");
      assert.deepEqual(food.map((s) => s.id), [key("f1"), key("f2"), key("f3")]);
      assert.deepEqual(food.map((s) => s.distanceKm), [1, 2, 3.5], "air km for all rows (no road/air mix)");
      assert.ok(D.matrixStats().elements <= 3);
      reset();
    });
  }

  test("Redis configured but refusing connections changes nothing", async () => {
    const net = await import("node:net");
    const srv = net.createServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as import("node:net").AddressInfo).port;
    await new Promise<void>((r) => srv.close(() => r()));
    Object.assign(process.env, { REDIS_URL: `redis://127.0.0.1:${port}/9`, REDIS_OPTIONAL: "true", REDIS_CACHE_ENABLED: "true" });
    try {
      reset();
      const food = await list("FOOD");
      assert.deepEqual(food.map((s) => s.id), [key("f1"), key("f2"), key("f3")]);
      assert.equal(D.matrixStats().elements, 3);
    } finally {
      const R = await import("@gatimitra/redis");
      await R.closeRedis();
      for (const k of ["REDIS_URL", "REDIS_OPTIONAL", "REDIS_CACHE_ENABLED"]) delete process.env[k];
    }
  });

  test("food rails: meals-under asks nothing; grouped rails ask only for the stores they show", async () => {
    const F = await import("./foodHomeItemsUnderPrice.service.js");
    reset();
    const under = await F.listFoodItemsUnderPrice({ lat: LAT, lng: LNG, maxPrice: 500, limit: 60 });
    assert.ok(under.some((i) => i.storePublicId === key("f1")));
    assert.equal(D.matrixStats().elements, 0, "no distance shown: no Matrix element");
    reset();
    const rails = await F.listFoodItemsUnderPriceGrouped({ lat: LAT, lng: LNG, maxPrice: 500, maxStores: 2 });
    const shown = rails.map((r) => r.storePublicId);
    assert.equal(shown.length, 2);
    assert.ok(D.matrixStats().elements <= 2, "only the two shown stores (plus none hidden)");
    for (const r of rails) {
      const s = Object.values(stores).find((x) => x.publicId === r.storePublicId)!;
      assert.equal(r.distanceKm, Math.round(s.km * 1300) / 1000, "road km for a shown store");
    }
  });
});
