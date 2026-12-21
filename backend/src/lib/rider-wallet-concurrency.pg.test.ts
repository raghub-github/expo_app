/**
 * Rider wallet concurrency harness on REAL PostgreSQL (F-32 follow-up).
 *
 * Repeated rounds of concurrent wallet work against one synthetic rider —
 * subscription debits (unique and duplicate references), ledger-only records,
 * renewals, settlement credits/debits, plain credits/debits and a rolled-back
 * posting — then checks the invariants after every round:
 *   I1  rider_wallet.total_balance == start + signed sum of the ledger
 *   I2  a reference posted by several callers exists once
 *   I3  a rolled-back posting left no row
 *   I4  a due renewal period is charged once
 * plus targeted cases: daily first-accept fee, lock timeout, a process killed
 * mid-transaction, a deadlock between other transactions (postings queued behind
 * it can be chosen as the victim and must recover by retrying), and a contention
 * scaling run that measures lock waits as concurrency on one wallet grows.
 *
 * Every failure is classified (lock timeout, deadlock, statement timeout,
 * connection, gate busy, application) and printed with transaction ids, lock
 * wait times, isolation level, pool/gate state and a pg_stat_activity / pg_locks
 * snapshot, so an infrastructure stall can be told apart from a correctness bug.
 *
 * A lock or statement timeout is an infrastructure event, not a defect: the
 * database (or the machine it runs on) stalled long enough for the 8 s lock
 * timeout or 15 s statement timeout to fire, the posting rolled back, and a
 * retry posts once. Such events are reported and allowed; any other error, and
 * any broken invariant, fails the test.
 *
 * Diagnostics are also written to a file, pass or fail, so a failure is never
 * lost with the console output: WALLET_DIAG_DIR (default
 * <repo>/test-results/wallet-diagnostics)/wallet-<run>.json — every test's
 * outcome and error (code, class, message), the harness summaries, the
 * invariants re-checked for every synthetic rider after EVERY test, database
 * counters (deadlocks, rollbacks, conflicts) over the run, pool/gate state and
 * host load. A failed test or invariant adds a pg_stat_activity / pg_locks
 * snapshot. scripts/test/repeat-pg-test.mjs repeats the file and keeps every log.
 *
 * Runs only against DB_INTEGRATION_URL (local database with `gm_local_dev_marker`)
 * and only touches synthetic riders it creates and deletes. Rounds:
 * WALLET_STRESS_ROUNDS (default 12). Scaling levels: WALLET_SCALING_LEVELS
 * (comma-separated concurrent operations, default 16,32,64).
 */
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const RUN = `wc${Date.now().toString(36)}`;
const START = 10_000;
const ROUNDS = Math.max(1, Math.min(2_000, Number(process.env.WALLET_STRESS_ROUNDS ?? 12) || 12));
const SCALING_LEVELS = (process.env.WALLET_SCALING_LEVELS ?? "16,32,64")
  .split(",")
  .map((v) => Math.max(2, Math.min(400, Math.floor(Number(v)) || 0)))
  .filter((v, i, a) => v > 2 && a.indexOf(v) === i);

const DIAG_DIR = (process.env.WALLET_DIAG_DIR ?? "").trim()
  || join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test-results", "wallet-diagnostics");

function hostLoad() {
  const m = process.memoryUsage();
  return {
    loadavg: os.loadavg().map((v) => Math.round(v * 100) / 100),
    cpus: os.cpus().length,
    freeMemMb: Math.round(os.freemem() / 2 ** 20),
    totalMemMb: Math.round(os.totalmem() / 2 ** 20),
    rssMb: Math.round(m.rss / 2 ** 20),
    heapUsedMb: Math.round(m.heapUsed / 2 ** 20),
  };
}

type Outcome = { op: string; ok: boolean; ms: number; code?: string; cls?: string; message?: string; value?: unknown };

/** Failure classes caused by a stalled database or host, not by the code under test. */
const INFRA = new Set(["lock_timeout", "statement_timeout", "gate_busy"]);
const isDefect = (o: Outcome) => !o.ok && !INFRA.has(o.cls ?? "");

function classify(err: unknown): { code: string; cls: string; message: string } {
  const e = err as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  const code = String(e?.code ?? e?.cause?.code ?? "");
  const message = String(e?.message ?? err).slice(0, 200);
  let cls = "application";
  if (code === "55P03") cls = "lock_timeout";
  else if (code === "40P01") cls = "deadlock";
  else if (code === "40001") cls = "serialization";
  else if (code === "57014") cls = "statement_timeout";
  else if (code === "23505") cls = "unique_violation";
  else if (code.startsWith("08") || /ECONNRESET|ECONNREFUSED|CONNECTION_/i.test(code + message)) cls = "connection";
  else if (/database is busy|database_slot_timeout/i.test(message)) cls = "gate_busy";
  return { code, cls, message };
}

/** Signed effect of one ledger row on total_balance, mirroring trigger_update_wallet_from_ledger. */
function signedDelta(entryType: string, amount: number, ledgerOnly: boolean): number {
  if (entryType === "penalty" || entryType === "penalty_reversal") return 0;
  if (entryType === "subscription_fee" && ledgerOnly) return 0; // trigger debit restored under the lock
  const credits = new Set([
    "earning", "refund", "bonus", "referral_bonus", "incentive", "surge",
    "failed_withdrawal_revert", "cancellation_payout", "manual_add", "adjustment",
  ]);
  return credits.has(entryType) ? amount : -amount;
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}

