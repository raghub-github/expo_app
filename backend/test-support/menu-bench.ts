/**
 * Customer menu benchmark: cold (database every time) vs snapshot in memory vs
 * snapshot from Redis L2, each as version check + menu (what a store open
 * costs). Price inputs (commission, offers, flash sales; menu-price-inputs.ts)
 * are memoised for 2 s per store per instance: "cold" and "snapshotMemory" show
 * the steady state, "priceInputsEveryRequest" the first request of each 2 s
 * window, and "signedIn" adds the per-customer version read. Local development
 * database + local Redis only; the store, categories, items and images are
 * synthetic and removed afterwards.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   REDIS_INTEGRATION_URL=redis://127.0.0.1:6380/9 \
 *   node --import tsx/esm test-support/menu-bench.ts [iterations] [items]
 *
 * Redis failure (L2 on, Redis unavailable; production client settings):
 *   BENCH_REDIS_FAULT=refused  (nothing listens on the Redis port) or
 *   BENCH_REDIS_FAULT=stalled  (a local socket accepts and never replies)
 * with DB_INTEGRATION_URL only. Runs the snapshot with the in-process copy warm
 * (the usual case during an outage) and cleared before every request (worst
 * case), and reports the first 10 latencies separately (before the breaker opens).
 *
 * BENCH_SLOW_MS=500 prints every request slower than that to stderr with its
 * start time and the version/menu split, to line it up with a host-level probe.
 *
 * Statements per request are counted from pg_stat_database.xact_commit
 * (every statement here runs in its own transaction). Since PostgreSQL 15 an
 * idle backend flushes its counters only every 10 s, so each reading waits
 * 11 s; with a shorter wait the counts come out low (a 1.2 s wait gave 0.77
 * statements per request for a path that runs at least one).
 */
const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
let REDIS = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
const FAULT = (process.env.BENCH_REDIS_FAULT ?? "").trim();
const SLOW_MS = Number(process.env.BENCH_SLOW_MS ?? "0") || 0;
let phase = "warmup";
if (FAULT && FAULT !== "refused" && FAULT !== "stalled") throw new Error("BENCH_REDIS_FAULT must be refused or stalled");
if (FAULT && REDIS) throw new Error("BENCH_REDIS_FAULT replaces REDIS_INTEGRATION_URL; set only one");
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
const LOCAL_REDIS = /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");
if (REDIS && !LOCAL_REDIS.test(REDIS)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");

const ITER = Math.max(20, Number(process.argv[2] ?? 300));
const ITEMS = Math.max(1, Number(process.argv[3] ?? 129));
const RUN = `mb${Date.now().toString(36)}`;

let stallServer: import("node:net").Server | null = null;
if (FAULT) {
  const net = await import("node:net");
  const held: import("node:net").Socket[] = [];
  const srv = net.createServer((sock) => {
    sock.on("error", () => undefined);
    held.push(sock); // accept, never reply
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as import("node:net").AddressInfo).port;
  if (FAULT === "refused") await new Promise<void>((r) => srv.close(() => r()));
  else {
    stallServer = srv;
    srv.on("close", () => held.forEach((s) => s.destroy()));
  }
  REDIS = `redis://127.0.0.1:${port}/9`;
}

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_") && k !== "REDIS_INTEGRATION_URL") delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  REDIS_KEY_PREFIX: `bench:${RUN}:`,
});
if (REDIS) Object.assign(process.env, { REDIS_URL: REDIS, REDIS_OPTIONAL: "false" });

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const marker = await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
if (!marker[0]?.m) throw new Error("refusing: not the local development database");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const fmt = (xs: number[]) =>
  `p50 ${pct(xs, 50).toFixed(2)} ms  p95 ${pct(xs, 95).toFixed(2)} ms  p99 ${pct(xs, 99).toFixed(2)} ms`;
