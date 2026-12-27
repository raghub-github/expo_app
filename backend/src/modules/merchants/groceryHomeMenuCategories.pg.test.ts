/**
 * Grocery home category chips (GET /v1/merchants/grocery-home-categories) on REAL PostgreSQL.
 *
 * Pins:
 *   - the shared answer equals the direct build (GROCERY_CATEGORIES_CACHE=off)
 *     for a location (veg and not), for client-curated store ids, cold and warm,
 *     and reproduces the chip rules (de-dupe by normalised name, lowest display
 *     order wins, item photo before category photo, category-only chips, store
 *     type / visibility / veg / air-distance gates);
 *   - two locations with the same qualifying stores share one entry (no
 *     coordinates in the key); a different store set is a different entry;
 *   - every menu write that changes the chips (category rename, order, delete,
 *     new item in a new category, photo approved/rejected, item hidden) moves
 *     the store's version and the next answer shows it; a write to a store
 *     outside the set does not reload;
 *   - store rows are read per request: a store going inactive leaves at once;
 *   - with more than 80 candidate grocery stores in range and
 *     GROCERY_CATEGORIES_NEAREST_FIRST=true, the nearest are read (the default keeps the
 *     previous unordered read)
 *     (a far one can no longer push a nearby one out of the row limit);
 *   - statements per request, shared vs direct (counted on the backend's client);
 *   - Redis L2 (REDIS_INTEGRATION_URL): served from Redis after the in-process
 *     copy is cleared; Redis refusing connections changes nothing.
 *
 * Local database with `gm_local_dev_marker` and migration 0666 only; synthetic
 * rows (stores in the Arabian Sea), deleted afterwards. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const REDIS_URL_ = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
const LOCAL_REDIS = /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
if (REDIS_URL_ && !LOCAL_REDIS.test(REDIS_URL_)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `gc${Date.now().toString(36)}`;
const LAT = 21.3;
const LNG = 61.2;
const KM_LAT = 1 / 111.32; // degrees per km of latitude

describe("grocery home category chips on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let G: typeof import("./groceryHomeMenuCategories.service.js");
  let R: typeof import("@gatimitra/redis");
  let backendSql: { options: { debug?: unknown } };
  let statements = 0;
  let queries: string[] = [];
  const ids = {
    parent: 0,
    stores: {} as Record<string, { pk: number; publicId: string }>,
    cats: {} as Record<string, number>,
    items: {} as Record<string, number>,
    images: {} as Record<string, number>,
    crowd: [] as number[],
  };

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    const v = await sql`SELECT to_regclass('public.store_menu_config_versions') AS t`;
    assert.ok(v[0]?.t, "migration 0666 must be applied to the local database");
    const t = await sql`SELECT 1 FROM pg_trigger WHERE tgname = 'gm_menu_config_upd' AND tgrelid = 'public.merchant_menu_categories'::regclass`;
    assert.equal(t.length, 1, "migration 0666 (with category triggers) must be applied");
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    for (const k of ["GROCERY_CATEGORIES_CACHE", "GROCERY_CATEGORIES_REDIS", "GROCERY_CATEGORIES_CACHE_TTL_MS"]) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
      REDIS_KEY_PREFIX: `test:${RUN}:`,
    });
    G = await import("./groceryHomeMenuCategories.service.js");
    R = await import("@gatimitra/redis");
    const { getSql } = await import("../../db/client.js");
    backendSql = getSql() as unknown as { options: { debug?: unknown } };
    backendSql.options.debug = (_connection: unknown, query: unknown) => {
      statements += 1;
      if (queries.length < 50) queries.push(String(query ?? ""));
    };

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMGC-${RUN}`}, 'GC parent', 'GC owner', ${`+9195${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    const store = async (key: string, f: { dKm: number; type?: string; radius?: number | null; veg?: boolean; active?: boolean }) => {
      const publicId = `GMGC-${RUN}-${key}`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, store_type, delivery_radius_km, is_pure_veg, onboarding_completed, approval_status,
          has_customer_visible_menu, is_active, is_available, is_accepting_orders)
        VALUES (${publicId}, ${ids.parent}, ${`GC ${key}`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          ${LAT + f.dKm * KM_LAT}, ${LNG}, ${f.type ?? "GROCERY"}, ${f.radius ?? null}, ${f.veg ?? false}, TRUE, 'APPROVED',
          TRUE, ${f.active ?? true}, TRUE, TRUE) RETURNING id`;
      ids.stores[key] = { pk: Number(s.id), publicId };
      return Number(s.id);
    };
    await store("g1", { dKm: 1 });
    await store("veg", { dKm: 2, veg: true });
    await store("small", { dKm: 3, radius: 1 }); // its own radius excludes it
    await store("far", { dKm: 20 });
    await store("food", { dKm: 1, type: "RESTAURANT" });
    await store("inactive", { dKm: 1, active: false });

    const cat = async (key: string, storeKey: string, name: string, order: number | null, image: string | null = null) => {
      const [c] = await sql`INSERT INTO merchant_menu_categories (store_id, category_name, display_order, category_image_url)
        VALUES (${ids.stores[storeKey].pk}, ${name}, ${order}, ${image}) RETURNING id`;
      ids.cats[key] = Number(c.id);
      return Number(c.id);
    };
    const item = async (key: string, storeKey: string, catKey: string, f: Record<string, unknown> = {}) => {
      const [it] = await sql`INSERT INTO merchant_menu_items ${sql({
        store_id: ids.stores[storeKey].pk,
        category_id: ids.cats[catKey],
        item_id: `${RUN}-${key}`,
        item_name: `GC ${key}`,
        base_price: 50,
        selling_price: 50,
        approval_status: "APPROVED",
        is_active: true,
        in_stock: true,
        food_type: "veg",
        ...f,
      })} RETURNING id`;
      ids.items[key] = Number(it.id);
      return Number(it.id);
    };
    await cat("fruits", "g1", "Fruits", 2);
    await cat("dairy", "g1", "Dairy", 3, `https://cdn.example.test/${RUN}/dairy-cat.png`);
    await cat("snacks", "g1", "  Snacks   Time ", 5);
    await cat("empty", "g1", "Household", 4, `https://cdn.example.test/${RUN}/house.png`); // category only
    await cat("blank", "g1", "   ", 1);
    await cat("deleted", "g1", "Deleted cat", 1);
    await sql`UPDATE merchant_menu_categories SET is_deleted = TRUE WHERE id = ${ids.cats.deleted}`;
    await cat("vfruits", "veg", "fruits", 1);
    await cat("bakery", "veg", "Bakery", 6);
    await cat("smallcat", "small", "Small store only", 0);
    await cat("farcat", "far", "Far store only", 0);
    await cat("foodcat", "food", "Restaurant only", 0);
    await cat("inactivecat", "inactive", "Inactive store only", 0);

    await item("apple", "g1", "fruits", { item_image_url: `https://cdn.example.test/${RUN}/apple-legacy.png` });
    await item("milk", "g1", "dairy");
    await item("chips", "g1", "snacks", { approval_status: "PENDING" });
    await item("hiddenchips", "g1", "snacks", { is_active: false });
    await item("mango", "veg", "vfruits");
    await item("bread", "veg", "bakery", { item_image_url: `https://cdn.example.test/${RUN}/bread.png` });
    await item("smallitem", "small", "smallcat");
    await item("faritem", "far", "farcat");
    await item("fooditem", "food", "foodcat");
    await item("inactiveitem", "inactive", "inactivecat");
    const [img] = await sql`INSERT INTO merchant_menu_item_images (menu_item_id, image_url, moderation_status, is_primary)
      VALUES (${ids.items.mango}, ${`https://cdn.example.test/${RUN}/mango.webp`}, 'APPROVED', TRUE) RETURNING id`;
    ids.images.mango = Number(img.id);
  });

  after(async () => {
    if (!sql) return;
    const pks = [...Object.values(ids.stores).map((s) => s.pk), ...ids.crowd];
    if (pks.length) {
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ANY(${pks}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_menu_categories WHERE store_id = ANY(${pks}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM store_menu_config_versions WHERE store_id = ANY(${pks}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM store_menu_versions WHERE store_id = ANY(${pks}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_stores WHERE id = ANY(${pks}::bigint[])`.catch(() => undefined);
    }
    if (ids.parent) await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined);
    try {
      await R.flushCacheWrites();
      await R.closeRedis();
    } catch {
      /* not loaded */
    }
    if (backendSql) backendSql.options.debug = undefined;
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  type Q = { lat?: number; lng?: number; vegMode?: boolean; storeIds?: string[] };
  async function chips(q: Q, cache: "on" | "off") {
    if (cache === "off") process.env.GROCERY_CATEGORIES_CACHE = "off";
    else delete process.env.GROCERY_CATEGORIES_CACHE;
    try {
      return await G.listGroceryHomeMenuCategories(q);
    } finally {
      delete process.env.GROCERY_CATEGORIES_CACHE;
    }
  }
  async function same(q: Q, label: string) {
    const shared = await chips(q, "on");
    const direct = await chips(q, "off");
    assert.equal(JSON.stringify(shared), JSON.stringify(direct), label);
    return shared;
  }
  async function fresh() {
    G.__resetGroceryCategoriesForTests();
    await R.invalidateL1Prefix("gcat:");
  }
  const here: Q = { lat: LAT, lng: LNG };
  const names = (list: { name: string }[]) => list.map((c) => c.name);

  test("shared answers equal the direct build and keep the chip rules", async () => {
    await fresh();
    const queries: Array<[string, Q]> = [
      ["location", here],
      ["location veg", { ...here, vegMode: true }],
      ["curated ids", { storeIds: [ids.stores.g1.publicId, ids.stores.far.publicId, ids.stores.food.publicId] }],
      ["curated veg", { storeIds: [ids.stores.g1.publicId, ids.stores.veg.publicId], vegMode: true }],
      ["no location", {}],
    ];
    for (const round of ["cold", "warm"]) {
      for (const [label, q] of queries) await same(q, `${round} ${label}`);
    }
    const list = await chips(here, "on");
    assert.deepEqual(names(list), ["fruits", "Dairy", "Household", "Snacks   Time", "Bakery"]);
    const byName = new Map(list.map((c) => [c.name, c]));
    assert.equal(byName.get("fruits")?.imageUrl, `https://cdn.example.test/${RUN}/mango.webp`, "first item photo in row order (lowest display order first)");
    assert.equal(byName.get("Dairy")?.imageUrl, `https://cdn.example.test/${RUN}/dairy-cat.png`, "no item photo: category photo");
    assert.equal(byName.get("Household")?.imageUrl, `https://cdn.example.test/${RUN}/house.png`, "category-only chip");
    assert.equal(byName.get("fruits")?.slug, `mcat--${encodeURIComponent("fruits")}`);
    assert.deepEqual(names(await chips({ ...here, vegMode: true }, "on")), ["fruits", "Bakery"]);
    assert.deepEqual(names(await chips({ storeIds: [ids.stores.far.publicId, ids.stores.food.publicId] }, "on")), ["Far store only"], "curated ids skip the distance gate, not the type gate");
    assert.deepEqual(await chips({}, "on"), []);
  });

  test("locations with the same qualifying stores share one entry", async () => {
    await fresh();
    await chips(here, "on");
    await chips({ lat: LAT + 0.5 * KM_LAT, lng: LNG + 0.001 }, "on"); // same stores qualify
    assert.equal(G.groceryCategoriesStats().loads, 1, "one load for both locations");
    await chips({ lat: LAT + 2.5 * KM_LAT, lng: LNG }, "on"); // 'small' (radius 1 km) now in range
    assert.equal(G.groceryCategoriesStats().loads, 2, "a different store set is a different entry");
    assert.ok(names(await same({ lat: LAT + 2.5 * KM_LAT, lng: LNG }, "small in range")).includes("Small store only"));
  });

  test("menu writes move the version and show on the next request; other stores do not reload", async () => {
    await fresh();
    const writes: Array<[string, () => Promise<unknown>]> = [
      ["category renamed", () => sql`UPDATE merchant_menu_categories SET category_name = 'Dairy & Eggs' WHERE id = ${ids.cats.dairy}`],
      ["category order", () => sql`UPDATE merchant_menu_categories SET display_order = 0 WHERE id = ${ids.cats.snacks}`],
      ["photo rejected", () => sql`UPDATE merchant_menu_item_images SET moderation_status = 'REJECTED' WHERE id = ${ids.images.mango}`],
      ["new item, new category", async () => {
        const [c] = await sql`INSERT INTO merchant_menu_categories (store_id, category_name, display_order) VALUES (${ids.stores.g1.pk}, 'Frozen', 7) RETURNING id`;
        ids.cats.frozen = Number(c.id);
        await sql`INSERT INTO merchant_menu_items (store_id, category_id, item_id, item_name, base_price, selling_price, approval_status, is_active, in_stock, food_type)
          VALUES (${ids.stores.g1.pk}, ${c.id}, ${`${RUN}-peas`}, 'GC peas', 40, 40, 'APPROVED', TRUE, TRUE, 'veg')`;
      }],
      ["item hidden", () => sql`UPDATE merchant_menu_items SET is_active = FALSE WHERE id = ${ids.items.bread}`],
      ["category deleted", () => sql`DELETE FROM merchant_menu_categories WHERE id = ${ids.cats.empty}`],
    ];
    for (const [label, write] of writes) {
      await chips(here, "on"); // warm
      const loads = G.groceryCategoriesStats().loads;
      await write();
      await same(here, label);
      assert.equal(G.groceryCategoriesStats().loads, loads + 1, `${label}: reloaded once`);
    }
    const list = await chips(here, "on");
    assert.deepEqual(names(list), ["Snacks   Time", "fruits", "Dairy & Eggs", "Bakery", "Frozen"]);
    const loads = G.groceryCategoriesStats().loads;
    await sql`UPDATE merchant_menu_categories SET category_name = 'Far renamed' WHERE id = ${ids.cats.farcat}`;
    await chips(here, "on");
    assert.equal(G.groceryCategoriesStats().loads, loads, "a store outside the set does not reload");
  });

  test("store rows are read per request: a store going inactive leaves at once", async () => {
    await fresh();
    assert.ok(names(await chips(here, "on")).includes("Bakery"));
    await sql`UPDATE merchant_stores SET is_active = FALSE WHERE id = ${ids.stores.veg.pk}`;
    try {
      const list = await same(here, "veg store inactive");
      assert.ok(!names(list).includes("Bakery"));
    } finally {
      await sql`UPDATE merchant_stores SET is_active = TRUE WHERE id = ${ids.stores.veg.pk}`;
    }
  });

  test("candidate read: the previous unordered read by default, nearest first only with GROCERY_CATEGORIES_NEAREST_FIRST=true", async (t) => {
    t.after(() => {
      delete process.env.GROCERY_CATEGORIES_NEAREST_FIRST;
    });
    const candidateReads = async (): Promise<string[]> => {
      await fresh();
      queries = [];
      await chips(here, "off");
      return queries.filter((q) => q.includes("FROM merchant_stores s") && q.includes("'GROCERY'"));
    };
    delete process.env.GROCERY_CATEGORIES_NEAREST_FIRST;
    const byDefault = await candidateReads();
    assert.equal(byDefault.length, 1, "one candidate read");
    assert.ok(!/ORDER BY\s+power\(/.test(byDefault[0]!), "default: no distance order (the previous read)");
    process.env.GROCERY_CATEGORIES_NEAREST_FIRST = "true";
    const nearest = await candidateReads();
    assert.equal(nearest.length, 1);
    assert.match(nearest[0]!, /ORDER BY\s+power\(/, "switched on: nearest first");
  });

  test("more than 80 grocery stores in range: the nearest are read (GROCERY_CATEGORIES_NEAREST_FIRST=true)", async (t) => {
    process.env.GROCERY_CATEGORIES_NEAREST_FIRST = "true";
    t.after(async () => {
      delete process.env.GROCERY_CATEGORIES_NEAREST_FIRST;
      // Later tests use the default (unordered) read: take the crowd away again.
      const crowd = ids.crowd.splice(0);
      if (crowd.length === 0) return;
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ANY(${crowd}::bigint[])`;
      await sql`DELETE FROM merchant_menu_categories WHERE store_id = ANY(${crowd}::bigint[])`;
      await sql`DELETE FROM store_menu_config_versions WHERE store_id = ANY(${crowd}::bigint[])`;
      await sql`DELETE FROM store_menu_versions WHERE store_id = ANY(${crowd}::bigint[])`.catch(() => undefined);
      await sql`DELETE FROM merchant_stores WHERE id = ANY(${crowd}::bigint[])`;
    });
    await fresh();
    // 85 grocery stores 8-14 km away whose own radius (1 km) excludes them, inserted
    // before the nearby store so an unordered LIMIT 80 would read them first.
    const rows = Array.from({ length: 85 }, (_, i) => ({
      store_id: `GMGC-${RUN}-crowd-${i}`,
      parent_id: ids.parent,
      store_name: `GC crowd ${i}`,
      full_address: "synthetic address",
      city: "Testcity",
      state: "Teststate",
      postal_code: "700001",
      latitude: LAT - (8 + (i % 7)) * KM_LAT,
      longitude: LNG,
      store_type: "GROCERY",
      delivery_radius_km: 1,
      onboarding_completed: true,
      approval_status: "APPROVED",
      has_customer_visible_menu: true,
      is_active: true,
    }));
    const inserted = await sql`INSERT INTO merchant_stores ${sql(rows)} RETURNING id`;
    ids.crowd.push(...inserted.map((r) => Number(r.id)));
    const [near] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
        latitude, longitude, store_type, onboarding_completed, approval_status, has_customer_visible_menu, is_active)
      VALUES (${`GMGC-${RUN}-near`}, ${ids.parent}, 'GC near', 'synthetic address', 'Testcity', 'Teststate', '700001',
        ${LAT - 9 * KM_LAT}, ${LNG}, 'GROCERY', TRUE, 'APPROVED', TRUE, TRUE) RETURNING id`;
    ids.crowd.push(Number(near.id));
    const [c] = await sql`INSERT INTO merchant_menu_categories (store_id, category_name, display_order) VALUES (${near.id}, 'Near store only', 0) RETURNING id`;
    await sql`INSERT INTO merchant_menu_items (store_id, category_id, item_id, item_name, base_price, selling_price, approval_status, is_active, in_stock, food_type)
      VALUES (${near.id}, ${c.id}, ${`${RUN}-near`}, 'GC near item', 10, 10, 'APPROVED', TRUE, TRUE, 'veg')`;
    const at = { lat: LAT - 9 * KM_LAT, lng: LNG };
    const list = await same(at, "crowded");
    assert.ok(names(list).includes("Near store only"), "the nearby store is never pushed out by far ones");
  });

  test("statements: shared entries cost less than the direct build", async (t) => {
    const measure = async (cache: "on" | "off") => {
      await fresh();
      await chips(here, cache);
      statements = 0;
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) await chips({ lat: LAT + (i % 4) * 0.0001, lng: LNG }, cache);
      return { statementsPerRequest: statements / 20, msPerRequest: +((performance.now() - t0) / 20).toFixed(2) };
    };
    const direct = await measure("off");
    const shared = await measure("on");
    t.diagnostic(`direct ${JSON.stringify(direct)} shared ${JSON.stringify(shared)}`);
    assert.equal(shared.statementsPerRequest, 1, "one statement per request when shared: stores + versions");
    assert.ok(direct.statementsPerRequest >= 3);
  });

  test("Redis L2: served from Redis after the in-process copy is cleared; Redis refusing changes nothing", { skip: REDIS_URL_ ? false : "REDIS_INTEGRATION_URL not set" }, async () => {
    Object.assign(process.env, { REDIS_URL: REDIS_URL_, REDIS_OPTIONAL: "false", REDIS_CACHE_ENABLED: "true", GROCERY_CATEGORIES_REDIS: "true" });
    try {
      await fresh();
      const first = await chips(here, "on");
      await R.flushCacheWrites();
      assert.equal(G.groceryCategoriesStats().loads, 1);
      await fresh();
      const fromRedis = await chips(here, "on");
      assert.equal(G.groceryCategoriesStats().loads, 0, "served from Redis");
      assert.equal(JSON.stringify(fromRedis), JSON.stringify(first));
      await R.closeRedis();
      const net = await import("node:net");
      const srv = net.createServer();
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as import("node:net").AddressInfo).port;
      await new Promise<void>((r) => srv.close(() => r()));
      process.env.REDIS_URL = `redis://127.0.0.1:${port}/9`;
      await fresh();
      await same(here, "redis refusing");
      await same({ ...here, vegMode: true }, "redis refusing veg");
    } finally {
      await R.closeRedis();
      for (const key of ["REDIS_URL", "REDIS_OPTIONAL", "REDIS_CACHE_ENABLED", "GROCERY_CATEGORIES_REDIS"]) delete process.env[key];
    }
  });
});
