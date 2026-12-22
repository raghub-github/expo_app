/**
 * The payment reconcile sweep shared by the in-process legacy tick and the
 * payment-worker's POST /v1/internal/payments/reconcile. Runs without Redis and
 * without a database: sweeps are injected.
 */
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

// Never a shared Redis: unit tests run without one; the concurrency test runs
// only against REDIS_INTEGRATION_URL (a local server) under a unique key prefix.
const INTEGRATION_URL = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
if (INTEGRATION_URL && !/^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/.test(INTEGRATION_URL)) {
  throw new Error("REDIS_INTEGRATION_URL must be a local Redis");
}
delete process.env.REDIS_URL;
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = "postgres://user:password@localhost:5432/testdb";

const { PAYMENT_RECONCILER_LOCK, paymentReconcilerLockTtlMs, runAllPaymentReconcilers, runAllPaymentReconcilersLocked } =
  await import("./reconcile-all.js");

type Logged = { label: string | undefined; err: unknown };
function makeLog() {
  const errors: Logged[] = [];
  return { errors, log: { error: (obj: unknown, label?: string) => errors.push({ label, err: (obj as { err?: unknown })?.err }) } };
}

const savedNodeEnv = process.env.NODE_ENV;
beforeEach(() => {
  delete process.env.REDIS_URL;
  delete process.env.REDIS_LOCK_FALLBACK;
  delete process.env.REDIS_OPTIONAL;
});
afterEach(() => {
  if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = savedNodeEnv;
});

test("the lock key and TTL are unchanged from the legacy tick", () => {
  assert.equal(PAYMENT_RECONCILER_LOCK, "tick:payment-reconciler");
  assert.equal(paymentReconcilerLockTtlMs(15), 60_000, "at least 60 s");
  assert.equal(paymentReconcilerLockTtlMs(60), 120_000, "two intervals");
});

test("sweeps run sequentially in order; a failing sweep is logged and the rest still run", async () => {
  const order: string[] = [];
  let active = 0;
  let maxActive = 0;
  const sweep = (name: string, fail = false) =>
    [
      name,
      async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(name);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        if (fail) throw new Error(`${name} failed`);
      },
    ] as const;
  const { log, errors } = makeLog();
  await runAllPaymentReconcilers(log, [sweep("a"), sweep("b", true), sweep("c")]);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(maxActive, 1, "never two flows at once");
  assert.equal(errors.length, 1);
  assert.equal(errors[0]!.label, "b");
  assert.match(String((errors[0]!.err as Error).message), /b failed/);
});

test("two concurrent triggers (legacy tick + worker route): exactly one sweep runs (real Redis)", { skip: INTEGRATION_URL ? false : "REDIS_INTEGRATION_URL not set" }, async () => {
  process.env.REDIS_URL = INTEGRATION_URL;
  process.env.REDIS_KEY_PREFIX = `it-reconcile-${process.pid}-${Date.now()}`;
  process.env.REDIS_OPTIONAL = "false";
  const { closeRedis, ensureRedisConnected, getRedis } = await import("@gatimitra/redis");
  let release: () => void = () => undefined;
  try {
    // A long-lived client is already connected in production; open it first so
    // connection setup is not part of the race.
    await ensureRedisConnected(getRedis());
    let runs = 0;
    const gate = new Promise<void>((r) => (release = r));
    const sweeps = [["slow", async () => { runs++; await gate; }]] as const;
    const { log } = makeLog();
    const first = runAllPaymentReconcilersLocked(log, 60, sweeps);
    await new Promise((r) => setImmediate(r));
    const secondOrHung = await Promise.race([
      runAllPaymentReconcilersLocked(log, 60, sweeps),
      new Promise<"hung">((r) => setTimeout(() => r("hung"), 1_000).unref()),
    ]);
    release();
    assert.notEqual(secondOrHung, "hung", "the second trigger ran a sweep instead of skipping");
    const second = secondOrHung as Exclude<typeof secondOrHung, "hung">;
    assert.equal(second.ran, false);
    assert.equal(second.ran === false && second.outcome, "held");
    const firstRun = await first;
    // "unavailable" here means the lock command missed its deadline: the sweep is
    // skipped (never run without the lock), so this is zero runs, not two.
    assert.equal(firstRun.ran, true, `first trigger did not run (outcome ${firstRun.outcome})`);
    assert.equal(runs, 1);
    // The lock is released afterwards: the next interval runs again.
    const third = await runAllPaymentReconcilersLocked(log, 60, sweeps);
    assert.equal(third.ran, true, `next interval did not run (outcome ${third.outcome})`);
    assert.equal(runs, 2);
  } finally {
    // Always close: an open client keeps this file's process alive and hangs the whole run.
    release();
    await closeRedis();
    delete process.env.REDIS_KEY_PREFIX;
  }
});

test("development without Redis (optional mode): the money sweep is skipped too, never run locally", async () => {
  process.env.NODE_ENV = "development";
  let runs = 0;
  const { log } = makeLog();
  const r = await runAllPaymentReconcilersLocked(log, 60, [["x", async () => { runs++; }]]);
  assert.equal(r.ran, false);
  assert.equal(r.ran === false && r.outcome, "unavailable");
  assert.equal(runs, 0);
});

test("production without Redis: the sweep is skipped, never run without the lock", async () => {
  process.env.NODE_ENV = "production";
  let runs = 0;
  const { log } = makeLog();
  const r = await runAllPaymentReconcilersLocked(log, 60, [["x", async () => { runs++; }]]);
  assert.equal(r.ran, false);
  assert.equal(r.ran === false && r.outcome, "unavailable");
  assert.equal(runs, 0);
});

test("the local-fallback switch does not apply to the money path", async () => {
  process.env.NODE_ENV = "production";
  process.env.REDIS_LOCK_FALLBACK = "local";
  let runs = 0;
  const { log } = makeLog();
  const r = await runAllPaymentReconcilersLocked(log, 60, [["x", async () => { runs++; }]]);
  assert.equal(r.ran, false);
  assert.equal(runs, 0);
});
