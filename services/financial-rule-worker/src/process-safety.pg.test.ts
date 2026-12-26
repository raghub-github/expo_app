/**
 * U-28 on REAL PostgreSQL through a fault proxy (local database only).
 *
 * 1. The trigger: postgres.js (fetch_types on) starts an array-type lookup on
 *    every new connection and never handles its failure. A connection lost
 *    during that lookup ends a process that has no handler; the safety net
 *    keeps it running; with fetch_types off (the workers' setting) the lookup
 *    is never sent.
 * 2. The poll loop against refused, stalled (silent), terminated and restarted
 *    connections: it backs off, replaces a stalled pool, recovers, and every
 *    synthetic event is delivered (no event lost).
 * 3. A connection dropped inside a transaction: unpatched postgres.js sql.begin() then
 *    writes ROLLBACK to a null socket and throws an UNCAUGHT TypeError (what
 *    drizzle's db.transaction uses); with scripts/patches/apply-postgres-js-patch.mjs
 *    applied (CI and the images run it) it returns CONNECTION_CLOSED instead, and
 *    the workers' inTransaction() never writes to a lost connection either way.
 * Exactly-once side effects for repeated deliveries are proven on the backend
 * handler in backend/src/modules/financial-rules/process-event.pg.test.ts.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx --test src/process-safety.pg.test.ts
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { processOutboxBatch, type OutboxRow } from "./outbox.js";
import { PollLoop, isTransientDatabaseError } from "./process-safety.js";
import { FaultProxy } from "./test-support/fault-proxy.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const here = dirname(fileURLToPath(import.meta.url));
const RUN = `u28${Date.now().toString(36)}`;
const PREFIX = `financial_rule.${RUN}.`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run a child script under tsx WITHOUT blocking this process (the proxy runs here). */
function runChild(script: string, args: string[], onLine?: (line: string) => void) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, ["--import", "tsx", join(here, "test-support", script), ...args], { cwd: join(here, "..") });
    let out = "";
    let err = "";
    const timer = setTimeout(() => p.kill(), 300_000); // a starved local host needs minutes to start tsx
    p.stdout.on("data", (d: Buffer) => {
      const text = d.toString();
      out += text;
      if (onLine) for (const line of text.split(/\r?\n/)) if (line) onLine(line);
    });
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, out, err });
    });
  });
}

async function until(cond: () => boolean | Promise<boolean>, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(25);
  }
  assert.fail(`timed out waiting for: ${what}`);
}

