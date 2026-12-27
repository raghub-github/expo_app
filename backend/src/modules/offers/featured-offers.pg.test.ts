/**
 * Home offers carousel (GET /v1/offers/featured, fetchHomeFeaturedOffers) on REAL PostgreSQL.
 *
 * Pins:
 *   - with shared entries the carousel is byte-identical to the direct build
 *     (FEATURED_OFFERS_CACHE=off) for every service type, signed out, for a
 *     customer eligible for first-order free delivery and for one who is not,
 *     cold and warm, with a small and a large limit;
 *   - one customer's first-order free-delivery eligibility never reaches another
 *     customer through a shared entry, in either order;
 *   - every tracked write (platform offers, coupons, both geo binding tables,
 *     merchant offers and their applicability) moves the version and the next
 *     answer shows it; usage counters (budget_used, used_count, current_uses) do
 *     not move it;
 *   - a coupon that reaches its usage limit leaves the carousel on the next
 *     request although the version did not move;
 *   - an offer that ends, a merchant offer and a coupon that start, change the
 *     carousel at that instant without any write (entries expire at the next
 *     boundary, not at the TTL);
 *   - statements: shared entries cost fewer statements than the direct build
 *     for the same requests (counted on the backend's own client);
 *   - the switch (offer_config_versions.enabled, off by default; turned on for the
 *     other tests): off, tracked writes record nothing and two writers do not queue on
 *     the scope row, no version is read and the carousel is built from the database;
 *     on, a second writer waits for the first; each flip moves the version;
 *   - the batch route (/featured/batch?types=FOOD:6,...) answers, per type, exactly
 *     what /featured answers for that type and limit; malformed input is a 400;
 *   - Redis L2 (REDIS_INTEGRATION_URL): a cleared in-process copy is served from
 *     Redis without a database load; with Redis refusing connections the answers
 *     are unchanged.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table and migration 0667 — and only writes synthetic rows
 * it creates and deletes itself (a synthetic state, pincode and stores in the
 * Arabian Sea, far from any real store). Skipped otherwise.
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
/** Tables this suite writes or the code under test reads (the geography and coupon tables). */
const REQUIRED_TABLES = ["states", "regions", "divisions", "districts", "post_offices", "pincodes", "pincode_post_offices", "geo_platform_offer_bindings", "billing_discounts", "geo_billing_discount_bindings", "platform_offer_usages"];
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

const RUN = `fo${Date.now().toString(36)}`;
const CODE = RUN.toUpperCase();
const LAT = 21.4;
const LNG = 61.4;
const SERVICE_TYPES = ["FOOD", "GROCERY", "RIDE", "PARCEL"] as const;

type Banner = { id: string; kind: string; source_offer_id: number; store_id: string; title: string; sub: string; coupon_code?: string | null };
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

