/**
 * Lifecycle reminders on REAL PostgreSQL: which subscriptions and wallets are picked, and the
 * send ledger (notification_reminder_sends, migration 0682): one send per reminder even when
 * pollers overlap, bounded retries after a failure, quiet-hours deferral, nothing sent twice.
 * NotificationService.send is replaced by a recorder; no notification leaves the test.
 * Local development database only.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import postgres from "postgres";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";
import {
  cleanupOrderFixtures,
  createOrderFixtures,
  orderFixtureTables,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { remindLowWallet, remindMerchantSubscriptions, type ReminderDeps } from "./reminderPoller.js";
import type { SendIntent, SendResult } from "./types.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const FIXTURE = { kinds: ["food", "grocery"], states: ["accepted"] } as const;
const BASE_TABLES = [...orderFixtureTables(FIXTURE), "merchant_plans", "merchant_subscriptions", "notification_reminder_sends"];
const skipSubscriptions = await pgTestSkip(URL_, BASE_TABLES);
const skipWallet = await pgTestSkip(URL_, [...BASE_TABLES, "customer_wallet"]);

type Recorder = {
  calls: SendIntent[];
  respond: (intent: SendIntent) => SendResult;
  delayMs: number;
};

function makeDeps(sql: postgres.Sql, rec: Recorder, now = () => new Date()): ReminderDeps {
  const send = (async (intent: SendIntent) => {
    rec.calls.push(intent);
    if (rec.delayMs > 0) await sleep(rec.delayMs);
    return rec.respond(intent);
  }) as ReminderDeps["send"];
  return { sql: sql as unknown as ReminderDeps["sql"], send, now };
}

const queuedOk = (intent: SendIntent): SendResult => ({
  queued: 1,
  skipped: 0,
  failedSync: 0,
  notificationIds: [`test-${intent.idempotencyKey}`],
});

describe("merchant subscription reminders (real PostgreSQL)", { skip: skipSubscriptions }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;
  let planId = 0;
  let dueSubId = "";
  let laterSubId = "";
  let expiredSubId = "";
  let dueKey = "";
  const startedAt = new Date();
  const rec: Recorder = { calls: [], respond: queuedOk, delayMs: 0 };
  const callsFor = (key: string) => rec.calls.filter((c) => c.idempotencyKey === key);
  const ledger = async (key: string) => {
    const [r] = await sql<{ status: string; attempts: number; notification_id: string | null; last_error: string | null }[]>`
      SELECT status, attempts, notification_id, last_error FROM notification_reminder_sends WHERE reminder_key = ${key}`;
    return r ?? null;
  };
  const backdate = (key: string, minutes: number) =>
    sql`UPDATE notification_reminder_sends SET updated_at = now() - make_interval(mins => ${minutes}) WHERE reminder_key = ${key}`;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    set = await createOrderFixtures(sql, FIXTURE);
    const [plan] = await sql<{ id: string }[]>`
      INSERT INTO merchant_plans (plan_name, plan_code, plan_type, price)
      VALUES ('Reminder test plan', ${`GMFX-RM-${set.runId}`}, 'MERCHANT', 199)
      RETURNING id::text AS id`;
    planId = Number(plan.id);
    const insertSub = async (storePk: number, status: string, active: boolean, days: number) => {
      const [row] = await sql<{ id: string; expires_on: string }[]>`
        INSERT INTO merchant_subscriptions
          (merchant_id, store_id, plan_id, subscription_status, payment_status, start_date, expiry_date, is_active, auto_renew)
        VALUES (${set!.parentPk}, ${storePk}, ${planId}, ${status}::subscription_status_type, 'PAID',
                now() - interval '27 days', now() + make_interval(days => ${days}), ${active}, false)
        RETURNING id::text AS id, expiry_date::date::text AS expires_on`;
      return row;
    };
    const due = await insertSub(set.stores.food.pk, "ACTIVE", true, 2);
    dueSubId = due.id;
    dueKey = `MERCHANT_SUBSCRIPTION_REMINDER:${due.id}:${due.expires_on}`;
    laterSubId = (await insertSub(set.stores.grocery.pk, "ACTIVE", true, 10)).id;
    expiredSubId = (await insertSub(set.stores.food.pk, "EXPIRED", false, 1)).id;
  });

  beforeEach(async () => {
    rec.calls = [];
    rec.respond = queuedOk;
    rec.delayMs = 0;
    await sql`DELETE FROM notification_reminder_sends WHERE reminder_key = ${dueKey}`;
  });

  after(async () => {
    try {
      await sql`DELETE FROM notification_reminder_sends WHERE claimed_at >= ${startedAt}`.catch(() => undefined);
      if (set) {
        await sql`DELETE FROM merchant_subscriptions WHERE id IN (${dueSubId || 0}, ${laterSubId || 0}, ${expiredSubId || 0})`.catch(
          () => undefined,
        );
        if (planId) await sql`DELETE FROM merchant_plans WHERE id = ${planId}`.catch(() => undefined);
        await cleanupOrderFixtures(sql, set);
      }
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test("an active subscription ending within 3 days is reminded once, at its store", async () => {
    const deps = makeDeps(sql, rec);
    await remindMerchantSubscriptions(deps);
    const mine = callsFor(dueKey);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].templateCode, "MERCHANT_SUBSCRIPTION_REMINDER");
    assert.deepEqual(mine[0].target, { store_id: set!.stores.food.pk });
    assert.match(String(mine[0].variables?.expiresOn), /^expires on \d{4}-\d{2}-\d{2}$/);
    // Ends in 10 days, or already expired: not reminded.
    assert.equal(rec.calls.some((c) => String(c.idempotencyKey).includes(`:${laterSubId}:`)), false);
    assert.equal(rec.calls.some((c) => String(c.idempotencyKey).includes(`:${expiredSubId}:`)), false);
    assert.deepEqual(await ledger(dueKey), {
      status: "sent",
      attempts: 1,
      notification_id: `test-${dueKey}`,
      last_error: null,
    });

    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 1, "the next tick must not send it again");
  });

  test("three pollers running at the same moment send it exactly once", async () => {
    rec.delayMs = 50;
    const deps = makeDeps(sql, rec);
    await Promise.all([remindMerchantSubscriptions(deps), remindMerchantSubscriptions(deps), remindMerchantSubscriptions(deps)]);
    assert.equal(callsFor(dueKey).length, 1);
    assert.equal((await ledger(dueKey))?.status, "sent");
  });

  test("a failed send is retried after 15 minutes, at most 3 attempts in all", async () => {
    rec.respond = () => ({ queued: 0, skipped: 0, failedSync: 1, notificationIds: [], skipReason: "template_missing" });
    const deps = makeDeps(sql, rec);
    await remindMerchantSubscriptions(deps);
    assert.deepEqual(await ledger(dueKey), { status: "failed", attempts: 1, notification_id: null, last_error: "template_missing" });

    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 1, "no retry inside 15 minutes");

    await backdate(dueKey, 16);
    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 2);
    assert.equal((await ledger(dueKey))?.attempts, 2);

    await backdate(dueKey, 16);
    await remindMerchantSubscriptions(deps);
    assert.equal((await ledger(dueKey))?.attempts, 3);

    await backdate(dueKey, 16);
    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 3, "a fourth attempt is never made");
    assert.equal((await ledger(dueKey))?.status, "failed");
  });

  test("quiet hours defer it; it is sent later without using up an attempt", async () => {
    rec.respond = () => ({ queued: 0, skipped: 1, failedSync: 0, notificationIds: [], skipReason: "quiet_hours" });
    const deps = makeDeps(sql, rec);
    await remindMerchantSubscriptions(deps);
    assert.equal((await ledger(dueKey))?.status, "deferred");

    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 1, "not retried inside 10 minutes");

    await backdate(dueKey, 11);
    rec.respond = queuedOk;
    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 2);
    assert.deepEqual(await ledger(dueKey), {
      status: "sent",
      attempts: 1,
      notification_id: `test-${dueKey}`,
      last_error: null,
    });
  });

  test("no device to deliver to is recorded as skipped and not retried", async () => {
    rec.respond = () => ({ queued: 0, skipped: 0, failedSync: 0, notificationIds: [], skipReason: "no_recipients" });
    const deps = makeDeps(sql, rec);
    await remindMerchantSubscriptions(deps);
    await backdate(dueKey, 60);
    await remindMerchantSubscriptions(deps);
    assert.equal(callsFor(dueKey).length, 1);
    assert.deepEqual(await ledger(dueKey), { status: "skipped", attempts: 1, notification_id: null, last_error: "no_recipients" });
  });
});

describe("low wallet reminders (real PostgreSQL)", { skip: skipWallet }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;
  let lowCustomerId = "";
  let highCustomerId = "";
  const startedAt = new Date();
  const fixedNow = () => new Date("2027-01-01T06:30:00.000Z");
  const rec: Recorder = { calls: [], respond: queuedOk, delayMs: 0 };

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    set = await createOrderFixtures(sql, FIXTURE);
    const wallet = async (customerPk: number, balance: number) => {
      await sql`
        INSERT INTO customer_wallet (customer_id, current_balance, locked_amount, available_balance, is_active)
        VALUES (${customerPk}, ${balance}, 0, ${balance}, true)
        ON CONFLICT (customer_id) DO UPDATE SET
          current_balance = EXCLUDED.current_balance,
          locked_amount = 0,
          available_balance = EXCLUDED.available_balance,
          is_active = true`;
      const [c] = await sql<{ customer_id: string }[]>`SELECT customer_id FROM customers WHERE id = ${customerPk}`;
      return c.customer_id;
    };
    lowCustomerId = await wallet(set.customer.pk, 20);
    highCustomerId = await wallet(set.otherCustomer.pk, 120);
  });

  after(async () => {
    try {
      await sql`DELETE FROM notification_reminder_sends WHERE claimed_at >= ${startedAt}`.catch(() => undefined);
      if (set) {
        await sql`DELETE FROM customer_wallet WHERE customer_id IN (${set.customer.pk}, ${set.otherCustomer.pk})`.catch(() => undefined);
        await cleanupOrderFixtures(sql, set);
      }
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test("a balance under ₹50 is reminded once that day; ₹120 is not", async () => {
    const deps = makeDeps(sql, rec, fixedNow);
    await remindLowWallet(deps);
    const key = `CUSTOMER_WALLET_REMINDER:${lowCustomerId}:2027-01-01`;
    const mine = rec.calls.filter((c) => c.idempotencyKey === key);
    assert.equal(mine.length, 1);
    assert.deepEqual(mine[0].target, { user_id: lowCustomerId });
    assert.deepEqual(mine[0].variables, { balance: "20" });
    assert.equal(rec.calls.some((c) => String(c.idempotencyKey).includes(`:${highCustomerId}:`)), false);

    await remindLowWallet(deps);
    assert.equal(rec.calls.filter((c) => c.idempotencyKey === key).length, 1, "once per day");

    const nextDay = makeDeps(sql, rec, () => new Date("2027-01-02T06:30:00.000Z"));
    await remindLowWallet(nextDay);
    assert.equal(rec.calls.filter((c) => c.idempotencyKey === `CUSTOMER_WALLET_REMINDER:${lowCustomerId}:2027-01-02`).length, 1);
  });
});
