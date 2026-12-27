/**
 * Public configuration caches (category tiles, active subscription plans) on
 * REAL PostgreSQL. Runs only against DB_INTEGRATION_URL — a local database with
 * `gm_local_dev_marker` — and only touches synthetic rows it creates and
 * deletes itself. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `pc${Date.now().toString(36)}`;
const STORE_TYPE = "FASHION";

describe("public config caches on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let Cat: typeof import("../modules/merchants/userAppCategory.service.js");
  let Meta: typeof import("./user-app-category-meta.js");
  let Plans: typeof import("../modules/subscription/customer-subscription.service.js");
  let Redis: typeof import("@gatimitra/redis");
  const ids = { category: 0, plan: 0, hadMeta: false };

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const m = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m[0]?.m, "refusing: not the local development database (marker table missing)");
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    Cat = await import("../modules/merchants/userAppCategory.service.js");
    Meta = await import("./user-app-category-meta.js");
    Plans = await import("../modules/subscription/customer-subscription.service.js");
    Redis = await import("@gatimitra/redis");

    ids.hadMeta = (await sql`SELECT 1 FROM user_app_category_meta WHERE store_type = ${STORE_TYPE}::store_type`).length > 0;
    const [c] = await sql`INSERT INTO user_app_category (name, store_type, status, display_order)
      VALUES (${`Cat ${RUN}`}, ${STORE_TYPE}::store_type, 'active', 1) RETURNING id`;
    ids.category = Number(c!.id);
    const [p] = await sql`INSERT INTO subscription_plans (code, name, is_active, plan_audience, display_order)
      VALUES (${`IT-${RUN}`}, ${`Plan ${RUN}`}, TRUE, 'CUSTOMER', 1) RETURNING id`;
    ids.plan = Number(p!.id);
    await sql`INSERT INTO subscription_plan_prices (plan_id, billing_cycle, amount, is_active, gst_percent)
      VALUES (${ids.plan}, 'monthly', 99, TRUE, 18)`;
    await sql`INSERT INTO subscription_plan_benefits (plan_id, benefit_key, benefit_value, display_label, display_order)
      VALUES (${ids.plan}, 'free_delivery', 'true', 'Free delivery', 1)`;
  });

  after(async () => {
    if (!sql) return;
    await sql`DELETE FROM user_app_category WHERE id = ${ids.category}`.catch(() => undefined);
    if (!ids.hadMeta) await sql`DELETE FROM user_app_category_meta WHERE store_type = ${STORE_TYPE}::store_type`.catch(() => undefined);
    await sql`DELETE FROM subscription_plan_benefits WHERE plan_id = ${ids.plan}`.catch(() => undefined);
    await sql`DELETE FROM subscription_plan_prices WHERE plan_id = ${ids.plan}`.catch(() => undefined);
    await sql`DELETE FROM subscription_plans WHERE id = ${ids.plan}`.catch(() => undefined);
    const { getSql } = await import("../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  const catName = async () => (await Cat.listUserAppCategories({ storeType: STORE_TYPE })).items.find((i) => i.id === ids.category)?.name;
  const planName = async () => (await Plans.listCustomerSubscriptionPlans(true)).plans.find((p) => Number((p as { id: unknown }).id) === ids.plan)?.name;

  test("category tiles: cached between reads; the backend All-tab writer invalidates", async () => {
    await Redis.invalidateL1Prefix("config:");
    assert.equal(await catName(), `Cat ${RUN}`);
    await sql`UPDATE user_app_category SET name = ${`Cat ${RUN} v2`} WHERE id = ${ids.category}`;
    assert.equal(await catName(), `Cat ${RUN}`, "served from the cache (dashboard edits wait for the TTL)");

    await Meta.upsertUserAppCategoryAllTab(STORE_TYPE, { label: "Everything" });
    const after = await Cat.listUserAppCategories({ storeType: STORE_TYPE });
    assert.equal(after.allTab.label, "Everything", "writer's change is visible at once");
    assert.equal(after.items.find((i) => i.id === ids.category)?.name, `Cat ${RUN} v2`, "and the rest is reloaded");
  });

  test("active subscription plans: cached for display; the full list and checkout are not", async () => {
    await Redis.invalidateL1Prefix("config:");
    assert.equal(await planName(), `Plan ${RUN}`);
    await sql`UPDATE subscription_plans SET name = ${`Plan ${RUN} v2`} WHERE id = ${ids.plan}`;
    assert.equal(await planName(), `Plan ${RUN}`, "active list served from the cache");
    const full = await Plans.listCustomerSubscriptionPlans(false);
    assert.equal(full.plans.find((p) => Number((p as { id: unknown }).id) === ids.plan)?.name, `Plan ${RUN} v2`, "full list reads the database");
    await Redis.invalidateL1Prefix("config:");
    assert.equal(await planName(), `Plan ${RUN} v2`, "after expiry the change shows");
  });

  test("PUBLIC_CONFIG_CACHE=off reads the database every time", async () => {
    process.env.PUBLIC_CONFIG_CACHE = "off";
    try {
      await sql`UPDATE user_app_category SET name = ${`Cat ${RUN} v3`} WHERE id = ${ids.category}`;
      assert.equal(await catName(), `Cat ${RUN} v3`);
      await sql`UPDATE subscription_plans SET name = ${`Plan ${RUN} v3`} WHERE id = ${ids.plan}`;
      assert.equal(await planName(), `Plan ${RUN} v3`);
    } finally {
      delete process.env.PUBLIC_CONFIG_CACHE;
    }
  });
});
