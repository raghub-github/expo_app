/**
 * Item options (GET /v1/merchants/:id/menu/items/:itemId/full-config) on REAL PostgreSQL.
 *
 * Pins:
 *   - the shared store snapshot answers exactly what a direct per-item load
 *     answers (byte-identical JSON), for every item, signed out and signed in;
 *   - item prices equal the store menu's prices for the same customer, and one
 *     customer's flash-sale use never shows in another customer's answer
 *     (nothing per-customer is in the shared entry);
 *   - every kind of write migration 0666 tracks moves the store's version and
 *     the next request shows it (prices, stock, add/remove groups and options,
 *     photo approval, item hidden, item and option moves); a write to another
 *     store does not move this store's version; a statement that changes no row
 *     records nothing;
 *   - a burst for one store costs one store load;
 *   - the batch route (/menu/full-configs?ids=) answers, per id, exactly what the
 *     single-item route answers, in one request with one store load;
 *   - Redis L2 (local Redis, REDIS_INTEGRATION_URL): a cleared in-process copy is
 *     served from Redis without a database load; with Redis refusing
 *     connections the answers are unchanged.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table and migration 0666 — and only writes synthetic rows
 * it creates and deletes itself. Skipped otherwise.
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
/** Tables this suite writes or the code under test reads (the item options tables). */
const REQUIRED_TABLES = ["merchant_menu_item_variants", "merchant_menu_item_customizations", "merchant_menu_item_addons", "merchant_menu_item_images"];
/**
 * Skip (naming each missing table) on a database that lacks them, such as the
 * frozen CI baseline (backend/test-support/pg-ci/schema.sql) until the
 * migrations that define them are listed in baseline-migrations.txt.
 */
async function missingTables(): Promise<string[]> {
  const probe = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
  try {
    const rows = await probe<{ t: string }[]>`SELECT t FROM unnest(${REQUIRED_TABLES}::text[]) AS t WHERE to_regclass('public.' || t) IS NULL`;
    return rows.map((r) => r.t);
  } finally {
    await probe.end({ timeout: 2 });
  }
}
const absent = URL_ ? await missingTables() : [];
const skip = !URL_
  ? "DB_INTEGRATION_URL not set"
  : absent.length > 0
    ? `schema lacks ${absent.join(", ")}`
    : false;

const RUN = `fc${Date.now().toString(36)}`;

