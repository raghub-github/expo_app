/**
 * Child process for multi-process integration tests: runs the real
 * @gatimitra/redis code with its own module state (L1, single-flight, breaker,
 * connections), exactly like a separate backend instance.
 *
 * The "database" the loaders read is a plain Redis string the parent controls
 * (`srcKey`), read through a separate raw connection, and every load is counted
 * in `${srcKey}:loads` so the parent can count loads across processes.
 */
import { Redis } from "ioredis";
import * as R from "../src/index.js";
import { l1Get } from "../src/l1.js";
import { breakerState } from "../src/breaker.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const db = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: 1, lazyConnect: true });
let dbUrl = process.env.REDIS_URL as string;
let dbClient: Redis = db;
const localLoads = new Map<string, number>();

function source(): Redis {
  return dbClient;
}

async function load(key: string, srcKey: string, delayMs: number): Promise<{ v: string; pid: number } | null> {
  localLoads.set(key, (localLoads.get(key) ?? 0) + 1);
  let v: string | null = null;
  try {
    await source().incr(`${srcKey}:loads`);
    v = await source().get(srcKey);
  } catch {
    v = "db-fallback"; // the "database" is the same server in the failure suite
  }
  if (delayMs > 0) await sleep(delayMs);
  return v == null ? null : { v, pid: process.pid };
}

type Args = Record<string, any>;

const ops: Record<string, (a: Args) => Promise<unknown>> = {
  /** Use a different server as the loaders' "database" (failure suite: keep the DB up while Redis fails). */
  async setSource({ url }) {
    if (url !== dbUrl) {
      dbClient = new Redis(url, { maxRetriesPerRequest: 1, lazyConnect: true });
      dbUrl = url;
    }
    return true;
  },

  async getOrLoad({ key, srcKey, n = 1, ttlSec = 60, l1TtlMs, delayMs = 0, flush = true }) {
    const before = localLoads.get(key) ?? 0;
    const started = Date.now();
    const results = await Promise.all(
      Array.from({ length: n }, () =>
        R.getOrLoad(key, () => load(key, srcKey, delayMs), { ttlSec, l1TtlMs, family: "it" }).then(
          (r) => (r ? r.v : null),
          (e: Error) => `error:${e.message}`,
        ),
      ),
    );
    if (flush) await R.flushCacheWrites();
    return { values: results, loads: (localLoads.get(key) ?? 0) - before, ms: Date.now() - started };
  },

  async invalidate({ keys }) {
    await R.invalidateCached(keys);
    return true;
  },

  async startListener() {
    R.startInvalidationListener();
    return true;
  },

  async l1({ key }) {
    const h = l1Get(key);
    return h.hit ? { hit: true, value: (h.value as { v?: string } | null)?.v ?? null } : { hit: false };
  },

  /** Repeatedly take one lock; count overlaps observed through a shared counter. */
  async lockLoop({ lockKey, insideKey, iterations, holdMs, ttlMs }) {
    let ran = 0;
    let held = 0;
    let unavailable = 0;
    let overlaps = 0;
    for (let i = 0; i < iterations; i++) {
      const r = await R.withLockOutcome(lockKey, ttlMs, async () => {
        const inside = await source().incr(insideKey);
        if (inside > 1) overlaps++;
        await sleep(holdMs);
        await source().decr(insideKey);
      });
      if (r.ran) ran++;
      else if (r.outcome === "held") held++;
      else unavailable++;
      await sleep(Math.floor(Math.random() * 3));
    }
    return { ran, held, unavailable, overlaps };
  },

  /** Take the lock and keep the work running for holdMs (the TTL may expire meanwhile). */
  async holdLock({ lockKey, ttlMs, holdMs }) {
    const r = await R.withLockOutcome(lockKey, ttlMs, async () => {
      await sleep(holdMs);
      return true;
    });
    return { ran: r.ran, outcome: r.outcome };
  },

  async limiter({ attempts }) {
    return Promise.all(
      (attempts as R.LimitCheck[]).map((a) =>
        R.checkAndRecordLimits(a).then(
          (r) => (r.allowed ? "allowed" : `blocked:${r.blockedBy}`),
          (e: Error) => `error:${e.message}`,
        ),
      ),
    );
  },

  async flush() {
    await R.flushCacheWrites();
    return true;
  },

  async stats() {
    return { stats: R.getRedisStats(), breaker: breakerState(), health: R.redisHealth().connections };
  },

  async exit() {
    setTimeout(() => process.exit(0), 20);
    await Promise.race([
      (async () => {
        await R.stopInvalidationListener();
        await R.closeRedis();
      })(),
      sleep(1_000),
    ]);
    db.disconnect();
    if (dbClient !== db) dbClient.disconnect();
    return true;
  },
};

process.on("message", async (m: { id: number; op: string; args?: Args }) => {
  const fn = ops[m.op];
  try {
    if (!fn) throw new Error(`unknown op ${m.op}`);
    const result = await fn(m.args ?? {});
    process.send?.({ id: m.id, ok: true, result });
  } catch (e) {
    process.send?.({ id: m.id, ok: false, error: String((e as Error)?.message ?? e) });
  }
});

process.send?.({ ready: true });
