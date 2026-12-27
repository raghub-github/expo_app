/**
 * W7-01 legacy-path equivalence on REAL PostgreSQL. When the configuration
 * snapshot is not used (0670 not applied, BILLING_CONFIG_SNAPSHOT=off, or an
 * explicit useCache:false), the bill inputs this branch loads must be exactly
 * the ones main's loader loads from the same database: rules and their
 * conditions, delivery and packaging slabs, rate cards, platform offers, taxes,
 * merchant offers and their applicability, per-user offer usage, billing
 * overrides, the typed coupon, the delivery-charge gate, the inactive fee rules
 * and the ruleset version.
 *
 * "Main's loader" is a pinned copy of main's billing.repository.ts
 * (test-support/billing-main-loader). The first test proves the copy is main's
 * file: undoing the import-path rewrites gives back main's git blob exactly.
 *
 * Runs in both pg-integration phases: before the pending migrations (0670
 * absent: the real pre-release state) and after them (where it also compares
 * the snapshot with main's loader). Local database only (marker table),
 * synthetic rows (names starting with the run id, service types FOOD, GROCERY,
 * RIDE, PARCEL, ALL and ZZTEST), removed afterwards.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PINNED_LOADER = path.join(HERE, "../../../test-support/billing-main-loader/billing.repository.main.ts");

/** main 78e4198a: backend/src/modules/billing/billing.repository.ts */
const MAIN_LOADER_BLOB = "9f43e0e10cbac21f13ec1e75c13a22115ec9f8fc";
const PINNED_MARKER = "// ---- pinned copy starts below this line ----";
/** [specifier in main's file, specifier in the pinned copy, occurrences]. Nothing else differs. */
const MAIN_LOADER_IMPORT_REWRITES: ReadonlyArray<readonly [string, string, number]> = [
  ['"../../config/env.js"', '"../../src/config/env.js"', 1],
  ['"../../db/client.js"', '"../../src/db/client.js"', 1],
  ['"../../db/schema.js"', '"../../src/db/schema.js"', 1],
  ['"./types.js"', '"../../src/modules/billing/types.js"', 1],
  ['"./billingRuleSelection.js"', '"../../src/modules/billing/billingRuleSelection.js"', 1],
  ['"./checkoutCouponConfig.js"', '"../../src/modules/billing/checkoutCouponConfig.js"', 2],
];

test("the pinned loader is main's billing.repository.ts, apart from six import paths", () => {
  const file = readFileSync(PINNED_LOADER, "utf8").replace(/\r\n/g, "\n");
  const at = file.indexOf(`${PINNED_MARKER}\n`);
  assert.ok(at > 0, "marker line present");
  let body = file.slice(at + PINNED_MARKER.length + 1);
  for (const [mainSpec, pinnedSpec, count] of MAIN_LOADER_IMPORT_REWRITES) {
    assert.equal(body.split(pinnedSpec).length - 1, count, `${pinnedSpec} occurs ${count}x`);
    assert.equal(body.split(mainSpec).length - 1, 0, `${mainSpec} is rewritten everywhere`);
    body = body.split(pinnedSpec).join(mainSpec);
  }
  const bytes = Buffer.from(body, "utf8");
  const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
  assert.equal(blob, MAIN_LOADER_BLOB, "git blob of the restored file");
});

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
let skip: string | false = URL_ ? false : "DB_INTEGRATION_URL not set";
let couponSkip: string | false = skip;