describe("item options snapshot on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let M: typeof import("./merchant.service.js");
  let C: typeof import("./menu-full-config.js");
  let P: typeof import("./menu-price-inputs.js");
  const ids = {
    parent: 0,
    store: 0,
    other: 0,
    publicId: `GMFC-${RUN}`,
    flash: 0,
    insertedDefault: false,
    items: {} as Record<string, number>,
    groups: {} as Record<string, number>,
  };
  const buyer = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
  const otherCustomer = buyer + 1;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    const v = await sql`SELECT to_regclass('public.store_menu_config_versions') AS t`;
    assert.ok(v[0]?.t, "migration 0666 must be applied to the local database");
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
      REDIS_KEY_PREFIX: `test:${RUN}:`,
      MENU_FULL_CONFIG_VERSION_MEMO_MS: "0",
    });
    delete process.env.MENU_FULL_CONFIG_CACHE;
    M = await import("./merchant.service.js");
    C = await import("./menu-full-config.js");
    P = await import("./menu-price-inputs.js");

    const def = await sql`SELECT 1 FROM store_onboarding_commission_config WHERE id = 1`;
    if (def.length === 0) {
      ids.insertedDefault = true;
      await sql`INSERT INTO store_onboarding_commission_config (id, plan_name, standard_onboarding_fee, discounted_onboarding_fee, discount_percent, base_service_fee_percent, alert_notice, footer_note, support_contact)
        VALUES (1, 'FC', 0, 0, 0, 18, '', '', '')`;
    }
    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMFC-${RUN}`}, 'FC parent', 'FC owner', ${`+9193${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    for (const key of ["store", "other"] as const) {
      const publicId = key === "store" ? ids.publicId : `${ids.publicId}-o`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          onboarding_completed, approval_status, has_customer_visible_menu, is_active, is_available, is_accepting_orders)
        VALUES (${publicId}, ${ids.parent}, ${`FC ${key}`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE) RETURNING id`;
      ids[key] = Number(s.id);
    }
    const item = async (key: string, f: Record<string, unknown>) => {
      const [it] = await sql`INSERT INTO merchant_menu_items ${sql({
        store_id: ids.store,
        item_id: `${RUN}-${key}`,
        item_name: `FC ${key}`,
        base_price: 200,
        selling_price: 200,
        approval_status: "APPROVED",
        is_active: true,
        in_stock: true,
        food_type: "veg",
        ...f,
      })} RETURNING id`;
      ids.items[key] = Number(it.id);
      return Number(it.id);
    };
    const pizza = await item("pizza", {
      item_description: "Synthetic pizza",
      item_size_value: "250.50",
      item_size_unit: "g",
      size_preset: "REGULAR",
      packaging_charges: "5.00",
      has_variants: true,
      has_addons: true,
      has_customizations: true,
      item_image_url: `https://cdn.example.test/${RUN}/legacy.png`,
    });
    await item("plain", { approval_status: "PENDING", selling_price: "99.90", item_image_url: `https://cdn.example.test/${RUN}/plain.png` });
    await item("hidden", { is_active: false });
    await item("rejected", { approval_status: "REJECTED" });
    // An item whose item_id is another item's numeric id: item_id must win.
    await item("numeric", { item_id: String(pizza), item_name: "FC numeric-id twin" });

    await sql`INSERT INTO merchant_menu_item_images (menu_item_id, image_url, moderation_status, is_primary)
      VALUES (${pizza}, ${`https://cdn.example.test/${RUN}/approved.webp`}, 'APPROVED', TRUE)`;
    await sql`INSERT INTO merchant_menu_item_variants (menu_item_id, variant_id, variant_name, variant_type, variant_price, variant_size_value, variant_size_unit, size_preset, is_default, display_order, in_stock)
      VALUES
        (${pizza}, ${`${RUN}-v-half`}, 'Half', 'SIZE', 120, '6', 'inch', NULL, FALSE, 1, TRUE),
        (${pizza}, ${`${RUN}-v-full`}, 'Full', 'SIZE', 210.50, '12', 'inch', 'PREMIUM', TRUE, 2, TRUE),
        (${pizza}, ${`${RUN}-v-family`}, 'Family', 'SIZE', 300, NULL, NULL, NULL, FALSE, 3, FALSE),
        (${pizza}, ${`${RUN}-v-dup`}, 'half', 'SIZE', 125, NULL, NULL, NULL, FALSE, 5, TRUE)`;
    const group = async (key: string, title: string, order: number) => {
      const [g] = await sql`INSERT INTO merchant_menu_item_customizations (menu_item_id, customization_id, customization_title, customization_type, is_required, min_selection, max_selection, display_order)
        VALUES (${pizza}, ${`${RUN}-g-${key}`}, ${title}, 'MULTI', ${key === "extras"}, ${key === "extras" ? 1 : 0}, 3, ${order}) RETURNING id`;
      ids.groups[key] = Number(g.id);
      return Number(g.id);
    };
    const extras = await group("extras", "Extras", 1);
    const size = await group("size", "Size", 2);
    await group("empty", "Nothing here", 3);
    const sauces = await group("sauces", "Sauces", 1); // same display order as Extras: id breaks the tie
    await sql`INSERT INTO merchant_menu_item_addons (customization_id, addon_id, addon_name, addon_price, addon_image_url, addon_size_value, addon_size_unit, size_preset, display_order, in_stock)
      VALUES
        (${extras}, ${`${RUN}-a-cheese`}, 'Cheese (+₹20)', 20, ${`https://cdn.example.test/${RUN}/cheese.png`}, 30.5, 'g', NULL, 1, TRUE),
        (${extras}, ${`${RUN}-a-olive`}, 'Olives', 15.25, NULL, NULL, NULL, 'STANDARD', 2, TRUE),
        (${extras}, ${`${RUN}-a-jalapeno`}, 'Jalapeno', 10, NULL, NULL, NULL, NULL, 3, FALSE),
        (${extras}, ${`${RUN}-a-cheese2`}, 'cheese', 25, NULL, NULL, NULL, NULL, 4, TRUE),
        (${size}, ${`${RUN}-a-shalf`}, 'Half', 0, NULL, NULL, NULL, NULL, 1, TRUE),
        (${size}, ${`${RUN}-a-sfull`}, 'Full', 90, NULL, NULL, NULL, NULL, 2, TRUE),
        (${sauces}, ${`${RUN}-a-mayo`}, 'Mayo', 0, NULL, NULL, NULL, NULL, 1, TRUE)`;

    // A store-wide merchant offer and a live flash sale on the pizza; the buyer already used the flash sale here.
    await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata, display_priority)
      VALUES (${`${RUN}-boost`}, ${ids.store}, 'FC boost', 'PERCENTAGE', 10, now() - interval '1 hour', now() + interval '1 day', TRUE, ${sql.json({ conditions_mode: "boost" })}, 1)`;
    const [f] = await sql`INSERT INTO billing_platform_offers (name, coupon_code, offer_kind, service_type, target_scope, merchant_ids, conditions, is_active, is_hidden)
      VALUES ('fc live', ${`FC${RUN}`.toUpperCase()}, 'FLASH_SALE', 'FOOD', 'MERCHANT', ${sql.json([ids.store])},
        ${sql.json({ flash_sale_items: [{ menu_item_id: String(pizza), flash_price: 99 }], max_flash_quantity: 1 })}, TRUE, FALSE)
      RETURNING id`;
    ids.flash = Number(f.id);
    await sql`INSERT INTO flash_sale_redemptions (platform_offer_id, customer_id, store_id, status) VALUES (${ids.flash}, ${buyer}, ${ids.store}, 'reserved')`;
  });

  after(async () => {
    if (!sql) return;
    if (ids.flash) await sql`DELETE FROM billing_platform_offers WHERE id = ${ids.flash}`.catch(() => undefined);
    for (const s of [ids.store, ids.other].filter((x) => x > 0)) {
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ${s}`.catch(() => undefined); // cascades to options and images
      await sql`DELETE FROM store_menu_versions WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_config_versions WHERE store_id = ${s}`.catch(() => undefined);
    }
    if (ids.parent) await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined);
    if (ids.insertedDefault) await sql`DELETE FROM store_onboarding_commission_config WHERE id = 1`.catch(() => undefined);
    try {
      const R = await import("@gatimitra/redis");
      await R.flushCacheWrites();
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

  const keys = () => [
    `${RUN}-pizza`,
    String(ids.items.pizza),
    `${RUN}-plain`,
    String(ids.items.plain),
    `${RUN}-hidden`,
    `${RUN}-rejected`,
    String(ids.items.rejected),
    "no-such-item",
  ];

  async function answer(itemId: string, customer: number | null, cache: "on" | "off") {
    if (cache === "off") process.env.MENU_FULL_CONFIG_CACHE = "off";
    else delete process.env.MENU_FULL_CONFIG_CACHE;
    try {
      return await M.getMenuItemFullConfig(ids.publicId, itemId, customer);
    } finally {
      delete process.env.MENU_FULL_CONFIG_CACHE;
    }
  }

  async function configVersion(storePk: number): Promise<number> {
    const [r] = await sql`SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms FROM store_menu_config_versions WHERE store_id = ${storePk}`;
    return Number(r?.ms ?? 0);
  }

  test("snapshot answers are byte-identical to direct loads, signed out and signed in", async () => {
    C.__resetMenuFullConfigForTests();
    for (const customer of [null, buyer, otherCustomer]) {
      for (const k of keys()) {
        const direct = await answer(k, customer, "off");
        const cached = await answer(k, customer, "on");
        assert.equal(JSON.stringify(cached), JSON.stringify(direct), `item ${k}, customer ${customer}`);
      }
    }
    const pizza = await answer(`${RUN}-pizza`, null, "on");
    assert.ok(pizza);
    assert.equal(pizza.item.id, `${RUN}-pizza`);
    assert.equal(pizza.item.sizeValue, "250.5", "numeric size as the REST read returned it (JSON number)");
    assert.equal(pizza.item.imageUrl, `https://cdn.example.test/${RUN}/approved.webp`, "approved photo wins");
    assert.deepEqual(
      pizza.variants.map((v) => v.name),
      ["FC pizza", "Half", "Full"],
      "base row first; out-of-stock and duplicate-name variants dropped",
    );
    assert.deepEqual(
      pizza.customizations.map((c) => [c.title, c.addons.map((a) => a.name)]),
      [
        ["Extras", ["Cheese", "Olives"]],
        ["Sauces", ["Mayo"]],
      ],
      "mirror and empty groups dropped; out-of-stock and duplicate add-ons dropped; embedded price stripped",
    );
    assert.equal(pizza.customizations[0]!.addons[0]!.sizeValue, "30.50", "add-on size as the previous SQL read returned it (numeric(…,2)::text)");
    assert.equal(await answer(`${RUN}-hidden`, null, "on"), null);
    assert.equal(await answer(`${RUN}-rejected`, null, "on"), null);
    const twin = await answer(String(ids.items.pizza), null, "on");
    assert.equal(twin?.item.name, "FC numeric-id twin", "an item_id equal to another item's numeric id wins");
    assert.equal((await answer(String(ids.items.plain), null, "on"))?.item.id, `${RUN}-plain`, "numeric id lookup");
  });

  test("prices equal the menu's for the same customer; one customer's flash use never reaches another", async () => {
    C.__resetMenuFullConfigForTests();
    P.__resetMenuPriceInputsForTests();
    const menuPrice = async (customer: number | null) => {
      const v = await M.getMenuVersion(ids.publicId, customer);
      const menu = await M.getMenuByStoreId(ids.publicId, undefined, customer, { catalogVersion: v!.catalogVersion });
      const row = menu.items.find((r) => r.item_id === `${RUN}-pizza`);
      return Number(row!.selling_price);
    };
    // The buyer first: their answer must not seed the shared entry with their view.
    const forBuyer = await answer(`${RUN}-pizza`, buyer, "on");
    const anon = await answer(`${RUN}-pizza`, null, "on");
    const other = await answer(`${RUN}-pizza`, otherCustomer, "on");
    assert.equal(anon!.item.price, 99, "flash price for a customer who has not used it");
    assert.equal(other!.item.price, 99);
    assert.ok(forBuyer!.item.price > 99, "the buyer already used the flash sale here");
    assert.equal(anon!.item.price, await menuPrice(null), "same as the menu (signed out)");
    assert.equal(forBuyer!.item.price, await menuPrice(buyer), "same as the menu (buyer)");
    assert.equal(other!.item.price, await menuPrice(otherCustomer), "same as the menu (other customer)");
    // And in reverse order on a fresh snapshot.
    C.__resetMenuFullConfigForTests();
    assert.equal((await answer(`${RUN}-pizza`, null, "on"))!.item.price, 99);
    assert.equal((await answer(`${RUN}-pizza`, buyer, "on"))!.item.price, forBuyer!.item.price);
    assert.equal((await answer(`${RUN}-pizza`, otherCustomer, "on"))!.item.price, 99);
  });

  test("a burst of requests for one store costs one store load", async () => {
    C.__resetMenuFullConfigForTests();
    const before = C.menuFullConfigStats();
    const all = await Promise.all(Array.from({ length: 4 }, () => keys()).flat().map((k) => answer(k, null, "on")));
    const after = C.menuFullConfigStats();
    assert.equal(after.loads - before.loads, 1, "one snapshot load for 32 requests");
    assert.equal(after.itemLoads - before.itemLoads, 0);
    assert.equal(all.filter(Boolean).length, 4 * 4, "4 visible keys × 4");
  });

  test("every tracked write moves the version and the next request shows it", async () => {
    C.__resetMenuFullConfigForTests();
    const pizzaKey = `${RUN}-pizza`;
    const pz = ids.items.pizza!;
    const step = async (label: string, write: () => Promise<unknown>, check: (cfg: Awaited<ReturnType<typeof answer>>) => void) => {
      await answer(pizzaKey, null, "on"); // snapshot warm at the current version
      const v0 = await configVersion(ids.store);
      await write();
      const v1 = await configVersion(ids.store);
      assert.ok(v1 > v0, `${label}: version moved (${v0} → ${v1})`);
      const cached = await answer(pizzaKey, null, "on");
      check(cached);
      assert.equal(JSON.stringify(cached), JSON.stringify(await answer(pizzaKey, null, "off")), `${label}: equals a direct load`);
    };
    await step("variant price", () => sql`UPDATE merchant_menu_item_variants SET variant_price = 130 WHERE variant_id = ${`${RUN}-v-half`}`, (c) => {
      assert.ok(c!.variants.find((v) => v.name === "Half")!.price > 130);
    });
    const halfBefore = (await answer(pizzaKey, null, "off"))!.variants.find((v) => v.name === "Half")!.price;
    await step("variant out of stock", () => sql`UPDATE merchant_menu_item_variants SET in_stock = FALSE WHERE variant_id = ${`${RUN}-v-half`}`, (c) => {
      assert.ok(halfBefore > 0);
      assert.equal(c!.variants.find((v) => v.name === "Half"), undefined);
    });
    await step("add-on added", () => sql`INSERT INTO merchant_menu_item_addons (customization_id, addon_id, addon_name, addon_price, display_order, in_stock)
        VALUES (${ids.groups.extras!}, ${`${RUN}-a-basil`}, 'Basil', 5, 9, TRUE)`, (c) => {
      assert.ok(c!.customizations[0]!.addons.some((a) => a.name === "Basil"));
    });
    await step("add-on out of stock", () => sql`UPDATE merchant_menu_item_addons SET in_stock = FALSE WHERE addon_id = ${`${RUN}-a-olive`}`, (c) => {
      assert.ok(!c!.customizations[0]!.addons.some((a) => a.name === "Olives"));
    });
    await step("group deleted (cascades its add-ons)", () => sql`DELETE FROM merchant_menu_item_customizations WHERE id = ${ids.groups.sauces!}`, (c) => {
      assert.deepEqual(c!.customizations.map((g) => g.title), ["Extras"]);
    });
    await step("group renamed", () => sql`UPDATE merchant_menu_item_customizations SET customization_title = 'Toppings' WHERE id = ${ids.groups.extras!}`, (c) => {
      assert.equal(c!.customizations[0]!.title, "Toppings");
    });
    await step("photo rejected", () => sql`UPDATE merchant_menu_item_images SET moderation_status = 'REJECTED' WHERE menu_item_id = ${pz}`, (c) => {
      assert.equal(c!.item.imageUrl, null, "a rejected primary photo hides the legacy URL too");
    });
    await step("item renamed", () => sql`UPDATE merchant_menu_items SET item_name = 'FC pizza deluxe' WHERE id = ${pz}`, (c) => {
      assert.equal(c!.item.name, "FC pizza deluxe");
    });
    await step("variant moved to another item", () => sql`UPDATE merchant_menu_item_variants SET menu_item_id = ${ids.items.plain!} WHERE variant_id = ${`${RUN}-v-full`}`, (c) => {
      assert.equal(c!.variants.find((v) => v.name === "Full"), undefined);
    });
    await step("item hidden", () => sql`UPDATE merchant_menu_items SET is_active = FALSE WHERE id = ${pz}`, (c) => {
      assert.equal(c, null);
    });

    // A write to another store's menu does not move this store's version.
    const v0 = await configVersion(ids.store);
    const [o] = await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
      VALUES (${ids.other}, ${`${RUN}-other`}, 'FC other', 10, 10, 'APPROVED', TRUE) RETURNING id`;
    assert.equal(await configVersion(ids.store), v0, "other store's write");
    assert.ok((await configVersion(ids.other)) > 0, "other store recorded");
    // A statement that changes no row records nothing.
    const vOther = await configVersion(ids.other);
    await sql`UPDATE merchant_menu_item_addons SET in_stock = TRUE WHERE customization_id = -1`;
    await sql`UPDATE merchant_menu_items SET item_name = item_name WHERE store_id = ${ids.store} AND id = -1`;
    assert.equal(await configVersion(ids.store), v0);
    assert.equal(await configVersion(ids.other), vOther);
    // A whole-item delete (cascading to its options) moves the owner's version once per statement.
    await sql`DELETE FROM merchant_menu_items WHERE id = ${Number(o.id)}`;
    assert.ok((await configVersion(ids.other)) > vOther);
  });

  test("batch route (rank 13): each config equals the single-item route's; one request, one store load", async () => {
    const { default: Fastify } = await import("fastify");
    const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
    const { merchantRoutes, MENU_FULL_CONFIG_BATCH_MAX } = await import("./merchant.routes.js");
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(merchantRoutes, { prefix: "/v1" });
    await app.ready();
    try {
      const { getSql } = await import("../../db/client.js");
      const pg = getSql() as unknown as { options: { debug?: unknown } };
      let statements = 0;
      const count = async <T>(fn: () => Promise<T>) => {
        const prev = pg.options.debug;
        statements = 0;
        pg.options.debug = () => {
          statements += 1;
        };
        try {
          return { value: await fn(), statements };
        } finally {
          pg.options.debug = prev;
        }
      };
      const want = [...keys(), ` ${RUN}-pizza `, `${RUN}-pizza`]; // padded and repeated ids collapse
      const url = `/v1/merchants/${ids.publicId}/menu/full-configs?ids=${encodeURIComponent(want.join(","))}`;

      const { __resetStoreMemo } = await import("./merchant-store-sql.js");
      const cold = () => {
        C.__resetMenuFullConfigForTests();
        P.__resetMenuPriceInputsForTests();
        __resetStoreMemo();
      };
      cold();
      const batch = await count(() => app.inject({ method: "GET", url }));
      assert.equal(batch.value.statusCode, 200, batch.value.body.slice(0, 300));
      const body = batch.value.json() as { configs: Record<string, unknown>; missing: string[] };
      assert.equal(C.menuFullConfigStats().loads, 1, "one snapshot load for the whole batch");
      const unique = [...new Set(keys())];
      for (const k of unique) {
        const single = await app.inject({ method: "GET", url: `/v1/merchants/${ids.publicId}/menu/items/${encodeURIComponent(k)}/full-config` });
        if (single.statusCode === 404) {
          assert.ok(body.missing.includes(k), `missing lists ${k}`);
          assert.equal(body.configs[k], undefined);
        } else {
          assert.equal(single.statusCode, 200);
          assert.equal(JSON.stringify(body.configs[k]), single.body, `batch answer for ${k} equals the single route's`);
        }
      }
      assert.deepEqual(Object.keys(body.configs).length + body.missing.length, unique.length, "duplicates collapsed");

      // The same items, one request each, from a cold start: the statement cost the batch saves.
      cold();
      const singles = await count(() =>
        Promise.all(unique.map((k) => app.inject({ method: "GET", url: `/v1/merchants/${ids.publicId}/menu/items/${encodeURIComponent(k)}/full-config` })))
      );
      console.log(`[bench] full-configs batch: ${unique.length} ids, 1 request, ${batch.statements} statements; singles: ${unique.length} requests, ${singles.statements} statements`);
      assert.ok(batch.statements <= singles.statements, "never more statements than one request per id");

      const tooMany = Array.from({ length: MENU_FULL_CONFIG_BATCH_MAX + 1 }, (_, i) => `x${i}`).join(",");
      const r400 = await app.inject({ method: "GET", url: `/v1/merchants/${ids.publicId}/menu/full-configs?ids=${tooMany}` });
      assert.equal(r400.statusCode, 400);
      const empty = await app.inject({ method: "GET", url: `/v1/merchants/${ids.publicId}/menu/full-configs?ids=${encodeURIComponent(" , ,")}` });
      assert.equal(empty.statusCode, 400);
      const unknownStore = await app.inject({ method: "GET", url: `/v1/merchants/GMFC-no-such-${RUN}/menu/full-configs?ids=a,b` });
      assert.equal(unknownStore.statusCode, 200);
      assert.deepEqual(unknownStore.json(), { configs: {}, missing: ["a", "b"] });
    } finally {
      await app.close();
    }
  });

  test("Redis L2: a cleared in-process copy is served from Redis; Redis refusing connections changes nothing", { skip: REDIS_URL_ ? false : "REDIS_INTEGRATION_URL not set" }, async () => {
    const R = await import("@gatimitra/redis");
    Object.assign(process.env, { REDIS_URL: REDIS_URL_, REDIS_OPTIONAL: "false", REDIS_CACHE_ENABLED: "true", MENU_FULL_CONFIG_REDIS: "true" });
    try {
      C.__resetMenuFullConfigForTests();
      const k = `${RUN}-plain`;
      const first = await answer(k, null, "on");
      await R.flushCacheWrites();
      const loads = C.menuFullConfigStats().loads;
      assert.equal(loads, 1);
      C.__resetMenuFullConfigForTests(); // in-process copy gone (another instance, or a restart)
      const fromRedis = await answer(k, buyer, "on");
      assert.equal(C.menuFullConfigStats().loads, 0, "served from Redis, no database load");
      assert.equal(JSON.stringify(fromRedis), JSON.stringify(await answer(k, buyer, "off")));
      assert.equal(JSON.stringify(first), JSON.stringify(await answer(k, null, "off")));

      // Redis refusing connections (nothing listens on the port).
      await R.closeRedis();
      const net = await import("node:net");
      const srv = net.createServer();
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as import("node:net").AddressInfo).port;
      await new Promise<void>((r) => srv.close(() => r()));
      process.env.REDIS_URL = `redis://127.0.0.1:${port}/9`;
      C.__resetMenuFullConfigForTests();
      for (const key of keys()) {
        assert.equal(JSON.stringify(await answer(key, null, "on")), JSON.stringify(await answer(key, null, "off")), `outage: ${key}`);
      }
      assert.ok(C.menuFullConfigStats().loads >= 1, "loaded from the database");
    } finally {
      await R.closeRedis();
      for (const key of ["REDIS_URL", "REDIS_OPTIONAL", "REDIS_CACHE_ENABLED", "MENU_FULL_CONFIG_REDIS"]) delete process.env[key];
    }
  });
});
