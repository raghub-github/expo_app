/**
 * BullMQ failure modes on a DISPOSABLE Redis container (no persistence, like
 * the production free plan): killed connections, restart, data loss of
 * pending/delayed jobs and repeatable schedules, and schedule re-assertion.
 * Needs REDIS_IT_DOCKER + REDIS_INTEGRATION_URL; skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  adminClient,
  dockerBin,
  integrationUrl,
  RUN_ID,
  sleep,
  startDisposableRedis,
  usePackageEnv,
  waitFor,
  type Disposable,
} from "../../redis/integration/harness.js";

const skip = integrationUrl() && dockerBin() ? false : "REDIS_IT_DOCKER and REDIS_INTEGRATION_URL required";
const quiet = { info() {}, warn() {}, error() {} };

describe("BullMQ failure modes (disposable, non-persistent Redis)", { skip }, () => {
  let box: Disposable;
  let Q: typeof import("../src/index.js");
  let admin: ReturnType<typeof adminClient>;
  const name = `it-${RUN_ID}-fail`;
  const repeatName = `it-${RUN_ID}-sched`;
  const healthFile = path.join(mkdtempSync(path.join(tmpdir(), "gm-hb-")), "worker-health.json");
  const seen = new Set<string>();
  const statusLog: string[] = [];

  const up = async () => {
    await waitFor(async () => {
      try {
        return (await admin.ping()) === "PONG";
      } catch {
        return false;
      }
    }, 30_000, 100);
  };
  const enqueueEventually = async (data: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
    let id: string | undefined;
    const ms = await waitFor(async () => {
      try {
        id = (await Q.enqueue(name as never, data as never, opts)).id;
        return true;
      } catch {
        return false;
      }
    }, 20_000, 100);
    return { id: String(id), waitedMs: ms };
  };

  before(async () => {
    box = await startDisposableRedis();
    admin = adminClient(box.url);
    usePackageEnv(box.url, { WORKER_HEALTH_FILE: healthFile, REDIS_OPTIONAL: "false" });
    Q = await import("../src/index.js");
    Q.runWorker(name as never, async (job) => {
      seen.add(String(job.id));
    }, { concurrency: 2, log: quiet });
  });
  after(async () => {
    await Q.gracefulShutdownAllWorkers(2_000, quiet).catch(() => undefined);
    await Q.closeAllQueues().catch(() => undefined);
    admin.disconnect();
    box.remove();
  });

  test("killed connections: the worker reconnects and keeps processing; heartbeat keeps beating", async () => {
    const a = await enqueueEventually({ n: 1 });
    await waitFor(() => seen.has(a.id), 10_000);
    await admin.client("KILL", "TYPE", "normal");
    await Q.writeWorkerHeartbeat();
    statusLog.push(JSON.parse(readFileSync(healthFile, "utf8")).redis);
    const b = await enqueueEventually({ n: 2 });
    const t0 = Date.now();
    await waitFor(() => seen.has(b.id), 20_000);
    console.log(`[measure] after CLIENT KILL: enqueue retried for ${b.waitedMs} ms; job processed ${Date.now() - t0} ms later`);
    assert.equal(await Q.writeWorkerHeartbeat(), true);
  });

  test("restart without persistence loses waiting + delayed jobs and the repeatable schedule", async () => {
    const delayed = await enqueueEventually({ n: 3 }, { delay: 60_000 });
    const stop = Q.keepRepeatingScheduled(repeatName as never, { scheduled: true } as never, { every: 60_000 }, { reassertMs: 600_000, log: quiet });
    const conn = new Redis(box.url, { maxRetriesPerRequest: null });
    conn.on("error", () => undefined);
    const sq = new Queue(repeatName, { connection: conn });
    await waitFor(async () => (await sq.getRepeatableJobs()).length === 1, 5_000, 50);
    stop();

    box.docker("restart", "-t", "0", box.name);
    await up();
    const q = new Queue(name, { connection: conn });
    assert.equal(await q.getJob(delayed.id), undefined, "the delayed job was lost with the data");
    await waitFor(async () => {
      try {
        return (await sq.getRepeatableJobs()).length === 0;
      } catch {
        return false;
      }
    }, 5_000, 100);
    console.log("[measure] non-persistent restart: delayed job and repeatable schedule gone (production free plan has no persistence)");

    const c = await enqueueEventually({ n: 4 });
    const t0 = Date.now();
    await waitFor(() => seen.has(c.id), 30_000);
    console.log(`[measure] after restart: new job processed ${Date.now() - t0} ms after enqueue`);
    await q.close();
    await sq.close();
    conn.disconnect();
  });

  test("keepRepeatingScheduled restores a schedule lost in a restart (and one that failed at boot)", async () => {
    const conn = new Redis(box.url, { maxRetriesPerRequest: null });
    conn.on("error", () => undefined);
    const sq = new Queue(`${repeatName}-2`, { connection: conn });
    box.docker("stop", "-t", "0", box.name); // boot with Redis down: the first registration fails
    const stop = Q.keepRepeatingScheduled(`${repeatName}-2` as never, { scheduled: true } as never, { every: 60_000 }, { reassertMs: 300, log: quiet });
    await sleep(700);
    box.docker("start", box.name);
    await up();
    const restoredMs = await waitFor(async () => {
      try {
        return (await sq.getRepeatableJobs()).length === 1;
      } catch {
        return false;
      }
    }, 15_000, 100);
    stop();
    console.log(`[measure] schedule re-registered ${restoredMs} ms after Redis came back`);
    await sq.obliterate({ force: true }).catch(() => undefined);
    await sq.close();
    conn.disconnect();
  });
});
