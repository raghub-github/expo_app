/**
 * Rider subscription renewal charges on REAL PostgreSQL (F-21): one charge per
 * due period, whether the renewal runs once, is retried after a partial run, or
 * runs several times at the same moment (the scheduled job and the per-rider
 * run started by the wallet history screen). Uses the real renewal SQL and the
 * real wallet trigger. The charge-once cases must pass on the current production
 * schema (without migration 0663); the database-level case runs only once 0663's
 * index exists, and is skipped (reported) before that.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table (scripts/dev-db) — and only writes a synthetic
 * rider, plan and subscription that it creates and deletes itself.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `rr${Date.now().toString(36)}`;

function testEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  };
}

describe("rider subscription renewal charges on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let hasRenewalIndex = false;
  let S: typeof import("./rider-subscription.service.js");
  const ids = { rider: 0, plan: 0, price: 0, sub: 0 };
  const PRICE = 100;

  /** Make the subscription due at a fixed instant; returns that instant in epoch ms. */
  const makeDue = async (minutesAgo: number) => {
    const [r] = await sql`
      UPDATE rider_subscriptions
      SET next_deduction_at = date_trunc('second', now()) - make_interval(mins => ${minutesAgo}),
          status = 'active', auto_wallet_deduction = TRUE
      WHERE id = ${ids.sub}
      RETURNING floor(extract(epoch FROM next_deduction_at) * 1000)::bigint::text AS due_ms`;
    return String(r.due_ms);
  };
  const refFor = (dueMs: string) => `rider_sub_renew:${ids.sub}:due:${dueMs}`;
  const charges = async () =>
    sql`SELECT ref, amount::numeric AS amount FROM wallet_ledger
        WHERE rider_id = ${ids.rider} AND entry_type = 'subscription_fee' ORDER BY id`;
  const balance = async () =>
    Number((await sql`SELECT total_balance FROM rider_wallet WHERE rider_id = ${ids.rider}`)[0]?.total_balance ?? 0);
  const nextDue = async () =>
    (await sql`SELECT next_deduction_at > now() AS future FROM rider_subscriptions WHERE id = ${ids.sub}`)[0]?.future as boolean;

  before(async () => {
    sql = postgres(URL_, { max: 8, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m,
      to_regclass('public.wallet_ledger_rider_sub_renew_ref_uidx') AS idx`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    hasRenewalIndex = Boolean(marker[0]?.idx);
    Object.assign(process.env, testEnv());
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    S = await import("./rider-subscription.service.js");

    // A synthetic id far above real ones (the local schema copy restarts the id sequence at 1).
    const syntheticId = 900_000_000 + Math.floor(Math.random() * 90_000_000);
    const [rider] = await sql`INSERT INTO riders (id, mobile) OVERRIDING SYSTEM VALUE
      VALUES (${syntheticId}, ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.rider = Number(rider.id);
    await sql`INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at) VALUES (${ids.rider}, 1000, now())
      ON CONFLICT (rider_id) DO UPDATE SET total_balance = 1000`;
    const [p] = await sql`INSERT INTO subscription_plans (code, name, plan_audience, is_active)
      VALUES (${`RR-${RUN}`}, 'Renewal test plan', 'RIDER', TRUE) RETURNING id`;
    ids.plan = Number(p.id);
    const [pr] = await sql`INSERT INTO subscription_plan_prices (plan_id, billing_cycle, amount, gst_percent, is_active, auto_wallet_deduction)
      VALUES (${ids.plan}, 'monthly', ${PRICE}, 18, TRUE, TRUE) RETURNING id`;
    ids.price = Number(pr.id);
    const [s] = await sql`INSERT INTO rider_subscriptions (rider_id, plan_id, price_id, billing_cycle, start_date, end_date, status, auto_wallet_deduction, next_deduction_at)
      VALUES (${ids.rider}, ${ids.plan}, ${ids.price}, 'monthly', now() - interval '31 days', now() - interval '1 minute', 'active', TRUE, now() - interval '1 minute')
      RETURNING id`;
    ids.sub = Number(s.id);
  });

  after(async () => {
    try {
      if (ids.rider) {
        await sql`DELETE FROM wallet_ledger WHERE rider_id = ${ids.rider}`;
        await sql`DELETE FROM rider_subscriptions WHERE rider_id = ${ids.rider}`;
        await sql`DELETE FROM rider_wallet WHERE rider_id = ${ids.rider}`;
        await sql`DELETE FROM riders WHERE id = ${ids.rider}`;
      }
      if (ids.plan) {
        await sql`DELETE FROM subscription_plan_prices WHERE plan_id = ${ids.plan}`;
        await sql`DELETE FROM subscription_plans WHERE id = ${ids.plan}`;
      }
      const { getSql } = await import("../../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test("a due period is charged once, with the period reference, and the schedule moves forward", async () => {
    const dueMs = await makeDue(1);
    const before = await balance();
    const r1 = await S.processRiderSubscriptionRenewals(ids.rider);
    assert.equal(r1.processed, 1);
    assert.equal(r1.renewed, 1);
    assert.equal(r1.alreadyCharged, 0);
    const rows = await charges();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].ref, refFor(dueMs));
    const amount = Number(rows[0].amount);
    assert.ok(amount >= PRICE, `charge ${amount} includes the plan price`);
    assert.equal(Math.round((before - (await balance())) * 100), Math.round(amount * 100), "wallet moved by the charge, once");
    assert.equal(await nextDue(), true, "next renewal is in the future");

    const r2 = await S.processRiderSubscriptionRenewals(ids.rider);
    assert.equal(r2.processed, 0, "nothing is due after the renewal");
    assert.equal((await charges()).length, 1);
  });

  test("a retry after a partial run (charged, schedule not saved) does not charge again", async () => {
    const dueMs = await makeDue(2);
    // The earlier run charged this period, then stopped before saving the schedule.
    await sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
      VALUES (${ids.rider}, 'subscription_fee', 118.00, ${refFor(dueMs)}, 'subscription', 'Renewal test (partial run)', '{}'::jsonb)`;
    const countBefore = (await charges()).length;
    const balanceBefore = await balance();

    const r = await S.processRiderSubscriptionRenewals(ids.rider);
    assert.equal(r.processed, 1);
    assert.equal(r.alreadyCharged, 1);
    assert.equal((await charges()).length, countBefore, "no second charge for the same period");
    assert.equal(await balance(), balanceBefore, "wallet unchanged by the retry");
    assert.equal(await nextDue(), true, "the retry saves the schedule");
  });

  test("runs at the same moment charge a due period once", async () => {
    const dueMs = await makeDue(3);
    const countBefore = (await charges()).length;
    const balanceBefore = await balance();

    const results = await Promise.all([
      S.processRiderSubscriptionRenewals(ids.rider),
      S.processRiderSubscriptionRenewals(ids.rider),
      S.processRiderSubscriptionRenewals(ids.rider),
      S.processRiderSubscriptionRenewals(),
      S.ensureRiderSubscriptionRenewalDebited(ids.rider),
      S.ensureRiderSubscriptionRenewalDebited(ids.rider),
    ]);
    const rows = (await charges()).filter((r) => r.ref === refFor(dueMs));
    assert.equal(rows.length, 1, `exactly one charge for the period (results: ${JSON.stringify(results)})`);
    assert.equal((await charges()).length, countBefore + 1);
    const amount = Number(rows[0].amount);
    assert.equal(Math.round((balanceBefore - (await balance())) * 100), Math.round(amount * 100), "wallet moved once");
    assert.equal(await nextDue(), true);
  });

  test("the database rejects a second charge with the same period reference; legacy references are untouched", async (t) => {
    if (!hasRenewalIndex) {
      t.skip("migration 0663 not applied (current production schema)");
      return;
    }
    const ref = `rider_sub_renew:${ids.sub}:due:1700000000000`;
    await sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
      VALUES (${ids.rider}, 'subscription_fee', 1.00, ${ref}, 'subscription', 'Renewal test (index)', '{}'::jsonb)`;
    await assert.rejects(
      sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
        VALUES (${ids.rider}, 'subscription_fee', 1.00, ${ref}, 'subscription', 'Renewal test (index)', '{}'::jsonb)`,
      (err: { code?: string }) => err.code === "23505"
    );
    const legacy = `rider_sub_renew:${ids.sub}:1700000000000`;
    for (let i = 0; i < 2; i++) {
      await sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
        VALUES (${ids.rider}, 'subscription_fee', 1.00, ${legacy}, 'subscription', 'Renewal test (legacy ref)', '{}'::jsonb)`;
    }
  });
});
