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
  const ids = { parent: 0, a: 0, b: 0, aPublic: "", bPublic: "", cat: 0, insertedDefault: false };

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
    }
    await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined); // cascades to stores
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