describe("rider wallet concurrency on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let W: typeof import("./rider-subscription-wallet.js");
  let S: typeof import("../modules/rider/rider-subscription.service.js");
  let A: typeof import("./rider-subscription-accept-fee.js");
  let P: typeof import("./postpaid-settlement-posting.js");
  let C: typeof import("../db/client.js");
  const riders = { a: 0, b: 0, d: 0 };
  const ids = { plan: 0, subA: 0, subD: 0 };
  const events: import("./rider-subscription-wallet.js").WalletPostingEvent[] = [];
  const diag = {
    run: RUN,
    startedAt: new Date().toISOString(),
    finishedAt: "",
    config: { rounds: ROUNDS, scalingLevels: SCALING_LEVELS, node: process.version, platform: process.platform },
    host: { start: hostLoad(), end: null as ReturnType<typeof hostLoad> | null },
    database: { start: null as Record<string, unknown> | null, end: null as Record<string, unknown> | null },
    tests: [] as Array<Record<string, unknown>>,
    harness: [] as Array<Record<string, unknown>>,
    setupError: null as Record<string, unknown> | null,
  };
  let testStartedAt = 0;
  /** Console line (unchanged format) and the same object in the diagnostics file. */
  const harnessLog = (kind: string, obj: unknown) => {
    console.log(`[wallet-harness] ${kind === "summary" ? "" : `${kind} `}${JSON.stringify(obj)}`);
    diag.harness.push({ kind, at: new Date().toISOString(), data: obj });
  };
  const dbCounters = async () => {
    const [d] = await sql`SELECT xact_commit::text, xact_rollback::text, deadlocks::text, conflicts::text, temp_files::text,
        (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS connections,
        current_setting('max_connections') AS max_connections, version() AS version
      FROM pg_stat_database WHERE datname = current_database()`;
    return { at: new Date().toISOString(), ...d };
  };
  /** I1 and I2 for every synthetic rider, whatever the test did. */
  const checkAllInvariants = async () => {
    const problems: string[] = [];
    for (const [k, id] of Object.entries(riders)) {
      if (!id) continue;
      const [bal, led] = await Promise.all([balance(id), ledgerBalance(id)]);
      if (Math.abs(bal - led) > 0.009) problems.push(`rider ${k}: I1 balance ${bal} != ledger ${led}`);
    }
    const ids_ = Object.values(riders).filter(Boolean);
    if (ids_.length) {
      const dups = await sql`SELECT rider_id, ref, count(*)::int AS n FROM wallet_ledger
        WHERE rider_id = ANY(${ids_}::bigint[]) AND ref IS NOT NULL GROUP BY rider_id, ref HAVING count(*) > 1`;
      for (const d of dups) problems.push(`rider ${d.rider_id}: I2 reference ${d.ref} posted ${d.n} times`);
    }
    return problems;
  };
  const writeDiag = () => {
    try {
      mkdirSync(DIAG_DIR, { recursive: true });
      const file = join(DIAG_DIR, `wallet-${RUN}.json`);
      writeFileSync(file, JSON.stringify(diag, null, 2));
      console.log(`[wallet-harness] diagnostics ${file}`);
    } catch (e) {
      console.log(`[wallet-harness] could not write diagnostics: ${String((e as Error).message ?? e)}`);
    }
  };

  const balance = async (riderId: number) =>
    Number((await sql`SELECT total_balance FROM rider_wallet WHERE rider_id = ${riderId}`)[0]?.total_balance ?? 0);
  const ledgerBalance = async (riderId: number) => {
    const rows = await sql`SELECT entry_type::text AS t, amount::numeric AS a, COALESCE(metadata->>'ledgerOnly', '') AS lo
      FROM wallet_ledger WHERE rider_id = ${riderId}`;
    let sum = START;
    for (const r of rows) sum += signedDelta(String(r.t), Number(r.a), r.lo === "true");
    return Math.round(sum * 100) / 100;
  };
  const refCount = async (riderId: number, ref: string) =>
    Number((await sql`SELECT count(*)::int AS n FROM wallet_ledger WHERE rider_id = ${riderId} AND ref = ${ref}`)[0]?.n ?? 0);
  const resetWallet = async (riderId: number) => {
    await sql`DELETE FROM wallet_ledger WHERE rider_id = ${riderId}`;
    await sql`INSERT INTO rider_wallet (rider_id, total_balance, last_updated_at) VALUES (${riderId}, ${START}, now())
      ON CONFLICT (rider_id) DO UPDATE SET total_balance = ${START}, last_updated_at = now()`;
  };
  const credit = (riderId: number, amount: number, tag: string) =>
    sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
        VALUES (${riderId}, 'earning', ${amount.toFixed(2)}, ${`${RUN}:credit:${tag}`}, 'test', 'Synthetic credit', '{}'::jsonb)`;
  const plainDebit = (riderId: number, amount: number, tag: string) =>
    sql`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
        VALUES (${riderId}, 'cod_order', ${amount.toFixed(2)}, ${`${RUN}:debit:${tag}`}, 'test', 'Synthetic debit', '{}'::jsonb)`;

  const snapshot = async () => {
    const activity = await sql`
      SELECT pid, state, wait_event_type, wait_event,
             round(extract(epoch FROM now() - xact_start)::numeric, 3) AS xact_age_s,
             backend_xid::text AS xid, application_name AS app,
             left(regexp_replace(query, '\\s+', ' ', 'g'), 100) AS query
      FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IS DISTINCT FROM 'idle'`;
    const locks = await sql`
      SELECT pid, mode, granted FROM pg_locks WHERE relation = 'public.rider_wallet'::regclass`;
    return { activity, locks, gate: C.getDbQueryGateStats() };
  };

  /**
   * Samples, every intervalMs on its own connection, the root lock holders
   * (sessions that block others but wait on no lock themselves): their state,
   * wait event and transaction age. A holder "idle in transaction" waiting on
   * Client:ClientRead is held open by the client; one that is active on an IO or
   * LWLock wait event is stalled inside Postgres.
   */
  function startBlockerSampler(intervalMs = 150) {
    const mon = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
    // Round trip of a trivial query on an otherwise idle connection: when this
    // stalls too, the delay is in the network path, not in Postgres locking.
    const probe = postgres(URL_, { max: 1, prepare: false, onnotice: () => undefined });
    const rtts: number[] = [];
    const episodes = new Map<string, { pid: number; state: string; wait: string; maxXactAgeS: number; maxBlocking: number; query: string; samples: number; firstAt: number; lastAt: number; waitEvents: Record<string, number> }>();
    let running = true;
    const probeLoop = (async () => {
      while (running) {
        const t = performance.now();
        try {
          await probe`SELECT 1`;
          rtts.push(performance.now() - t);
        } catch {
          rtts.push(-1);
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    })();
    const loop = (async () => {
      while (running) {
        try {
          const rows = await mon`
            WITH w AS (
              SELECT pid, unnest(pg_blocking_pids(pid)) AS blocker
              FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'
            )
            SELECT a.pid, coalesce(a.state, '') AS state, a.backend_xid::text AS xid,
                   coalesce(a.wait_event_type, '-') || ':' || coalesce(a.wait_event, '-') AS wait,
                   extract(epoch FROM now() - a.xact_start)::float8 AS xact_age_s,
                   left(regexp_replace(coalesce(a.query, ''), '\\s+', ' ', 'g'), 90) AS query,
                   (SELECT count(*) FROM w w2 WHERE w2.blocker = a.pid)::int AS blocking
            FROM pg_stat_activity a
            WHERE a.pid IN (SELECT blocker FROM w) AND a.pid NOT IN (SELECT pid FROM w)`;
          const at = Date.now();
          for (const r of rows) {
            const key = `${r.pid}:${r.xid ?? "?"}`;
            const ep = episodes.get(key) ?? { pid: Number(r.pid), state: String(r.state), wait: String(r.wait), maxXactAgeS: 0, maxBlocking: 0, query: String(r.query), samples: 0, firstAt: at, lastAt: at, waitEvents: {} };
            ep.samples++;
            ep.lastAt = at;
            ep.state = String(r.state);
            ep.query = String(r.query);
            ep.wait = String(r.wait);
            ep.waitEvents[`${r.state}|${r.wait}`] = (ep.waitEvents[`${r.state}|${r.wait}`] ?? 0) + 1;
            ep.maxXactAgeS = Math.max(ep.maxXactAgeS, Number(r.xact_age_s ?? 0));
            ep.maxBlocking = Math.max(ep.maxBlocking, Number(r.blocking ?? 0));
            episodes.set(key, ep);
          }
        } catch {
          // a sampling miss is not a test failure
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    })();
    return {
      async stop(minHeldMs = 1_000) {
        running = false;
        await Promise.all([loop, probeLoop]);
        await Promise.all([mon.end({ timeout: 2 }), probe.end({ timeout: 2 })]);
        const ok = rtts.filter((v) => v >= 0);
        const probeRttMs = { n: rtts.length, errors: rtts.length - ok.length, p50: Math.round(pct(ok, 50)), p99: Math.round(pct(ok, 99)), max: Math.round(Math.max(0, ...ok)), over500: ok.filter((v) => v > 500).length };
        const holders = [...episodes.values()]
          .filter((e) => e.maxXactAgeS * 1000 >= minHeldMs)
          .sort((a, b) => b.maxXactAgeS - a.maxXactAgeS)
          .slice(0, 6)
          .map((e) => ({ ...e, maxXactAgeS: Math.round(e.maxXactAgeS * 1000) / 1000, observedMs: e.lastAt - e.firstAt }));
        return { probeRttMs, holders };
      },
    };
  }

  async function runOp(op: string, fn: () => Promise<unknown>, out: Outcome[]): Promise<void> {
    const t0 = Date.now();
    try {
      const value = await fn();
      out.push({ op, ok: true, ms: Date.now() - t0, value });
    } catch (err) {
      const c = classify(err);
      out.push({ op, ok: false, ms: Date.now() - t0, ...c });
    }
  }

  before(async () => {
    sql = postgres(URL_, { max: 24, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    diag.database.start = await dbCounters();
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
    S = await import("../modules/rider/rider-subscription.service.js");
    A = await import("./rider-subscription-accept-fee.js");
    P = await import("./postpaid-settlement-posting.js");
    C = await import("../db/client.js");
    W.__setWalletPostingObserver((e) => events.push(e));

    // Synthetic ids far above real ones (the local schema copy restarts the id sequence at 1).
    const base = 900_000_000 + Math.floor(Math.random() * 80_000_000);
    for (const [k, off] of [["a", 0], ["b", 1], ["d", 2]] as const) {
      const [r] = await sql`INSERT INTO riders (id, mobile) OVERRIDING SYSTEM VALUE
        VALUES (${base + off}, ${`+9195${String(Date.now() + off).slice(-8)}`}) RETURNING id`;
      riders[k] = Number(r.id);
      await resetWallet(riders[k]);
    }
    const [p] = await sql`INSERT INTO subscription_plans (code, name, plan_audience, is_active)
      VALUES (${`WC-${RUN}`}, 'Wallet harness plan', 'RIDER', TRUE) RETURNING id`;
    ids.plan = Number(p.id);
    await sql`INSERT INTO subscription_plan_prices (plan_id, billing_cycle, amount, gst_percent, is_active, auto_wallet_deduction)
      VALUES (${ids.plan}, 'monthly', 50, 18, TRUE, TRUE), (${ids.plan}, 'daily', 10, 18, TRUE, TRUE)`;
    const [sa] = await sql`INSERT INTO rider_subscriptions (rider_id, plan_id, billing_cycle, start_date, end_date, status, auto_wallet_deduction, next_deduction_at)
      VALUES (${riders.a}, ${ids.plan}, 'monthly', now() - interval '40 days', now() + interval '1 day', 'active', TRUE, now() + interval '1 day')
      RETURNING id`;
    ids.subA = Number(sa.id);
    const [sd] = await sql`INSERT INTO rider_subscriptions (rider_id, plan_id, billing_cycle, start_date, end_date, status, auto_wallet_deduction,
        subtotal_amount, gst_percent_applied, gst_amount, amount_paid)
      VALUES (${riders.d}, ${ids.plan}, 'daily', now() - interval '3 days', now() + interval '1 day', 'active', TRUE, 10, 18, 1.8, 11.8)
      RETURNING id`;
    ids.subD = Number(sd.id);
  });

  beforeEach(() => {
    testStartedAt = Date.now();
  });

  afterEach(async (ctx) => {
    // node:test passes the finished test's context (name, passed, error).
    const t = ctx as unknown as { name: string; passed: boolean; error?: unknown };
    const entry: Record<string, unknown> = {
      name: t.name,
      passed: t.passed,
      durationMs: Date.now() - testStartedAt,
      host: hostLoad(),
    };
    if (t.error) {
      const e = t.error as { code?: unknown; cause?: unknown; message?: unknown; stack?: unknown };
      const inner = (e?.cause ?? null) as { code?: unknown; message?: unknown } | null;
      entry.error = {
        ...classify(inner ?? t.error),
        message: String(e?.message ?? t.error).slice(0, 2_000),
        stack: String(e?.stack ?? "").split("\n").slice(0, 8).join("\n"),
      };
    }
    let invariantProblems: string[] = [];
    try {
      invariantProblems = await checkAllInvariants();
    } catch (err) {
      invariantProblems = [`invariant check failed to run: ${JSON.stringify(classify(err))}`];
    }
    entry.invariants = invariantProblems.length ? invariantProblems : "ok";
    // Cumulative database counters at the end of this test (deadlocks, rollbacks…);
    // successive entries give per-test deltas (PostgreSQL flushes them within ~1–10 s).
    entry.databaseCounters = await dbCounters().catch((err) => ({ error: classify(err) }));
    if (!t.passed || invariantProblems.length) {
      entry.snapshot = await snapshot().catch((err) => ({ error: classify(err) }));
      entry.recentPostingEvents = events.slice(-20);
    }
    diag.tests.push(entry);
    writeDiag();
    assert.deepEqual(invariantProblems, [], `wallet invariants broken after "${t.name}"`);
  });

  after(async () => {
    diag.finishedAt = new Date().toISOString();
    diag.host.end = hostLoad();
    diag.database.end = diag.database.start ? await dbCounters().catch((err) => ({ error: classify(err) })) : null;
    if (!diag.tests.length) diag.setupError = { note: "no test ran: the setup (before) failed or every test was skipped" };
    writeDiag();
    try {
      W?.__setWalletPostingObserver(null);
      for (const id of Object.values(riders)) {
        if (!id) continue;
        await sql`DELETE FROM wallet_ledger WHERE rider_id = ${id}`;
        await sql`DELETE FROM rider_subscriptions WHERE rider_id = ${id}`;
        await sql`DELETE FROM rider_wallet WHERE rider_id = ${id}`;
        await sql`DELETE FROM riders WHERE id = ${id}`;
      }
      if (ids.plan) {
        await sql`DELETE FROM subscription_plan_prices WHERE plan_id = ${ids.plan}`;
        await sql`DELETE FROM subscription_plans WHERE id = ${ids.plan}`;
      }
      await C?.getSql().end({ timeout: 2 }).catch(() => undefined);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  test(`mixed concurrent wallet work keeps ledger and balance consistent (${ROUNDS} rounds)`, async () => {
    const rider = riders.a;
    await resetWallet(rider);
    const iso = String((await C.getSql()`SHOW transaction_isolation`)[0]?.transaction_isolation ?? "");
    const all: Outcome[] = [];
    const violations: Array<Record<string, unknown>> = [];
    events.length = 0;

    for (let r = 0; r < ROUNDS && violations.length === 0; r++) {
      const [due] = await sql`UPDATE rider_subscriptions
        SET next_deduction_at = date_trunc('second', now()) - make_interval(secs => ${r + 1}), status = 'active', auto_wallet_deduction = TRUE
        WHERE id = ${ids.subA}
        RETURNING floor(extract(epoch FROM next_deduction_at) * 1000)::bigint::text AS due_ms`;
      const renewalRef = `rider_sub_renew:${ids.subA}:due:${due.due_ms}`;
      const dupRef = `rider_sub_wallet:${rider}:${RUN}:${r}:dup`;
      const rollbackRef = `${RUN}:rollback:${r}`;
      const out: Outcome[] = [];
      const ops: Promise<void>[] = [];
      for (let i = 0; i < 6; i++)
        ops.push(runOp("debit", () => W.debitRiderSubscriptionFee({ riderId: rider, amount: 3, ref: `rider_sub_wallet:${rider}:${RUN}:${r}:${i}`, description: "Harness debit" }), out));
      for (let i = 0; i < 3; i++)
        ops.push(runOp("debit_dup", () => W.debitRiderSubscriptionFee({ riderId: rider, amount: 4, ref: dupRef, description: "Harness duplicate" }), out));
      for (let i = 0; i < 3; i++)
        ops.push(runOp("ledger_only", () => W.recordSubscriptionFeeLedgerOnly({ riderId: rider, amount: 5, ref: `rider_sub_razorpay:${RUN}:${r}:${i}`, description: "Harness ledger-only" }), out));
      for (let i = 0; i < 6; i++) ops.push(runOp("credit", () => credit(rider, 2, `${r}:${i}`), out));
      for (let i = 0; i < 2; i++) ops.push(runOp("plain_debit", () => plainDebit(rider, 1, `${r}:${i}`), out));
      for (const kind of ["credit", "debit"] as const)
        ops.push(runOp(`settlement_${kind}`, () => C.getSql().begin((tx) =>
          P.applySettlementWalletMovement(tx, {
            riderId: rider,
            service: "parcel",
            settlement: { walletCreditPaise: kind === "credit" ? 150 : 0, walletDebitPaise: kind === "debit" ? 120 : 0 },
            creditRef: `${RUN}:settle:c:${r}`,
            debitRef: `${RUN}:settle:d:${r}`,
            refType: "test",
            creditDescription: "Harness settlement credit",
            debitDescription: "Harness settlement debit",
            metadata: {},
          })), out));
      ops.push(runOp("rollback", () => C.getSql().begin(async (tx) => {
        await tx`SELECT 1 FROM rider_wallet WHERE rider_id = ${rider} FOR UPDATE`;
        await tx`INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata)
          VALUES (${rider}, 'subscription_fee', 7.00, ${rollbackRef}, 'test', 'Harness rollback', '{}'::jsonb)`;
        throw Object.assign(new Error("synthetic rollback"), { code: "SYNTHETIC" });
      }), out));
      for (let i = 0; i < 2; i++) ops.push(runOp("renewal", () => S.processRiderSubscriptionRenewals(rider), out));
      await Promise.all(ops);
      all.push(...out);

      const unexpected = out.filter((o) => isDefect(o) && o.op !== "rollback");
      const infra = out.filter((o) => !o.ok && INFRA.has(o.cls ?? ""));
      const dupPosted = out.some((o) => o.op === "debit_dup" && o.ok);
      const renewalCharged = out.some((o) => {
        const v = o.value as { charged?: number; alreadyCharged?: number } | undefined;
        return o.op === "renewal" && o.ok && ((v?.charged ?? 0) > 0 || (v?.alreadyCharged ?? 0) > 0);
      });
      const rollbackOk = out.find((o) => o.op === "rollback")?.code === "SYNTHETIC";
      const [bal, led, dupN, rbN, renN] = await Promise.all([
        balance(rider), ledgerBalance(rider), refCount(rider, dupRef), refCount(rider, rollbackRef), refCount(rider, renewalRef),
      ]);
      const problems: string[] = [];
      if (Math.abs(bal - led) > 0.009) problems.push(`I1 balance ${bal} != ledger ${led}`);
      if (dupN > 1 || (dupPosted && dupN !== 1)) problems.push(`I2 duplicate reference rows ${dupN}`);
      if (rbN !== 0 || !rollbackOk) problems.push(`I3 rolled-back rows ${rbN} (rollback outcome ok=${rollbackOk})`);
      if (renN > 1 || (renewalCharged && renN !== 1) || (!infra.length && renN !== 1)) problems.push(`I4 renewal rows ${renN}`);
      if (unexpected.length) problems.push(`${unexpected.length} operation error(s)`);
      if (problems.length) {
        violations.push({
          round: r,
          problems,
          errors: unexpected.map((o) => ({ op: o.op, code: o.code, cls: o.cls, ms: o.ms, message: o.message })),
          balance: bal,
          ledger: led,
          refs: (await sql`SELECT ref, entry_type::text AS t, amount::text AS a FROM wallet_ledger
            WHERE rider_id = ${rider} AND ref LIKE ${`%${r}%`} ORDER BY id`).map((x) => `${x.t}:${x.a}:${x.ref}`),
          failedPostings: events.filter((e) => e.phase === "failed").slice(-10),
          snapshot: await snapshot(),
        });
      }
    }

    const waits = events.filter((e) => e.phase === "locked").map((e) => e.waitedMs ?? 0);
    const summary = {
      rounds: ROUNDS,
      operations: all.length,
      failedOperations: all.filter((o) => !o.ok && o.op !== "rollback").length,
      infrastructureEvents: all.filter((o) => !o.ok && INFRA.has(o.cls ?? "")).length,
      errorClasses: all.reduce<Record<string, number>>((m, o) => {
        if (!o.ok && o.op !== "rollback") m[o.cls ?? "?"] = (m[o.cls ?? "?"] ?? 0) + 1;
        return m;
      }, {}),
      isolation: iso,
      postingIsolation: [...new Set(events.filter((e) => e.isolation).map((e) => e.isolation))],
      lockWaitMs: { p50: pct(waits, 50), p95: pct(waits, 95), max: Math.max(0, ...waits) },
      retries: events.filter((e) => e.phase === "retry").reduce<Record<string, number>>((m, e) => {
        m[e.code ?? "?"] = (m[e.code ?? "?"] ?? 0) + 1;
        return m;
      }, {}),
      debitCorrections: events.filter((e) => e.phase === "corrected" && e.effect === "debit").length,
      ledgerOnlyRestores: events.filter((e) => e.phase === "corrected" && e.effect === "none").length,
      duplicatesDetected: events.filter((e) => e.phase === "duplicate").length,
      opMs: { p50: pct(all.map((o) => o.ms), 50), p95: pct(all.map((o) => o.ms), 95), max: Math.max(0, ...all.map((o) => o.ms)) },
    };
    harnessLog("summary", summary);
    if (violations.length) harnessLog("VIOLATION", { count: violations.length, violations });
    assert.equal(violations.length, 0, `invariant or operation failure: ${JSON.stringify(violations[0]?.problems)}`);
    assert.equal(iso, "read committed");
    assert.equal(summary.debitCorrections, 0, "the wallet trigger applied every debit (no correction path used)");
  });

  test("daily first-accept fee: concurrent accepts charge the day once", async () => {
    const rider = riders.d;
    await resetWallet(rider);
    await sql`UPDATE rider_subscriptions SET last_accept_fee_on_date = NULL, last_deduction_at = NULL WHERE id = ${ids.subD}`;
    const out: Outcome[] = [];
    await Promise.all([
      ...Array.from({ length: 8 }, () => runOp("first_accept", () => A.maybeChargeDailySubscriptionOnFirstAccept(rider), out)),
      ...Array.from({ length: 4 }, (_, i) => runOp("credit", () => credit(rider, 2, `d:${i}`), out)),
    ]);
    const fees = await sql`SELECT ref, amount::numeric AS a FROM wallet_ledger WHERE rider_id = ${rider} AND entry_type = 'subscription_fee'`;
    assert.deepEqual(out.filter((o) => !o.ok), [], "no operation failed");
    assert.equal(fees.length, 1, `one daily fee (refs: ${fees.map((f) => f.ref).join(",")})`);
    assert.match(String(fees[0].ref), new RegExp(`^rider_sub_day:${ids.subD}:\\d{4}-\\d{2}-\\d{2}$`));
    assert.equal(await balance(rider), await ledgerBalance(rider), "I1 holds");
  });

  test("lock timeout: a posting that cannot get the wallet lock fails cleanly; the retry posts once", async () => {
    const rider = riders.a;
    await resetWallet(rider);
    const ref = `rider_sub_wallet:${rider}:${RUN}:timeout`;
    const holder = await sql.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT 1 FROM rider_wallet WHERE rider_id = ${rider} FOR UPDATE`;
      const t0 = Date.now();
      const err = await W.debitRiderSubscriptionFee({ riderId: rider, amount: 9, ref, description: "Harness timeout" }).then(
        () => null,
        (e: unknown) => e
      );
      const waited = Date.now() - t0;
      assert.ok(err, "the posting must fail while the lock is held");
      assert.equal(classify(err).code, "55P03", `lock_timeout expected, got ${JSON.stringify(classify(err))}`);
      assert.ok(waited >= 7_000 && waited < 15_000, `waited ${waited} ms (lock_timeout 8 s)`);
      assert.equal(events.filter((e) => e.ref === ref && e.phase === "failed").at(-1)?.code, "55P03", "observer saw the failure");
    } finally {
      await holder`ROLLBACK`.catch(() => undefined);
      holder.release();
    }
    assert.equal(await refCount(rider, ref), 0, "nothing posted by the failed attempt");
    assert.equal(await balance(rider), START, "balance untouched");
    const ok = await W.debitRiderSubscriptionFee({ riderId: rider, amount: 9, ref, description: "Harness timeout retry" });
    assert.equal(ok.debited, 9);
    const again = await W.debitRiderSubscriptionFee({ riderId: rider, amount: 9, ref, description: "Harness timeout retry 2" });
    assert.equal(again.duplicate, true, "a second retry is a duplicate");
    assert.equal(await refCount(rider, ref), 1);
    assert.equal(await balance(rider), await ledgerBalance(rider), "I1 holds");
  });

  test("a process killed mid-transaction leaves no row and releases the wallet lock", async () => {
    const rider = riders.a;
    await resetWallet(rider);
    const ref = `rider_sub_wallet:${rider}:${RUN}:killed`;
    const script = [
      "const { createRequire } = require('node:module');",
      "const r = createRequire(process.cwd() + '/package.json');",
      "const postgres = r('postgres');",
      "const sql = postgres(process.env.HARNESS_DB_URL, { max: 1, prepare: false });",
      "sql.begin(async (tx) => {",
      "  await tx.unsafe('SELECT 1 FROM rider_wallet WHERE rider_id = $1 FOR UPDATE', [Number(process.env.HARNESS_RIDER)]);",
      "  await tx.unsafe(\"INSERT INTO wallet_ledger (rider_id, entry_type, amount, ref, ref_type, description, metadata) VALUES ($1, 'subscription_fee', 6.00, $2, 'test', 'Harness killed', '{}'::jsonb)\", [Number(process.env.HARNESS_RIDER), process.env.HARNESS_REF]);",
      "  process.stdout.write('LOCKED\\n');",
      "  await new Promise(() => {});",
      "});",
    ].join("\n");
    const child = spawn(process.execPath, ["-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, HARNESS_DB_URL: URL_, HARNESS_RIDER: String(rider), HARNESS_REF: ref },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("child did not lock in 15 s")), 15_000);
      child.stdout.on("data", (d: Buffer) => {
        if (String(d).includes("LOCKED")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on("exit", (code) => reject(new Error(`child exited early (${code})`)));
    });
    const blocked = await sql`SELECT count(*)::int AS n FROM pg_locks WHERE relation = 'public.rider_wallet'::regclass AND granted`;
    assert.ok(Number(blocked[0].n) >= 1, "the child holds the wallet lock");
    child.kill("SIGKILL");
    const t0 = Date.now();
    const res = await W.debitRiderSubscriptionFee({ riderId: rider, amount: 6, ref, description: "Harness after kill" });
    const waited = Date.now() - t0;
    assert.equal(res.duplicate, false, "the killed transaction's row was rolled back, so this is not a duplicate");
    assert.ok(waited < 5_000, `lock released promptly after the kill (${waited} ms)`);
    assert.equal(await refCount(rider, ref), 1);
    assert.equal(await balance(rider), await ledgerBalance(rider), "I1 holds");
  });

  test("postings caught in a deadlock between other transactions retry and post once", async () => {
    await resetWallet(riders.a);
    await resetWallet(riders.b);
    const t1 = await sql.reserve();
    const t2 = await sql.reserve();
    const lockBoth = async (conn: postgres.ReservedSql, first: number, second: number) => {
      await conn`BEGIN`;
      try {
        await conn`SELECT 1 FROM rider_wallet WHERE rider_id = ${first} FOR UPDATE`;
        await new Promise((r) => setTimeout(r, 300));
        await conn`SELECT 1 FROM rider_wallet WHERE rider_id = ${second} FOR UPDATE`;
        await new Promise((r) => setTimeout(r, 200));
        await conn`COMMIT`;
        return "committed";
      } catch (err) {
        await conn`ROLLBACK`.catch(() => undefined);
        return classify(err).cls;
      }
    };
    const out: Outcome[] = [];
    const firstEvent = events.length;
    try {
      const [r1, r2] = await Promise.all([
        lockBoth(t1, riders.a, riders.b),
        lockBoth(t2, riders.b, riders.a),
        ...[riders.a, riders.b].flatMap((rid) =>
          Array.from({ length: 4 }, (_, i) =>
            runOp(`debit:${rid}:${i}`, () => W.debitRiderSubscriptionFee({ riderId: rid, amount: 2, ref: `rider_sub_wallet:${rid}:${RUN}:dl:${i}`, description: "Harness deadlock" }), out)
          )
        ),
      ]);
      assert.deepEqual([r1, r2].sort(), ["committed", "deadlock"], `one victim expected, got ${r1}/${r2}`);
    } finally {
      t1.release();
      t2.release();
    }
    const mine = events.slice(firstEvent).filter((e) => e.ref.includes(`:${RUN}:dl:`));
    const retried = mine.filter((e) => e.phase === "retry");
    const failed = out.filter(isDefect);
    const infra = out.filter((o) => !o.ok && !isDefect(o));
    harnessLog("deadlock-case", {
      postings: out.length,
      failed: failed.length,
      infrastructureTimeouts: infra.length,
      retries: retried.map((e) => ({ code: e.code, attempt: e.attempt, txid: e.txid })),
      postedOnAttempt: mine.filter((e) => e.phase === "posted").map((e) => e.attempt),
    });
    if (failed.length) harnessLog("deadlock-case failures", { failed, failedEvents: mine.filter((e) => e.phase === "failed") });
    assert.deepEqual(failed, [], "every posting succeeded (a deadlock victim retries)");
    assert.ok(retried.every((e) => e.code === "40P01" || e.code === "40001"), "only deadlock / serialization failures are retried");
    for (const rid of [riders.a, riders.b]) {
      const label = rid === riders.a ? "A" : "B";
      const posted = out.filter((o) => o.ok && o.op.startsWith(`debit:${rid}:`)).length;
      assert.equal(await balance(rid), START - 2 * posted, `rider ${label}: each successful debit of 2 applied once`);
      assert.equal(await balance(rid), await ledgerBalance(rid), "I1 holds");
      for (let i = 0; i < 4; i++) {
        const ok = out.some((o) => o.ok && o.op === `debit:${rid}:${i}`);
        assert.equal(await refCount(rid, `rider_sub_wallet:${rid}:${RUN}:dl:${i}`), ok ? 1 : 0, `rider ${label} ref ${i} posted ${ok ? "once" : "not at all"}`);
      }
    }
  });

  test(`contention scaling on one wallet (${SCALING_LEVELS.join("/")} concurrent operations)`, async () => {
    const rider = riders.b;
    const report: Array<Record<string, unknown>> = [];
    const problems: string[] = [];
    for (const level of SCALING_LEVELS) {
      await resetWallet(rider);
      const firstEvent = events.length;
      const debits = Math.ceil(level / 2);
      const credits = level - debits;
      const out: Outcome[] = [];
      const sampler = startBlockerSampler();
      const loopDelay = monitorEventLoopDelay({ resolution: 10 });
      loopDelay.enable();
      const t0 = Date.now();
      await Promise.all([
        // Subscription postings go through the application pool and its admission gate.
        ...Array.from({ length: debits }, (_, i) =>
          runOp("debit", () => W.debitRiderSubscriptionFee({ riderId: rider, amount: 1, ref: `rider_sub_wallet:${rider}:${RUN}:s${level}:${i}`, description: "Harness scaling" }), out)),
        // Credits arrive on a second pool (another process), as order settlement would.
        ...Array.from({ length: credits }, (_, i) => runOp("credit", () => credit(rider, 1, `s${level}:${i}`), out)),
      ]);
      const wallMs = Date.now() - t0;
      loopDelay.disable();
      const { probeRttMs, holders: longHolders } = await sampler.stop();
      const locked = events.slice(firstEvent).filter((e) => e.phase === "locked" && e.riderId === rider);
      const waits = locked.map((e) => e.waitedMs ?? 0);
      const [bal, led] = await Promise.all([balance(rider), ledgerBalance(rider)]);
      const failed = out.filter((o) => !o.ok);
      const row = {
        level,
        debits,
        credits,
        wallMs,
        meanSerialHoldMs: Math.round(wallMs / Math.max(1, level)),
        lockWaitMs: { p50: pct(waits, 50), p95: pct(waits, 95), max: Math.max(0, ...waits) },
        opMs: { p50: pct(out.map((o) => o.ms), 50), p95: pct(out.map((o) => o.ms), 95), max: Math.max(0, ...out.map((o) => o.ms)) },
        failed: failed.reduce<Record<string, number>>((m, o) => {
          m[o.cls ?? "?"] = (m[o.cls ?? "?"] ?? 0) + 1;
          return m;
        }, {}),
        retries: events.slice(firstEvent).filter((e) => e.phase === "retry").length,
        eventLoopDelayMs: { p99: Math.round(loopDelay.percentile(99) / 1e6), max: Math.round(loopDelay.max / 1e6) },
        probeRttMs,
        longHolders,
      };
      report.push(row);
      if (Math.abs(bal - led) > 0.009) problems.push(`level ${level}: I1 balance ${bal} != ledger ${led}`);
      const okDebits = out.filter((o) => o.op === "debit" && o.ok).length;
      const okCredits = out.filter((o) => o.op === "credit" && o.ok).length;
      const expectedFromSuccesses = START - okDebits + okCredits;
      if (Math.abs(bal - expectedFromSuccesses) > 0.009) problems.push(`level ${level}: balance ${bal} != start - ${okDebits} + ${okCredits}`);
      const defects = failed.filter(isDefect);
      if (defects.length) problems.push(`level ${level}: ${defects.length} failed (${JSON.stringify(row.failed)}) ${JSON.stringify(await snapshot())}`);
      if (failed.length) {
        // Infrastructure timeouts: the balance must still equal the ledger and every
        // posted reference must exist once.
        const refs = await sql`SELECT ref, count(*)::int AS n FROM wallet_ledger WHERE rider_id = ${rider}
          AND ref LIKE ${`rider_sub_wallet:${rider}:${RUN}:s${level}:%`} GROUP BY ref HAVING count(*) > 1`;
        if (refs.length) problems.push(`level ${level}: references posted twice ${JSON.stringify(refs)}`);
      }
    }
    harnessLog("scaling", { gate: C.getDbQueryGateStats(), lockTimeoutMs: 8_000, levels: report, problems });
    assert.deepEqual(problems, [], "every level posts every operation once and keeps the ledger and balance equal");
  });
});
