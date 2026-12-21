/**
 * Geo resolver benchmark: what one customer geo lookup costs in database
 * statements and latency, with and without the geo-refs cache
 * (src/modules/billing/geoRefsCache.ts).
 *
 *   resolveGeoLocation  refs + the 12 geo-bound offer/coupon lookups
 *   resolveGeoRefs      refs only (serviceability, home layouts)
 *   geoServices         resolveGeoServiceAvailability (GET /v1/geo/services)
 *
 * Each is measured with GEO_REFS_CACHE=off (the database every time, which is
 * what every call cost before the cache) and with the cache on (in-process
 * L1). The geo refs are never stored in Redis: with REDIS_INTEGRATION_URL
 * (and REDIS_CACHE_ENABLED=true) the bench checks that the lookup sends no
 * Redis command and what an L1 miss costs then; with BENCH_REDIS_DOWN=1 the
 * same against a Redis that is configured but not reachable.
 *
 * Local development database + local Redis only. The geo hierarchy (one state,
 * region, district, division, post office and pincode) is synthetic and
 * removed afterwards; the bench refuses to run if the state it would create
 * already exists.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   REDIS_INTEGRATION_URL=redis://127.0.0.1:6380/9 \
 *   node --import tsx/esm test-support/geo-bench.ts [iterations]
 *
 * Statements are counted from pg_stat_database (xact_commit + xact_rollback;
 * a lookup against a function missing locally fails and counts as a
 * rollback). Counters flush about every 10 s, so each reading waits 11 s.
 */
const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const REDIS_DOWN = process.env.BENCH_REDIS_DOWN === "1";
const REDIS = REDIS_DOWN ? "redis://127.0.0.1:6399/9" : (process.env.REDIS_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
const LOCAL_REDIS = /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");
if (REDIS && !LOCAL_REDIS.test(REDIS)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");

const ITER = Math.max(20, Number(process.argv[2] ?? 200));
const RUN = `gb${Date.now().toString(36)}`;

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_") && k !== "REDIS_INTEGRATION_URL") delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  MAPBOX_ACCESS_TOKEN: "",
  REDIS_KEY_PREFIX: `bench:${RUN}:`,
});
if (REDIS) Object.assign(process.env, { REDIS_URL: REDIS, REDIS_OPTIONAL: REDIS_DOWN ? "true" : "false" });

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const marker = await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
if (!marker[0]?.m) throw new Error("refusing: not the local development database");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const fmt = (xs: number[]) =>
  `p50 ${pct(xs, 50).toFixed(3)} ms  p95 ${pct(xs, 95).toFixed(3)} ms  p99 ${pct(xs, 99).toFixed(3)} ms`;
async function statements(): Promise<number> {
  await new Promise((r) => setTimeout(r, 11_000));
  await admin`SELECT pg_stat_clear_snapshot()`;
  const [r] = await admin`SELECT (xact_commit + xact_rollback)::bigint AS n FROM pg_stat_database WHERE datname = current_database()`;
  return Number(r!.n);
}

// Synthetic hierarchy. PIN prefix 70 maps to West Bengal (pincodePrefixToState.ts),
// so the prefix lookup finds the state by its first variant, as it does in production.
const STATE = "West Bengal";
const PIN = "700001";
const clash = await admin`SELECT
  (SELECT count(*) FROM states WHERE LOWER(TRIM(name)) = LOWER(${STATE}))::int AS s,
  (SELECT count(*) FROM pincodes WHERE pincode = ${PIN})::int AS p`;
if (clash[0]!.s || clash[0]!.p) throw new Error("refusing: the synthetic state or pincode already exists in this database");
const [st] = await admin`INSERT INTO states (name) VALUES (${STATE}) RETURNING id`;
const [rg] = await admin`INSERT INTO regions (state_id, name) VALUES (${st!.id}, ${`R ${RUN}`}) RETURNING id`;
const [di] = await admin`INSERT INTO districts (region_id, name) VALUES (${rg!.id}, ${`D ${RUN}`}) RETURNING id`;
const [dv] = await admin`INSERT INTO divisions (district_id, name) VALUES (${di!.id}, ${`V ${RUN}`}) RETURNING id`;
const [po] = await admin`INSERT INTO post_offices (division_id, name) VALUES (${dv!.id}, ${`P ${RUN}`}) RETURNING id`;
const [pc] = await admin`INSERT INTO pincodes (pincode) VALUES (${PIN}) RETURNING id`;
await admin`INSERT INTO pincode_post_offices (pincode_id, post_office_id) VALUES (${pc!.id}, ${po!.id})`;