async function commits(): Promise<number> {
  await new Promise((r) => setTimeout(r, 11_000));
  await admin`SELECT pg_stat_clear_snapshot()`;
  const [r] = await admin`SELECT xact_commit::bigint AS n FROM pg_stat_database WHERE datname = current_database()`;
  return Number(r!.n);
}

const [p] = await admin`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
  VALUES (${`GMMB-${RUN}`}, 'bench', 'bench', ${`+9196${String(Date.now()).slice(-8)}`}) RETURNING id`;
const publicId = `GMMB-${RUN}`;
const [s] = await admin`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
  VALUES (${publicId}, ${p!.id}, 'bench store', 'synthetic', 'Benchcity', 'Benchstate', '700001') RETURNING id`;
const storePk = Number(s!.id);
const cats: number[] = [];
for (let i = 0; i < 12; i++) {
  const [c] = await admin`INSERT INTO merchant_menu_categories (store_id, category_name, display_order, is_active)
    VALUES (${storePk}, ${`Category ${i}`}, ${i}, TRUE) RETURNING id`;
  cats.push(Number(c!.id));
}
for (let i = 0; i < ITEMS; i++) {
  const [it] = await admin`INSERT INTO merchant_menu_items (store_id, category_id, item_id, item_name, item_description, base_price, selling_price, approval_status, is_active, has_variants)
    VALUES (${storePk}, ${cats[i % cats.length]!}, ${`${RUN}-${i}`}, ${`Bench item ${i}`}, ${"A synthetic dish description for benchmarking. ".repeat(2)}, ${100 + i}, ${90 + i}, 'APPROVED', TRUE, ${i % 3 === 0})
    RETURNING id`;
  if (i % 2 === 0) {
    await admin`INSERT INTO merchant_menu_item_images (menu_item_id, image_url, moderation_status, is_primary)
      VALUES (${it!.id}, ${`https://img.invalid/${RUN}/${i}.webp`}, 'approved', TRUE)`;
  }
}

const M = await import("../src/modules/merchants/merchant.service.js");
const C = await import("../src/modules/merchants/menu-snapshot.cache.js");
// Absent before F-29 was fixed: the same bench then measures the older code.
const P = await import("../src/modules/merchants/menu-price-inputs.js").catch(() => null);
// Synthetic customer id (no row needed): only the flash-redemption lookup uses it.
const CUSTOMER = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);

async function request(useSnapshot: boolean, customerPk: number | null = null): Promise<number> {
  const startedAt = Date.now();
  const t0 = performance.now();
  const v = await M.getMenuVersion(publicId, customerPk);
  const t1 = performance.now();
  const r = await M.getMenuByStoreId(publicId, undefined, customerPk, {
    catalogVersion: useSnapshot ? v!.catalogVersion : null,
  });
  if (r.items.length !== ITEMS) throw new Error(`expected ${ITEMS} items, got ${r.items.length}`);
  const total = performance.now() - t0;
  if (SLOW_MS && total > SLOW_MS) {
    const at = new Date(startedAt).toISOString();
    console.error(JSON.stringify({ slow: phase, at, ms: Math.round(total), versionMs: Math.round(t1 - t0), menuMs: Math.round(total - (t1 - t0)) }));
  }
  return total;
}

