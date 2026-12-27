/**
 * Billing configuration benchmark (W7-01): database statements and latency of
 * the configuration block of one food quote / checkout bill (and of one ride
 * fare quote), i.e. what computeBillForOrder runs besides the store quote,
 * geo, menu and customer lookups:
 *
 *   ruleset version, pricing rules, rule conditions, delivery slabs, packaging
 *   slabs, delivery rate cards, platform offers, tax configs, merchant offers,
 *   offer applicability, merchant billing overrides, coupon (when a code is
 *   typed), delivery-charge gate, inactive fee rules.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   node --import tsx/esm test-support/billing-config-bench.ts [iterations]
 *
 * Statements are counted in this process: postgres.js calls `options.debug`
 * once for every statement it sends (DATABASE_QUERY_GATE=off so the counted
 * client is the one the code uses). Exact, and immune to other sessions on the
 * same database (pg_stat_database is not).
 *
 * Without `loadBillingQuoteConfig` (code before W7-01) only the "legacy" rows
 * are printed: they replay the old computeBillForOrder block call for call.
 * Synthetic rows only (service type ZZBENCH, so no FOOD/RIDE bill of another
 * test sees them), removed afterwards. Holds the pg-test advisory lock.
 */
const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");

const ITER = Math.max(20, Number(process.argv[2] ?? 200));
const RUN = `bcb${Date.now().toString(36)}`;

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  DATABASE_QUERY_GATE: "off",
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
});

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const marker = await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
if (!marker[0]?.m) throw new Error("refusing: not the local development database");
await admin`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;

/** Rows of an earlier run that was killed before its cleanup (this bench's own names only). */
async function removeBenchRows(prefix: string): Promise<void> {
  await admin`DELETE FROM billing_discounts WHERE code LIKE ${`${prefix.toUpperCase()}%CODE`} AND service_type = 'ZZBENCH'`;
  await admin`DELETE FROM billing_pricing_rules WHERE name LIKE ${`${prefix}% %`} AND service_type = 'ZZBENCH'`;
  const stores = await admin`SELECT id FROM merchant_stores WHERE store_id LIKE ${`GMBC-${prefix}%`}`;
  const storeIds = stores.map((r) => Number(r.id));
  if (storeIds.length > 0) {
    await admin`DELETE FROM merchant_offer_applicability WHERE offer_id IN (SELECT id FROM merchant_offers WHERE store_id = ANY(${storeIds}))`;
    await admin`DELETE FROM merchant_offers WHERE store_id = ANY(${storeIds})`;
    await admin`DELETE FROM merchant_menu_items WHERE store_id = ANY(${storeIds})`;
    await admin`DELETE FROM merchant_stores WHERE id = ANY(${storeIds})`;
  }
  await admin`DELETE FROM merchant_parents WHERE parent_merchant_id LIKE ${`GMBC-${prefix}%`}`;
}
await removeBenchRows("bcb");

const pct =(xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};

const ids = { parent: 0, store: 0, item: 0, offer: 0, rule: 0, inactiveRule: 0, coupon: 0 };
try {
  const [p] = await admin`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
    VALUES (${`GMBC-${RUN}`}, 'bench', 'bench', ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
  ids.parent = Number(p!.id);
  const [s] = await admin`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
    VALUES (${`GMBC-${RUN}`}, ${ids.parent}, 'bench store', 'synthetic', 'Benchcity', 'Benchstate', '700001') RETURNING id`;
  ids.store = Number(s!.id);
  const [it] = await admin`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
    VALUES (${ids.store}, ${`${RUN}-item`}, 'Bench item', 200, 180, 'APPROVED', TRUE) RETURNING id`;
  ids.item = Number(it!.id);
  const [o] = await admin`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, lifecycle_status)
    VALUES (${`${RUN}-offer`}, ${ids.store}, 'Bench 10%', 'PERCENTAGE', 10, now() - interval '1 day', now() + interval '1 day', TRUE, 'ACTIVE') RETURNING id`;
  ids.offer = Number(o!.id);
  await admin`INSERT INTO merchant_offer_applicability (offer_id, menu_item_id, applicability_type) VALUES (${ids.offer}, ${ids.item}, 'ITEM')`;
  const [r] = await admin`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type)
    VALUES (${`${RUN} platform fee`}, 'PLATFORM_FEE', 'FIXED', 5, TRUE, 'ZZBENCH') RETURNING id`;
  ids.rule = Number(r!.id);
  await admin`INSERT INTO billing_pricing_rule_conditions (rule_id, condition_type, operator, value_min)
    VALUES (${ids.rule}, 'ORDER_VALUE', 'GTE', 0)`;
  const [ri] = await admin`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type)
    VALUES (${`${RUN} small order`}, 'SMALL_ORDER_FEE', 'FIXED', 15, FALSE, 'ZZBENCH') RETURNING id`;
  ids.inactiveRule = Number(ri!.id);
  const [c] = await admin`INSERT INTO billing_discounts (code, discount_type, value_numeric, is_active, service_type)
    VALUES (${`${RUN}CODE`.toUpperCase()}, 'FIXED', 20, TRUE, 'ZZBENCH') RETURNING id`;
  ids.coupon = Number(c!.id);

  const { getDb, getSql } = await import("../src/db/client.js");
  const R = await import("../src/modules/billing/billing.repository.js");
  const RC = await import("../src/modules/billing/ruleCache.js");
  const Q = (await import("../src/modules/billing/billingQuoteConfig.js").catch(() => null)) as
    | null
    | typeof import("../src/modules/billing/billingQuoteConfig.js");
  const db = getDb();
  let statements = 0;
  (getSql() as unknown as { options: { debug?: unknown } }).options.debug = () => {
    statements += 1;
  };

  /** The configuration block of computeBillForOrder before W7-01, call for call. */
  async function legacyFood(couponCode: string | null, useCache: boolean): Promise<unknown> {
    const st = "FOOD";
    const [dataset] = await Promise.all([
      (async () => {
        const version = await R.getRulesetVersion(db);
        const key = RC.billingDatasetCacheKey(version, ids.store, couponCode, st);
        let cached = useCache ? RC.getCachedBillingDataset(key) : null;
        if (!cached) {
          cached = await R.loadBillingDatasetUncached(db, { merchantStoreId: ids.store, couponCode, serviceType: st });
          if (useCache) RC.setCachedBillingDataset(key, cached);
        }
        return cached;
      })(),
      R.isDeliveryFeeChargeEnabled(db, st),
      R.loadInactiveFeeRules(db, st),
    ]);
    return dataset;
  }
  /** rideBilling.service.ts block before W7-01. */
  async function legacyRide(useCache: boolean): Promise<unknown> {
    const version = await R.getRulesetVersion(db);
    const key = RC.billingDatasetCacheKey(version, 0, null, "RIDE");
    let ds = useCache ? RC.getCachedBillingDataset(key) : null;
    if (!ds) {
      ds = await R.loadBillingDatasetUncached(db, { merchantStoreId: 0, couponCode: null, serviceType: "RIDE" });
      if (useCache) RC.setCachedBillingDataset(key, ds);
    }
    return ds;
  }

  async function measure(label: string, before: () => void, fn: () => Promise<unknown>): Promise<void> {
    for (let i = 0; i < 5; i++) {
      before();
      await fn();
    }
    const lat: number[] = [];
    const counts: number[] = [];
    for (let i = 0; i < ITER; i++) {
      before();
      const s0 = statements;
      const t0 = performance.now();
      await fn();
      lat.push(performance.now() - t0);
      counts.push(statements - s0);
    }
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
    console.log(
      `${label.padEnd(44)} statements/request ${min === max ? String(min) : `${min}-${max} (mean ${mean.toFixed(2)})`}` +
        `   p50 ${pct(lat, 50).toFixed(2)} ms  p95 ${pct(lat, 95).toFixed(2)} ms`,
    );
  }

  const noop = () => undefined;
  const code = `${RUN}CODE`.toUpperCase();
  console.log(`iterations ${ITER}; local database; latencies indicative only`);
  await measure("legacy food, dataset cache miss", () => RC.clearBillingRuleCache(), () => legacyFood(null, true));
  await measure("legacy food, dataset cache hit (<=60 s old)", noop, () => legacyFood(null, true));
  await measure("legacy food + typed coupon, cache miss", () => RC.clearBillingRuleCache(), () => legacyFood(code, true));
  await measure("legacy food + typed coupon, cache hit", noop, () => legacyFood(code, true));
  await measure("legacy food, useCache:false", noop, () => legacyFood(null, false));
  await measure("legacy ride, cache miss", () => RC.clearBillingRuleCache(), () => legacyRide(true));
  await measure("legacy ride, cache hit", noop, () => legacyRide(true));

  if (Q) {
    const food = (couponCode: string | null, useCache = true) =>
      Q.loadBillingQuoteConfig(db, { merchantStoreId: ids.store, couponCode, serviceType: "FOOD", useCache, feeGates: true });
    const ride = () => Q.loadBillingQuoteConfig(db, { merchantStoreId: 0, couponCode: null, serviceType: "RIDE", useCache: true });
    const first = await food(null);
    if (first.source !== "snapshot") {
      console.log(`snapshot unavailable here (source=${first.source}); is migration 0670 applied?`);
    }
    await measure("snapshot food, after a config change", () => Q.__resetBillingQuoteConfigForTests(), () => food(null));
    await measure("snapshot food, steady state", noop, () => food(null));
    await measure("snapshot food + typed coupon, steady state", noop, () => food(code));
    await measure("snapshot food, useCache:false (unchanged)", noop, () => food(null, false));
    await measure("snapshot ride, after a config change", () => Q.__resetBillingQuoteConfigForTests(), ride);
    await measure("snapshot ride, steady state", noop, ride);
    // A real configuration write: the trigger moves the counter, the next request reloads.
    let n = 0;
    await measure(
      "snapshot food, a rule written before each request",
      noop,
      async () => {
        await admin`UPDATE billing_pricing_rules SET value_numeric = ${5 + (n++ % 2)} WHERE id = ${ids.rule}`;
        return food(null);
      },
    );
  }
} finally {
  if (ids.coupon) await admin`DELETE FROM billing_discounts WHERE id = ${ids.coupon}`.catch(() => undefined);
  if (ids.rule || ids.inactiveRule) {
    await admin`DELETE FROM billing_pricing_rules WHERE id IN (${ids.rule}, ${ids.inactiveRule})`.catch(() => undefined);
  }
  if (ids.offer) {
    await admin`DELETE FROM merchant_offer_applicability WHERE offer_id = ${ids.offer}`.catch(() => undefined);
    await admin`DELETE FROM merchant_offers WHERE id = ${ids.offer}`.catch(() => undefined);
  }
  if (ids.item) await admin`DELETE FROM merchant_menu_items WHERE id = ${ids.item}`.catch(() => undefined);
  if (ids.store) await admin`DELETE FROM merchant_stores WHERE id = ${ids.store}`.catch(() => undefined);
  if (ids.parent) await admin`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined);
  await admin`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
  await admin.end({ timeout: 2 });
  const { resetDbPoolAsync } = await import("../src/db/client.js");
  await resetDbPoolAsync();
}
