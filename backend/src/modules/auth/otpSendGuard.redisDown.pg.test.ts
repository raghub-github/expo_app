/**
 * Owner rule (U-11) on REAL PostgreSQL: when Redis fails, OTP sending is never
 * unlimited and never refused for every number. This holds before migration
 * 0671 (no otp_send_ledger table) and after it, with OTP_GUARD_DB_LEDGER unset
 * (the default, current production behaviour) and on. CI runs this file in both
 * pg-integration phases (current production schema, then after the pending
 * migrations).
 *
 * "Redis down" is synthetic: the Redis limiter and command calls throw. The
 * guard, the database ledger (otpSendDbLimiter.ts) and the database are real.
 * Local database only (marker table); synthetic phone numbers, hashed with a
 * per-run secret; ledger rows written here are removed afterwards.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *     node --import tsx/esm --experimental-test-module-mocks --test src/modules/auth/otpSendGuard.redisDown.pg.test.ts
 */
import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
delete process.env.OTP_GUARD_DB_LEDGER;
process.env.REDIS_KEY_HMAC_SECRET = `pg-test-otp-guard-${Date.now()}-${Math.random()}`;

const LIMITS = { minIntervalSec: 60, window15mCap: 3, window1hCap: 5, dailyCap: 15 };
let seq = 0;
const phone = () => `+9196${String(Date.now() % 1_000_000).padStart(6, "0")}${String(++seq).padStart(2, "0")}`;

function pgCode(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return String(e?.code ?? e?.cause?.code ?? "");
}

describe("OTP send guard with Redis down, on real PostgreSQL (U-11 owner rule)", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let ledgerPresent = false;
  let G: typeof import("./otpSendGuard.js");
  let L: typeof import("./otpSendDbLimiter.js");
  const hashes = new Set<string>();
  const track = (p: string) => {
    hashes.add(L.otpLedgerPhoneHash(G.phoneKey(p))!);
    return p;
  };
  const rowsFor = async (p: string) =>
    ledgerPresent
      ? Number((await sql`SELECT count(*)::int AS n FROM public.otp_send_ledger WHERE phone_hash = ${L.otpLedgerPhoneHash(G.phoneKey(p))!}`)[0]!.n)
      : 0;

  /** One number hammered N times, then fresh numbers: the two halves of the rule. */
  async function assertLimitedNotRefuseAll(label: string): Promise<void> {
    const hammered = track(phone());
    let allowed = 0;
    for (let i = 0; i < 8; i++) if ((await G.checkAndRecordOtpSend(hammered, LIMITS)).allowed) allowed++;
    assert.equal(allowed, 1, `${label}: one number hammered 8 times gets exactly 1 SMS (never unlimited)`);
    for (let i = 0; i < 4; i++) {
      const r = await G.checkAndRecordOtpSend(track(phone()), LIMITS);
      assert.deepEqual(r, { allowed: true }, `${label}: a fresh number gets its first SMS (never refuse-all)`);
    }
  }

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const m = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.otp_send_ledger') AS t`;
    assert.ok(m[0]?.m, "refusing: not the local development database (marker table missing)");
    ledgerPresent = Boolean(m[0]?.t);
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    const real = await import("@gatimitra/redis");
    mock.module("@gatimitra/redis", {
      namedExports: {
        ...real,
        isRedisConfigured: () => true,
        checkAndRecordLimits: async () => {
          throw new Error("synthetic: Redis unavailable");
        },
        runCommand: async () => {
          throw new Error("synthetic: Redis unavailable");
        },
      },
    });
    G = await import("./otpSendGuard.js");
    L = await import("./otpSendDbLimiter.js");
  });

  after(async () => {
    delete process.env.OTP_GUARD_DB_LEDGER;
    if (!sql) return;
    if (ledgerPresent && hashes.size) {
      await sql`DELETE FROM public.otp_send_ledger WHERE phone_hash = ANY(${[...hashes]})`.catch(() => undefined);
    }
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("OTP_GUARD_DB_LEDGER unset (default): in-process limiter; the ledger is not written", async () => {
    delete process.env.OTP_GUARD_DB_LEDGER;
    G.__resetOtpSendGuardMemoryForTests();
    await assertLimitedNotRefuseAll("flag unset");
    const p = track(phone());
    assert.equal((await G.checkAndRecordOtpSend(p, LIMITS)).allowed, true);
    assert.equal(await rowsFor(p), 0, "no ledger row while the flag is off");
  });

  test("OTP_GUARD_DB_LEDGER=on and 0671 absent: the ledger fails (42P01) and the in-process limiter decides", async (t) => {
    if (ledgerPresent) {
      t.skip("0671 is applied in this phase (covered by the next test)");
      return;
    }
    process.env.OTP_GUARD_DB_LEDGER = "on";
    try {
      await assert.rejects(L.checkAndRecordOtpSendDb(G.phoneKey(phone()), LIMITS), (e) => pgCode(e) === "42P01", "the ledger table is really missing");
      G.__resetOtpSendGuardMemoryForTests();
      await assertLimitedNotRefuseAll("flag on, 0671 absent");
    } finally {
      delete process.env.OTP_GUARD_DB_LEDGER;
    }
  });

  test("OTP_GUARD_DB_LEDGER=on and 0671 applied: the ledger decides, across replicas", async (t) => {
    if (!ledgerPresent) {
      t.skip("0671 is not applied in this phase (covered by the previous test)");
      return;
    }
    process.env.OTP_GUARD_DB_LEDGER = "on";
    try {
      G.__resetOtpSendGuardMemoryForTests();
      await assertLimitedNotRefuseAll("flag on, 0671 applied");
      const p = track(phone());
      assert.equal((await G.checkAndRecordOtpSend(p, LIMITS)).allowed, true);
      G.__resetOtpSendGuardMemoryForTests(); // another replica: no in-process state
      const again = await G.checkAndRecordOtpSend(p, LIMITS);
      assert.equal(again.allowed === false && again.reason, "cooldown", "the ledger blocks on another replica");
      assert.equal(await rowsFor(p), 1, "exactly one ledger row: the allowed send");
    } finally {
      delete process.env.OTP_GUARD_DB_LEDGER;
    }
  });
});
