/**
 * Customer store list benchmark (GET /v1/merchants): database statements per
 * request with the per-store card enrichment cache off (the same queries as before
 * the cache existed) and on (warm, within the TTL).
 *
 * Local development database only. The stores (STORES, all FOOD, within 3 km of one
 * point) with menu items, ratings and prep buffers are synthetic and removed
 * afterwards. Supabase REST points at a closed local port (the list does not use it
 * when the database answers).
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   node --import tsx/esm test-support/store-list-bench.ts [iterations] [stores]
 *
 * Statements are counted from pg_stat_database (xact_commit + xact_rollback),
 * read 11 s after each run (idle backends flush their counters every 10 s).
 * Latency here is local and not representative of production.
 */
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");

const ITER = Math.max(5, Number(process.argv[2] ?? 30));
const STORES = Math.max(2, Math.min(60, Number(process.argv[3] ?? 20)));
const RUN = `lb${Date.now().toString(36)}`;
const HOME = { lat: 8.45, lng: 71.2 };

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  SUPABASE_URL: "http://127.0.0.1:9",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  // Long enough that the whole "on" run stays warm; production default is 60 s.
  STORE_LIST_ENRICHMENT_TTL_MS: "600000",
});
delete process.env.STORE_LIST_ENRICHMENT_CACHE;

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const marker = await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
if (!marker[0]?.m) throw new Error("refusing: not the local development database");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
async function statements(): Promise<number> {
  await new Promise((r) => setTimeout(r, 11_000));
  await admin`SELECT pg_stat_clear_snapshot()`;
  const [r] = await admin`SELECT (xact_commit + xact_rollback)::bigint AS n FROM pg_stat_database WHERE datname = current_database()`;
  return Number(r!.n);
}

const [parent] = await admin`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
  VALUES (${`GMLB-${RUN}`}, 'bench', 'bench', ${`+9197${String(Date.now()).slice(-8)}`}) RETURNING id`;
const stores: number[] = [];
const app = Fastify({ logger: false });
try {
  for (let k = 0; k < STORES; k++) {
    const [s] = await admin`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
        latitude, longitude, delivery_radius_km, store_type, onboarding_completed, approval_status, has_customer_visible_menu,
        is_active, is_available, is_accepting_orders)
      VALUES (${`GMLB-${RUN}-${k}`}, ${parent!.id}, ${`bench ${k}`}, 'synthetic', 'Benchcity', 'Benchstate', '700001',
        ${HOME.lat + 0.004 * (k % 6)}, ${HOME.lng + 0.003 * Math.floor(k / 6)}, 8, 'FOOD', TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE)
      RETURNING id`;
    const store = Number(s!.id);
    stores.push(store);
    for (let i = 0; i < 4; i++) {
      await admin`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active,
          preparation_time_minutes, item_image_url)
        VALUES (${store}, ${`${RUN}-${k}-${i}`}, ${`bench dish ${k} ${i}`}, 100, 100, 'APPROVED', TRUE, ${10 + 5 * i},
          ${`https://cdn.example.test/${RUN}/${k}-${i}.webp`})`;
    }
    await admin`INSERT INTO merchant_store_settings (store_id, preparation_buffer_minutes) VALUES (${store}, ${k % 3})`;
    await admin`INSERT INTO merchant_store_ratings (store_id, rating) VALUES (${store}, ${1 + (k % 5)}), (${store}, 5)`;
  }

  const { merchantRoutes } = await import("../src/modules/merchants/merchant.routes.js");
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(merchantRoutes, { prefix: "/v1" });
  await app.ready();
  const url = `/v1/merchants?lat=${HOME.lat}&lng=${HOME.lng}&distanceMode=air&limit=80`;
  let listed = 0;
  const call = async () => {
    const r = await app.inject({ method: "GET", url });
    if (r.statusCode !== 200) throw new Error(`status ${r.statusCode}`);
    listed = (r.json() as { items: unknown[] }).items.length;
  };

  const measure = async (label: string, before: () => void) => {
    before();
    for (let i = 0; i < 5; i++) await call(); // warm pools, JIT and (when on) the cache
    const lat: number[] = [];
    const s0 = await statements();
    for (let i = 0; i < ITER; i++) {
      const t0 = performance.now();
      await call();
      lat.push(performance.now() - t0);
    }
    const s1 = await statements();
    return {
      mode: label,
      statementsPerRequest: ((s1 - s0 - 2) / ITER).toFixed(2),
      latencyLocal: `p50 ${pct(lat, 50).toFixed(2)} ms  p95 ${pct(lat, 95).toFixed(2)} ms`,
    };
  };

  const off = await measure("cache off (as before)", () => {
    process.env.STORE_LIST_ENRICHMENT_CACHE = "off";
  });
  const on = await measure("cache on, warm", () => {
    delete process.env.STORE_LIST_ENRICHMENT_CACHE;
  });
  console.log(JSON.stringify({ iterations: ITER, stores: STORES, storesListed: listed, results: [off, on] }, null, 2));
} finally {
  await app.close().catch(() => undefined);
  if (stores.length) {
    await admin`DELETE FROM merchant_store_ratings WHERE store_id = ANY(${stores}::bigint[])`;
    await admin`DELETE FROM merchant_store_settings WHERE store_id = ANY(${stores}::bigint[])`;
    await admin`DELETE FROM merchant_menu_items WHERE store_id = ANY(${stores}::bigint[])`;
  }
  await admin`DELETE FROM merchant_stores WHERE parent_id = ${parent!.id}`;
  await admin`DELETE FROM merchant_parents WHERE id = ${parent!.id}`;
  await admin.end({ timeout: 2 });
  const { getSql } = await import("../src/db/client.js");
  await getSql().end({ timeout: 2 }).catch(() => undefined);
}
process.exit(0);

export {}; // a module, for top-level await
