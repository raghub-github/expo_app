/**
 * Menu versioning + snapshot cache on REAL PostgreSQL: migration 0662 triggers,
 * the real getMenuVersion / getMenuDelta / getMenuByStoreId SQL, and the
 * production constraints. Runs only against DB_INTEGRATION_URL — a local
 * database with the `gm_local_dev_marker` table (scripts/dev-db) — and only
 * writes synthetic rows it creates and deletes itself. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `mv${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function testEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) env[k] = undefined;
  return {
    ...env,
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    MENU_SNAPSHOT_TTL_MS: "60000",
  };
}

describe("menu versioning on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let M: typeof import("./merchant.service.js");
  let C: typeof import("./menu-snapshot.cache.js");
  const ids = { parent: 0, a: 0, b: 0, aPublic: "", bPublic: "", cat: 0, insertedDefault: false, flashOffer: 0 };

  const changedAt = async (storePk: number) =>
    (await sql`SELECT changed_at FROM store_menu_versions WHERE store_id = ${storePk}`)[0]?.changed_at as Date | undefined;
  const addItem = async (storePk: number, name: string, price = 100) => {
    const [r] = await sql`INSERT INTO merchant_menu_items (store_id, category_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
      VALUES (${storePk}, ${storePk === ids.a ? ids.cat : null}, ${`${RUN}-${name}`}, ${name}, ${price}, ${price}, 'APPROVED', TRUE)
      RETURNING id, updated_at`;
    return { id: Number(r.id), updatedAt: r.updated_at as Date };
  };
  const addImage = async (itemId: number) => {
    const [r] = await sql`INSERT INTO merchant_menu_item_images (menu_item_id, image_url, moderation_status, is_primary)
      VALUES (${itemId}, ${`https://img.invalid/${RUN}/${itemId}.webp`}, 'approved', TRUE) RETURNING id`;
    return Number(r.id);
  };

  before(async () => {
    sql = postgres(URL_, { max: 8, prepare: false, onnotice: () => undefined });
    // Database test files share global rows (the default commission config): one file at a time.
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.store_menu_versions') AS v`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(marker[0]?.v, "apply backend/drizzle/0662_store_menu_versions.sql to the local database first");
    Object.assign(process.env, testEnv());
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    M = await import("./merchant.service.js");
    C = await import("./menu-snapshot.cache.js");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMMV-${RUN}`}, 'MV parent', 'MV owner', ${`+9198${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    for (const key of ["a", "b"] as const) {
      const publicId = `GMMV-${RUN}-${key}`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
        VALUES (${publicId}, ${ids.parent}, ${`MV store ${key}`}, 'synthetic address', 'Testcity', 'Teststate', '700001') RETURNING id`;
      ids[key] = Number(s.id);
      ids[key === "a" ? "aPublic" : "bPublic"] = publicId;
    }
    const [c] = await sql`INSERT INTO merchant_menu_categories (store_id, category_name, display_order, is_active)
      VALUES (${ids.a}, 'MV mains', 1, TRUE) RETURNING id`;
    ids.cat = Number(c.id);
    const def = await sql`SELECT 1 FROM store_onboarding_commission_config WHERE id = 1`;
    if (def.length === 0) {
      ids.insertedDefault = true;
      await sql`INSERT INTO store_onboarding_commission_config (id, plan_name, standard_onboarding_fee, discounted_onboarding_fee, discount_percent, base_service_fee_percent, alert_notice, footer_note, support_contact)
        VALUES (1, 'MV', 0, 0, 0, 18, '', '', '')`;
    }
  });

  after(async () => {
    if (!sql) return;
    for (const s of [ids.a, ids.b]) {
      await sql`DELETE FROM merchant_menu_items WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM merchant_menu_categories WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_versions WHERE store_id = ${s}`.catch(() => undefined);
      await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${s}`.catch(() => undefined);
    }
    if (ids.flashOffer) await sql`DELETE FROM billing_platform_offers WHERE id = ${ids.flashOffer}`.catch(() => undefined); // cascades to redemptions
    await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined); // cascades to stores, offers, commission rules
    if (ids.insertedDefault) await sql`DELETE FROM store_onboarding_commission_config WHERE id = 1`.catch(() => undefined);
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("updated_at is maintained on real changes only; an explicit value is kept", async () => {
    const it = await addItem(ids.a, "touch");
    await sleep(5);
    await sql`UPDATE merchant_menu_items SET selling_price = 120 WHERE id = ${it.id}`;
    const [r1] = await sql`SELECT updated_at FROM merchant_menu_items WHERE id = ${it.id}`;
    assert.ok((r1.updated_at as Date) > it.updatedAt, "price change moves updated_at");

    await sleep(5);
    await sql`UPDATE merchant_menu_items SET selling_price = 120 WHERE id = ${it.id}`;
    const [r2] = await sql`SELECT updated_at FROM merchant_menu_items WHERE id = ${it.id}`;
    assert.equal((r2.updated_at as Date).getTime(), (r1.updated_at as Date).getTime(), "no-op update keeps updated_at");

    await sql`UPDATE merchant_menu_items SET selling_price = 130, updated_at = '2030-01-01T00:00:00Z' WHERE id = ${it.id}`;
    const [r3] = await sql`SELECT updated_at FROM merchant_menu_items WHERE id = ${it.id}`;
    assert.equal((r3.updated_at as Date).toISOString(), "2030-01-01T00:00:00.000Z", "writer-set value kept");
    await sql`UPDATE merchant_menu_items SET updated_at = now() WHERE id = ${it.id}`;

    // The change check compares whole rows: NULL vs '' and jsonb / array edits count as changes;
    // re-writing an equal jsonb value (different key order) does not.
    const touchedBy = async (label: string, change: () => Promise<unknown>, expectMove: boolean) => {
      const [before] = await sql`SELECT updated_at FROM merchant_menu_items WHERE id = ${it.id}`;
      await sleep(5);
      await change();
      const [afterRow] = await sql`SELECT updated_at FROM merchant_menu_items WHERE id = ${it.id}`;
      const moved = (afterRow.updated_at as Date).getTime() !== (before.updated_at as Date).getTime();
      assert.equal(moved, expectMove, label);
    };
    await touchedBy("NULL -> '' description", () => sql`UPDATE merchant_menu_items SET item_description = '' WHERE id = ${it.id}`, true);
    await touchedBy("'' -> NULL description", () => sql`UPDATE merchant_menu_items SET item_description = NULL WHERE id = ${it.id}`, true);
    await touchedBy("jsonb edit", () => sql`UPDATE merchant_menu_items SET item_metadata = '{"a":1,"b":2}'::jsonb WHERE id = ${it.id}`, true);
    await touchedBy("equal jsonb, other key order", () => sql`UPDATE merchant_menu_items SET item_metadata = '{"b":2,"a":1}'::jsonb WHERE id = ${it.id}`, false);
    await touchedBy("array edit", () => sql`UPDATE merchant_menu_items SET allergens = ARRAY['nuts'] WHERE id = ${it.id}`, true);
    await touchedBy("same array", () => sql`UPDATE merchant_menu_items SET allergens = ARRAY['nuts'] WHERE id = ${it.id}`, false);

    const [c0] = await sql`SELECT updated_at FROM merchant_menu_categories WHERE id = ${ids.cat}`;
    await sleep(5);
    await sql`UPDATE merchant_menu_categories SET category_name = 'MV mains 2' WHERE id = ${ids.cat}`;
    const [c1] = await sql`SELECT updated_at FROM merchant_menu_categories WHERE id = ${ids.cat}`;
    assert.ok((c1.updated_at as Date) > (c0.updated_at as Date), "category");

    const img = await addImage(it.id);
    const [i0] = await sql`SELECT updated_at FROM merchant_menu_item_images WHERE id = ${img}`;
    await sleep(5);
    await sql`UPDATE merchant_menu_item_images SET moderation_status = 'rejected' WHERE id = ${img}`;
    const [i1] = await sql`SELECT updated_at FROM merchant_menu_item_images WHERE id = ${img}`;
    assert.ok((i1.updated_at as Date) > (i0.updated_at as Date), "image moderation");
  });

  test("deletes and moves record a strictly increasing per-store change time", async () => {
    const x = await addItem(ids.a, "del-x");
    const y = await addItem(ids.a, "del-y");
    const before = await changedAt(ids.a);
    await sql`DELETE FROM merchant_menu_items WHERE id IN ${sql([x.id, y.id])}`;
    const t1 = await changedAt(ids.a);
    assert.ok(t1 && (!before || t1 > before), "multi-row delete records the store");
    const rows = await sql`SELECT count(*)::int AS n FROM store_menu_versions WHERE store_id = ${ids.a}`;
    assert.equal(rows[0]!.n, 1, "one row per store");

    // Back-to-back deletes in one transaction: still strictly increasing.
    const z1 = await addItem(ids.a, "del-z1");
    const z2 = await addItem(ids.a, "del-z2");
    let mid: Date | undefined;
    await sql.begin(async (tx) => {
      await tx`DELETE FROM merchant_menu_items WHERE id = ${z1.id}`;
      mid = (await tx`SELECT changed_at FROM store_menu_versions WHERE store_id = ${ids.a}`)[0]?.changed_at;
      await tx`DELETE FROM merchant_menu_items WHERE id = ${z2.id}`;
    });
    const t2 = await changedAt(ids.a);
    assert.ok(mid && t2 && t2 > mid && mid > t1!, "strictly increasing");

    // Direct image delete (item stays) and cascaded image delete (item deleted).
    const w = await addItem(ids.a, "img-w");
    const imgW = await addImage(w.id);
    const t3 = await changedAt(ids.a);
    await sql`DELETE FROM merchant_menu_item_images WHERE id = ${imgW}`;
    const t4 = await changedAt(ids.a);
    assert.ok(t4! > t3!, "direct image delete");
    await addImage(w.id);
    await sql`DELETE FROM merchant_menu_items WHERE id = ${w.id}`; // cascades to the image
    assert.ok((await changedAt(ids.a))! > t4!, "item delete with cascaded image");

    // Moving an item to another store: the old store lost a row.
    const m = await addItem(ids.a, "move-me");
    const t5 = await changedAt(ids.a);
    await sql`UPDATE merchant_menu_items SET store_id = ${ids.b}, category_id = NULL WHERE id = ${m.id}`;
    assert.ok((await changedAt(ids.a))! > t5!, "move records the old store");
    const tb = await changedAt(ids.b);
    await sql`UPDATE merchant_menu_items SET item_name = 'moved' WHERE id = ${m.id}`;
    assert.equal((await changedAt(ids.b))?.getTime(), tb?.getTime(), "ordinary update records nothing");

    // Deleting a category (items' category_id is set NULL by the FK).
    const [c] = await sql`INSERT INTO merchant_menu_categories (store_id, category_name, is_active) VALUES (${ids.b}, 'MV temp', TRUE) RETURNING id`;
    const t6 = await changedAt(ids.b);
    await sql`DELETE FROM merchant_menu_categories WHERE id = ${c.id}`;
    assert.ok((await changedAt(ids.b))! > (t6 ?? new Date(0)), "category delete");
  });

  test("concurrent deletes on one store: no errors or deadlocks, one row", async () => {
    const items = await Promise.all(Array.from({ length: 20 }, (_, i) => addItem(ids.a, `cc-${i}`)));
    const before = await changedAt(ids.a);
    await Promise.all(items.map((it) => sql`DELETE FROM merchant_menu_items WHERE id = ${it.id}`));
    const t = await changedAt(ids.a);
    assert.ok(t! > before!);
    const rows = await sql`SELECT count(*)::int AS n FROM store_menu_versions WHERE store_id = ${ids.a}`;
    assert.equal(rows[0]!.n, 1);
  });

  test("getMenuVersion: deletes move it forward; store-row edits move menuVersion but not catalogVersion", async () => {
    const it = await addItem(ids.a, "ver");
    const v1 = (await M.getMenuVersion(ids.aPublic))!;
    assert.ok(v1.menuVersion > 0);
    await sleep(5);
    await sql`DELETE FROM merchant_menu_items WHERE id = ${it.id}`;
    const v2 = (await M.getMenuVersion(ids.aPublic))!;
    assert.ok(v2.menuVersion > v1.menuVersion, "a delete never leaves the version unchanged or lower");
    assert.ok(BigInt(v2.catalogVersion) > BigInt(v1.catalogVersion));
    assert.equal(v2.menuChangedAtMs > 0, true);
    assert.notEqual(v2.etag, v1.etag);

    await sleep(5);
    await sql`UPDATE merchant_stores SET store_description = ${`desc ${Date.now()}`} WHERE id = ${ids.a}`;
    const v3 = (await M.getMenuVersion(ids.aPublic))!;
    assert.ok(v3.menuVersion > v2.menuVersion, "store row edits still change the ETag");
    assert.equal(v3.catalogVersion, v2.catalogVersion, "…but not the snapshot key");
  });

  test("getMenuDelta: a client older than a delete must fully resync; newer clients get deltas", async () => {
    const keep = await addItem(ids.a, "delta-keep");
    const gone = await addItem(ids.a, "delta-gone");
    const v0 = (await M.getMenuVersion(ids.aPublic))!;
    await sleep(5);
    await sql`DELETE FROM merchant_menu_items WHERE id = ${gone.id}`;
    const d1 = (await M.getMenuDelta(ids.aPublic, v0.menuVersion))!;
    assert.equal(d1.requiresFullSync, true);

    const v1 = (await M.getMenuVersion(ids.aPublic))!;
    await sleep(5);
    await sql`UPDATE merchant_menu_items SET selling_price = 150 WHERE id = ${keep.id}`; // no updated_at from the writer
    const d2 = (await M.getMenuDelta(ids.aPublic, v1.menuVersion))!;
    assert.equal(d2.requiresFullSync, undefined);
    assert.deepEqual(d2.changedRows?.map((r) => Number(r.id)), [keep.id], "trigger-set updated_at reaches the delta");

    const v2 = (await M.getMenuVersion(ids.aPublic))!;
    const d3 = (await M.getMenuDelta(ids.aPublic, v2.menuVersion))!;
    assert.equal(d3.unchanged, true);
  });

  test("menu snapshot: one load per catalog version, writes and timed stock reach customers, search bypasses", async () => {
    C.__resetMenuSnapshotsForTests();
    const it = await addItem(ids.b, "snap", 200);
    const get = async () => {
      const v = (await M.getMenuVersion(ids.bPublic))!;
      const r = await M.getMenuByStoreId(ids.bPublic, undefined, null, { catalogVersion: v.catalogVersion });
      return r.items.find((m) => Number(m.id) === it.id) as (typeof r.items)[number] & { effective_in_stock?: boolean };
    };

    const first = await get();
    assert.ok(first, "item visible");
    const priceA = Number(first.selling_price);
    for (let i = 0; i < 5; i++) await get();
    assert.equal(C.menuSnapshotStats().loads, 1, "repeat reads come from the snapshot");

    // Customer prices are applied per request: the snapshot keeps the merchant's net price.
    const again = await get();
    assert.equal(Number(again.selling_price), priceA, "pricing a copy did not compound");

    await sleep(5);
    await sql`UPDATE merchant_menu_items SET selling_price = 300, base_price = 300 WHERE id = ${it.id}`;
    const changed = await get();
    assert.ok(Number(changed.selling_price) > priceA, "a price change is visible on the next read");
    assert.equal(C.menuSnapshotStats().loads, 2);

    await sql`UPDATE merchant_stores SET store_description = ${`desc ${Date.now()}`} WHERE id = ${ids.b}`;
    await get();
    assert.equal(C.menuSnapshotStats().loads, 2, "store-row edits keep the snapshot");

    // Timed out-of-stock: hidden stock now, back in stock once the time passes — with no write.
    await sql`UPDATE merchant_menu_items SET out_of_stock_until = now() + interval '1200 milliseconds', out_of_stock_updated_at = now() WHERE id = ${it.id}`;
    const oos = await get();
    assert.equal(oos.effective_in_stock, false);
    await sleep(1400);
    const back = await get();
    assert.equal(back.effective_in_stock, true, "expiry moves the version, so the snapshot reloads");

    const loads = C.menuSnapshotStats().loads;
    const s = await M.getMenuByStoreId(ids.bPublic, "snap", null);
    assert.ok(s.items.some((m) => Number(m.id) === it.id));
    assert.equal(C.menuSnapshotStats().loads, loads, "searches read the database directly");
  });

  test("price inputs: commission, offers, schedules and flash sales move the version; repeats and counters do not", async () => {
    const P = await import("./menu-price-inputs.js");
    const { markupRupeesPaise } = await import("../commission/pricing.js");
    // Each look starts from the database, as a new instance would (no 2 s memo).
    const look = async (customerPk?: number | null) => {
      P.__resetMenuPriceInputsForTests();
      return (await M.getMenuVersion(ids.aPublic, customerPk))!;
    };
    const priceOf = async (itemPk: number) => {
      P.__resetMenuPriceInputsForTests();
      const r = await M.getMenuByStoreId(ids.aPublic, undefined, null);
      return Number(r.items.find((m) => Number(m.id) === itemPk)!.selling_price);
    };
    const item = await addItem(ids.a, "price", 100);

    const v0 = await look();
    assert.ok(v0.priceChangedAtMs > 0, "the first look records the store's price fingerprint");
    const again = await look();
    assert.equal(again.priceChangedAtMs, v0.priceChangedAtMs, "same inputs: same time");
    assert.equal(again.etag, v0.etag, "same inputs: same ETag");

    // Commission override (0661 bumps the commission version; menu reads are authoritative).
    await sleep(5);
    await sql`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
      VALUES (${ids.a}, 'FOOD', 'PERCENTAGE', 22, now() - interval '1 minute', 'MANUAL_OVERRIDE', TRUE, 100)`;
    const v1 = await look();
    assert.ok(v1.priceChangedAtMs > v0.priceChangedAtMs && v1.menuVersion > v0.menuVersion, "commission change moves the version");
    assert.notEqual(v1.etag, v0.etag);
    assert.equal((await M.getMenuDelta(ids.aPublic, v0.menuVersion))!.requiresFullSync, true, "older clients reload in full");
    assert.equal(await priceOf(item.id), markupRupeesPaise(100, 22), "the menu is priced with the new commission");

    // A scheduled override starts with no write at its start time.
    await sql`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
      VALUES (${ids.a}, 'FOOD', 'PERCENTAGE', 25, now() + interval '1500 milliseconds', 'MANUAL_OVERRIDE', TRUE, 200)`;
    const v2 = await look();
    assert.equal(v2.priceChangedAtMs, v1.priceChangedAtMs, "a future rule changes nothing yet");
    await sleep(1800);
    const v3 = await look();
    assert.ok(v3.priceChangedAtMs > v2.priceChangedAtMs, "the rule's start moves the version");
    assert.equal(await priceOf(item.id), markupRupeesPaise(100, 25));

    // Store offer: added, counter-only update, edited, expires on its own.
    await sleep(5);
    const [o] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata)
      VALUES (${`${RUN}-boost`}, ${ids.a}, 'MV boost', 'PERCENTAGE', 10, now() - interval '1 minute', now() + interval '1 day', TRUE, ${sql.json({ conditions_mode: "boost" })})
      RETURNING id`;
    const v4 = await look();
    assert.ok(v4.priceChangedAtMs > v3.priceChangedAtMs, "a new offer moves the version");
    const boosted = await priceOf(item.id);
    assert.equal(boosted, markupRupeesPaise(90, 25), "10% store boost before commission");

    await sql`UPDATE merchant_offers SET current_uses = current_uses + 5 WHERE id = ${o.id}`;
    const v5 = await look();
    assert.equal(v5.priceChangedAtMs, v4.priceChangedAtMs, "usage counters do not move it");

    await sleep(5);
    await sql`UPDATE merchant_offers SET discount_percentage = 20 WHERE id = ${o.id}`;
    const v6 = await look();
    assert.ok(v6.priceChangedAtMs > v5.priceChangedAtMs, "discount edit moves it");

    await sql`UPDATE merchant_offers SET valid_till = now() + interval '1500 milliseconds' WHERE id = ${o.id}`;
    const v7 = await look();
    assert.equal(v7.priceChangedAtMs, v6.priceChangedAtMs, "end time edit alone shows the same prices");
    await sleep(1800);
    const v8 = await look();
    assert.ok(v8.priceChangedAtMs > v7.priceChangedAtMs, "the offer's expiry moves the version with no write");
    assert.equal(await priceOf(item.id), markupRupeesPaise(100, 25));

    // Platform flash sale on this store, then one customer uses it.
    await sleep(5);
    const [f] = await sql`INSERT INTO billing_platform_offers (name, coupon_code, offer_kind, service_type, target_scope, merchant_ids, conditions, is_active)
      VALUES ('MV flash', ${`MVF${RUN.toUpperCase()}`}, 'FLASH_SALE', 'FOOD', 'MERCHANT', ${sql.json([ids.a])},
        ${sql.json({ flash_sale_items: [{ menu_item_id: String(item.id), flash_price: 40 }], max_flash_quantity: 1 })}, TRUE)
      RETURNING id`;
    ids.flashOffer = Number(f.id);
    const v9 = await look();
    assert.ok(v9.priceChangedAtMs > v8.priceChangedAtMs, "a flash sale moves the version");

    const buyer = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
    const other = buyer + 1;
    const anonBefore = await look();
    const buyerBefore = await look(buyer);
    const otherBefore = await look(other);
    assert.notEqual(anonBefore.etag, buyerBefore.etag, "signed-in and signed-out ETags differ");
    assert.notEqual(buyerBefore.etag, otherBefore.etag, "two customers' ETags differ");
    assert.equal(buyerBefore.menuVersion, anonBefore.menuVersion);
    await sleep(5);
    await sql`INSERT INTO flash_sale_redemptions (platform_offer_id, customer_id, store_id, status)
      VALUES (${f.id}, ${buyer}, ${ids.a}, 'consumed')`;
    const buyerAfter = await look(buyer);
    assert.ok(buyerAfter.menuVersion > buyerBefore.menuVersion, "the buyer's own version moves");
    assert.equal((await M.getMenuDelta(ids.aPublic, buyerBefore.menuVersion, buyer))!.requiresFullSync, true);
    assert.equal((await look()).menuVersion, anonBefore.menuVersion, "signed-out version unchanged");
    assert.equal((await look(other)).menuVersion, otherBefore.menuVersion, "other customers unchanged");
    P.__resetMenuPriceInputsForTests();
    const forBuyer = await M.getMenuByStoreId(ids.aPublic, undefined, buyer);
    const forOther = await M.getMenuByStoreId(ids.aPublic, undefined, other);
    const flashOf = (r: typeof forBuyer) => Number(r.items.find((m) => Number(m.id) === item.id)!.selling_price);
    assert.equal(flashOf(forOther), 40, "flash price for a customer who has not used it");
    assert.equal(flashOf(forBuyer), markupRupeesPaise(100, 25), "no flash price after using it");
    assert.equal(flashOf(forOther), 40, "pricing the buyer's copy did not change the shared inputs");
  });

  test("price version compare-and-set: concurrent instances agree on one time; changes only move forward", async () => {
    const P = await import("./menu-price-inputs.js");
    const P2 = (await import(`./menu-price-inputs.js?instance=${2}`)) as typeof P;
    await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
    const none = { fingerprint: null, changedAtMs: 0 };
    const first = await Promise.all(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? P2 : P).settleMenuPriceChangedAtMs(ids.b, "fp-one", none)),
    );
    assert.equal(new Set(first).size, 1, `one change time across instances (${[...new Set(first)].join(",")})`);
    const rows = await sql`SELECT count(*)::int AS n FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
    assert.equal(rows[0]!.n, 1);

    const stale = { fingerprint: "fp-older", changedAtMs: 1 };
    assert.equal(await P.settleMenuPriceChangedAtMs(ids.b, "fp-one", stale), first[0], "a stale reader of the same fingerprint gets the stored time");

    const flips = [];
    for (const fp of ["fp-two", "fp-one", "fp-two"]) flips.push(await P2.settleMenuPriceChangedAtMs(ids.b, fp, none));
    assert.ok(flips[0]! > first[0]! && flips[1]! > flips[0]! && flips[2]! > flips[1]!, "every recorded change is later than the last");

    // A clock that steps back cannot make the stored time go back.
    await sql`UPDATE store_menu_price_versions SET changed_at = now() + interval '1 hour' WHERE store_id = ${ids.b}`;
    const [ahead] = await sql`SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
    const next = await P.settleMenuPriceChangedAtMs(ids.b, "fp-three", none);
    assert.ok(next > Number(ahead.ms), "still strictly after the stored time");
  });

  test("recurring offer window (store local time): two instances change version and ETag exactly at the boundary", async (t) => {
    const P = await import("./menu-price-inputs.js");
    const P2 = (await import(`./menu-price-inputs.js?instance=${3}`)) as typeof P;
    const windowedItem = await addItem(ids.b, "windowed", 100);
    await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
    const [evening] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata,
        applicable_time_start, applicable_time_end)
      VALUES (${`${RUN}-evening`}, ${ids.b}, 'MV evening', 'PERCENTAGE', 15, now() - interval '2 days', now() + interval '2 days', TRUE,
        ${sql.json({ conditions_mode: "boost" })}, '18:00', '22:00') RETURNING id`;
    t.after(async () => {
      t.mock.timers.reset();
      await sql`DELETE FROM merchant_offers WHERE id = ${evening.id}`;
      await sql`DELETE FROM merchant_menu_items WHERE id = ${windowedItem.id}`;
      await sql`DELETE FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
      P.__resetMenuPriceInputsForTests();
      P2.__resetMenuPriceInputsForTests();
    });
    // Today's date in Asia/Kolkata, so the mocked instants stay inside valid_from/valid_till.
    const istYmd = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    const at = (hms: string) => new Date(`${istYmd}T${hms}+05:30`).getTime();
    P.__resetMenuPriceInputsForTests();
    P2.__resetMenuPriceInputsForTests();
    t.mock.timers.enable({ apis: ["Date"], now: at("17:59:59.500") });

    const stored = async () => {
      const [r] = await sql`SELECT fingerprint, (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms FROM store_menu_price_versions WHERE store_id = ${ids.b}`;
      return { fingerprint: (r?.fingerprint as string | undefined) ?? null, changedAtMs: Number(r?.ms ?? 0) };
    };
    const both = async () => {
      const [a, b] = await Promise.all([P.getMenuPriceInputs(ids.b), P2.getMenuPriceInputs(ids.b)]);
      const s0 = await stored();
      const times = await Promise.all([
        P.settleMenuPriceChangedAtMs(ids.b, a.fingerprint, s0),
        P2.settleMenuPriceChangedAtMs(ids.b, b.fingerprint, s0),
      ]);
      return { a, b, times };
    };

    const closed = await both();
    assert.equal(closed.a.fingerprint, closed.b.fingerprint, "instances agree before the window");
    assert.equal(closed.times[0], closed.times[1], "one change time");
    const vClosed = (await M.getMenuVersion(ids.bPublic))!;

    t.mock.timers.setTime(at("17:59:59.900"));
    const stillClosed = await both();
    assert.equal(stillClosed.a, closed.a, "memo still serves inside the same state");
    assert.equal(stillClosed.times[0], closed.times[0], "no change before 18:00");

    t.mock.timers.setTime(at("18:00:00.000"));
    const open = await both();
    assert.notEqual(open.a, closed.a, "memo expired at the window start, not 2 s later");
    assert.notEqual(open.a.fingerprint, closed.a.fingerprint, "the open window changes the price inputs");
    assert.equal(open.a.fingerprint, open.b.fingerprint, "instances agree after the window opens");
    assert.equal(open.times[0], open.times[1], "one change time across instances");
    assert.ok(open.times[0]! > closed.times[0]!, "the version moves forward");
    const vOpen = (await M.getMenuVersion(ids.bPublic))!;
    assert.ok(vOpen.menuVersion > vClosed.menuVersion && vOpen.etag !== vClosed.etag, "menu version and ETag change at 18:00 IST");
    assert.equal((await M.getMenuDelta(ids.bPublic, vClosed.menuVersion))!.requiresFullSync, true);

    t.mock.timers.setTime(at("22:01:00.000"));
    const reclosed = await both();
    assert.equal(reclosed.a.fingerprint, closed.a.fingerprint, "closed again after 22:00 (end minute inclusive)");
    assert.ok(reclosed.times[0]! > open.times[0]! && reclosed.times[0] === reclosed.times[1]);
  });

  test("MENU_PRICE_VERSION=off: price inputs leave the version, as before; menu prices stay fresh", async () => {
    const P = await import("./menu-price-inputs.js");
    process.env.MENU_PRICE_VERSION = "off";
    try {
      P.__resetMenuPriceInputsForTests();
      const v0 = (await M.getMenuVersion(ids.bPublic, 77))!;
      assert.equal(v0.priceChangedAtMs, 0);
      assert.equal(v0.personalChangedAtMs, 0);
      await sql`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
        VALUES (${ids.b}, 'FOOD', 'PERCENTAGE', 30, now() - interval '1 minute', 'MANUAL_OVERRIDE', TRUE, 100)`;
      P.__resetMenuPriceInputsForTests();
      const v1 = (await M.getMenuVersion(ids.bPublic, 77))!;
      assert.equal(v1.menuVersion, v0.menuVersion, "commission change ignored by the version");
      const { markupRupeesPaise } = await import("../commission/pricing.js");
      const it = await addItem(ids.b, "switch", 100);
      const r = await M.getMenuByStoreId(ids.bPublic, undefined, null);
      assert.equal(Number(r.items.find((m) => Number(m.id) === it.id)!.selling_price), markupRupeesPaise(100, 30), "prices still use the new commission");
    } finally {
      delete process.env.MENU_PRICE_VERSION;
      P.__resetMenuPriceInputsForTests();
    }
  });

  test("without migration 0662's table the version falls back to updated_at only", async () => {
    await sql`ALTER TABLE store_menu_versions RENAME TO store_menu_versions_mvtest`;
    try {
      M.__resetMenuVersionProbeForTests();
      const v = (await M.getMenuVersion(ids.aPublic))!;
      assert.ok(v.menuVersion > 0);
      assert.equal(v.menuChangedAtMs, 0);
    } finally {
      await sql`ALTER TABLE store_menu_versions_mvtest RENAME TO store_menu_versions`;
      M.__resetMenuVersionProbeForTests();
    }
    const v2 = (await M.getMenuVersion(ids.aPublic))!;
    assert.ok(v2.menuChangedAtMs > 0, "uses the table again once it exists");
  });
});
