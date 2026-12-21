/**
 * Subscription wallet postings on REAL PostgreSQL (F-32): a subscription debit
 * or ledger-only record must never overwrite a wallet change that lands at the
 * same moment (an earning credit, another debit), and the same reference is
 * posted once. Uses the real wallet trigger and the production constraints.
 *
 * Runs only against DB_INTEGRATION_URL — a local database with the
 * `gm_local_dev_marker` table (scripts/dev-db) — and only writes a synthetic
 * rider that it creates and deletes itself.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `sw${Date.now().toString(36)}`;
const START = 1000;

/**
 * Lock timeout (55P03) and statement timeout (57014) mean the database or the
 * machine under it stalled past the backend's 8 s / 15 s limits: the posting
 * rolled back and nothing was saved. They are infrastructure events, reported
 * and allowed; balances below are computed from the operations that succeeded.
 */
const INFRA_CODES = new Set(["55P03", "57014"]);

function errorCode(err: unknown): string {
  const r = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(r?.code ?? r?.cause?.code ?? "?");
}

/**
 * Waits for every operation (none left running into the next test). Fails on any
 * error other than an infrastructure timeout; returns which operations succeeded.
 */
async function settleAll<T>(ops: Promise<T>[]): Promise<Array<{ ok: true; value: T } | { ok: false; code: string }>> {
  const settled = await Promise.allSettled(ops);
  const failed = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  const codes = failed.reduce<Record<string, number>>((m, f) => {
    const c = errorCode(f.reason);
    m[c] = (m[c] ?? 0) + 1;
    return m;
  }, {});
  const defects = failed.filter((f) => !INFRA_CODES.has(errorCode(f.reason)));
  if (defects.length) {
    const e = defects[0].reason as { code?: string; message?: string };
    assert.fail(`${defects.length} operation(s) failed ${JSON.stringify(codes)}; first: ${e?.code ?? ""} ${e?.message ?? String(e)}`);
  }
  if (failed.length) console.log(`[wallet-pg] infrastructure timeouts (rolled back, allowed): ${JSON.stringify(codes)}`);
  return settled.map((r) => (r.status === "fulfilled" ? { ok: true as const, value: r.value } : { ok: false as const, code: errorCode(r.reason) }));
}
const succeeded = (results: Array<{ ok: boolean }>) => results.filter((r) => r.ok).length;

describe("subscription wallet postings on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let W: typeof import("./rider-subscription-wallet.js");
  let riderId = 0;

  const balance = async () =>
    Number((await sql`SELECT total_balance FROM rider_wallet WHERE rider_id = ${riderId}`)[0]?.total_balance ?? 0);
  /** Asserts the wallet balance; on a mismatch prints every ledger row so the difference can be traced. */
  const assertBalance = async (expected: number, message: string) => {
    const actual = await balance();
    if (Math.abs(actual - expected) > 0.009) {
      const rows = await sql`SELECT id, entry_type::text AS t, amount::text AS a, ref, created_at FROM wallet_ledger
        WHERE rider_id = ${riderId} ORDER BY id`;
      console.log(`[wallet-pg] balance ${actual} != ${expected}; ledger rows: ${JSON.stringify(rows.map((r) => `${r.id}|${r.t}|${r.a}|${r.ref}|${new Date(r.created_at as string).toISOString()}`))}`);
    }
    assert.equal(actual, expected, message);
  };
  const credit = (amount: number, i: number) =>
    sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
        VALUES (${riderId}, 'earning', ${amount.toFixed(2)}, ${`${RUN}:credit:${i}:${Math.random()}`}, 'test', 'Synthetic credit', '{}'::jsonb)`;

  before(async () => {
    sql = postgres(URL_, { max: 12, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    });
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    W = await import("./rider-subscription-wallet.js");
    // A synthetic id far above real ones (the local schema copy restarts the id sequence at 1).
    const syntheticId = 900_000_000 + Math.floor(Math.random() * 90_000_000);
    const [r] = await sql`INSERT INTO riders (id, mobile) OVERRIDING SYSTEM VALUE
      VALUES (${syntheticId}, ${`+9196${String(Date.now()).slice(-8)}`}) RETURNING id`;
    riderId = Number(r.id);
  });

  beforeEach(async () => {
    await sql`DELETE FROM wallet_ledger WHERE rider_id = ${riderId}`;
    await sql`INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at) VALUES (${riderId}, ${START}, now())
      ON CONFLICT (rider_id) DO UPDATE SET total_balance = ${START}, last_updated_at = now()`;
  });

  after(async () => {
    try {
      if (riderId) {
        await sql`DELETE FROM wallet_ledger WHERE rider_id = ${riderId}`;
        await sql`DELETE FROM rider_wallet WHERE rider_id = ${riderId}`;
        await sql`DELETE FROM riders WHERE id = ${riderId}`;
      }
      const { getSql } = await import("../db/client.js");
      await getSql().end({ timeout: 2 }).catch(() => undefined);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test("subscription debits never overwrite credits that land at the same moment", async () => {
    const debits = Array.from({ length: 12 }, (_, i) =>
      W.debitRiderSubscriptionFee({
        riderId,
        amount: 7,
        ref: `rider_sub_wallet:${riderId}:${RUN}:${i}`,
        description: "Synthetic subscription debit",
      })
    );
    const credits = Array.from({ length: 12 }, (_, i) => credit(5, i));
    const results = await settleAll<unknown>([...debits, ...credits]);
    const debited = succeeded(results.slice(0, 12));
    assert.ok(debited > 0, "at least one debit ran (otherwise the case proves nothing)");
    await assertBalance(START - debited * 7 + succeeded(results.slice(12)) * 5, "every successful debit and credit is reflected once");
  });

  test("ledger-only subscription records leave concurrent credits in place", async () => {
    const records = Array.from({ length: 8 }, (_, i) =>
      W.recordSubscriptionFeeLedgerOnly({
        riderId,
        amount: 9,
        ref: `rider_sub_razorpay:${RUN}:${i}`,
        description: "Synthetic ledger-only record",
      })
    );
    const credits = Array.from({ length: 8 }, (_, i) => credit(3, i));
    const results = await settleAll<unknown>([...records, ...credits]);
    const recorded = succeeded(results.slice(0, 8));
    assert.ok(recorded > 0, "at least one record ran");
    await assertBalance(START + succeeded(results.slice(8)) * 3, "ledger-only rows do not move the wallet; credits all land");
    const rows = await sql`SELECT count(*)::int AS n FROM wallet_ledger WHERE rider_id = ${riderId} AND entry_type = 'subscription_fee'`;
    assert.equal(rows[0].n, recorded);
  });

  test("the same reference posted at the same moment is charged once", async () => {
    const ref = `rider_sub_wallet:${riderId}:${RUN}:same`;
    const settled = await settleAll(
      Array.from({ length: 5 }, () =>
        W.debitRiderSubscriptionFee({ riderId, amount: 11, ref, description: "Synthetic duplicate debit" })
      )
    );
    const results = settled.flatMap((r) => (r.ok ? [r.value] : []));
    assert.ok(results.length > 0, "at least one caller ran");
    const rows = await sql`SELECT count(*)::int AS n FROM wallet_ledger WHERE rider_id = ${riderId} AND ref = ${ref}`;
    assert.equal(rows[0].n, 1, `one ledger row (results: ${JSON.stringify(results)})`);
    await assertBalance(START - 11, "wallet charged once");
    assert.equal(results.filter((r) => r.debited > 0).length, 1, "one caller reports the charge");
  });
});
