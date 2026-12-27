/**
 * U-26 on REAL PostgreSQL: the SQL that counts a customer's coupon and
 * platform-offer uses per day counts by the Indian calendar day, and the
 * monthly / weekly counts are unchanged. Local database only (marker table),
 * synthetic rows (service type ZZTEST, customer id >= 2e9) removed afterwards.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

// The CI schema leaves the coupon tables out (owner question CI-B1b): billing_discount_usages and
// billing_discounts.coupon_config come from backend 0496 (dashboard 0486), which needs the
// geo_pricing_level type of dashboard 0170. There only the platform-offer half runs. Locally both run.
let couponSkip: string | false = skip;
if (URL_) {
  const probe = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
  try {
    const [r] = await probe`SELECT to_regclass('public.billing_discounts') AS d, to_regclass('public.billing_discount_usages') AS u`;
    if (!r?.d || !r?.u) {
      couponSkip = `${[!r?.d && "billing_discounts", !r?.u && "billing_discount_usages"].filter(Boolean).join(" and ")} not in this schema `
        + "(the CI schema leaves the coupon tables out, owner question CI-B1b): billing_discount_usages comes from "
        + "backend 0496 (dashboard 0486), which needs the geo_pricing_level type of dashboard 0170";
    }
  } finally {
    await probe.end({ timeout: 2 });
  }
}

const RUN = `uc${Date.now().toString(36)}`;
const ist = (date: string, hhmmss: string) => new Date(`${date}T${hhmmss}+05:30`);
const WED = "2026-12-23";

describe(`usage cap days on real PostgreSQL (process TZ=${process.env.TZ ?? "unset"})`, { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const customerId = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
  const ids = { coupon: 0, offer: 0 };

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      DATABASE_QUERY_GATE: "off",
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    if (!couponSkip) {
      const [c] = await sql`INSERT INTO billing_discounts (code, discount_type, value_numeric, is_active, service_type)
        VALUES (${`${RUN.toUpperCase()}DAY`}, 'FIXED', 10, TRUE, 'ZZTEST') RETURNING id`;
      ids.coupon = Number(c!.id);
    }
    const [o] = await sql`INSERT INTO billing_platform_offers (name, service_type, discount_type, value_numeric, is_active, coupon_code, max_uses_per_day)
      VALUES (${`${RUN} daily`}, 'ZZTEST', 'PERCENTAGE', 10, TRUE, ${`${RUN.toUpperCase()}PO`}, 1) RETURNING id`;
    ids.offer = Number(o!.id);
    // 05:00 IST Wednesday (= 23:30 UTC Tuesday) and 23:00 IST Tuesday, and one on Nov 30 UTC.
    for (const at of [ist(WED, "05:00:00"), ist("2026-12-22", "23:00:00"), new Date("2026-11-30T20:00:00Z")]) {
      const iso = at.toISOString();
      if (!couponSkip) {
        await sql`INSERT INTO billing_discount_usages (billing_discount_id, customer_id, status, applied_at, usage_count)
          VALUES (${ids.coupon}, ${customerId}, 'consumed', ${iso}::timestamptz, 1)`;
      }
      await sql`INSERT INTO platform_offer_usages (platform_offer_id, customer_id, status, applied_at, usage_count, order_id_text)
        VALUES (${ids.offer}, ${customerId}, 'consumed', ${iso}::timestamptz, 1, ${`${RUN}-${iso}`})`;
    }
  });

  after(async () => {
    if (!sql) return;
    // Usage rows cascade from their parents.
    if (ids.coupon) await sql`DELETE FROM billing_discounts WHERE id = ${ids.coupon}`.catch(() => undefined);
    await sql`DELETE FROM billing_platform_offers WHERE id = ${ids.offer}`.catch(() => undefined);
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("coupon: a 05:00 IST use counts as today at 06:00 IST; week/month/year unchanged", { skip: couponSkip }, async () => {
    const { loadCheckoutCouponUsageSnapshot } = await import("./checkoutCouponUsage.service.js");
    const { getDb } = await import("../../db/client.js");
    const snap = await loadCheckoutCouponUsageSnapshot(getDb(), customerId, ids.coupon, ist(WED, "06:00:00"));
    assert.equal(snap.day, 1, "05:00 IST is the same Indian day (before U-26: 0)");
    assert.equal(snap.lifetime, 3);
    // Week starts Sunday 00:00 UTC (Dec 20): Tue 23:00 IST and Wed 05:00 IST.
    assert.equal(snap.week, 2);
    assert.equal(snap.month, 2, "UTC month: Nov 30 UTC is not December");
    assert.equal(snap.year, 3);
    const nextMorning = await loadCheckoutCouponUsageSnapshot(getDb(), customerId, ids.coupon, ist("2026-12-24", "00:10:00"));
    assert.equal(nextMorning.day, 0, "a new Indian day at 00:00 IST");
  });

  test("platform offer: daily count follows IST; monthly count unchanged", async () => {
    const { loadPlatformOfferUsageCountsForUser } = await import("./platformOfferUsage.service.js");
    const { getDb } = await import("../../db/client.js");
    const counts = await loadPlatformOfferUsageCountsForUser(getDb(), customerId, [ids.offer], ist(WED, "06:00:00"));
    const c = counts.get(ids.offer);
    assert.equal(c?.day, 1, "05:00 IST counts at 06:00 IST");
    assert.equal(c?.lifetime, 3);
    const late = await loadPlatformOfferUsageCountsForUser(getDb(), customerId, [ids.offer], ist("2026-12-24", "00:10:00"));
    assert.equal(late.get(ids.offer)?.day, 0);
    // The month count is still computed by the database clock (UTC month), as before.
    const [m] = await sql`SELECT count(*)::int AS n FROM platform_offer_usages
      WHERE platform_offer_id = ${ids.offer} AND applied_at >= date_trunc('month', now() AT TIME ZONE 'UTC')`;
    assert.equal(c?.month, Number(m!.n));
  });
});
