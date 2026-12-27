/**
 * W7-01 billing configuration snapshot on REAL PostgreSQL (migration 0670
 * triggers, the real loader SQL, production constraints) and across two
 * backend processes. Runs only against DB_INTEGRATION_URL: a local database
 * with the `gm_local_dev_marker` table. Writes only synthetic rows it creates
 * (service type ZZTEST, store GMBQ-<run>) and deletes them. Skipped otherwise.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   node --import tsx/esm --test src/modules/billing/billingQuoteConfig.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
let skip: string | false = URL_ ? false : "DB_INTEGRATION_URL not set";
/** The typed-coupon read selects billing_discounts.coupon_config. */
let couponSkip: string | false = skip;

// The loader reads every billing configuration table. CI builds them from version-controlled
// migrations (backend/test-support/pg-ci/baseline-migrations.txt); a schema without them
// skips this suite with the missing tables named.
const NEEDED_TABLES = [
  "billing_ruleset_version", "billing_pricing_rules", "billing_pricing_rule_conditions", "billing_delivery_slabs",
  "billing_packaging_slabs", "billing_delivery_rate_cards", "billing_tax_configs", "billing_platform_offers",
  "merchant_billing_overrides", "merchant_offers", "merchant_offer_applicability",
  "merchant_menu_items", "merchant_stores", "merchant_parents",
];
if (URL_) {
  const probe = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
  try {
    const missing: string[] = [];
    for (const t of NEEDED_TABLES) {
      const [r] = await probe`SELECT to_regclass(${`public.${t}`}) AS r`;
      if (!r?.r) missing.push(t);
    }
    if (missing.length) skip = `schema lacks ${missing.join(", ")} (frozen CI baseline)`;
    const [c] = await probe`SELECT to_regclass('public.billing_discounts') AS t, EXISTS (SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'billing_discounts' AND column_name = 'coupon_config') AS col`;
    couponSkip = skip
      || (c?.col ? false : `${c?.t ? "billing_discounts.coupon_config" : "billing_discounts"} is not in this schema `
        + "(the CI schema leaves the coupon tables out, owner question CI-B1b): production's coupon_config comes from "
        + "backend 0496 (dashboard 0486), which needs the geo_pricing_level type of dashboard 0170");
  } finally {
    await probe.end({ timeout: 2 });
  }
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = `bq${Date.now().toString(36)}`;
const ST = "ZZTEST";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const baseEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("REDIS_") || k === "BILLING_CONFIG_SNAPSHOT") delete env[k];
  return {
    ...env,
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    DATABASE_QUERY_GATE: "off",
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  };
};

class Instance {
  private seq = 0;
  private pending = new Map<number, (m: { ok: boolean; result?: unknown; error?: string }) => void>();
  constructor(readonly proc: ChildProcess) {
    proc.on("message", (m: { id?: number; ok: boolean; result?: unknown; error?: string }) => {
      if (typeof m.id === "number") this.pending.get(m.id)?.(m);
    });
  }
  static start(): Promise<Instance> {
    const proc = fork(path.join(HERE, "../../../test-support/billing-config-instance.ts"), [], {
      execArgv: ["--import", "tsx/esm"],
      env: baseEnv(),
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("instance did not start")), 60_000);
      proc.once("message", () => {
        clearTimeout(t);
        resolve(new Instance(proc));
      });
    });
  }
  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => {
        this.pending.delete(id);
        if (m.ok) resolve(m.result as T);
        else reject(new Error(m.error));
      });
      this.proc.send({ id, op, args });
    });
  }
  async stop() {
    await this.call("exit").catch(() => undefined);
    await sleep(50);
    if (this.proc.exitCode === null) this.proc.kill();
  }
}

type Q = typeof import("./billingQuoteConfig.js");
type R = typeof import("./billing.repository.js");

