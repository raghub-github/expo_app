/**
 * Store-list card enrichment cache (GET /v1/merchants) on REAL PostgreSQL.
 *
 * The cached values must be exactly what the uncached loaders return, for synthetic
 * stores and for the stores already in the local database (read only). A change to a
 * store shows once the cache forgets it, or at once with the kill switch off.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table — and only writes synthetic rows it creates and
 * deletes itself.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `le${Date.now().toString(36)}`;

describe("store-list enrichment cache on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let C: typeof import("./merchant-list-enrichment-cache.js");
  let parent = 0;
  const store: Record<"rated" | "plain" | "empty", number> = { rated: 0, plain: 0, empty: 0 };
  let existing: number[] = [];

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
    delete process.env.STORE_LIST_ENRICHMENT_CACHE;
    C = await import("./merchant-list-enrichment-cache.js");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMLE-${RUN}`}, 'LE parent', 'LE owner', ${`+9194${String(Date.now()).slice(-8)}`}) RETURNING id`;
    parent = Number(p.id);
    for (const key of Object.keys(store) as Array<keyof typeof store>) {
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, delivery_radius_km, store_type, onboarding_completed, approval_status, has_customer_visible_menu,
          is_active, is_available, is_accepting_orders)
        VALUES (${`GMLE-${RUN}-${key}`}, ${parent}, ${`LE ${key}`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          8.6, 70.8, 5, 'FOOD', TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE)
        RETURNING id`;
      store[key] = Number(s.id);
    }
    const item = (sid: number, n: string, prep: number | null, image: string | null, popular: boolean) =>
      sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active, in_stock,
            preparation_time_minutes, item_image_url, is_popular)
          VALUES (${sid}, ${`${RUN}-${n}`}, ${`LE dish ${n}`}, 100, 100, 'APPROVED', TRUE, TRUE, ${prep}, ${image}, ${popular})`;
    await item(store.rated, "r1", 20, `https://cdn.example.test/${RUN}/r1.webp`, true);
    await item(store.rated, "r2", 31, null, false);
    await item(store.plain, "p1", null, `https://cdn.example.test/${RUN}/placeholder.png`, true);
    await sql`INSERT INTO merchant_store_settings (store_id, preparation_buffer_minutes) VALUES (${store.rated}, 7)`;
    await sql`INSERT INTO merchant_store_ratings (store_id, rating) VALUES (${store.rated}, 4), (${store.rated}, 5)`;
    await sql`INSERT INTO merchant_store_ratings (store_id, rating, is_flagged) VALUES (${store.plain}, 1, TRUE)`;

    existing = (await sql`SELECT id FROM merchant_stores WHERE parent_id IS DISTINCT FROM ${parent} ORDER BY id LIMIT 50`).map((r) =>
      Number(r.id)
    );
  });

  after(async () => {
    if (!sql) return;
    if (parent) {
      const ids = Object.values(store).filter((id) => id > 0);
      await sql`DELETE FROM merchant_store_ratings WHERE store_id = ANY(${ids}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_store_settings WHERE store_id = ANY(${ids}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ANY(${ids}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_stores WHERE parent_id = ${parent}`.catch(() => undefined);
      await sql`DELETE FROM merchant_parents WHERE id = ${parent}`.catch(() => undefined);
    }
    if (C) {
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
    }
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  const plain = <V>(m: Map<number, V>) => [...m.entries()].sort((a, b) => a[0] - b[0]);

  async function uncached(ids: number[]) {
    const { getStoreRatingsForStores } = await import("./merchant-store-ratings.js");
    const { getCompletedOrderCountsForStores } = await import("./merchant-store-order-stats.js");
    const P = await import("./merchant-menu-prep.js");
    const { loadStoreMenuHeroPhotos } = await import("./merchant-menu-hero.js");
    return {
      ratings: plain(await getStoreRatingsForStores(ids)),
      orderCounts: plain(await getCompletedOrderCountsForStores(ids)),
      menuPrepAverages: plain(await P.getAverageMenuPrepMinutesForStores(ids)),
      prepBuffers: plain(await P.getPreparationBufferMinutesForStores(ids)),
      menuHeroPhotos: plain(await loadStoreMenuHeroPhotos(ids)),
    };
  }

  async function cached(ids: number[]) {
    const e = C.storeListEnrichments;
    return {
      ratings: plain(await e.ratings.get(ids)),
      orderCounts: plain(await e.orderCounts.get(ids)),
      menuPrepAverages: plain(await e.menuPrepAverages.get(ids)),
      prepBuffers: plain(await e.prepBuffers.get(ids)),
      menuHeroPhotos: plain(await e.menuHeroPhotos.get(ids)),
    };
  }

  test("cached values equal the uncached loaders, cold and warm, for synthetic and existing stores", async () => {
    C.clearStoreListEnrichmentCaches();
    const ids = [store.rated, store.plain, store.empty, ...existing];
    const truth = await uncached(ids);
    assert.deepEqual(await cached(ids), truth, "cold");
    const loadsBefore = C.storeListEnrichmentStats().map((s) => s.loads);
    assert.deepEqual(await cached(ids), truth, "warm");
    assert.deepEqual(C.storeListEnrichmentStats().map((s) => s.loads), loadsBefore, "warm call loads nothing");

    // The synthetic stores pin the expected shapes.
    const pick = <V>(rows: Array<[number, V]>, id: number) => rows.find(([k]) => k === id)?.[1];
    assert.deepEqual(pick(truth.ratings, store.rated), { avgRating: 4.5, totalReviews: 2 });
    assert.equal(pick(truth.ratings, store.plain), undefined, "flagged ratings are not counted");
    assert.equal(pick(truth.menuPrepAverages, store.rated), 26);
    assert.equal(pick(truth.prepBuffers, store.rated), 7);
    assert.equal(pick(truth.menuHeroPhotos, store.rated), `https://cdn.example.test/${RUN}/r1.webp`);
    assert.equal(pick(truth.menuHeroPhotos, store.plain), undefined, "placeholders are never hero photos");
  });

  test("a change shows once the store is forgotten, or at once with the kill switch off", async () => {
    C.clearStoreListEnrichmentCaches();
    const ids = [store.rated];
    assert.deepEqual(plain(await C.storeListEnrichments.prepBuffers.get(ids)), [[store.rated, 7]]);
    await sql`UPDATE merchant_store_settings SET preparation_buffer_minutes = 9 WHERE store_id = ${store.rated}`;
    assert.deepEqual(plain(await C.storeListEnrichments.prepBuffers.get(ids)), [[store.rated, 7]], "within the TTL the cached value stays");
    process.env.STORE_LIST_ENRICHMENT_CACHE = "off";
    try {
      assert.deepEqual(plain(await C.storeListEnrichments.prepBuffers.get(ids)), [[store.rated, 9]], "kill switch reads the database");
    } finally {
      delete process.env.STORE_LIST_ENRICHMENT_CACHE;
    }
    C.storeListEnrichments.prepBuffers.forget(store.rated);
    assert.deepEqual(plain(await C.storeListEnrichments.prepBuffers.get(ids)), [[store.rated, 9]], "forgotten store reloads");
  });

  test("GET /v1/merchants returns the same body with the cache off, cold and warm", async () => {
    await sql`UPDATE merchant_store_settings SET preparation_buffer_minutes = 9 WHERE store_id = ${store.rated}`;
    const { merchantRoutes } = await import("./merchant.routes.js");
    const app = Fastify({ logger: false });
    // Same compilers src/index.ts installs (never import src/index.ts: it loads backend/.env).
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(merchantRoutes, { prefix: "/v1" });
    await app.ready();
    try {
      const url = "/v1/merchants?lat=8.6&lng=70.8&distanceMode=air&limit=20";
      const call = async () => {
        const r = await app.inject({ method: "GET", url });
        assert.equal(r.statusCode, 200, r.body.slice(0, 300));
        return r.json() as { items: Array<Record<string, unknown>> };
      };
      C.clearStoreListEnrichmentCaches();
      process.env.STORE_LIST_ENRICHMENT_CACHE = "off";
      let off: Awaited<ReturnType<typeof call>>;
      try {
        off = await call();
      } finally {
        delete process.env.STORE_LIST_ENRICHMENT_CACHE;
      }
      const cold = await call();
      const loadsBefore = C.storeListEnrichmentStats().map((s) => s.loads);
      const warm = await call();
      assert.deepEqual(cold, off, "cold cache: same body as without the cache");
      assert.deepEqual(warm, off, "warm cache: same body as without the cache");
      assert.deepEqual(C.storeListEnrichmentStats().map((s) => s.loads), loadsBefore, "warm request loads nothing");

      const rated = off.items.find((i) => i.name === "LE rated");
      assert.ok(rated, "the synthetic store is listed");
      assert.equal(rated.avgRating, 4.5);
      assert.equal(rated.totalReviews, 2);
      assert.equal(rated.avgPreparationTimeMinutes, 26 + 9, "menu average plus the kitchen buffer");
      assert.equal(rated.displayImage, `https://cdn.example.test/${RUN}/r1.webp`, "menu photo is the hero when the store has no banner");
    } finally {
      await app.close();
    }
  });
});
