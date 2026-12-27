/**
 * W7-01 / migration 0670 on REAL PostgreSQL: the cache-version triggers on
 * billing_platform_offers, merchant_offers, merchant_offer_applicability and
 * merchant_menu_items (the frozen CI baseline schema has these). The triggers on
 * the rule, slab, rate card, tax and override tables (built in CI from their
 * version-controlled migrations, baseline-migrations.txt) are checked by
 * billingQuoteConfig.pg.test.ts.
 *
 * Checks: configuration writes move the right counter, once per statement for
 * statement triggers and once per changed row for row triggers; the hot
 * counters (budget_used, current_uses, updated_at) and unrelated menu columns
 * never move it. Local database only (marker table); synthetic rows, deleted.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/billing/billingConfigVersions.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `bv${Date.now().toString(36)}`;

describe("billing cache-version triggers on real PostgreSQL (0670)", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const ids = { parent: 0, store: 0, item: 0, offerA: 0, offerB: 0, platformOffer: 0 };

  const counter = async (scope: "billing" | "billing_store"): Promise<bigint> =>
    BigInt(String((await sql`SELECT version::text AS v FROM public.cache_versions WHERE scope = ${scope}`)[0]?.v ?? "0"));
  /** How far each counter moved during fn. */
  async function moved(fn: () => Promise<unknown>): Promise<{ billing: number; store: number }> {
    const b0 = await counter("billing");
    const s0 = await counter("billing_store");
    await fn();
    return { billing: Number((await counter("billing")) - b0), store: Number((await counter("billing_store")) - s0) };
  }

  before(async () => {
    sql = postgres(URL_, { max: 3, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.cache_versions') AS v`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(marker[0]?.v, "migration 0670_billing_config_cache_versions.sql is not applied");
    const scopes = await sql`SELECT scope FROM public.cache_versions WHERE scope IN ('billing', 'billing_store')`;
    assert.equal(scopes.length, 2, "migration 0670_billing_config_cache_versions.sql is not applied");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMBV-${RUN}`}, 'IT parent', 'IT owner', ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p!.id);
    const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
      VALUES (${`GMBV-${RUN}`}, ${ids.parent}, 'IT store', 'synthetic address', 'Testcity', 'Teststate', '700001') RETURNING id`;
    ids.store = Number(s!.id);
    const [it] = await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price)
      VALUES (${ids.store}, ${`${RUN}-item`}, 'IT item', 200, 180) RETURNING id`;
    ids.item = Number(it!.id);
  });

  after(async () => {
    if (!sql) return;
    const del = (q: Promise<unknown>) => q.catch(() => undefined);
    await del(sql`DELETE FROM billing_platform_offers WHERE id = ${ids.platformOffer}`);
    await del(sql`DELETE FROM merchant_offer_applicability WHERE offer_id IN (${ids.offerA}, ${ids.offerB})`);
    await del(sql`DELETE FROM merchant_offers WHERE store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_menu_items WHERE store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_stores WHERE id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("platform offers: insert and a real edit move 'billing'; budget_used and updated_at do not", async () => {
    const ins = await moved(async () => {
      const [po] = await sql`INSERT INTO billing_platform_offers (name, coupon_code, service_type, discount_type, value_numeric, is_active, budget_total, budget_used)
        VALUES (${`${RUN} platform`}, ${`IT-${RUN.toUpperCase()}`}, 'ZZTEST', 'PERCENTAGE', 10, FALSE, 100, 0) RETURNING id`;
      ids.platformOffer = Number(po!.id);
    });
    assert.deepEqual(ins, { billing: 1, store: 0 }, "insert");
    const hot = await moved(() => sql`UPDATE billing_platform_offers SET budget_used = budget_used + 7, updated_at = now() WHERE id = ${ids.platformOffer}`);
    assert.deepEqual(hot, { billing: 0, store: 0 }, "a redemption (budget_used) is not a configuration change");
    const edit = await moved(() => sql`UPDATE billing_platform_offers SET value_numeric = 12 WHERE id = ${ids.platformOffer}`);
    assert.deepEqual(edit, { billing: 1, store: 0 }, "a configuration edit");
    const noop = await moved(() => sql`UPDATE billing_platform_offers SET value_numeric = 12 WHERE id = ${ids.platformOffer}`);
    assert.deepEqual(noop, { billing: 0, store: 0 }, "writing the same value changes nothing");
    const used = await sql`SELECT budget_used::text AS u FROM billing_platform_offers WHERE id = ${ids.platformOffer}`;
    assert.equal(Number(used[0]!.u), 7, "the hot counter itself is written normally");
  });

  test("merchant offers: insert and edits move 'billing_store' (once per changed row); current_uses does not", async () => {
    const ins = await moved(async () => {
      const rows = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active)
        VALUES (${`${RUN}-A`}, ${ids.store}, 'IT 10%', 'PERCENTAGE', 10, now() - interval '1 day', now() + interval '1 day', FALSE),
               (${`${RUN}-B`}, ${ids.store}, 'IT 20%', 'PERCENTAGE', 20, now() - interval '1 day', now() + interval '1 day', FALSE)
        RETURNING id`;
      ids.offerA = Number(rows[0]!.id);
      ids.offerB = Number(rows[1]!.id);
    });
    assert.deepEqual(ins, { billing: 0, store: 1 }, "one insert statement, two rows: one bump");
    const hot = await moved(() => sql`UPDATE merchant_offers SET current_uses = COALESCE(current_uses, 0) + 1, updated_at = now() WHERE store_id = ${ids.store}`);
    assert.deepEqual(hot, { billing: 0, store: 0 }, "redemption counter");
    const edit = await moved(() => sql`UPDATE merchant_offers SET offer_title = offer_title || ' (edited)' WHERE store_id = ${ids.store}`);
    assert.deepEqual(edit, { billing: 0, store: 2 }, "two rows really changed: two bumps (row trigger)");
  });

  test("offer applicability and menu item ids move 'billing_store'; other menu columns do not", async () => {
    const app = await moved(() => sql`INSERT INTO merchant_offer_applicability (offer_id, menu_item_id, applicability_type)
      VALUES (${ids.offerA}, ${ids.item}, 'ITEM'), (${ids.offerB}, ${ids.item}, 'ITEM')`);
    assert.deepEqual(app, { billing: 0, store: 1 }, "statement trigger: one bump for two rows");
    const name = await moved(() => sql`UPDATE merchant_menu_items SET item_name = 'IT item renamed', selling_price = 170 WHERE id = ${ids.item}`);
    assert.deepEqual(name, { billing: 0, store: 0 }, "billing reads only item_id from the menu");
    const itemId = await moved(() => sql`UPDATE merchant_menu_items SET item_id = ${`${RUN}-item-2`} WHERE id = ${ids.item}`);
    assert.deepEqual(itemId, { billing: 0, store: 1 }, "the catalogue id the offer applicability resolves to");
    const del = await moved(() => sql`DELETE FROM merchant_offer_applicability WHERE offer_id IN (${ids.offerA}, ${ids.offerB})`);
    assert.deepEqual(del, { billing: 0, store: 1 });
  });

  test("an uncommitted configuration write does not move the counter for other sessions; a rollback leaves it", async () => {
    const before = await counter("billing_store");
    const res = await sql
      .begin(async (tx) => {
        await tx`UPDATE merchant_offers SET offer_title = 'IT rolled back' WHERE id = ${ids.offerA}`;
        const other = await counter("billing_store");
        assert.equal(other, before, "not visible before commit");
        throw new Error("rollback");
      })
      .catch((e: Error) => e.message);
    assert.equal(res, "rollback");
    assert.equal(await counter("billing_store"), before, "rolled back with the write");
  });

  test("the counter functions are not callable by the Data API roles", async () => {
    const roles = await sql`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`;
    for (const r of roles) {
      const [g] = await sql`SELECT has_function_privilege(${r.rolname as string}, 'public.bump_cache_version()', 'EXECUTE') AS ok,
        has_table_privilege(${r.rolname as string}, 'public.cache_versions', 'SELECT') AS sel`;
      assert.equal(g!.ok, false, `${r.rolname} cannot execute bump_cache_version`);
      assert.equal(g!.sel, false, `${r.rolname} cannot read cache_versions`);
    }
  });
});
