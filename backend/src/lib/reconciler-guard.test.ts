import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";

// The code under test unrefs its timers (they must never hold a server process
// open). A test process has nothing else keeping its event loop alive, so on
// some Node versions (CI: 22.24) the loop drains while a test still awaits such
// a timer and node:test cancels it ("Promise resolution is still pending but the
// event loop has already resolved"). Hold the loop open for this file's tests,
// as a server's listening socket does.
const keepAlive = setInterval(() => undefined, 60_000);
after(() => clearInterval(keepAlive));

function mockDb(t: TestContext) {
  const inserts: unknown[][] = [];
  const sqlFn = async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    inserts.push(values);
    return [];
  };
  t.mock.module("../db/client.js", { namedExports: { getSql: () => sqlFn, getDb: () => ({}) } });
  return { inserts };
}

test("a hung run is released at the deadline so the next tick can run", async (t) => {
  mockDb(t);
  const { withRunDeadline, ReconcilerDeadlineError } = await import(`./reconciler-guard.js?a=${Math.random()}`);
  const started = Date.now();
  await assert.rejects(
    withRunDeadline("test", 50, () => new Promise(() => undefined)), // never settles
    (e: unknown) => e instanceof ReconcilerDeadlineError
  );
  assert.ok(Date.now() - started < 1000);
});

test("a run that finishes in time returns its value", async (t) => {
  mockDb(t);
  const { withRunDeadline } = await import(`./reconciler-guard.js?b=${Math.random()}`);
  assert.equal(await withRunDeadline("test", 1000, async () => 42), 42);
});

test("the same failure for the same order is recorded once per hour", async (t) => {
  const db = mockDb(t);
  const { recordReconcilerFailure } = await import(`./reconciler-guard.js?c=${Math.random()}`);
  const f = { eventType: "PARCEL_SETTLEMENT_RETRY_FAILED", orderId: "GM1", message: "boom" };
  await recordReconcilerFailure(f);
  await recordReconcilerFailure(f);
  await recordReconcilerFailure(f);
  assert.equal(db.inserts.length, 1);
  await recordReconcilerFailure({ ...f, message: "different" });
  await recordReconcilerFailure({ ...f, orderId: "GM2" });
  assert.equal(db.inserts.length, 3, "a new message or another order is recorded");
  assert.equal(db.inserts[0]![0], "PARCEL_SETTLEMENT_RETRY_FAILED");
  assert.equal(db.inserts[0]![1], "GM1");
});

test("source defaults to 'reconciler' and is kept apart per source", async (t) => {
  const db = mockDb(t);
  const { recordReconcilerFailure } = await import(`./reconciler-guard.js?e=${Math.random()}`);
  const f = { eventType: "SAME", orderId: "GM9", message: "m" };
  await recordReconcilerFailure(f);
  await recordReconcilerFailure({ ...f, source: "rider_earning" });
  await recordReconcilerFailure({ ...f, source: "rider_earning" });
  assert.equal(db.inserts.length, 2, "one record per source; the repeat is deduplicated");
  assert.equal(db.inserts[0]!.at(-1), "reconciler");
  assert.equal(db.inserts[1]!.at(-1), "rider_earning");
});

test("recording never throws, even when the database is down", async (t) => {
  t.mock.module("../db/client.js", {
    namedExports: {
      getSql: () => async () => {
        throw new Error("db down");
      },
      getDb: () => ({}),
    },
  });
  const { recordReconcilerFailure } = await import(`./reconciler-guard.js?d=${Math.random()}`);
  await recordReconcilerFailure({ eventType: "X", orderId: null, message: "m" });
});
