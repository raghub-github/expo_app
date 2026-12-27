/**
 * Food-home "items under ₹X" price inputs on REAL PostgreSQL.
 *
 * The endpoint used to load each store's merchant offers and flash sales one
 * store at a time; it now loads them for all stores together
 * (loadMerchantOffersForPricingByStore, loadActiveFoodFlashSalesForStores).
 * These tests pin that the batch loaders return exactly what the per-store
 * loaders return (which the menu and checkout keep using), and that the prices
 * the endpoint shows equal the store menu's prices for the same items — signed
 * out, and for a customer who already used a flash sale at one store.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table — and only writes synthetic rows it creates and
 * deletes itself. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `iu${Date.now().toString(36)}`;
// Open sea west of the Lakshadweep islands: no real or other synthetic store nearby.
const HOME = { lat: 8.3, lng: 71.3 };

function testEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    MAPBOX_ACCESS_TOKEN: "",
    OSRM_BASE_URL: "",
  };
}

describe("items under price: batch price inputs on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let L: typeof import("../pricing/loadMerchantOffersForPricing.js");
  let F: typeof import("../billing/flashSaleRedemption.service.js");
  let S: typeof import("./foodHomeItemsUnderPrice.service.js");
  let M: typeof import("./merchant.service.js");
  let P: typeof import("./menu-price-inputs.js");
  const ids = {
    parent: 0,
    stores: [] as number[],
    publicIds: [] as string[],
    items: [] as number[],
    flash: [] as number[],
    insertedDefault: false,
  };
  const buyer = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);

  before(async () => {
    sql = postgres(URL_, { max: 8, prepare: false, onnotice: () => undefined });
    // Database test files share global rows (the default commission config): one file at a time.
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    Object.assign(process.env, testEnv());
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    L = await import("../pricing/loadMerchantOffersForPricing.js");
    F = await import("../billing/flashSaleRedemption.service.js");
    S = await import("./foodHomeItemsUnderPrice.service.js");
    M = await import("./merchant.service.js");
    P = await import("./menu-price-inputs.js");

    const def = await sql`SELECT 1 FROM store_onboarding_commission_config WHERE id = 1`;
    if (def.length === 0) {
      ids.insertedDefault = true;
      await sql`INSERT INTO store_onboarding_commission_config (id, plan_name, standard_onboarding_fee, discounted_onboarding_fee, discount_percent, base_service_fee_percent, alert_notice, footer_note, support_contact)
        VALUES (1, 'IU', 0, 0, 0, 18, '', '', '')`;
    }
    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMIU-${RUN}`}, 'IU parent', 'IU owner', ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    // Three approved, visible food stores about 1, 2 and 3 km from HOME.
    for (const k of [0, 1, 2]) {
      const publicId = `GMIU-${RUN}-${k}`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, onboarding_completed, approval_status, has_customer_visible_menu, is_active, is_available, is_accepting_orders)
        VALUES (${publicId}, ${ids.parent}, ${`IU store ${k}`}, 'synthetic address', 'Testcity', 'Teststate', '700001',
          ${HOME.lat + 0.009 * (k + 1)}, ${HOME.lng}, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE)
        RETURNING id, status::text AS status`;
      assert.equal(s.status, "ACTIVE");
      ids.stores.push(Number(s.id));
      ids.publicIds.push(publicId);
    }
    const [a, b] = ids.stores;
    // Two items per store, all under ₹200.
    for (const store of ids.stores) {
      for (const price of [100, 150]) {
        const [it] = await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active, food_type)
          VALUES (${store}, ${`${RUN}-${store}-${price}`}, ${`IU ${store} ${price}`}, ${price}, ${price}, 'APPROVED', TRUE, 'veg') RETURNING id`;
        ids.items.push(Number(it.id));
      }
    }
    const [a1, a2, b1] = [ids.items[0]!, ids.items[1]!, ids.items[2]!];

    // Store A: a store-wide boost, an item offer through the applicability table, plus an
    // expired and an inactive offer that must not load. Store B: an item offer through
    // metadata. Store C: none.
    await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata, display_priority)
      VALUES (${`${RUN}-a-boost`}, ${a}, 'IU boost', 'PERCENTAGE', 10, now() - interval '1 hour', now() + interval '1 day', TRUE, ${sql.json({ conditions_mode: "boost" })}, 1)`;
    const [aItem] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata, display_priority)
      VALUES (${`${RUN}-a-item`}, ${a}, 'IU item', 'PERCENTAGE', 20, now() - interval '1 hour', now() + interval '1 day', TRUE, ${sql.json({ conditions_mode: "boost" })}, 5)
      RETURNING id`;
    await sql`INSERT INTO merchant_offer_applicability (offer_id, applicability_type, menu_item_id) VALUES (${aItem.id}, 'SPECIFIC_ITEMS', ${a2})`;
    await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata)
      VALUES (${`${RUN}-a-old`}, ${a}, 'IU expired', 'PERCENTAGE', 50, now() - interval '3 days', now() - interval '1 day', TRUE, ${sql.json({ conditions_mode: "boost" })})`;
    await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata)
      VALUES (${`${RUN}-a-off`}, ${a}, 'IU inactive', 'PERCENTAGE', 50, now() - interval '1 hour', now() + interval '1 day', FALSE, ${sql.json({ conditions_mode: "boost" })})`;
    await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata)
      VALUES (${`${RUN}-b-item`}, ${b}, 'IU b item', 'PERCENTAGE', 15, now() - interval '1 hour', now() + interval '1 day', TRUE,
        ${sql.json({ conditions_mode: "boost", menu_item_ids: [String(b1)] })})`;

    // Flash sales: one live for A and B; one ended; one out of budget; one hidden; one for rides.
    const flash = async (name: string, stores: number[], extra: { ends?: string; budget?: [number, number]; hidden?: boolean; service?: string }) => {
      const conditions = { flash_sale_items: [{ menu_item_id: String(a1), flash_price: 40 }, { menu_item_id: String(b1), flash_price: 45 }], max_flash_quantity: 1 };
      const [f] = await sql`INSERT INTO billing_platform_offers (name, coupon_code, offer_kind, service_type, target_scope, merchant_ids, conditions, is_active, is_hidden,
          ends_at, budget_total, budget_used)
        VALUES (${name}, ${`IU${name}${RUN}`.toUpperCase()}, 'FLASH_SALE', ${extra.service ?? "FOOD"}, 'MERCHANT', ${sql.json(stores)}, ${sql.json(conditions)}, TRUE,
          ${extra.hidden === true}, ${extra.ends ? sql`now() - ${extra.ends}::interval` : null},
          ${extra.budget ? extra.budget[0] : null}, ${extra.budget ? extra.budget[1] : 0})
        RETURNING id`;
      ids.flash.push(Number(f.id));
      return Number(f.id);
    };
    const live = await flash("live", [a, b], {});
    await flash("ended", [a, b], { ends: "1 minute" });
    await flash("spent", [a], { budget: [10, 10] });
    await flash("hidden", [a], { hidden: true });
    await flash("ride", [a], { service: "RIDE" });
    // The buyer already used the live flash sale at store A (not at B).
    await sql`INSERT INTO flash_sale_redemptions (platform_offer_id, customer_id, store_id, status) VALUES (${live}, ${buyer}, ${a}, 'reserved')`;
  });

  after(async () => {
    if (!sql) return;
    for (const f of ids.flash) await sql`DELETE FROM billing_platform_offers WHERE id = ${f}`.catch(() => undefined); // cascades to redemptions
    for (const s of ids.stores) {
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_versions WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${s}`.catch(() => undefined);
    }
    await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined); // cascades to stores, offers, applicability
    if (ids.insertedDefault) await sql`DELETE FROM store_onboarding_commission_config WHERE id = 1`.catch(() => undefined);
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("merchant offers: the batch loader returns exactly the per-store lists", async () => {
    const missing = 999_999_999;
    const batch = await L.loadMerchantOffersForPricingByStore([...ids.stores, missing, ids.stores[0]!]);
    assert.deepEqual([...batch.keys()].sort(), [...ids.stores, missing].sort(), "every requested store, once");
    for (const s of [...ids.stores, missing]) {
      assert.deepEqual(batch.get(s), await L.loadMerchantOffersForPricing(s), `store ${s}`);
    }
    const [a, b, c] = ids.stores;
    assert.deepEqual(batch.get(a)!.map((o) => o.title), ["IU item", "IU boost"], "active only, display priority first");
    assert.deepEqual(batch.get(a)![0]!.metadata.menu_item_ids, [String(ids.items[1]), `${RUN}-${a}-150`], "applicability ids");
    assert.equal(batch.get(b)!.length, 1);
    assert.deepEqual(batch.get(c), []);
    assert.equal((await L.loadMerchantOffersForPricingByStore([])).size, 0);
  });

  test("flash sales: the batch loader returns exactly the per-store lists, signed out and signed in", async () => {
    const [a, b, c] = ids.stores;
    for (const customer of [null, buyer, buyer + 1]) {
      const batch = await F.loadActiveFoodFlashSalesForStores([...ids.stores, c!], customer);
      assert.deepEqual([...batch.keys()].sort(), [...ids.stores].sort());
      for (const s of ids.stores) {
        assert.deepEqual(batch.get(s), await F.loadActiveFoodFlashSalesForStore(s, customer), `store ${s}, customer ${customer}`);
      }
    }
    const live = ids.flash[0]!;
    const anon = await F.loadActiveFoodFlashSalesForStores(ids.stores, null);
    assert.deepEqual(anon.get(a)!.map((o) => o.id), [live], "ended, spent, hidden and ride offers excluded");
    assert.deepEqual(anon.get(b)!.map((o) => o.id), [live]);
    assert.deepEqual(anon.get(c), []);
    const mine = await F.loadActiveFoodFlashSalesForStores(ids.stores, buyer);
    assert.deepEqual(mine.get(a), [], "used at store A: no flash price there");
    assert.deepEqual(mine.get(b)!.map((o) => o.id), [live], "store-scoped: still offered at B");
    const used = await F.usedFoodFlashOfferIdsForCustomerStores(buyer, ids.stores, [live]);
    assert.deepEqual([...used.entries()].map(([s, set]) => [s, [...set]]), [[a, [live]]]);
    for (const s of ids.stores) {
      assert.deepEqual([...(used.get(s) ?? new Set())], [...(await F.usedFoodFlashOfferIdsForCustomerStore(buyer, s, [live]))]);
    }
  });

  test("the endpoint shows the store menu's price for every item (signed out and signed in)", async () => {
    for (const customer of [null, buyer]) {
      P.__resetMenuPriceInputsForTests();
      const flat = await S.listFoodItemsUnderPrice({ lat: HOME.lat, lng: HOME.lng, maxPrice: 200, limit: 60, customerId: customer });
      const grouped = await S.listFoodItemsUnderPriceGrouped({ lat: HOME.lat, lng: HOME.lng, maxPrice: 200, maxStores: 10, itemsPerStore: 10, customerId: customer });
      const mine = flat.filter((i) => ids.items.includes(i.menuItemPk));
      assert.equal(mine.length, ids.items.length, `all ${ids.items.length} synthetic items listed (customer ${customer})`);
      const groupedItems = grouped.filter((g) => ids.publicIds.includes(g.storePublicId)).flatMap((g) => g.items);
      assert.equal(groupedItems.length, ids.items.length);
      for (const [k, publicId] of ids.publicIds.entries()) {
        const menu = await M.getMenuByStoreId(publicId, undefined, customer);
        for (const m of menu.items) {
          const expected = Number(m.selling_price);
          const inFlat = mine.find((i) => i.menuItemPk === Number(m.id));
          const inGrouped = groupedItems.find((i) => i.menuItemPk === Number(m.id));
          assert.ok(inFlat && inGrouped, `item ${m.id} of store ${k} listed`);
          assert.equal(inFlat.price, expected, `flat price = menu price (store ${k}, item ${m.id}, customer ${customer})`);
          assert.equal(inGrouped.price, expected, `grouped price = menu price (store ${k}, item ${m.id}, customer ${customer})`);
        }
      }
      const a1 = mine.find((i) => i.menuItemPk === ids.items[0])!;
      const b1 = mine.find((i) => i.menuItemPk === ids.items[2])!;
      if (customer == null) assert.equal(a1.price, 40, "flash price at A for a new customer");
      else assert.notEqual(a1.price, 40, "no flash price at A after using it there");
      assert.equal(b1.price, 45, "flash price at B either way");
    }
  });
});