describe("billing configuration snapshot on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let Qm: Q;
  let Rm: R;
  let db: ReturnType<typeof import("../../db/client.js").getDb>;
  let statements = 0;
  const ids = {
    parent: 0,
    store: 0,
    item: 0,
    offerA: 0,
    offerB: 0,
    rulePf: 0,
    ruleDelivery: 0,
    ruleInactive: 0,
    ruleTax: 0,
    tax: 0,
    platformOffer: 0,
    slab: 0,
    packSlab: 0,
    rateCard: 0,
    coupon: 0,
    rulesetRowCreated: false,
  };

  const counter = async (scope: "billing" | "billing_store") =>
    String((await sql`SELECT version::text AS v FROM cache_versions WHERE scope = ${scope}`)[0]?.v ?? "");
  const quote = (serviceType: string, extra: Partial<Parameters<Q["loadBillingQuoteConfig"]>[1]> = {}) =>
    Qm.loadBillingQuoteConfig(db, {
      merchantStoreId: serviceType === "FOOD" || serviceType === "GROCERY" ? ids.store : 0,
      couponCode: null,
      serviceType,
      feeGates: true,
      ...extra,
    });
  async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; n: number }> {
    const s0 = statements;
    const value = await fn();
    return { value, n: statements - s0 };
  }
  /** Exactly what the code before W7-01 returned for the same database state. */
  async function legacyView(serviceType: string, couponCode: string | null = null) {
    const storeId = serviceType === "FOOD" || serviceType === "GROCERY" ? ids.store : 0;
    const [dataset, deliveryChargeEnabled, inactiveFeeRules] = await Promise.all([
      Rm.loadBillingDatasetUncached(db, { merchantStoreId: storeId, couponCode, serviceType }),
      Rm.isDeliveryFeeChargeEnabled(db, serviceType),
      Rm.loadInactiveFeeRules(db, serviceType),
    ]);
    return { dataset, deliveryChargeEnabled, inactiveFeeRules };
  }
  const byId = <T extends { id: number }>(xs: T[]) => [...xs].sort((a, b) => a.id - b.id);
  const sortRules = <T extends { type: string; calculationType: string }>(xs: T[] | null) =>
    [...(xs ?? [])].sort((a, b) => `${a.type}|${a.calculationType}`.localeCompare(`${b.type}|${b.calculationType}`));

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.cache_versions') AS v`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(marker[0]?.v, "apply backend/drizzle/0670_billing_config_cache_versions.sql to the local database first");
    const scopes = await sql`SELECT scope FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
    assert.equal(scopes.length, 2, "apply backend/drizzle/0670_billing_config_cache_versions.sql to the local database first");
    ids.rulesetRowCreated = (await sql`SELECT 1 FROM billing_ruleset_version WHERE id = 1`).length === 0;
    Object.assign(process.env, baseEnv());
    Qm = await import("./billingQuoteConfig.js");
    Rm = await import("./billing.repository.js");
    const C = await import("../../db/client.js");
    db = C.getDb();
    (C.getSql() as unknown as { options: { debug?: unknown } }).options.debug = () => {
      statements += 1;
    };

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMBQ-${RUN}`}, 'IT parent', 'IT owner', ${`+9198${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p!.id);
    const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
      VALUES (${`GMBQ-${RUN}`}, ${ids.parent}, 'IT store', 'synthetic address', 'Testcity', 'Teststate', '700001') RETURNING id`;
    ids.store = Number(s!.id);
    const [it] = await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
      VALUES (${ids.store}, ${`${RUN}-item`}, 'IT item', 200, 180, 'APPROVED', TRUE) RETURNING id`;
    ids.item = Number(it!.id);
    const [oa] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, lifecycle_status, offer_metadata)
      VALUES (${`${RUN}-A`}, ${ids.store}, 'IT 10%', 'PERCENTAGE', 10, now() - interval '1 day', now() + interval '1 day', TRUE, 'ACTIVE', ${'{"menu_item_ids":["meta-1"]}'}::text::jsonb) RETURNING id`;
    ids.offerA = Number(oa!.id);
    await sql`INSERT INTO merchant_offer_applicability (offer_id, menu_item_id, applicability_type) VALUES (${ids.offerA}, ${ids.item}, 'ITEM')`;
    const [ob] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_value, valid_from, valid_till, is_active, lifecycle_status)
      VALUES (${`${RUN}-B`}, ${ids.store}, 'IT flat 30', 'FLAT', 30, now() - interval '1 day', now() + interval '1 day', TRUE, 'SCHEDULED') RETURNING id`;
    ids.offerB = Number(ob!.id);
    await sql`INSERT INTO merchant_billing_overrides (merchant_store_id, overrides) VALUES (${ids.store}, ${'{"PLATFORM_FEE":{"enabled":false}}'}::text::jsonb)`;

    const [pf] = await sql`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type, charge_order_key)
      VALUES (${`${RUN} platform fee`}, 'PLATFORM_FEE', 'FIXED', 5, TRUE, ${ST}, 10) RETURNING id`;
    ids.rulePf = Number(pf!.id);
    await sql`INSERT INTO billing_pricing_rule_conditions (rule_id, condition_type, operator, value_min) VALUES (${ids.rulePf}, 'ORDER_VALUE', 'GTE', 50)`;
    const [dl] = await sql`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type, charge_order_key)
      VALUES (${`${RUN} delivery`}, 'DELIVERY', 'FIXED', 25, TRUE, ${ST}, 20) RETURNING id`;
    ids.ruleDelivery = Number(dl!.id);
    const [ri] = await sql`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type, charge_order_key)
      VALUES (${`${RUN} small order`}, 'SMALL_ORDER_FEE', 'FIXED', 15, FALSE, ${ST}, 30) RETURNING id`;
    ids.ruleInactive = Number(ri!.id);
    const [tx] = await sql`INSERT INTO billing_tax_configs (name, rate, applicable_base, service_type)
      VALUES (${`${RUN} GST`}, 0.05, 'ITEM_AFTER_DISCOUNT', ${ST}) RETURNING id`;
    ids.tax = Number(tx!.id);
    const [rt] = await sql`INSERT INTO billing_pricing_rules (name, type, calculation_type, value_numeric, is_active, service_type, charge_order_key, tax_config_id)
      VALUES (${`${RUN} tax`}, 'TAX', 'PERCENTAGE', 0, TRUE, ${ST}, 40, ${ids.tax}) RETURNING id`;
    ids.ruleTax = Number(rt!.id);
    const [po] = await sql`INSERT INTO billing_platform_offers (name, service_type, discount_type, value_numeric, is_active, coupon_code, budget_total, budget_used, starts_at, ends_at)
      VALUES (${`${RUN} platform 10%`}, ${ST}, 'PERCENTAGE', 10, TRUE, ${`${RUN.toUpperCase()}PO`}, 100, 10, now() - interval '1 day', now() + interval '1 day') RETURNING id`;
    ids.platformOffer = Number(po!.id);
    const [sl] = await sql`INSERT INTO billing_delivery_slabs (name, min_km, max_km, fee_fixed, fee_per_km, scope_type, scope_id, priority, is_active)
      VALUES (${`${RUN} slab`}, 0, 3, 20, 0, 'zztest', 1, 900001, TRUE) RETURNING id`;
    ids.slab = Number(sl!.id);
    const [ps] = await sql`INSERT INTO billing_packaging_slabs (name, min_cart, max_cart, fee_fixed, fee_per_addon_qty, scope_type, scope_id, priority, is_active)
      VALUES (${`${RUN} pack`}, 0, 500, 7, 1, 'zztest', 1, 900001, TRUE) RETURNING id`;
    ids.packSlab = Number(ps!.id);
    const [rc] = await sql`INSERT INTO billing_delivery_rate_cards (name, service_type, base_fare, per_km_rate, surge_multiplier, priority, is_active)
      VALUES (${`${RUN} card`}, ${ST}, 15, 6, 1, 900001, TRUE) RETURNING id`;
    ids.rateCard = Number(rc!.id);
    if (!couponSkip) {
      const [cp] = await sql`INSERT INTO billing_discounts (code, discount_type, value_numeric, is_active, service_type)
        VALUES (${`${RUN.toUpperCase()}CODE`}, 'FIXED', 20, TRUE, 'FOOD') RETURNING id`;
      ids.coupon = Number(cp!.id);
    }
  });

  after(async () => {
    if (!sql) return;
    const del = (q: Promise<unknown>) => q.catch(() => undefined);
    if (ids.coupon) await del(sql`DELETE FROM billing_discounts WHERE id = ${ids.coupon}`);
    await del(sql`DELETE FROM billing_delivery_rate_cards WHERE id = ${ids.rateCard}`);
    await del(sql`DELETE FROM billing_packaging_slabs WHERE id = ${ids.packSlab}`);
    await del(sql`DELETE FROM billing_delivery_slabs WHERE id = ${ids.slab}`);
    await del(sql`DELETE FROM billing_platform_offers WHERE id = ${ids.platformOffer}`);
    await del(sql`DELETE FROM billing_pricing_rules WHERE name LIKE ${`${RUN} %`}`);
    await del(sql`DELETE FROM billing_tax_configs WHERE id = ${ids.tax}`);
    await del(sql`DELETE FROM merchant_billing_overrides WHERE merchant_store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_offer_applicability WHERE offer_id IN (${ids.offerA}, ${ids.offerB})`);
    await del(sql`DELETE FROM merchant_offers WHERE store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_menu_items WHERE store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_stores WHERE id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`);
    if (ids.rulesetRowCreated) await del(sql`DELETE FROM billing_ruleset_version WHERE id = 1`);
    if (Qm) Qm.__resetBillingQuoteConfigForTests();
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("snapshot = the previous loader, field for field, for every service type", async () => {
    Qm.__resetBillingQuoteConfigForTests();
    for (const serviceType of ["FOOD", "GROCERY", ST, "RIDE", "PARCEL"]) {
      for (const pass of ["cold", "warm"]) {
        const got = await quote(serviceType);
        assert.equal(got.source, "snapshot", `${serviceType} ${pass}`);
        const want = await legacyView(serviceType);
        assert.deepEqual(got.dataset, want.dataset, `${serviceType} ${pass}: dataset`);
        assert.equal(got.deliveryChargeEnabled, want.deliveryChargeEnabled, `${serviceType} ${pass}: delivery gate`);
        // The previous query had no ORDER BY: compare as sets.
        assert.deepEqual(sortRules(got.inactiveFeeRules), sortRules(want.inactiveFeeRules), `${serviceType} ${pass}: inactive fees`);
      }
    }
    // The synthetic rows are really in there (the comparison is not empty = empty).
    const zz = await quote(ST);
    assert.deepEqual(zz.dataset.rules.map((r) => r.id).sort(), [ids.rulePf, ids.ruleDelivery].sort());
    assert.equal(zz.dataset.rules.find((r) => r.id === ids.rulePf)?.conditions.length, 1);
    // postgres.js returns bigint ids as strings here (as the previous loader did).
    assert.ok(zz.dataset.taxConfigs.some((t) => Number(t.id) === ids.tax));
    assert.ok(zz.dataset.platformOffers.some((o) => o.id === ids.platformOffer));
    assert.ok(zz.dataset.deliveryRateCards.some((c) => c.id === ids.rateCard));
    assert.ok(zz.dataset.deliverySlabs.some((c) => c.id === ids.slab));
    assert.ok(zz.dataset.packagingSlabs.some((c) => c.id === ids.packSlab));
    assert.deepEqual(zz.inactiveFeeRules?.map((r) => r.type), ["SMALL_ORDER_FEE"]);
    const food = await quote("FOOD");
    assert.deepEqual(byId(food.dataset.merchantOffers).map((o) => o.id), [ids.offerA, ids.offerB].sort((a, b) => a - b));
    const a = food.dataset.merchantOffers.find((o) => o.id === ids.offerA)!;
    assert.deepEqual(a.metadata.menu_item_ids, ["meta-1", String(ids.item), `${RUN}-item`]);
    assert.deepEqual(food.dataset.merchantOverrides, { PLATFORM_FEE: { enabled: false } });
  });

  test("typed coupon: read per request, same row as before", { skip: couponSkip }, async () => {
    const code = `${RUN.toUpperCase()}CODE`;
    const got = await quote("FOOD", { couponCode: code.toLowerCase() });
    const want = await legacyView("FOOD", code.toLowerCase());
    assert.deepEqual(got.dataset.coupon, want.dataset.coupon);
    assert.equal(Number(got.dataset.coupon?.id), ids.coupon);
    await sql`UPDATE billing_discounts SET used_count = used_count + 1 WHERE id = ${ids.coupon}`;
    const again = await quote("FOOD", { couponCode: code });
    assert.equal(again.dataset.coupon?.usedCount, (got.dataset.coupon?.usedCount ?? 0) + 1, "used_count is never served from a snapshot");
  });

  test("statements per quote: one in steady state (counters + budgets in one statement)", async () => {
    Qm.__resetBillingQuoteConfigForTests();
    const cold = await counted(() => quote("FOOD"));
    const warm = await counted(() => quote("FOOD"));
    const warmZz = await counted(() => quote(ST));
    const warmRide = await counted(() => quote("RIDE"));
    const withCoupon = couponSkip ? null : await counted(() => quote("FOOD", { couponCode: `${RUN.toUpperCase()}CODE` }));
    assert.ok(cold.n >= 9, `cold load reads the configuration (${cold.n})`);
    assert.equal(warm.n, 1, "food, steady state");
    assert.equal(warmZz.n, 1, "service with a budget-limited platform offer, steady state");
    assert.equal(warmRide.n, 1, "ride, steady state");
    if (withCoupon) assert.equal(withCoupon.n, 2, "typed coupon adds its own read");
    const bypass = await counted(() => quote("FOOD", { useCache: false }));
    assert.equal(bypass.value.source, "legacy", "useCache:false is an explicit bypass");
    assert.ok(bypass.n >= 12, `bypass reads everything (${bypass.n})`);
  });

  test("triggers: config writes move the counters; hot counters do not", async () => {
    let g = await counter("billing");
    let s = await counter("billing_store");
    await sql`UPDATE billing_platform_offers SET budget_used = budget_used + 1 WHERE id = ${ids.platformOffer}`;
    assert.equal(await counter("billing"), g, "budget_used does not bump");
    await sql`UPDATE merchant_offers SET current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ${ids.offerA}`;
    assert.equal(await counter("billing_store"), s, "current_uses does not bump");
    await sql`UPDATE merchant_menu_items SET item_name = 'IT item renamed' WHERE id = ${ids.item}`;
    assert.equal(await counter("billing_store"), s, "a menu edit other than item_id does not bump");

    const steps: Array<[string, "billing" | "billing_store", () => Promise<unknown>]> = [
      ["ruleset version", "billing", () => sql`INSERT INTO billing_ruleset_version (id, version) VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET version = billing_ruleset_version.version + 1`],
      ["pricing rule", "billing", () => sql`UPDATE billing_pricing_rules SET value_numeric = 6 WHERE id = ${ids.rulePf}`],
      ["rule condition", "billing", () => sql`UPDATE billing_pricing_rule_conditions SET value_min = 60 WHERE rule_id = ${ids.rulePf}`],
      ["delivery slab", "billing", () => sql`UPDATE billing_delivery_slabs SET fee_fixed = 21 WHERE id = ${ids.slab}`],
      ["packaging slab", "billing", () => sql`UPDATE billing_packaging_slabs SET fee_fixed = 8 WHERE id = ${ids.packSlab}`],
      ["rate card", "billing", () => sql`UPDATE billing_delivery_rate_cards SET base_fare = 16 WHERE id = ${ids.rateCard}`],
      ["tax config", "billing", () => sql`UPDATE billing_tax_configs SET rate = 0.06 WHERE id = ${ids.tax}`],
      ["platform offer config", "billing", () => sql`UPDATE billing_platform_offers SET value_numeric = 11 WHERE id = ${ids.platformOffer}`],
      ["merchant offer config", "billing_store", () => sql`UPDATE merchant_offers SET discount_percentage = 12 WHERE id = ${ids.offerA}`],
      ["applicability", "billing_store", () => sql`UPDATE merchant_offer_applicability SET applicability_type = 'ITEM' WHERE offer_id = ${ids.offerA}`],
      ["billing overrides", "billing_store", () => sql`UPDATE merchant_billing_overrides SET overrides = ${'{}'}::text::jsonb WHERE merchant_store_id = ${ids.store}`],
      ["menu item id", "billing_store", () => sql`UPDATE merchant_menu_items SET item_id = ${`${RUN}-item2`} WHERE id = ${ids.item}`],
    ];
    for (const [label, scope, write] of steps) {
      const before = await counter(scope);
      await write();
      assert.notEqual(await counter(scope), before, `${label} moves '${scope}'`);
    }
    // Statement-level: a 3-row write bumps once.
    g = await counter("billing");
    await sql`UPDATE billing_pricing_rules SET metadata = '{}'::jsonb WHERE name LIKE ${`${RUN} %`}`;
    assert.equal(BigInt(await counter("billing")) - BigInt(g), 1n, "one bump per statement");
    s = await counter("billing_store");
  });

  test("a rule written between two quotes is in the second quote; uncommitted writes are not", async () => {
    await quote(ST); // warm
    const before = (await quote(ST)).dataset.rules.find((r) => r.id === ids.rulePf)!.valueNumeric;
    await sql`UPDATE billing_pricing_rules SET value_numeric = ${Number(before) + 1} WHERE id = ${ids.rulePf}`;
    const after1 = (await quote(ST)).dataset.rules.find((r) => r.id === ids.rulePf)!.valueNumeric;
    assert.equal(after1, Number(before) + 1, "next quote sees the committed change");

    // A transaction still open elsewhere: neither its data nor its counter is visible yet.
    const tx = await sql.reserve();
    try {
      await tx`BEGIN`;
      await tx`UPDATE billing_pricing_rules SET value_numeric = 99 WHERE id = ${ids.rulePf}`;
      const mid = (await quote(ST)).dataset.rules.find((r) => r.id === ids.rulePf)!.valueNumeric;
      assert.equal(mid, Number(before) + 1, "uncommitted change is not used");
      await tx`COMMIT`;
    } finally {
      tx.release();
    }
    const after2 = (await quote(ST)).dataset.rules.find((r) => r.id === ids.rulePf)!.valueNumeric;
    assert.equal(after2, 99, "visible right after commit");

    // Deactivation: the rule leaves the very next quote; the strike-through list gains it.
    await sql`UPDATE billing_pricing_rules SET is_active = FALSE WHERE id = ${ids.ruleDelivery}`;
    const off = await quote(ST);
    assert.ok(!off.dataset.rules.some((r) => r.id === ids.ruleDelivery));
    assert.equal(off.deliveryChargeEnabled, false, "inactive DELIVERY row disables the delivery charge");
    assert.ok(off.inactiveFeeRules?.some((r) => r.type === "DELIVERY"));
    await sql`UPDATE billing_pricing_rules SET is_active = TRUE WHERE id = ${ids.ruleDelivery}`;
    assert.equal((await quote(ST)).deliveryChargeEnabled, true);
  });

  test("platform offer budget_used is fresh on every quote without a reload", async () => {
    await quote(ST);
    const g = await counter("billing");
    await sql`UPDATE billing_platform_offers SET budget_used = 42 WHERE id = ${ids.platformOffer}`;
    const r = await counted(() => quote(ST));
    assert.equal(await counter("billing"), g);
    assert.equal(r.value.dataset.platformOffers.find((o) => o.id === ids.platformOffer)?.budgetUsed, 42);
    assert.equal(r.n, 1, "the budget came with the counters");
  });

  test("merchant offer windows: activation and expiry follow the clock, not a counter", async () => {
    await sql`UPDATE merchant_offers SET valid_till = now() + interval '1500 milliseconds' WHERE id = ${ids.offerA}`;
    await sql`UPDATE merchant_offers SET valid_from = now() + interval '1500 milliseconds' WHERE id = ${ids.offerB}`;
    const v1 = await quote("FOOD");
    assert.ok(v1.dataset.merchantOffers.some((o) => o.id === ids.offerA), "A active");
    assert.ok(!v1.dataset.merchantOffers.some((o) => o.id === ids.offerB), "B not started");
    const s = await counter("billing_store");
    await sleep(2_000);
    const v2 = await quote("FOOD");
    assert.equal(await counter("billing_store"), s, "no write in between");
    assert.ok(!v2.dataset.merchantOffers.some((o) => o.id === ids.offerA), "A expired");
    assert.ok(v2.dataset.merchantOffers.some((o) => o.id === ids.offerB), "B started");
    assert.deepEqual(v2.dataset, (await legacyView("FOOD")).dataset, "same as a direct read");
    await sql`UPDATE merchant_offers SET valid_till = now() + interval '1 day' WHERE id = ${ids.offerA}`;
    assert.ok((await quote("FOOD")).dataset.merchantOffers.some((o) => o.id === ids.offerA), "re-extended A is back");
  });

  test("Redis down: same configuration (the snapshot never needs Redis)", async () => {
    const net = await import("node:net");
    const srv = net.createServer();
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as import("node:net").AddressInfo).port;
    await new Promise<void>((r) => srv.close(() => r()));
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { REDIS_URL: `redis://127.0.0.1:${port}/9`, REDIS_CACHE_ENABLED: "true", REDIS_OPTIONAL: "true" });
      Qm.__resetBillingQuoteConfigForTests();
      const t0 = Date.now();
      const got = await quote("FOOD");
      assert.equal(got.source, "snapshot");
      assert.deepEqual(got.dataset, (await legacyView("FOOD")).dataset);
      assert.ok(Date.now() - t0 < 5_000, "no Redis wait on the path");
    } finally {
      for (const k of ["REDIS_URL", "REDIS_CACHE_ENABLED", "REDIS_OPTIONAL"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  test("without the counters (0670 not applied) or with the kill switch: previous behaviour", async () => {
    const saved = await sql`SELECT scope, version::text AS v FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
    try {
      await sql`DELETE FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
      Qm.__resetBillingQuoteConfigForTests();
      const got = await quote("FOOD");
      assert.equal(got.source, "legacy");
      assert.deepEqual(got.dataset, (await legacyView("FOOD")).dataset);
      // Re-checked only once a minute: no failing statement per quote.
      const again = await counted(() => quote("FOOD"));
      assert.equal(again.value.source, "legacy");
      assert.equal(again.n, 3, "the previous hit path: ruleset version + delivery gate + inactive fees");
    } finally {
      for (const r of saved) {
        await sql`INSERT INTO cache_versions (scope, version) VALUES (${r.scope}, ${r.v}::bigint + 1000)
          ON CONFLICT (scope) DO UPDATE SET version = EXCLUDED.version`;
      }
      Qm.__resetBillingQuoteConfigForTests();
    }
    process.env.BILLING_CONFIG_SNAPSHOT = "off";
    try {
      const off = await quote("FOOD");
      assert.equal(off.source, "legacy");
      assert.deepEqual(off.dataset, (await legacyView("FOOD")).dataset);
    } finally {
      delete process.env.BILLING_CONFIG_SNAPSHOT;
    }
    assert.equal((await quote("FOOD")).source, "snapshot");
  });

  test("two backend processes: the second sees a change made through the first's database immediately", async () => {
    const a = await Instance.start();
    const b = await Instance.start();
    try {
      type Res = { source: string; rules: Array<{ id: number; value: number | null }>; merchantOffers: Array<{ id: number; pct: number | null }> };
      const ra = await a.call<Res>("quote", { serviceType: ST });
      const rb = await b.call<Res>("quote", { serviceType: ST });
      assert.equal(ra.source, "snapshot");
      assert.equal(rb.source, "snapshot");
      const fa = await a.call<Res>("quote", { storeId: ids.store, serviceType: "FOOD" });
      await b.call<Res>("quote", { storeId: ids.store, serviceType: "FOOD" });
      // Both warm. Change a rule and a merchant offer from outside either process.
      await sql`UPDATE billing_pricing_rules SET value_numeric = 77 WHERE id = ${ids.rulePf}`;
      await sql`UPDATE merchant_offers SET discount_percentage = 33 WHERE id = ${ids.offerA}`;
      const rb2 = await b.call<Res>("quote", { serviceType: ST });
      const ra2 = await a.call<Res>("quote", { serviceType: ST });
      assert.equal(rb2.rules.find((r) => r.id === ids.rulePf)?.value, 77, "process B, next call");
      assert.equal(ra2.rules.find((r) => r.id === ids.rulePf)?.value, 77, "process A, next call");
      const fb2 = await b.call<Res>("quote", { storeId: ids.store, serviceType: "FOOD" });
      assert.notEqual(fa.merchantOffers.find((o) => o.id === ids.offerA)?.pct, 33);
      assert.equal(fb2.merchantOffers.find((o) => o.id === ids.offerA)?.pct, 33, "store offer change, next call");
    } finally {
      await a.stop();
      await b.stop();
    }
  });
});