const results: Record<string, unknown> = { iterations: ITER, items: ITEMS };
try {
  for (let i = 0; i < 20; i++) await request(false); // warm pools, JIT, commission cache

  let c0 = 0;
  let c1 = 0;
  if (!FAULT) {
  c0 = await commits();
  phase = "cold";
  const cold: number[] = [];
  for (let i = 0; i < ITER; i++) cold.push(await request(false));
  c1 = await commits();
  results.cold = { latency: fmt(cold), statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2) };

  C.__resetMenuSnapshotsForTests();
  await request(true);
  c0 = await commits();
  phase = "snapshotMemory";
  const warm: number[] = [];
  for (let i = 0; i < ITER; i++) warm.push(await request(true));
  c1 = await commits();
  results.snapshotMemory = {
    latency: fmt(warm),
    statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2),
    loads: C.menuSnapshotStats().loads,
    snapshotBytes: C.menuSnapshotStats().bytes,
  };

  if (P) {
    c0 = await commits();
    phase = "priceInputsEveryRequest";
    const priceEvery: number[] = [];
    for (let i = 0; i < ITER; i++) {
      P.__resetMenuPriceInputsForTests();
      priceEvery.push(await request(true));
    }
    c1 = await commits();
    results.priceInputsEveryRequest = { latency: fmt(priceEvery), statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2) };
  }

  c0 = await commits();
  phase = "signedIn";
  const signedIn: number[] = [];
  for (let i = 0; i < ITER; i++) signedIn.push(await request(true, CUSTOMER));
  c1 = await commits();
  results.signedIn = { latency: fmt(signedIn), statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2) };
  }

  if (REDIS) {
    process.env.REDIS_CACHE_ENABLED = "true";
    process.env.MENU_SNAPSHOT_REDIS = "true";
    C.__resetMenuSnapshotsForTests();
    await request(true); // writes the L2 entry
    await new Promise((r) => setTimeout(r, 200));
    if (FAULT) {
      c0 = await commits();
      phase = "redisDown_memoryWarm";
      const warmDown: number[] = [];
      for (let i = 0; i < ITER; i++) warmDown.push(await request(true));
      c1 = await commits();
      results[`redis_${FAULT}_memoryWarm`] = { latency: fmt(warmDown), statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2) };
      c0 = await commits();
    }
    // The reset also zeroes the snapshot stats, so database loads are summed per request.
    let snapshotLoads = 0;
    phase = FAULT ? "redisDown_memoryCleared" : "snapshotRedisL2";
    const l2: number[] = [];
    for (let i = 0; i < ITER; i++) {
      C.__resetMenuSnapshotsForTests(); // force the read through Redis
      l2.push(await request(true));
      snapshotLoads += C.menuSnapshotStats().loads;
    }
    if (FAULT) {
      c1 = await commits();
      results[`redis_${FAULT}_memoryCleared`] = {
        latency: fmt(l2),
        first10Ms: l2.slice(0, 10).map((x) => Number(x.toFixed(1))),
        statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2),
        snapshotDatabaseLoads: snapshotLoads,
      };
    } else {
      results.snapshotRedisL2 = { latency: fmt(l2), snapshotDatabaseLoads: snapshotLoads };
    }
    const { getRedis } = await import("@gatimitra/redis");
    const r = FAULT ? null : getRedis();
    if (r) {
      const keys: string[] = [];
      let cursor = "0";
      do {
        const [next, batch] = await r.scan(cursor, "MATCH", `bench:${RUN}:*`, "COUNT", 200);
        cursor = next;
        keys.push(...batch);
      } while (cursor !== "0");
      let bytes = 0;
      for (const k of keys) bytes += Number((await r.memory("USAGE", k)) ?? 0);
      results.redisKeys = { count: keys.length, memoryUsageBytes: bytes };
      if (keys.length) await r.del(...keys);
    }
  }
} finally {
  await admin`DELETE FROM merchant_menu_items WHERE store_id = ${storePk}`;
  await admin`DELETE FROM merchant_menu_categories WHERE store_id = ${storePk}`;
  await admin`DELETE FROM store_menu_versions WHERE store_id = ${storePk}`;
  await admin`DELETE FROM store_menu_price_versions WHERE store_id = ${storePk}`.catch(() => undefined);
  await admin`DELETE FROM merchant_parents WHERE id = ${p!.id}`;
  await admin.end({ timeout: 2 });
  stallServer?.close();
}
console.log(JSON.stringify(results, null, 2));
process.exit(0);

export {}; // a module, for top-level await
