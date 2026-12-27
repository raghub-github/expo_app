/**
 * BullMQ on real Redis 8 — job processing, delay, retries, de-duplication,
 * repeatable re-assertion and heartbeat activity. Runs against
 * REDIS_INTEGRATION_URL (local server, dedicated DB); skipped when unset.
 * Queue names are unique per run and obliterated afterwards.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { integrationUrl, RUN_ID, sleep, usePackageEnv, waitFor } from "../../redis/integration/harness.js";

const URL = integrationUrl();
const skip = URL ? false : "REDIS_INTEGRATION_URL not set";
const quiet = { info() {}, warn() {}, error() {} };

describe("BullMQ on real Redis", { skip }, () => {
  let Q: typeof import("../src/index.js");
  const name = `it-${RUN_ID}-jobs`;
  const repeatName = `it-${RUN_ID}-repeat`;
  const healthFile = path.join(mkdtempSync(path.join(tmpdir(), "gm-hb-")), "worker-health.json");
  const seen = new Map<string, number[]>();
  let conn: Redis;

  before(async () => {
    usePackageEnv(URL, { WORKER_HEALTH_FILE: healthFile });
    Q = await import("../src/index.js");
    conn = new Redis(URL, { maxRetriesPerRequest: null });
    Q.runWorker(name as never, async (job) => {
      const d = job.data as { kind: string; failTimes?: number; holdMs?: number };
      const id = String(job.id);
      seen.set(id, [...(seen.get(id) ?? []), Date.now()]);
      if (d.kind === "fail" && job.attemptsMade < (d.failTimes ?? 0)) throw new Error(`planned failure ${job.attemptsMade + 1}`);
      if (d.holdMs) await sleep(d.holdMs);
    }, { concurrency: 4, log: quiet });
  });
  after(async () => {
    await Q.gracefulShutdownAllWorkers(3_000, quiet);
    await Q.closeAllQueues();
    for (const n of [name, repeatName]) {
      const q = new Queue(n, { connection: conn });
      await q.obliterate({ force: true }).catch(() => undefined);
      await q.close();
    }
    conn.disconnect();
  });

  const add = (data: Record<string, unknown>, opts: Record<string, unknown> = {}) =>
    Q.enqueue(name as never, data as never, { removeOnComplete: false, ...opts });

  test("a job is processed and the heartbeat shows workers, connection and last completion", async () => {
    const { id } = await add({ kind: "ok" });
    await waitFor(() => seen.has(String(id)), 10_000);
    assert.equal(await Q.writeWorkerHeartbeat(), true);
    const hb = JSON.parse(readFileSync(healthFile, "utf8"));
    assert.ok(hb.workers >= 1);
    assert.match(hb.redis, /ready/);
    assert.ok(hb.lastCompletedAt > 0);
    assert.equal(hb.active, 0);
  });

  test("a delayed job does not run before its delay", async () => {
    const t0 = Date.now();
    const { id } = await add({ kind: "ok" }, { delay: 600 });
    await waitFor(() => seen.has(String(id)), 10_000);
    const ranAfter = (seen.get(String(id)) as number[])[0] - t0;
    console.log(`[measure] delay 600 ms → ran after ${ranAfter} ms`);
    assert.ok(ranAfter >= 590, `${ranAfter}`);
  });

  test("retries: two planned failures, third attempt succeeds", async () => {
    const { id } = await add({ kind: "fail", failTimes: 2 }, { attempts: 3, backoff: { type: "fixed", delay: 50 } });
    const q = new Queue(name, { connection: conn });
    await waitFor(async () => (await q.getJobState(String(id))) === "completed", 10_000, 25);
    assert.equal(seen.get(String(id))?.length, 3);
    await q.close();
  });

  test("retries exhausted: the job ends in the failed set (dead-letter), not lost", async () => {
    const { id } = await add({ kind: "fail", failTimes: 9 }, { attempts: 3, backoff: { type: "fixed", delay: 30 } });
    const q = new Queue(name, { connection: conn });
    await waitFor(async () => (await q.getJobState(String(id))) === "failed", 10_000, 25);
    const job = await q.getJob(String(id));
    assert.equal(job?.attemptsMade, 3);
    assert.match(String(job?.failedReason), /planned failure 3/);
    await q.close();
  });

  test("the same jobId enqueued twice runs once (idempotent enqueue)", async () => {
    const jobId = `dup-${RUN_ID}`;
    await add({ kind: "ok" }, { jobId });
    await add({ kind: "ok" }, { jobId });
    await waitFor(() => seen.has(jobId), 10_000);
    await sleep(300);
    assert.equal(seen.get(jobId)?.length, 1);
  });

  test("heartbeat shows an in-flight job's age (alive-but-stuck is visible)", async () => {
    const { id } = await add({ kind: "ok", holdMs: 800 });
    await waitFor(() => seen.has(String(id)), 10_000);
    await sleep(300);
    await Q.writeWorkerHeartbeat();
    const hb = JSON.parse(readFileSync(healthFile, "utf8"));
    assert.ok(hb.active >= 1, JSON.stringify(hb));
    assert.ok(hb.oldestActiveMs >= 250, JSON.stringify(hb));
  });

  test("re-asserting a repeatable schedule is idempotent (one schedule, one pending run)", async () => {
    const stop = Q.keepRepeatingScheduled(repeatName as never, { scheduled: true } as never, { every: 60_000 }, { reassertMs: 100, log: quiet });
    await sleep(450); // ≥ 4 re-assertions
    stop();
    const q = new Queue(repeatName, { connection: conn });
    assert.equal((await q.getRepeatableJobs()).length, 1);
    assert.equal(await q.getDelayedCount(), 1);
    await q.close();
  });
});