const NEEDED_TABLES = [
  "billing_ruleset_version", "billing_pricing_rules", "billing_pricing_rule_conditions", "billing_delivery_slabs",
  "billing_packaging_slabs", "billing_delivery_rate_cards", "billing_tax_configs", "billing_platform_offers",
  "merchant_billing_overrides", "merchant_offers", "merchant_offer_applicability", "merchant_offer_usages",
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
    if (missing.length) skip = `schema lacks ${missing.join(", ")}`;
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

const RUN = `le${Date.now().toString(36)}`;
const RUNU = RUN.toUpperCase();
const ZZ = "ZZTEST";
const SERVICE_TYPES = ["FOOD", "GROCERY", "RIDE", "PARCEL", ZZ, "parcel "];

type Q = typeof import("./billingQuoteConfig.js");
type R = typeof import("./billing.repository.js");
type M = typeof import("../../../test-support/billing-main-loader/billing.repository.main.js");
type QOpts = Parameters<Q["loadBillingQuoteConfig"]>[1];
type Inputs = {
  dataset: Awaited<ReturnType<M["loadBillingDatasetUncached"]>>;
  deliveryChargeEnabled: boolean | null;
  inactiveFeeRules: unknown[] | null;
};

describe("billing legacy path = main's loader on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let Qm: Q;
  let Rm: R;
  let Main: M;
  let db: ReturnType<typeof import("../../db/client.js").getDb>;
  let clearRuleCache: () => void;
  let hasCounters = false;
  const userId = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
  const ids = {
    parent: 0, store: 0, otherStore: 0, item1: 0, item2: 0,
    offers: {} as Record<string, number>,
    rules: {} as Record<string, number>,
    taxes: [] as number[],
    slabs: [] as number[], packSlabs: [] as number[], rateCards: [] as number[], platformOffers: [] as number[],
    coupons: [] as number[],
    rulesetRowCreated: false,
  };

  const sortInactive = (xs: unknown[] | null) => [...(xs ?? [])].map((x) => JSON.stringify(x)).sort();

  /** What main's code loaded for one bill (its quote path read these four). */
  async function mainInputs(serviceType: string, storeId: number, couponCode: string | null = null, user?: number) {
    const [dataset, deliveryChargeEnabled, inactiveFeeRules, version] = await Promise.all([
      Main.loadBillingDatasetUncached(db, {
        merchantStoreId: storeId,
        couponCode,
        serviceType,
        ...(user ? { userId: user } : {}),
      } as Parameters<M["loadBillingDatasetUncached"]>[1] & { userId?: number }),
      Main.isDeliveryFeeChargeEnabled(db, serviceType),
      Main.loadInactiveFeeRules(db, serviceType),
      Main.getRulesetVersion(db),
    ]);
    return { dataset, deliveryChargeEnabled, inactiveFeeRules, version };
  }

  /** This branch's repository functions, called directly. */
  async function branchRepoInputs(serviceType: string, storeId: number, couponCode: string | null = null, user?: number) {
    const [dataset, deliveryChargeEnabled, inactiveFeeRules] = await Promise.all([
      Rm.loadBillingDatasetUncached(db, {
        merchantStoreId: storeId,
        couponCode,
        serviceType,
        ...(user ? { userId: user } : {}),
      } as Parameters<R["loadBillingDatasetUncached"]>[1] & { userId?: number }),
      Rm.isDeliveryFeeChargeEnabled(db, serviceType),
      Rm.loadInactiveFeeRules(db, serviceType),
    ]);
    return { dataset, deliveryChargeEnabled, inactiveFeeRules };
  }

  const quote = (serviceType: string, storeId: number, extra: Partial<QOpts> = {}) =>
    Qm.loadBillingQuoteConfig(db, { merchantStoreId: storeId, couponCode: null, serviceType, feeGates: true, ...extra });

  function assertSameInputs(got: Inputs, want: Awaited<ReturnType<typeof mainInputs>>, label: string) {
    assert.deepEqual(got.dataset, want.dataset, `${label}: dataset`);
    assert.equal(got.dataset.rulesetVersion, want.version, `${label}: ruleset version`);
    if (got.deliveryChargeEnabled !== null) {
      assert.equal(got.deliveryChargeEnabled, want.deliveryChargeEnabled, `${label}: delivery charge gate`);
    }
    // main's query has no ORDER BY: compare as multisets.
    if (got.inactiveFeeRules !== null) {
      assert.deepEqual(sortInactive(got.inactiveFeeRules), sortInactive(want.inactiveFeeRules), `${label}: inactive fee rules`);
    }
  }

  async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
    const saved: Record<string, string | undefined> = {};
    for (const k of Object.keys(vars)) {
      saved[k] = process.env[k];
      if (vars[k] === undefined) delete process.env[k];
      else process.env[k] = vars[k];
    }
    try {
      return await fn();
    } finally {
      for (const k of Object.keys(saved)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  /** Every legacy entry point, and the branch's repository functions, against main's loader. */
  async function compareLegacyPaths(label: string, opts: { coupon?: string | null; user?: number } = {}) {
    const coupon = opts.coupon ?? null;
    for (const serviceType of SERVICE_TYPES) {
      for (const storeId of [ids.store, 0]) {
        const at = `${label} ${serviceType.trim()} store=${storeId ? "seeded" : 0}`;
        const want = await mainInputs(serviceType, storeId, coupon, opts.user);
        assertSameInputs({ ...(await branchRepoInputs(serviceType, storeId, coupon, opts.user)) }, want, `${at} repository`);
        const extra: Partial<QOpts> = { couponCode: coupon, ...(opts.user ? { userId: opts.user } : {}) };
        const uncached = await quote(serviceType, storeId, { ...extra, legacyCache: false });
        assert.equal(uncached.source, "legacy", `${at}: legacyCache:false is legacy here`);
        assertSameInputs(uncached, want, `${at} legacy uncached`);
        const bypass = await quote(serviceType, storeId, { ...extra, useCache: false });
        assert.equal(bypass.source, "legacy", `${at}: useCache:false`);
        assertSameInputs(bypass, want, `${at} useCache:false`);
        clearRuleCache();
        for (const pass of ["cold", "warm"]) {
          const cached = await quote(serviceType, storeId, extra);
          assert.equal(cached.source, "legacy", `${at} ${pass}`);
          assertSameInputs(cached, want, `${at} legacy 60 s cache ${pass}`);
        }
      }
    }
  }

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const [marker] = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.cache_versions') AS v`;
    assert.ok(marker?.m, "refusing: not the local development database (marker table missing)");
    if (marker?.v) {
      const scopes = await sql`SELECT scope FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
      hasCounters = scopes.length === 2;
    }
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      DATABASE_QUERY_GATE: "off",
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    for (const k of Object.keys(process.env)) {
      if (k.startsWith("REDIS_") || k === "BILLING_CONFIG_SNAPSHOT" || k.startsWith("APPLY_GST_") || k === "DELIVERY_FEE_GST_PERCENT" || k === "PACKAGING_GST_MODE") {
        delete process.env[k];
      }
    }
    Qm = await import("./billingQuoteConfig.js");
    Rm = await import("./billing.repository.js");
    Main = await import("../../../test-support/billing-main-loader/billing.repository.main.js");
    clearRuleCache = (await import("./ruleCache.js")).clearBillingRuleCache;
    db = (await import("../../db/client.js")).getDb();

    ids.rulesetRowCreated = (await sql`SELECT 1 FROM billing_ruleset_version WHERE id = 1`).length === 0;
    if (ids.rulesetRowCreated) await sql`INSERT INTO billing_ruleset_version (id, version) VALUES (1, 41)`;

    // Merchant side: two stores (offers of the other store must not load), two menu items.
    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMLE-${RUN}`}, 'IT parent', 'IT owner', ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p!.id);
    const store = async (suffix: string) => {
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
        VALUES (${`GMLE-${RUN}-${suffix}`}, ${ids.parent}, 'IT store', 'synthetic address', 'Testcity', 'Teststate', '700001') RETURNING id`;
      return Number(s!.id);
    };
    ids.store = await store("1");
    ids.otherStore = await store("2");
    const item = async (suffix: string) => {
      const [it] = await sql`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
        VALUES (${ids.store}, ${`${RUN}-${suffix}`}, ${`IT ${suffix}`}, 200, 180, 'APPROVED', TRUE) RETURNING id`;
      return Number(it!.id);
    };
    ids.item1 = await item("item1");
    ids.item2 = await item("item2");

    const offer = async (key: string, cols: Record<string, unknown>) => {
      const row = {
        offer_id: `${RUN}-${key}`,
        store_id: ids.store,
        offer_title: `IT offer ${key}`,
        offer_type: "PERCENTAGE",
        valid_from: new Date(Date.now() - 86_400_000).toISOString(),
        valid_till: new Date(Date.now() + 86_400_000).toISOString(),
        is_active: true,
        lifecycle_status: "ACTIVE",
        ...cols,
      };
      const [o] = await sql`INSERT INTO merchant_offers ${sql(row as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
      ids.offers[key] = Number(o!.id);
      return ids.offers[key]!;
    };
    // Loaded: A (applicability + metadata ids), B (scheduled, null display priority), G (every column set).
    const a = await offer("A", { discount_percentage: 10, display_priority: 5, offer_metadata: sql.json({ menu_item_ids: ["meta-1"] }) });
    await sql`INSERT INTO merchant_offer_applicability (offer_id, menu_item_id, applicability_type)
      VALUES (${a}, ${ids.item1}, 'ITEM'), (${a}, ${ids.item2}, 'ITEM')`;
    await offer("B", { offer_type: "FLAT", discount_value: 30, lifecycle_status: "SCHEDULED", display_priority: null });
    const g = await offer("G", {
      offer_type: "BUY_X_GET_Y", offer_sub_type: "SAME_ITEM", buy_quantity: 2, get_quantity: 1, coupon_code: `${RUNU}G`,
      auto_apply: false, is_stackable: true, per_order_limit: 2, first_order_only: true, new_user_only: false,
      max_uses_total: 50, max_uses_per_user: 3, current_uses: 4, max_discount_amount: 90, min_order_amount: 199,
      max_order_amount: 2000, max_discount_per_order: 80, applicable_time_start: "10:00:00", applicable_time_end: "22:00:00",
      offer_metadata: sql.json({ selected_item_ids: ["x1", " x2 "] }), priority: 3, display_priority: 9,
      created_source_platform: "ADMIN_DASHBOARD", created_by_role: "ADMIN", approval_status: "APPROVED",
    });
    await sql`UPDATE merchant_offers SET applicable_on_days = ARRAY['MONDAY', 'FRIDAY']::day_of_week[] WHERE id = ${g}`;
    await sql`INSERT INTO merchant_offer_applicability (offer_id, menu_item_id, category_id, applicability_type)
      VALUES (${g}, NULL, 5, 'CATEGORY'), (${g}, ${ids.item2}, NULL, 'ITEM')`;
    // Not loaded: expired, inactive, disabled, another store's.
    await offer("C", { valid_from: new Date(Date.now() - 3 * 86_400_000).toISOString(), valid_till: new Date(Date.now() - 86_400_000).toISOString() });
    await offer("D", { is_active: false });
    await offer("E", { lifecycle_status: "DISABLED" });
    await offer("F", { store_id: ids.otherStore });
    await sql`INSERT INTO merchant_offer_usages (offer_id, user_id, discount_amount, is_reversed) VALUES
      (${g}, ${userId}, 10, FALSE), (${g}, ${userId}, 10, FALSE), (${g}, ${userId}, 10, TRUE), (${a}, ${userId}, 5, FALSE)`;
    await sql`INSERT INTO merchant_billing_overrides (merchant_store_id, overrides)
      VALUES (${ids.store}, ${sql.json({ PLATFORM_FEE: { enabled: false }, DELIVERY: { fee_fixed: 12.5 }, list: [1, "a"] })})`;

    // Platform side.
    const taxConfig = async (name: string, rate: number, base: string, group: string | null, serviceType: string) => {
      const [t] = await sql`INSERT INTO billing_tax_configs (name, rate, applicable_base, tax_group, service_type)
        VALUES (${`${RUN} ${name}`}, ${rate}, ${base}::billing_tax_applicable_base, ${group}::billing_tax_group, ${serviceType}) RETURNING id`;
      ids.taxes.push(Number(t!.id));
      return Number(t!.id);
    };
    const rule = async (key: string, cols: Record<string, unknown>) => {
      const row = {
        name: `${RUN} ${key}`,
        calculation_type: "FIXED",
        is_active: true,
        ...cols,
      };
      const [r] = await sql`INSERT INTO billing_pricing_rules ${sql(row as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
      ids.rules[key] = Number(r!.id);
      return ids.rules[key]!;
    };
    const pf = await rule("pf-food", { type: "PLATFORM_FEE", value_numeric: 5, service_type: "FOOD", charge_order_key: 10 });
    await rule("delivery-all", { type: "DELIVERY", value_numeric: 25, service_type: "ALL", applies_to: "DELIVERY", charge_order_key: 10 });
    await rule("delivery-food-off", { type: "DELIVERY", value_numeric: 30, service_type: "FOOD", is_active: false, charge_order_key: 21 });
    const sof = await rule("small-order-grocery", { type: "SMALL_ORDER_FEE", value_numeric: 15, service_type: "GROCERY", charge_order_key: 30 });
    const surge = await rule("surge-ride", {
      type: "SURGE", calculation_type: "PERCENTAGE", value_numeric: 12.5, value_json: sql.json({ night: true }),
      service_type: "RIDE", charge_subtype: "night", priority: 7, charge_order_key: 40,
    });
    await rule("convenience-parcel", {
      type: "CONVENIENCE_FEE", value_numeric: 3, service_type: "parcel", is_hidden: true, offer_owner: "MERCHANT",
      applies_to: "ITEM", discount_applies_on: "DELIVERY_FEE", stackable: false, metadata: sql.json({ note: "synthetic" }),
      charge_order_key: 50,
    });
    const disc = await rule("discount-zz", { type: "DISCOUNT", calculation_type: "PERCENTAGE", value_numeric: 10, service_type: ZZ, charge_order_key: 60 });
    await rule("tip-all", { type: "RIDER_TIP", calculation_type: "FORMULA_KEY", value_json: sql.json({ key: "tip" }), service_type: "ALL", charge_order_key: 70 });
    await rule("small-order-food-off", { type: "SMALL_ORDER_FEE", value_numeric: 9, service_type: "FOOD", is_active: false, charge_order_key: 80 });
    await rule("packaging-grocery-off", { type: "PACKAGING", value_numeric: 4, service_type: "GROCERY", is_active: false, charge_order_key: 81 });
    await rule("fee-all-off", { type: "FEE", calculation_type: "PERCENTAGE", value_numeric: 1.5, value_json: sql.json({ cap: 20 }), service_type: "ALL", is_active: false, charge_order_key: 82 });
    await rule("pf-ride-off", { type: "PLATFORM_FEE", value_numeric: 2, service_type: "RIDE", is_active: false, charge_order_key: 83 });
    await rule("discount-food-off", { type: "DISCOUNT", value_numeric: 7, service_type: "FOOD", is_active: false, charge_order_key: 84 });
    await sql`INSERT INTO billing_pricing_rule_conditions (rule_id, condition_type, operator, value_min, value_max, value_text, value_json) VALUES
      (${pf}, 'ORDER_VALUE', 'GTE', 50, NULL, NULL, NULL),
      (${pf}, 'DISTANCE_KM', 'BETWEEN', 0, 10, NULL, NULL),
      (${sof}, 'ORDER_VALUE', 'LT', 99, NULL, NULL, NULL),
      (${surge}, 'TIME_WINDOW', 'BETWEEN', NULL, NULL, NULL, ${sql.json({ start: "22:00", end: "06:00" })}),
      (${disc}, 'MERCHANT_STORE_ID', 'EQ', NULL, NULL, ${String(ids.store)}, NULL)`;
    const taxRule = async (key: string, taxId: number, serviceType: string | null, cok: number, active = true) =>
      rule(key, { type: "TAX", calculation_type: "PERCENTAGE", value_numeric: 0, tax_config_id: taxId, service_type: serviceType ?? "FOOD", is_active: active, charge_order_key: cok, is_hidden: key.endsWith("hidden") });
    await taxRule("tax-food", await taxConfig("GST food", 0.05, "ITEM_AFTER_DISCOUNT", "item", "FOOD"), "FOOD", 90);
    await taxRule("tax-all-platform-hidden", await taxConfig("GST platform", 0.18, "PLATFORM_FEE", "platform", "ALL"), "ALL", 91);
    await taxRule("tax-ride", await taxConfig("GST ride", 0.05, "GRAND_BEFORE_TAX", null, "RIDE"), "RIDE", 92);
    await taxRule("tax-parcel-delivery", await taxConfig("GST parcel delivery", 0.18, "DELIVERY_FEE", "delivery", "PARCEL"), "PARCEL", 93);
    await taxRule("tax-food-packaging-off", await taxConfig("GST packaging", 0.05, "PACKAGING_FEE", "packaging", "FOOD"), "FOOD", 94, false);

    const slab = async (table: "delivery" | "packaging", cols: Record<string, unknown>) => {
      if (table === "delivery") {
        const [s] = await sql`INSERT INTO billing_delivery_slabs ${sql({ name: `${RUN} slab`, ...cols } as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
        ids.slabs.push(Number(s!.id));
      } else {
        const [s] = await sql`INSERT INTO billing_packaging_slabs ${sql({ name: `${RUN} pack`, ...cols } as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
        ids.packSlabs.push(Number(s!.id));
      }
    };
    await slab("delivery", { min_km: 0, max_km: 3, fee_fixed: 20, fee_per_km: 0, priority: 900001 });
    await slab("delivery", { min_km: 3, max_km: 8, fee_fixed: 10, fee_per_km: 4, scope_type: "zztest", scope_id: 1, priority: 900002, metadata: sql.json({ a: 1 }) });
    await slab("delivery", { min_km: 8, max_km: null, fee_fixed: 99, priority: 900003, is_active: false });
    await slab("packaging", { min_cart: 0, max_cart: 500, fee_fixed: 7, fee_per_addon_qty: 1, priority: 900001 });
    await slab("packaging", { min_cart: 500, max_cart: null, fee_fixed: 0, fee_per_addon_qty: 0.5, scope_type: "store", scope_id: ids.store, priority: 900002 });
    await slab("packaging", { min_cart: 0, fee_fixed: 50, priority: 900003, is_active: false });

    const card = async (cols: Record<string, unknown>) => {
      const [c] = await sql`INSERT INTO billing_delivery_rate_cards ${sql({ name: `${RUN} card`, ...cols } as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
      ids.rateCards.push(Number(c!.id));
    };
    await card({ service_type: "FOOD", city_name: "Testcity", time_slot: "night", base_fare: 15, per_km_rate: 6, surge_multiplier: 1.25, min_km: 0, max_km: 10, free_delivery_above: 499, priority: 900001 });
    await card({ service_type: "ALL", base_fare: 20, per_km_rate: 5, priority: 900002 });
    await card({ service_type: "ride", base_fare: 30, per_km_rate: 9, surge_multiplier: 0, priority: 900003 });
    await card({ service_type: "PARCEL", base_fare: 25, per_km_rate: 7, priority: 900004, metadata: sql.json({ x: 1 }) });
    await card({ service_type: "FOOD", base_fare: 1, per_km_rate: 1, priority: 900005, is_active: false });

    const platformOffer = async (key: string, cols: Record<string, unknown>) => {
      const row = { name: `${RUN} ${key}`, coupon_code: `${RUNU}${key.toUpperCase()}`, ...cols };
      const [o] = await sql`INSERT INTO billing_platform_offers ${sql(row as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
      ids.platformOffers.push(Number(o!.id));
    };
    await platformOffer("PF", {
      service_type: "FOOD", discount_type: "FIXED", value_numeric: 40, priority: 900001, promo_config: sql.json({ tier: "gold" }),
      offer_kind: "FLAT_DISCOUNT", funding_mode: "CO_FUNDED", platform_share_pct: 60, merchant_share_pct: 40,
      max_platform_contribution: 30, max_merchant_contribution: 20, target_scope: "GEO_MERCHANT", geo_level: "state",
      geo_ids: sql.json(["IN-WB", 7, ""]), merchant_ids: sql.json([ids.store, "x", -1, 3.5]), customer_segment: "NEW",
      min_order_amount: 99, max_discount_amount: 50, budget_total: 1000, budget_used: 10,
      starts_at: new Date(Date.now() - 86_400_000).toISOString(), ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      max_uses_total: 100, max_uses_per_user: 2, max_uses_per_day: 1, max_uses_per_month: 5, consume_mode: "ON_DELIVERED",
      restore_on_cancel: false, conditions: sql.json({ min_items: 2 }), exclusion_group: "g1", is_stackable: true, is_hidden: true,
    });
    await platformOffer("PA", { service_type: "all", offer_kind: "FREE_DELIVERY", delivery_discount_type: "PERCENTAGE", delivery_discount_value: 100, priority: 900002 });
    await platformOffer("PR", { service_type: "RIDE", offer_kind: "BUY_X_GET_Y", buy_qty: 2, get_qty: 1, value_numeric: 15, priority: 900003, offer_audience: "RIDER" });
    await platformOffer("PX", { service_type: "PARCEL", value_numeric: 5, priority: 900004, is_active: false });

    if (!couponSkip) {
      const coupon = async (code: string, cols: Record<string, unknown>) => {
        const [c] = await sql`INSERT INTO billing_discounts ${sql({ code, discount_type: "FIXED", value_numeric: 20, is_active: true, ...cols } as Record<string, postgres.ParameterOrJSON<never>>)} RETURNING id`;
        ids.coupons.push(Number(c!.id));
      };
      await coupon(`${RUNU}CF`, {
        service_type: "FOOD", max_discount_cap: 60, usage_limit: 10, used_count: 2, per_user_usage_limit: 1,
        valid_from: new Date(Date.now() - 86_400_000).toISOString(), valid_until: new Date(Date.now() + 86_400_000).toISOString(),
        metadata: sql.json({ k: "v" }), coupon_config: sql.json({ service_types: ["FOOD", "PARCEL"] }),
      });
      await coupon(`${RUNU}CR`, { service_type: "RIDE", offer_audience: "RIDER", discount_type: "PERCENTAGE", value_numeric: 10 });
      await coupon(`${RUNU}CI`, { service_type: "FOOD", is_active: false });
    }
  });

  after(async () => {
    if (!sql) return;
    const del = (q: Promise<unknown>) => q.catch(() => undefined);
    if (ids.coupons.length) await del(sql`DELETE FROM billing_discounts WHERE id = ANY(${ids.coupons})`);
    if (ids.platformOffers.length) await del(sql`DELETE FROM billing_platform_offers WHERE id = ANY(${ids.platformOffers})`);
    if (ids.rateCards.length) await del(sql`DELETE FROM billing_delivery_rate_cards WHERE id = ANY(${ids.rateCards})`);
    if (ids.packSlabs.length) await del(sql`DELETE FROM billing_packaging_slabs WHERE id = ANY(${ids.packSlabs})`);
    if (ids.slabs.length) await del(sql`DELETE FROM billing_delivery_slabs WHERE id = ANY(${ids.slabs})`);
    await del(sql`DELETE FROM billing_pricing_rules WHERE name LIKE ${`${RUN} %`}`);
    if (ids.taxes.length) await del(sql`DELETE FROM billing_tax_configs WHERE id = ANY(${ids.taxes})`);
    if (ids.store) await del(sql`DELETE FROM merchant_billing_overrides WHERE merchant_store_id = ${ids.store}`);
    await del(sql`DELETE FROM merchant_offer_usages WHERE user_id = ${userId}`);
    for (const s of [ids.store, ids.otherStore].filter(Boolean)) {
      await del(sql`DELETE FROM merchant_offers WHERE store_id = ${s}`);
      await del(sql`DELETE FROM merchant_menu_items WHERE store_id = ${s}`);
      await del(sql`DELETE FROM merchant_stores WHERE id = ${s}`);
    }
    if (ids.parent) await del(sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`);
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

  test("main's loader sees the synthetic configuration (the comparison is not empty = empty)", async () => {
    const seededRule = new Set(Object.values(ids.rules));
    for (const st of ["FOOD", "GROCERY", "RIDE", "PARCEL", ZZ]) {
      const m = await mainInputs(st, ids.store);
      assert.ok(m.dataset.rules.some((r) => seededRule.has(r.id)), `${st}: seeded rules`);
      assert.ok(m.dataset.deliverySlabs.some((s) => ids.slabs.includes(s.id)), `${st}: delivery slabs`);
      assert.ok(m.dataset.packagingSlabs.some((s) => ids.packSlabs.includes(s.id)), `${st}: packaging slabs`);
      assert.ok(m.dataset.deliveryRateCards.some((c) => ids.rateCards.includes(c.id)), `${st}: rate cards`);
      assert.ok(m.dataset.platformOffers.some((o) => ids.platformOffers.includes(o.id)), `${st}: platform offers`);
      assert.deepEqual(m.dataset.merchantOverrides, { PLATFORM_FEE: { enabled: false }, DELIVERY: { fee_fixed: 12.5 }, list: [1, "a"] });
      assert.ok(m.inactiveFeeRules.length > 0, `${st}: inactive fee rules`);
    }
    const food = await mainInputs("FOOD", ids.store, null, userId);
    assert.deepEqual(food.dataset.merchantOffers.map((o) => o.id), [ids.offers.G, ids.offers.A, ids.offers.B], "loaded offers, display order");
    const a = food.dataset.merchantOffers.find((o) => o.id === ids.offers.A)!;
    assert.deepEqual(a.metadata.menu_item_ids, ["meta-1", String(ids.item1), `${RUN}-item1`, String(ids.item2), `${RUN}-item2`]);
    assert.deepEqual([...(food.dataset.merchantOfferUsagesByUser ?? new Map())].sort(), [[ids.offers.A, 1], [ids.offers.G, 2]].sort());
    assert.ok(food.dataset.taxConfigs.some((t) => ids.taxes.includes(Number(t.id))), "FOOD taxes");
    assert.equal(food.deliveryChargeEnabled, false, "the inactive FOOD delivery row switches delivery off");
    assert.equal((await mainInputs("RIDE", 0)).deliveryChargeEnabled, true);
  });

  test("snapshot switched off: every legacy entry point loads exactly main's inputs, every service type", async () => {
    await withEnv({ BILLING_CONFIG_SNAPSHOT: "off" }, async () => {
      await compareLegacyPaths("switch off");
      await compareLegacyPaths("switch off, per-user offer usage", { user: userId });
    });
  });

  test("0670 not applied: the default path is legacy and loads exactly main's inputs", async () => {
    if (hasCounters) {
      // After the pending migrations: take the counters away, as before the release.
      const saved = await sql`SELECT scope, version::text AS v FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
      try {
        await sql`DELETE FROM cache_versions WHERE scope IN ('billing', 'billing_store')`;
        Qm.__resetBillingQuoteConfigForTests();
        await compareLegacyPaths("counters missing");
      } finally {
        for (const r of saved) {
          await sql`INSERT INTO cache_versions (scope, version) VALUES (${r.scope}, ${r.v}::bigint + 1000)
            ON CONFLICT (scope) DO UPDATE SET version = EXCLUDED.version`;
        }
        Qm.__resetBillingQuoteConfigForTests();
      }
    } else {
      // Before the pending migrations: no cache_versions table at all (production today).
      Qm.__resetBillingQuoteConfigForTests();
      await compareLegacyPaths("0670 absent");
      await compareLegacyPaths("0670 absent, per-user offer usage", { user: userId });
    }
  });

  test("ruleset version: a bump reaches the 60 s legacy cache, like main's; the row missing reads as 1", async () => {
    await withEnv({ BILLING_CONFIG_SNAPSHOT: "off" }, async () => {
      clearRuleCache();
      const warm = await quote(ZZ, 0);
      await sql`UPDATE billing_pricing_rules SET value_numeric = 11 WHERE id = ${ids.rules["discount-zz"]!}`;
      // Without a bump the 60 s cache keeps the old rule (main's cache key is the same).
      assert.deepEqual((await quote(ZZ, 0)).dataset, warm.dataset, "same cache entry until the version moves");
      await sql`INSERT INTO billing_ruleset_version (id, version) VALUES (1, 2)
        ON CONFLICT (id) DO UPDATE SET version = billing_ruleset_version.version + 1`;
      const bumped = await quote(ZZ, 0);
      const want = await mainInputs(ZZ, 0);
      assertSameInputs(bumped, want, "after the bump");
      assert.equal(bumped.dataset.rules.find((r) => r.id === ids.rules["discount-zz"])?.valueNumeric, 11);
      assert.equal(bumped.dataset.rulesetVersion, warm.dataset.rulesetVersion + 1);

      const [row] = await sql`SELECT version FROM billing_ruleset_version WHERE id = 1`;
      await sql`DELETE FROM billing_ruleset_version WHERE id = 1`;
      try {
        clearRuleCache();
        const noRow = await quote(ZZ, 0, { legacyCache: false });
        assert.equal(await Main.getRulesetVersion(db), 1);
        assertSameInputs(noRow, await mainInputs(ZZ, 0), "no ruleset row");
      } finally {
        await sql`INSERT INTO billing_ruleset_version (id, version) VALUES (1, ${Number(row!.version)})`;
        clearRuleCache();
      }
    });
  });

  test("env GST lines on delivery and packaging: the same injected tax lines as main's", async () => {
    await withEnv(
      { BILLING_CONFIG_SNAPSHOT: "off", APPLY_GST_ON_DELIVERY_FEE: "true", DELIVERY_FEE_GST_PERCENT: "18", APPLY_GST_ON_PACKAGING: "true", PACKAGING_GST_MODE: "same_as_item" },
      async () => {
        for (const st of ["FOOD", "GROCERY", "RIDE", "PARCEL"]) {
          const want = await mainInputs(st, ids.store);
          assertSameInputs(await quote(st, ids.store, { useCache: false }), want, `${st} env GST`);
          assertSameInputs(await branchRepoInputs(st, ids.store), want, `${st} env GST repository`);
        }
        const food = await mainInputs("FOOD", ids.store);
        assert.ok(food.dataset.taxConfigs.some((t) => t.id === -1001), "delivery GST line injected");
        assert.ok(food.dataset.taxConfigs.some((t) => t.id === -1002), "packaging GST line injected");
      }
    );
  });

  test("typed coupon: the same row as main's (active, other service, inactive, unknown)", { skip: couponSkip }, async () => {
    await withEnv({ BILLING_CONFIG_SNAPSHOT: "off" }, async () => {
      for (const code of [`${RUNU}CF`, `${RUN}cf`, `${RUNU}CR`, `${RUNU}CI`, `${RUNU}NONE`]) {
        for (const st of ["FOOD", "PARCEL", "RIDE"]) {
          const want = await mainInputs(st, ids.store, code);
          assertSameInputs(await quote(st, ids.store, { couponCode: code, legacyCache: false }), want, `${code} ${st}`);
          assertSameInputs(await branchRepoInputs(st, ids.store, code), want, `${code} ${st} repository`);
        }
      }
      assert.equal(Number((await mainInputs("FOOD", ids.store, `${RUN}cf`)).dataset.coupon?.id), ids.coupons[0]);
    });
  });

  test("after 0670: the configuration snapshot also loads exactly main's inputs", async (t) => {
    if (!hasCounters) {
      t.skip("0670 not applied (before the pending migrations): the snapshot is not used");
      return;
    }
    Qm.__resetBillingQuoteConfigForTests();
    for (const st of SERVICE_TYPES) {
      for (const storeId of [ids.store, 0]) {
        for (const pass of ["cold", "warm"]) {
          const got = await quote(st, storeId);
          assert.equal(got.source, "snapshot", `${st} ${pass}`);
          assertSameInputs(got, await mainInputs(st, storeId), `snapshot ${st.trim()} store=${storeId ? "seeded" : 0} ${pass}`);
        }
      }
    }
    const withUser = await quote("FOOD", ids.store, { userId });
    assertSameInputs(withUser, await mainInputs("FOOD", ids.store, null, userId), "snapshot, per-user offer usage");
  });
});