describe("featured offers shared parts on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let O: typeof import("./offers.routes.js");
  let F: typeof import("./featured-offers.cache.js");
  let R: typeof import("@gatimitra/redis");
  let backendSql: { options: { debug?: unknown } };
  let statements = 0;
  const ids = {
    state: "",
    stateName: `Zzfeat ${RUN}`,
    pincodeId: "",
    pincode: `99${String(Math.floor(Math.random() * 10_000)).padStart(4, "0")}`,
    parent: 0,
    stores: {} as Record<string, { pk: number; publicId: string }>,
    offers: {} as Record<string, number>,
    coupons: {} as Record<string, number>,
    merchantOffers: {} as Record<string, number>,
  };
  let switchBefore: boolean | null = null;
  const fresh = 2_100_000_000 + Math.floor(Math.random() * 1_000_000);
  const returning = fresh + 1;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    const v = await sql`SELECT to_regclass('public.offer_config_versions') AS t`;
    assert.ok(v[0]?.t, "migration 0667 must be applied to the local database");
    // The switch is off by default; these tests are about sharing, so turn it on and put
    // it back afterwards.
    const [sw] = await sql`SELECT enabled FROM offer_config_versions WHERE scope = 'featured'`;
    assert.ok(sw, "the 'featured' scope row exists");
    switchBefore = sw.enabled === true;
    await sql`UPDATE offer_config_versions SET enabled = true WHERE scope = 'featured'`;
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    // Never reach a routing or geocoding provider from this test.
    for (const k of ["MAPBOX_ACCESS_TOKEN", "OSRM_BASE_URL", "FEATURED_OFFERS_CACHE", "FEATURED_OFFERS_REDIS"]) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
      REDIS_KEY_PREFIX: `test:${RUN}:`,
      FEATURED_OFFERS_VERSION_MEMO_MS: "0",
    });
    O = await import("./offers.routes.js");
    F = await import("./featured-offers.cache.js");
    R = await import("@gatimitra/redis");
    const { getSql } = await import("../../db/client.js");
    backendSql = getSql() as unknown as { options: { debug?: unknown } };
    backendSql.options.debug = () => {
      statements += 1;
    };

    const [st] = await sql`INSERT INTO states (name) VALUES (${ids.stateName}) RETURNING id`;
    ids.state = String(st.id);
    const [pc] = await sql`INSERT INTO pincodes (pincode) VALUES (${ids.pincode}) RETURNING id`;
    ids.pincodeId = String(pc.id);

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMFO-${RUN}`}, 'FO parent', 'FO owner', ${`+9194${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    const store = async (key: string, dLat: number, open: boolean) => {
      const publicId = `GMFO-${RUN}-${key}`;
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
          latitude, longitude, status, operational_status, onboarding_completed, approval_status,
          has_customer_visible_menu, is_active, is_available, is_accepting_orders)
        VALUES (${publicId}, ${ids.parent}, ${`FO ${key}`}, 'synthetic address', 'Testcity', ${ids.stateName}, ${ids.pincode},
          ${LAT + dLat}, ${LNG}, 'ACTIVE', ${open ? "OPEN" : "CLOSED"}, TRUE, 'APPROVED',
          TRUE, TRUE, TRUE, TRUE) RETURNING id`;
      ids.stores[key] = { pk: Number(s.id), publicId };
    };
    await store("a", 0.004, true);
    await store("b", 0.008, true);
    await store("closed", 0.006, false);

    const mo = async (key: string, storeKey: string, f: Record<string, unknown>) => {
      const [r] = await sql`INSERT INTO merchant_offers ${sql({
        offer_id: `${RUN}-${key}`,
        store_id: ids.stores[storeKey].pk,
        offer_title: "",
        offer_type: "PERCENTAGE",
        discount_percentage: 20,
        valid_from: iso(-3_600_000),
        valid_till: iso(86_400_000),
        is_active: true,
        lifecycle_status: "ACTIVE",
        ...f,
      })} RETURNING id`;
      ids.merchantOffers[key] = Number(r.id);
    };
    await mo("a20", "a", { display_priority: 1 });
    await mo("a40", "a", { offer_type: "FLAT", discount_percentage: null, discount_value: 40, offer_image_url: `https://cdn.example.test/${RUN}/a40.png` });
    await mo("b50", "b", { offer_type: "FLAT", discount_percentage: null, discount_value: 50, min_order_amount: 199 });
    await mo("bcoupon", "b", { offer_type: "COUPON", coupon_code: `${CODE}B` }); // checkout coupon: never a ribbon
    await mo("closed", "closed", {});
    await mo("expired", "b", { valid_from: iso(-2 * 86_400_000), valid_till: iso(-86_400_000) });

    const po = async (key: string, f: Record<string, unknown>, bind: "state" | "pincode" | null = "state") => {
      const [r] = await sql`INSERT INTO billing_platform_offers ${sql({
        name: `FO ${key}`,
        coupon_code: `${CODE}${key.toUpperCase()}`,
        service_type: "FOOD",
        offer_kind: "DISCOUNT",
        discount_type: "PERCENTAGE",
        value_numeric: 10,
        max_discount_amount: 50,
        target_scope: "GLOBAL",
        ...f,
      })} RETURNING id`;
      ids.offers[key] = Number(r.id);
      if (bind) {
        await sql`INSERT INTO geo_platform_offer_bindings (geo_level, geo_ref_id, platform_offer_id)
          VALUES (${bind}::geo_pricing_level, ${bind === "state" ? ids.state : ids.pincodeId}::uuid, ${r.id})`;
      }
    };
    await po("g", { min_order_amount: 149 });
    await po("fd", { offer_kind: "FREE_DELIVERY", customer_segment: "NEW", discount_type: "FLAT", value_numeric: null });
    await po("m", { target_scope: "MERCHANT", merchant_ids: sql.json([ids.stores.a.pk]) as unknown as string }, "pincode");
    await po("mclosed", { target_scope: "MERCHANT", merchant_ids: sql.json([ids.stores.closed.pk]) as unknown as string });
    await po("geo", { target_scope: "GEO", priority: 5 });
    await po("unbound", {}, null);
    await po("hidden", { is_hidden: true });
    await po("all", { service_type: "ALL", value_numeric: 5 });
    await po("ride", { service_type: "RIDE", promo_config: sql.json({ promo_type: "FLAT_OFF" }) as unknown as string });
    await po("parcel", { service_type: "PARCEL", discount_type: "FLAT", value_numeric: 25 });
    await po("ridebogo", { service_type: "RIDE", offer_kind: "BUY_X_GET_Y" });

    const coupon = async (key: string, f: Record<string, unknown>, bind: "state" | "pincode" | null) => {
      const [r] = await sql`INSERT INTO billing_discounts ${sql({
        code: `${CODE}C${key.toUpperCase()}`,
        discount_type: "PERCENTAGE",
        value_numeric: 15,
        service_type: "FOOD",
        ...f,
      })} RETURNING id`;
      ids.coupons[key] = Number(r.id);
      if (bind) {
        await sql`INSERT INTO geo_billing_discount_bindings (geo_level, geo_ref_id, billing_discount_id)
          VALUES (${bind}::geo_pricing_level, ${bind === "state" ? ids.state : ids.pincodeId}::uuid, ${r.id})`;
      }
    };
    await coupon("limited", { usage_limit: 3, used_count: 0, max_discount_cap: 60 }, "pincode");
    await coupon("all", { service_type: "ALL", discount_type: "FIXED", value_numeric: 30 }, "state");
    await coupon("unbound", {}, null);
    await coupon("private", { coupon_config: sql.json({ public: false }) as unknown as string }, "state");

    // The returning customer already used the first-order free delivery.
    await sql`INSERT INTO platform_offer_usages (platform_offer_id, customer_id, status)
      VALUES (${ids.offers.fd}, ${returning}, 'consumed')`;
  });

  after(async () => {
    if (!sql) return;
    if (switchBefore !== null) {
      await sql`UPDATE offer_config_versions SET enabled = ${switchBefore} WHERE scope = 'featured'`.catch(() => undefined);
    }
    const offerIds = Object.values(ids.offers);
    const couponIds = Object.values(ids.coupons);
    if (offerIds.length) await sql`DELETE FROM billing_platform_offers WHERE id = ANY(${offerIds}::bigint[])`.catch(() => undefined);
    if (couponIds.length) await sql`DELETE FROM billing_discounts WHERE id = ANY(${couponIds}::bigint[])`.catch(() => undefined);
    for (const s of Object.values(ids.stores)) await sql`DELETE FROM merchant_stores WHERE id = ${s.pk}`.catch(() => undefined);
    if (ids.parent) await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined);
    if (ids.pincodeId) await sql`DELETE FROM pincodes WHERE id = ${ids.pincodeId}`.catch(() => undefined);
    if (ids.state) await sql`DELETE FROM states WHERE id = ${ids.state}`.catch(() => undefined);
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

  async function carousel(serviceType: string, customerPk: number | null, cache: "on" | "off", limit = 12): Promise<Banner[]> {
    if (cache === "off") process.env.FEATURED_OFFERS_CACHE = "off";
    else delete process.env.FEATURED_OFFERS_CACHE;
    try {
      return (await O.fetchHomeFeaturedOffers({
        pincode: ids.pincode,
        stateName: ids.stateName,
        cityName: null,
        latitude: LAT,
        longitude: LNG,
        serviceType,
        limit,
        customerPk,
      })) as Banner[];
    } finally {
      delete process.env.FEATURED_OFFERS_CACHE;
    }
  }

  async function assertSame(serviceType: string, customerPk: number | null, label: string, limit = 12): Promise<Banner[]> {
    const shared = await carousel(serviceType, customerPk, "on", limit);
    const direct = await carousel(serviceType, customerPk, "off", limit);
    assert.equal(JSON.stringify(shared), JSON.stringify(direct), `${label}: ${serviceType} customer=${customerPk} limit=${limit}`);
    return shared;
  }

  async function freshCaches(): Promise<void> {
    F.__resetFeaturedOffersCacheForTests();
    await R.invalidateL1Prefix("featured:");
  }

  async function version(): Promise<number> {
    const [r] = await sql`SELECT (EXTRACT(EPOCH FROM changed_at) * 1000)::bigint::text AS ms FROM offer_config_versions WHERE scope = 'featured'`;
    return Number(r?.ms ?? 0);
  }

  const has = (list: Banner[], id: string) => list.some((b) => b.id === id);
  const hasCoupon = (list: Banner[], code: string) => list.some((b) => b.coupon_code === code && b.id.startsWith("coupon-"));

  test("shared answers are byte-identical to the direct build for every service type and customer", async () => {
    await freshCaches();
    for (const round of ["cold", "warm"]) {
      for (const st of SERVICE_TYPES) {
        for (const customer of [null, fresh, returning]) {
          for (const limit of [12, 3]) await assertSame(st, customer, round, limit);
        }
      }
    }
    assert.equal(F.featuredOffersCacheStats().bypass, 24 * 2, "every direct build bypassed; no shared answer did");

    const food = await carousel("FOOD", fresh, "on");
    for (const key of ["g", "fd", "all"]) assert.ok(has(food, `platform-global-${ids.offers[key]}`), `FOOD shows ${key}`);
    assert.ok(has(food, `platform-geo-${ids.offers.geo}`), "FOOD shows the GEO offer");
    assert.ok(has(food, `platform-${ids.offers.m}-${ids.stores.a.publicId}`), "MERCHANT offer on a nearby open store");
    for (const key of ["unbound", "hidden", "mclosed", "ride", "parcel"]) {
      assert.ok(!food.some((b) => b.kind === "platform" && b.source_offer_id === ids.offers[key]), `FOOD hides ${key}`);
    }
    assert.ok(hasCoupon(food, `${CODE}CLIMITED`) && hasCoupon(food, `${CODE}CALL`), "both bound public coupons");
    assert.ok(!hasCoupon(food, `${CODE}CUNBOUND`) && !hasCoupon(food, `${CODE}CPRIVATE`));
    assert.ok(has(food, `merchant-${ids.merchantOffers.a40}-${ids.stores.a.publicId}`), "store a: the offer with an image");
    assert.ok(has(food, `merchant-${ids.merchantOffers.b50}-${ids.stores.b.publicId}`));
    assert.ok(!food.some((b) => b.store_id === ids.stores.closed.publicId), "closed store never in the carousel");

    const ride = await carousel("RIDE", fresh, "on");
    assert.ok(has(ride, `platform-geo-${ids.offers.ride}`) && has(ride, `platform-geo-${ids.offers.all}`));
    assert.ok(!ride.some((b) => b.source_offer_id === ids.offers.ridebogo || b.source_offer_id === ids.offers.g));
    assert.ok(!ride.some((b) => b.kind === "merchant"));
    const parcel = await carousel("PARCEL", null, "on");
    assert.ok(has(parcel, `platform-geo-${ids.offers.parcel}`) && !has(parcel, `platform-geo-${ids.offers.ride}`));
  });

  test("one customer's first-order free delivery never reaches another through a shared entry", async () => {
    const fd = `platform-global-${ids.offers.fd}`;
    for (const order of [
      [fresh, returning, null, fresh],
      [returning, null, fresh, returning],
      [null, fresh, returning],
    ]) {
      await freshCaches();
      for (const customer of order) {
        const list = await carousel("FOOD", customer, "on");
        assert.equal(has(list, fd), customer === fresh, `customer ${customer} in order ${order.join(",")}`);
      }
      // Every answer after the first reused the shared entries.
      assert.equal(F.featuredOffersCacheStats().loads, 2, "one platform+coupon entry and one merchant entry");
    }
  });

  test("tracked writes move the version and the next answer shows them; usage counters do not", async () => {
    await freshCaches();
    await assertSame("FOOD", fresh, "before writes");
    const writes: Array<[string, () => Promise<unknown>]> = [
      ["platform offer renamed", () => sql`UPDATE billing_platform_offers SET name = 'FO g renamed' WHERE id = ${ids.offers.g}`],
      ["platform offer value", () => sql`UPDATE billing_platform_offers SET value_numeric = 12 WHERE id = ${ids.offers.g}`],
      ["platform binding removed", () => sql`DELETE FROM geo_platform_offer_bindings WHERE platform_offer_id = ${ids.offers.m}`],
      ["platform binding added", () => sql`INSERT INTO geo_platform_offer_bindings (geo_level, geo_ref_id, platform_offer_id) VALUES ('state', ${ids.state}::uuid, ${ids.offers.unbound})`],
      ["platform offer deactivated", () => sql`UPDATE billing_platform_offers SET is_active = false WHERE id = ${ids.offers.geo}`],
      ["coupon value", () => sql`UPDATE billing_discounts SET value_numeric = 20 WHERE id = ${ids.coupons.limited}`],
      ["coupon binding added", () => sql`INSERT INTO geo_billing_discount_bindings (geo_level, geo_ref_id, billing_discount_id) VALUES ('pincode', ${ids.pincodeId}::uuid, ${ids.coupons.unbound})`],
      ["coupon made private", () => sql`UPDATE billing_discounts SET coupon_config = ${sql.json({ public: false })} WHERE id = ${ids.coupons.all}`],
      ["merchant offer value", () => sql`UPDATE merchant_offers SET discount_value = 55 WHERE id = ${ids.merchantOffers.b50}`],
      ["merchant offer disabled", () => sql`UPDATE merchant_offers SET is_active = false WHERE id = ${ids.merchantOffers.a40}`],
      ["merchant offer applicability", () => sql`INSERT INTO merchant_offer_applicability (offer_id, applicability_type) VALUES (${ids.merchantOffers.a20}, 'ALL')`],
      ["merchant offer deleted", () => sql`DELETE FROM merchant_offers WHERE id = ${ids.merchantOffers.expired}`],
    ];
    for (const [label, write] of writes) {
      const v0 = await version();
      await carousel("FOOD", fresh, "on"); // warm the current entries
      await write();
      assert.ok((await version()) > v0, `${label}: version moved`);
      await assertSame("FOOD", fresh, label);
      await assertSame("FOOD", returning, label);
    }
    const after = await carousel("FOOD", fresh, "on");
    const g = after.find((b) => b.id === `platform-global-${ids.offers.g}`);
    assert.equal(g?.title, "FO g renamed");
    assert.ok(g?.sub.includes("12% off"), "new platform value shown");
    assert.ok(!has(after, `platform-${ids.offers.m}-${ids.stores.a.publicId}`), "unbound offer gone");
    assert.ok(has(after, `platform-global-${ids.offers.unbound}`), "newly bound offer shown");
    assert.ok(!has(after, `platform-geo-${ids.offers.geo}`), "deactivated offer gone");
    assert.ok(hasCoupon(after, `${CODE}CUNBOUND`) && !hasCoupon(after, `${CODE}CALL`));

    const v1 = await version();
    await sql`UPDATE billing_platform_offers SET budget_used = budget_used + 1, updated_at = now() WHERE id = ${ids.offers.g}`;
    await sql`UPDATE billing_discounts SET used_count = used_count + 1, updated_at = now() WHERE id = ${ids.coupons.unbound}`;
    await sql`UPDATE merchant_offers SET current_uses = COALESCE(current_uses, 0) + 1 WHERE id = ${ids.merchantOffers.b50}`;
    assert.equal(await version(), v1, "usage counters never move the version");
  });

  test("a coupon that reaches its usage limit leaves the carousel at once (not versioned)", async () => {
    await freshCaches();
    const code = `${CODE}CLIMITED`;
    assert.ok(hasCoupon(await carousel("FOOD", null, "on"), code));
    const v0 = await version();
    await sql`UPDATE billing_discounts SET used_count = usage_limit WHERE id = ${ids.coupons.limited}`;
    assert.equal(await version(), v0, "usage is not versioned");
    const list = await assertSame("FOOD", null, "limit reached");
    assert.ok(!hasCoupon(list, code), "limit reached: gone on the next request");
    // Coupon banners are numbered by position: the shared answer renumbers like the direct one.
    await assertSame("FOOD", fresh, "limit reached, renumbered");
    await sql`UPDATE billing_discounts SET used_count = 0 WHERE id = ${ids.coupons.limited}`;
    assert.ok(hasCoupon(await assertSame("FOOD", null, "limit freed"), code));
  });

  test("an offer ending and offers starting change the carousel at that instant without any write", async () => {
    await freshCaches();
    const [{ now }] = await sql`SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint::text AS now`;
    const t0 = Number(now);
    const endAt = t0 + 3_000;
    const startAt = t0 + 2_500;
    const ts = (ms: number) => new Date(ms).toISOString();
    const [e] = await sql`INSERT INTO billing_platform_offers (name, coupon_code, service_type, offer_kind, discount_type, value_numeric, target_scope, ends_at)
      VALUES ('FO ending', ${`${CODE}END`}, 'FOOD', 'DISCOUNT', 'PERCENTAGE', 7, 'GLOBAL', ${ts(endAt)}::timestamptz) RETURNING id`;
    ids.offers.ending = Number(e.id);
    await sql`INSERT INTO geo_platform_offer_bindings (geo_level, geo_ref_id, platform_offer_id) VALUES ('state', ${ids.state}::uuid, ${e.id})`;
    const [later] = await sql`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, display_priority, valid_from, valid_till, offer_image_url)
      VALUES (${`${RUN}-later`}, ${ids.stores.b.pk}, '', 'PERCENTAGE', 30, 9, ${ts(startAt)}::timestamptz, now() + interval '1 day', ${`https://cdn.example.test/${RUN}/later.png`}) RETURNING id`;
    ids.merchantOffers.later = Number(later.id);
    const [c] = await sql`INSERT INTO billing_discounts (code, discount_type, value_numeric, service_type, valid_from)
      VALUES (${`${CODE}CLATER`}, 'FIXED', 25, 'FOOD', ${ts(startAt)}::timestamptz) RETURNING id`;
    ids.coupons.later = Number(c.id);
    await sql`INSERT INTO geo_billing_discount_bindings (geo_level, geo_ref_id, billing_discount_id) VALUES ('state', ${ids.state}::uuid, ${c.id})`;

    const before1 = await assertSame("FOOD", fresh, "before the boundaries");
    assert.ok(has(before1, `platform-global-${ids.offers.ending}`), "ending offer still live");
    assert.ok(!has(before1, `merchant-${ids.merchantOffers.later}-${ids.stores.b.publicId}`), "later merchant offer not yet");
    assert.ok(!hasCoupon(before1, `${CODE}CLATER`), "later coupon not yet");
    const v = await version();
    const loads0 = F.featuredOffersCacheStats().loads;
    await carousel("FOOD", fresh, "on");
    assert.equal(F.featuredOffersCacheStats().loads, loads0, "warm before the boundary");

    const wait = Math.max(endAt, startAt) + 150 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const after1 = await assertSame("FOOD", fresh, "after the boundaries");
    assert.equal(await version(), v, "no write happened");
    assert.ok(!has(after1, `platform-global-${ids.offers.ending}`), "ended offer gone");
    assert.ok(has(after1, `merchant-${ids.merchantOffers.later}-${ids.stores.b.publicId}`), "started merchant offer shown");
    assert.ok(hasCoupon(after1, `${CODE}CLATER`), "started coupon shown");
  });

  test("statements: shared entries cost less than the direct build for the same requests", async (t) => {
    const customers = Array.from({ length: 12 }, (_, i) => (i % 3 === 0 ? null : i % 3 === 1 ? fresh : returning));
    const measure = async (cache: "on" | "off") => {
      await freshCaches();
      await carousel("FOOD", null, cache); // pool connections open, geo refs cached: steady state
      statements = 0;
      let bytes = 0;
      const t0 = performance.now();
      for (const c of customers) bytes += JSON.stringify(await carousel("FOOD", c, cache)).length;
      return { statements, perRequest: statements / customers.length, bytes: bytes / customers.length, ms: (performance.now() - t0) / customers.length };
    };
    const direct = await measure("off");
    const shared = await measure("on");
    t.diagnostic(`direct ${JSON.stringify(direct)}`);
    t.diagnostic(`shared ${JSON.stringify(shared)}`);
    assert.equal(shared.bytes, direct.bytes, "same response size");
    assert.ok(shared.statements < direct.statements, "fewer statements with shared entries");
  });

  test("switch off (the default): writes record nothing and do not queue, nothing is shared; each flip moves the version", async () => {
    const offer = ids.offers.g!;
    const coupon = ids.coupons.limited!;
    const writersQueue = async (): Promise<boolean> => {
      const a = await sql.reserve();
      const b = await sql.reserve();
      try {
        await a`BEGIN`;
        await a`UPDATE billing_platform_offers SET priority = priority WHERE id = ${offer}`;
        await b`BEGIN`;
        await b`SET LOCAL lock_timeout = '300ms'`;
        try {
          await b`UPDATE billing_discounts SET is_hidden = is_hidden WHERE id = ${coupon}`;
          return false;
        } catch (err) {
          assert.equal((err as { code?: string }).code, "55P03", "only a lock timeout is expected");
          return true;
        }
      } finally {
        await b`ROLLBACK`.catch(() => undefined);
        await a`ROLLBACK`.catch(() => undefined);
        b.release();
        a.release();
      }
    };
    assert.equal(await writersQueue(), true, "on: a second offer/coupon writer waits for the first (documented)");

    const vOn = await version();
    await sql`UPDATE offer_config_versions SET enabled = false WHERE scope = 'featured'`;
    const vOff = await version();
    try {
      assert.ok(vOff > vOn, "turning it off moves the version");
      await sql`UPDATE billing_platform_offers SET priority = priority WHERE id = ${offer}`;
      await sql`UPDATE billing_discounts SET is_hidden = is_hidden WHERE id = ${coupon}`;
      assert.equal(await version(), vOff, "off: tracked writes record nothing");
      assert.equal(await writersQueue(), false, "off: writers do not queue on the scope row");
      await freshCaches();
      assert.equal(await F.readFeaturedOffersVersion(), null, "off: no version");
      const bypass = F.featuredOffersCacheStats().bypass;
      await carousel("FOOD", null, "on");
      assert.equal(F.featuredOffersCacheStats().bypass, bypass + 1, "off: built from the database, as without 0667");
    } finally {
      await sql`UPDATE offer_config_versions SET enabled = true WHERE scope = 'featured'`;
    }
    assert.ok((await version()) > vOff, "turning it on moves the version");
    await freshCaches();
  });

  test("batch route (rank 14): each entry equals the single /featured answer; bad input is a 400", async () => {
    const { default: Fastify } = await import("fastify");
    const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(O.offersRoutes, { prefix: "/v1/offers" });
    await app.ready();
    try {
      const loc = `pincode=${ids.pincode}&state=${encodeURIComponent(ids.stateName)}&lat=${LAT}&lng=${LNG}`;
      for (const round of ["cold", "warm"]) {
        if (round === "cold") await freshCaches();
        const r = await app.inject({ method: "GET", url: `/v1/offers/featured/batch?types=food:6,GROCERY:3,PARCEL:3,RIDE:10&${loc}` });
        assert.equal(r.statusCode, 200, r.body.slice(0, 300));
        const body = r.json() as { results: Record<string, unknown[]>; failed: string[] };
        assert.deepEqual(body.failed, []);
        assert.deepEqual(Object.keys(body.results).sort(), ["FOOD", "GROCERY", "PARCEL", "RIDE"]);
        for (const [st, limit] of [["FOOD", 6], ["GROCERY", 3], ["PARCEL", 3], ["RIDE", 10]] as const) {
          const single = await app.inject({ method: "GET", url: `/v1/offers/featured?serviceType=${st}&limit=${limit}&${loc}` });
          assert.equal(single.statusCode, 200);
          assert.equal(JSON.stringify({ offers: body.results[st] }), single.body, `${round}: batch ${st} equals /featured`);
          assert.ok(body.results[st]!.length <= limit);
        }
        assert.ok(body.results.FOOD!.length > 0, "the synthetic area has food offers");
      }
      const dflt = await app.inject({ method: "GET", url: `/v1/offers/featured/batch?types=FOOD&${loc}` });
      const single6 = await app.inject({ method: "GET", url: `/v1/offers/featured?serviceType=FOOD&${loc}` });
      assert.equal(JSON.stringify({ offers: (dflt.json() as { results: Record<string, unknown[]> }).results.FOOD }), single6.body, "default limit = /featured default");
      for (const bad of ["", "FOOD,FOOD", "FOOD:0", "FOOD:13", "TAXI", "FOOD;RIDE", " , "]) {
        const r = await app.inject({ method: "GET", url: `/v1/offers/featured/batch?types=${encodeURIComponent(bad)}&${loc}` });
        assert.equal(r.statusCode, 400, `"${bad}" is rejected`);
      }
    } finally {
      await app.close();
    }
  });

  test("Redis L2: a cleared in-process copy is served from Redis; Redis refusing connections changes nothing", { skip: REDIS_URL_ ? false : "REDIS_INTEGRATION_URL not set" }, async () => {
    Object.assign(process.env, { REDIS_URL: REDIS_URL_, REDIS_OPTIONAL: "false", REDIS_CACHE_ENABLED: "true", FEATURED_OFFERS_REDIS: "true" });
    try {
      await freshCaches();
      const first = await carousel("FOOD", fresh, "on");
      await R.flushCacheWrites();
      assert.equal(F.featuredOffersCacheStats().loads, 2);
      F.__resetFeaturedOffersCacheForTests();
      await R.invalidateL1Prefix("featured:"); // in-process copy gone (another instance, or a restart)
      const fromRedis = await carousel("FOOD", returning, "on");
      assert.equal(F.featuredOffersCacheStats().loads, 0, "served from Redis, no database load");
      assert.equal(JSON.stringify(fromRedis), JSON.stringify(await carousel("FOOD", returning, "off")));
      assert.equal(JSON.stringify(first), JSON.stringify(await carousel("FOOD", fresh, "off")));

      await R.closeRedis();
      const net = await import("node:net");
      const srv = net.createServer();
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      const port = (srv.address() as import("node:net").AddressInfo).port;
      await new Promise<void>((r) => srv.close(() => r()));
      process.env.REDIS_URL = `redis://127.0.0.1:${port}/9`;
      await freshCaches();
      for (const st of SERVICE_TYPES) {
        for (const customer of [null, fresh, returning]) await assertSame(st, customer, "redis refusing");
      }
      assert.ok(F.featuredOffersCacheStats().loads >= 1, "loaded from the database");
    } finally {
      await R.closeRedis();
      for (const key of ["REDIS_URL", "REDIS_OPTIONAL", "REDIS_CACHE_ENABLED", "FEATURED_OFFERS_REDIS"]) delete process.env[key];
    }
  });
});
