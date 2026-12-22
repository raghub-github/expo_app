/**
 * Customer location search benchmark: database statements and REST requests per
 * call of merchant.service `search()` with coordinates. Uses only that exported
 * function, so the same file measures older code too.
 *
 * Local development database only. The stores (STORES, half FOOD, half GROCERY,
 * about 1–4 km apart) and their dishes are synthetic and removed afterwards. A
 * local stub stands in for Supabase REST: it counts the RPC requests the search
 * makes and answers each with an empty list (so the older code's REST results are
 * empty here; only the counts are compared).
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   node --import tsx/esm test-support/search-bench.ts [iterations] [stores]
 *
 * Statements are counted from pg_stat_database (xact_commit + xact_rollback),
 * read 11 s after the run (idle backends flush their counters every 10 s). Each
 * REST request would run one more statement in production (through PostgREST).
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");

const ITER = Math.max(5, Number(process.argv[2] ?? 30));
const STORES = Math.max(2, Math.min(40, Number(process.argv[3] ?? 10)));
const RUN = `sb${Date.now().toString(36)}`;
const WORD = `zq${RUN}`;
const HOME = { lat: 8.5, lng: 71.1 };

const rest = { rpc: 0, other: 0 };
const stub = createServer((req, res) => {
  if (req.url?.includes("/rest/v1/rpc/")) rest.rpc++;
  else rest.other++;
  req.resume();
  req.on("end", () => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("[]");
  });
});
await new Promise<void>((r) => stub.listen(0, "127.0.0.1", r));
const stubUrl = `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  SUPABASE_URL: stubUrl,
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
});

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
  VALUES (${`GMSB-${RUN}`}, 'bench', 'bench', ${`+9194${String(Date.now()).slice(-8)}`}) RETURNING id`;
const stores: number[] = [];
try {
  for (let k = 0; k < STORES; k++) {
    const type = k % 2 === 0 ? "FOOD" : "GROCERY";
    const [s] = await admin`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
        latitude, longitude, delivery_radius_km, store_type, onboarding_completed, approval_status, has_customer_visible_menu,
        is_active, is_available, is_accepting_orders)
      VALUES (${`GMSB-${RUN}-${k}`}, ${parent!.id}, ${`${WORD} bench ${k}`}, 'synthetic', 'Benchcity', 'Benchstate', '700001',
        ${HOME.lat + 0.009 * (1 + (k % 4))}, ${HOME.lng + 0.002 * k}, 8, ${type}, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE) RETURNING id`;
    const store = Number(s!.id);
    stores.push(store);
    for (let i = 0; i < 3; i++) {
      await admin`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active)
        VALUES (${store}, ${`${RUN}-${k}-${i}`}, ${`${WORD} dish ${k} ${i}`}, ${90 + 20 * i}, ${90 + 20 * i}, 'APPROVED', TRUE)`;
    }
  }

  const M = await import("../src/modules/merchants/merchant.service.js");
  const call = () => M.search({ q: WORD, lat: HOME.lat, lng: HOME.lng, storeType: "FOOD", limit: 30 });
  const check = await call();
  const foodStores = check.stores.filter((s) => String(s.store_id ?? "").startsWith(`GMSB-${RUN}-`)).length;
  for (let i = 0; i < 5; i++) await call(); // warm pools and JIT

  const lat: number[] = [];
  const rest0 = rest.rpc;
  const s0 = await statements();
  for (let i = 0; i < ITER; i++) {
    const t0 = performance.now();
    await call();
    lat.push(performance.now() - t0);
  }
  const s1 = await statements();
  console.log(
    JSON.stringify(
      {
        iterations: ITER,
        stores: STORES,
        foodStoresListed: foodStores,
        dishesListed: check.dishes.filter((d) => stores.includes(Number(d.store_id))).length,
        statementsPerCall: ((s1 - s0 - 2) / ITER).toFixed(2),
        restRequestsPerCall: ((rest.rpc - rest0) / ITER).toFixed(2),
        latencyLocal: `p50 ${pct(lat, 50).toFixed(2)} ms  p95 ${pct(lat, 95).toFixed(2)} ms`,
      },
      null,
      2
    )
  );
} finally {
  for (const s of stores) await admin`DELETE FROM merchant_menu_items WHERE store_id = ${s}`;
  await admin`DELETE FROM merchant_parents WHERE id = ${parent!.id}`; // cascades to stores
  await admin.end({ timeout: 2 });
  stub.close();
}
process.exit(0);

export {}; // a module, for top-level await