describe("U-28 fault injection on real PostgreSQL", { skip }, () => {
  let direct: postgres.Sql;
  let proxy: FaultProxy;

  before(async () => {
    direct = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    const [m] = await direct`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
    assert.ok(m?.m, "refusing: not the local development database (marker table missing)");
    const u = new URL(URL_);
    proxy = new FaultProxy(u.hostname, Number(u.port || 5432));
    await proxy.start();
  });

  after(async () => {
    await proxy?.stop();
    if (direct) {
      await direct`DELETE FROM event_outbox WHERE topic LIKE ${PREFIX + "%"}`.catch(() => undefined);
      await direct.end({ timeout: 2 });
    }
  });

  describe("the postgres.js type-lookup rejection", () => {
    const child = (fetchTypes: boolean, handler: boolean) =>
      runChild("type-fetch-child.ts", [proxy.urlFor(URL_), fetchTypes ? "1" : "0", handler ? "1" : "0"]);

    test("without a handler, a connection lost during the lookup ends the process (the U-28 failure)", async () => {
      proxy.mode = "killOnTypeFetch";
      const before = proxy.killedOnTypeFetch;
      const r = await child(true, false);
      proxy.mode = "pass";
      assert.ok(proxy.killedOnTypeFetch > before, "the lookup was sent and cut");
      assert.notEqual(r.status, 0, `process should have died:\n${r.out}\n${r.err}`);
      assert.ok(!r.out.includes("SURVIVED"), r.out);
      assert.match(r.err, /CONNECTION_CLOSED|ECONNRESET/, r.err.slice(0, 2_000));
    });

    test("with the safety net, the same rejection is logged as transient and the process keeps running", async () => {
      proxy.mode = "killOnTypeFetch";
      const r = await child(true, true);
      proxy.mode = "pass";
      assert.equal(r.status, 0, `${r.out}\n${r.err}`);
      assert.ok(r.out.includes("SURVIVED"), r.out);
      assert.match(r.out, /SAFETY-WARN.*unhandled transient database rejection/);
      assert.ok(!r.out.includes("SAFETY-ERROR"), r.out);
    });

    test("with fetch_types off (the workers' setting) the lookup is never sent and the query succeeds", async () => {
      proxy.mode = "killOnTypeFetch";
      const before = proxy.killedOnTypeFetch;
      const r = await child(false, false);
      proxy.mode = "pass";
      assert.equal(proxy.killedOnTypeFetch, before, "no type lookup on the wire");
      assert.equal(r.status, 0, `${r.out}\n${r.err}`);
      assert.match(r.out, /QUERY ok 1/);
      assert.ok(r.out.includes("SURVIVED"));
    });
  });

  describe("a connection dropped inside a transaction", () => {
    const dropMidTransaction = (mode: "begin" | "helper") =>
      runChild("tx-drop-child.ts", [proxy.urlFor(URL_), mode], (line) => {
        if (line === "IN-TX") setTimeout(() => proxy.killAll(), 200);
      });

    // Unpatched 3.4.9 writes ROLLBACK to the dead socket here and exits with
    // "UNCAUGHT TypeError Cannot read properties of null (reading 'write')" (U-31).
    test("postgres.js sql.begin() with the U-31 patch: CONNECTION_CLOSED to the caller, nothing uncaught, the pool recovers", async () => {
      proxy.mode = "pass";
      const r = await dropMidTransaction("begin");
      const all = r.out + r.err;
      assert.match(r.out, /IN-TX/, all);
      assert.ok(!r.out.includes("UNCAUGHT"), `uncaught exception (is postgres.js patched? run scripts/patches/apply-postgres-js-patch.mjs):\n${all}`);
      assert.match(r.out, /TX failed (CONNECTION_CLOSED|ECONNRESET)/, all);
      assert.match(r.out, /AFTER ok 2/, all);
      assert.equal(r.status, 0, all);
    });

    test("inTransaction(): the error is returned, nothing is written to the dead connection, the pool recovers", async () => {
      proxy.mode = "pass";
      const r = await dropMidTransaction("helper");
      assert.match(r.out, /IN-TX/, r.out + r.err);
      assert.ok(!r.out.includes("UNCAUGHT"), r.out);
      assert.match(r.out, /TX failed (CONNECTION_CLOSED|ECONNRESET)/, r.out);
      assert.match(r.out, /AFTER ok 2/, r.out);
      assert.equal(r.status, 0, r.out + r.err);
    });
  });

  test("poll loop: refused, recovered, stalled, terminated, restarted — every event delivered", async () => {
    const opts = { batchSize: 10, maxAgeMs: 3_600_000, maxAttempts: 1_000, topicPrefix: PREFIX, budgetMs: 10_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000 };
    const add = async (name: string) => {
      const [r] = await direct`INSERT INTO event_outbox (topic, payload) VALUES (${PREFIX + name}, ${direct.json({ synthetic: true })}) RETURNING id`;
      return Number(r!.id);
    };
    const published = async (ids: number[]) => {
      const rows = await direct`SELECT count(*)::int AS n FROM event_outbox WHERE id IN ${direct(ids)} AND published_at IS NOT NULL`;
      return rows[0]!.n === ids.length;
    };
    const proxied = () =>
      postgres(proxy.urlFor(URL_), { max: 2, fetch_types: false, connect_timeout: 2, prepare: false, idle_timeout: 5, onnotice: () => undefined, connection: { application_name: RUN } });

    let sql = proxied();
    const deliveries = new Map<number, number>();
    const errors: unknown[] = [];
    let stalls = 0;
    let abandoned = 0;
    const loop = new PollLoop(
      async () => {
        try {
          await processOutboxBatch(sql, async (row: OutboxRow) => {
            deliveries.set(Number(row.id), (deliveries.get(Number(row.id)) ?? 0) + 1);
            return true;
          }, opts);
        } catch (e) {
          errors.push(e);
          throw e;
        }
      },
      {
        intervalMs: 20,
        maxBackoffMs: 200,
        batchDeadlineMs: 1_500,
        settleGraceMs: 3_000,
        log: { info: () => undefined, warn: () => undefined, error: () => undefined },
        onStall: async () => {
          stalls++;
          const old = sql;
          sql = proxied();
          await old.end({ timeout: 0 }).catch(() => undefined);
        },
        onAbandon: () => abandoned++,
      },
    );

    // Refused: the database port is closed.
    await proxy.stop();
    const e1 = await add("refused");
    const running = loop.start();
    await until(() => loop.consecutiveFailures >= 3, 60_000, "three refused batches");
    assert.ok(errors.every(isTransientDatabaseError), `refusals are transient: ${errors.map((e) => (e as { code?: string }).code)}`);
    assert.equal(deliveries.size, 0);

    // Restarted: the port opens again; the loop recovers by itself.
    await proxy.start();
    // postgres.js backs off its own reconnects (up to 20 s after repeated refusals).
    await until(() => published([e1]), 60_000, "event delivered after the restart");
    assert.equal(loop.consecutiveFailures, 0);

    // Stalled: connections stay open but nothing comes back.
    proxy.mode = "blackhole";
    const e2 = await add("stalled");
    await until(() => stalls >= 1, 60_000, "a missed deadline");
    proxy.mode = "pass";
    await until(() => published([e2]), 60_000, "event delivered after the stall");

    // Terminated: every open connection is dropped mid-life.
    const e3 = await add("terminated");
    proxy.killAll();
    await until(() => published([e3]), 60_000, "event delivered after termination");

    // Server-side termination of the worker's backends (admin shutdown, 57P01).
    await direct`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${RUN} AND pid <> pg_backend_pid()`;
    const e4 = await add("pg-terminated");
    await until(() => published([e4]), 60_000, "event delivered after pg_terminate_backend");

    assert.equal(await loop.stop(5_000), true);
    await running;
    await sql.end({ timeout: 1 }).catch(() => undefined);

    assert.equal(abandoned, 0);
    for (const id of [e1, e2, e3, e4]) assert.ok((deliveries.get(id) ?? 0) >= 1, `event ${id} delivered`);
    assert.ok(errors.every((e) => isTransientDatabaseError(e) || (e as Error).name === "DeadlineExceededError"), "only transient failures");
  });
});
