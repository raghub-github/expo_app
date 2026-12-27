/**
 * U-11 on REAL PostgreSQL: the OTP send ledger that serves the per-phone limit
 * while Redis is failing (migration 0671 must be applied). Local database only
 * (marker table); synthetic phone hashes from a per-run secret, removed afterwards.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --test src/modules/auth/otpSendDbLimiter.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
process.env.REDIS_KEY_HMAC_SECRET = `pg-test-otp-ledger-${Date.now()}-${Math.random()}`;

const L = await import("./otpSendDbLimiter.js");

const BIG = { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 100 };
let seq = 0;
const phone = () => `95${String(Date.now() % 1_000_000).padStart(6, "0")}${String(++seq).padStart(2, "0")}`;

describe("OTP send ledger on real PostgreSQL (U-11, 0671)", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const hashes = new Set<string>();
  const track = (p: string) => {
    hashes.add(L.otpLedgerPhoneHash(p)!);
    return p;
  };

  before(async () => {
    sql = postgres(URL_, { max: 12, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.otp_send_ledger') AS t`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(marker[0]?.t, "migration 0671_otp_send_ledger.sql is not applied");
  });

  after(async () => {
    if (!sql) return;
    if (hashes.size) await sql`DELETE FROM public.otp_send_ledger WHERE phone_hash = ANY(${[...hashes]})`.catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  const check = (p: string, limits = BIG) => L.checkAndRecordOtpSendDb(p, limits, sql as never);

  test("cooldown: the second send inside the interval is refused; the phone is stored only as an HMAC", async () => {
    const p = track(phone());
    assert.deepEqual(await check(p), { allowed: true });
    const r = await check(p);
    assert.equal(!r.allowed && r.reason, "cooldown");
    assert.ok(!r.allowed && r.retryAfterSec > 0 && r.retryAfterSec <= 60);
    const rows = await sql`SELECT phone_hash FROM public.otp_send_ledger WHERE phone_hash = ${L.otpLedgerPhoneHash(p)!}`;
    assert.equal(rows.length, 1, "a refused send is not recorded");
    const leak = await sql`SELECT count(*)::int AS n FROM public.otp_send_ledger WHERE phone_hash LIKE ${`%${p}%`}`;
    assert.equal(leak[0]!.n, 0);
  });

  test("15-minute, hourly and daily caps from recorded sends (rolling windows)", async () => {
    const p15 = track(phone());
    const h15 = L.otpLedgerPhoneHash(p15)!;
    await sql`INSERT INTO public.otp_send_ledger (phone_hash, sent_at) VALUES
      (${h15}, clock_timestamp() - interval '14 minutes'), (${h15}, clock_timestamp() - interval '10 minutes'), (${h15}, clock_timestamp() - interval '5 minutes')`;
    const r15 = await check(p15, { minIntervalSec: 60, window15mCap: 3, window1hCap: 100, dailyCap: 100 });
    assert.equal(!r15.allowed && r15.reason, "window_15m");
    assert.ok(!r15.allowed && r15.retryAfterSec > 0 && r15.retryAfterSec <= 60 + 5, "the oldest leaves the window in about a minute");

    const ph = track(phone());
    const hh = L.otpLedgerPhoneHash(ph)!;
    await sql`INSERT INTO public.otp_send_ledger (phone_hash, sent_at) VALUES
      (${hh}, clock_timestamp() - interval '50 minutes'), (${hh}, clock_timestamp() - interval '40 minutes'), (${hh}, clock_timestamp() - interval '30 minutes')`;
    const rh = await check(ph, { minIntervalSec: 60, window15mCap: 100, window1hCap: 3, dailyCap: 100 });
    assert.equal(!rh.allowed && rh.reason, "window_1h");

    const pd = track(phone());
    const hd = L.otpLedgerPhoneHash(pd)!;
    await sql`INSERT INTO public.otp_send_ledger (phone_hash, sent_at) VALUES
      (${hd}, clock_timestamp() - interval '23 hours'), (${hd}, clock_timestamp() - interval '22 hours'), (${hd}, clock_timestamp() - interval '25 hours')`;
    const rd = await check(pd, { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 2 });
    assert.equal(!rd.allowed && rd.reason, "daily_cap");
    assert.ok(!rd.allowed && rd.retryAfterSec > 0 && rd.retryAfterSec <= 3600 + 5, "the 23 h old send leaves the day in about an hour");
    const rd3 = await check(pd, { minIntervalSec: 60, window15mCap: 100, window1hCap: 100, dailyCap: 3 });
    assert.deepEqual(rd3, { allowed: true }, "the 25 h old send is outside the day");
  });

  test("concurrent sends for one phone from separate connections: exactly one allowed", async () => {
    const p = track(phone());
    // Force the overlap instead of hoping for it: a barrier transaction holds
    // EXCLUSIVE on the ledger (reads pass, inserts wait) until all ten checks
    // are blocked inside their transactions. Without the per-phone lock all ten
    // read "no sends" before any insert lands, so all ten would be allowed.
    // Pool: 12 = lockConn + barrier + 10 checks.
    const barrier = await sql.reserve();
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      await barrier`COMMIT`.catch(() => undefined);
      barrier.release();
    };
    try {
      await barrier`BEGIN`;
      await barrier`LOCK TABLE public.otp_send_ledger IN EXCLUSIVE MODE`;
      const pending = Promise.all(Array.from({ length: 10 }, () => check(p)));
      pending.catch(() => undefined); // awaited below; never an unhandled rejection if the barrier assertion fails first
      let waiting = 0;
      for (let i = 0; i < 100 && waiting < 10; i++) {
        await new Promise((r) => setTimeout(r, 50));
        const w = await barrier`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`;
        waiting = Number(w[0]!.n);
      }
      assert.equal(waiting, 10, "all ten checks are blocked inside their transactions before any insert lands");
      await release();
      const rs = await pending;
      assert.equal(rs.filter((r) => r.allowed).length, 1, "exactly one of ten overlapping sends is allowed");
    } finally {
      await release();
    }
    const rows = await sql`SELECT count(*)::int AS n FROM public.otp_send_ledger WHERE phone_hash = ${L.otpLedgerPhoneHash(p)!}`;
    assert.equal(rows[0]!.n, 1);
  });

  test("without the HMAC secret the ledger refuses to decide (the guard then uses the in-process limiter)", async () => {
    const saved = process.env.REDIS_KEY_HMAC_SECRET;
    delete process.env.REDIS_KEY_HMAC_SECRET;
    try {
      await assert.rejects(() => check(phone()), /REDIS_KEY_HMAC_SECRET/);
    } finally {
      process.env.REDIS_KEY_HMAC_SECRET = saved;
    }
  });
});