const R = await import("../src/modules/billing/geoLocationResolver.js");
const G = await import("../src/modules/geo/geoServiceAvailability.service.js");
const redis = await import("@gatimitra/redis");
const INPUT = { livePincode: PIN, liveState: STATE };

type Mode = "location" | "refs" | "geoServices";
async function call(mode: Mode): Promise<void> {
  if (mode === "location") {
    const r = await R.resolveGeoLocation(INPUT);
    if (r.refs?.state !== st!.id || r.refs?.pincode !== pc!.id) throw new Error("wrong refs");
  } else if (mode === "refs") {
    const r = await R.resolveGeoRefs(INPUT);
    if (r.refs?.state !== st!.id || r.refs?.post_office !== po!.id) throw new Error("wrong refs");
  } else {
    await G.resolveGeoServiceAvailability({ pincode: PIN, state: STATE });
  }
}

async function measure(mode: Mode, opts: { dropL1?: boolean } = {}) {
  const lat: number[] = [];
  const s0 = await statements();
  for (let i = 0; i < ITER; i++) {
    if (opts.dropL1) await redis.invalidateL1Prefix("geo:refs:");
    const t0 = performance.now();
    await call(mode);
    lat.push(performance.now() - t0);
  }
  const s1 = await statements();
  // Two of the counted transactions are the bench's own readings.
  return { latency: fmt(lat), statementsPerCall: ((s1 - s0 - 2) / ITER).toFixed(2) };
}

const results: Record<string, unknown> = { iterations: ITER, redis: REDIS_DOWN ? "configured, unreachable" : REDIS ? "local" : "none" };
try {
  for (let i = 0; i < 20; i++) await call("location"); // warm pools and JIT

  if (!REDIS_DOWN) {
    process.env.GEO_REFS_CACHE = "off";
    results.cacheOff = {
      resolveGeoLocation: await measure("location"),
      resolveGeoRefs: await measure("refs"),
      geoServices: await measure("geoServices"),
    };
    process.env.GEO_REFS_CACHE = "on";
    await redis.invalidateL1Prefix("geo:refs:");
    results.cacheL1 = {
      resolveGeoLocation: await measure("location"),
      resolveGeoRefs: await measure("refs"),
      geoServices: await measure("geoServices"),
    };
  }

  if (REDIS) {
    process.env.REDIS_CACHE_ENABLED = "true";
    const client = redis.getRedis();
    if (client && !REDIS_DOWN) await redis.ensureRedisConnected(client);
    await redis.invalidateL1Prefix("geo:refs:");
    await call("refs");
    await redis.flushCacheWrites();
    const before = redis.getRedisStats();
    const key = REDIS_DOWN ? "redisDown_L1DroppedEveryCall" : "redisOn_L1DroppedEveryCall";
    results[key] = { resolveGeoRefs: await measure("refs", { dropL1: true }) };
    results[REDIS_DOWN ? "redisDown_L1" : "redisOn_L1"] = { resolveGeoRefs: await measure("refs") };
    const after = redis.getRedisStats();
    results.redisCacheResults = Object.fromEntries(
      Object.keys(after.cache).map((k) => [k, after.cache[k as keyof typeof after.cache] - before.cache[k as keyof typeof before.cache]]),
    );
    results.redisCommandOutcomes = Object.fromEntries(
      Object.keys(after.commands).map((k) => [k, after.commands[k as keyof typeof after.commands] - before.commands[k as keyof typeof before.commands]]),
    );
    if (!REDIS_DOWN) {
      const r = redis.getRedis();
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
  }
} finally {
  await admin`DELETE FROM pincode_post_offices WHERE pincode_id = ${pc!.id}`;
  await admin`DELETE FROM pincodes WHERE id = ${pc!.id}`;
  await admin`DELETE FROM post_offices WHERE id = ${po!.id}`;
  await admin`DELETE FROM divisions WHERE id = ${dv!.id}`;
  await admin`DELETE FROM districts WHERE id = ${di!.id}`;
  await admin`DELETE FROM regions WHERE id = ${rg!.id}`;
  await admin`DELETE FROM states WHERE id = ${st!.id}`;
  await admin.end({ timeout: 2 });
}
console.log(JSON.stringify(results, null, 2));
process.exit(0);

export {}; // a module, for top-level await
