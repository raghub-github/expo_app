/**
 * Food-home "items under ₹X" benchmark: statements and latency per call of
 * listFoodItemsUnderPriceGrouped / listFoodItemsUnderPrice, signed out and
 * signed in. Uses only those two exported functions, so the same file measures
 * older code too.
 *
 * Local development database only. The stores (STORES, about 1–4 km apart),
 * items, offers and flash sale are synthetic and removed afterwards. Half of the
 * stores have a merchant offer (one with an item list), a live flash sale covers
 * every third store, and the signed-in customer has used it at one store.
 * No Mapbox or OSRM: distances fall back to straight-line km.
 *
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… \
 *   node --import tsx/esm test-support/items-under-price-bench.ts [iterations] [stores]
 *
 * Statements are counted from pg_stat_database (xact_commit + xact_rollback),
 * read 11 s after each mode (idle backends flush their counters every 10 s).
 * BENCH_TABLE_STATS=1 adds, per mode, the tables read or written (scans and
 * updated rows per call, from pg_stat_user_tables) to show where statements go.
 */
const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL_PG = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (!LOCAL_PG.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");

const ITER = Math.max(5, Number(process.argv[2] ?? 30));
const STORES = Math.max(3, Math.min(50, Number(process.argv[3] ?? 20)));
const RUN = `ib${Date.now().toString(36)}`;
const HOME = { lat: 8.3, lng: 71.3 };

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test",
  DATABASE_URL: DB,
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
  SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
  MAPBOX_ACCESS_TOKEN: "",
  OSRM_BASE_URL: "",
});

const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
const marker = await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`;
if (!marker[0]?.m) throw new Error("refusing: not the local development database");

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]!;
};
const fmt = (xs: number[]) => `p50 ${pct(xs, 50).toFixed(2)} ms  p95 ${pct(xs, 95).toFixed(2)} ms`;
const TABLE_STATS = process.env.BENCH_TABLE_STATS === "1";
async function tableStats(): Promise<Map<string, { scans: number; upd: number }>> {
  const rows = await admin`SELECT relname, (COALESCE(seq_scan, 0) + COALESCE(idx_scan, 0))::bigint AS scans, n_tup_upd::bigint AS upd FROM pg_stat_user_tables`;
  return new Map(rows.map((r) => [String(r.relname), { scans: Number(r.scans), upd: Number(r.upd) }]));
}
function tableDelta(a: Map<string, { scans: number; upd: number }>, b: Map<string, { scans: number; upd: number }>, n: number) {
  const out: Record<string, string> = {};
  for (const [t, v] of b) {
    const p = a.get(t) ?? { scans: 0, upd: 0 };
    const ds = v.scans - p.scans;
    const du = v.upd - p.upd;
    if (ds > 0 || du > 0) out[t] = `scans ${(ds / n).toFixed(2)}${du ? `, updated rows ${(du / n).toFixed(2)}` : ""}`;
  }
  return out;
}
async function statements(): Promise<number> {
  await new Promise((r) => setTimeout(r, 11_000));
  await admin`SELECT pg_stat_clear_snapshot()`;
  const [r] = await admin`SELECT (xact_commit + xact_rollback)::bigint AS n FROM pg_stat_database WHERE datname = current_database()`;
  return Number(r!.n);
}

let insertedDefault = false;
const def = await admin`SELECT 1 FROM store_onboarding_commission_config WHERE id = 1`;
if (def.length === 0) {
  insertedDefault = true;
  await admin`INSERT INTO store_onboarding_commission_config (id, plan_name, standard_onboarding_fee, discounted_onboarding_fee, discount_percent, base_service_fee_percent, alert_notice, footer_note, support_contact)
    VALUES (1, 'IB', 0, 0, 0, 18, '', '', '')`;
}
const [parent] = await admin`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
  VALUES (${`GMIB-${RUN}`}, 'bench', 'bench', ${`+9195${String(Date.now()).slice(-8)}`}) RETURNING id`;
const stores: number[] = [];
const firstItem: number[] = [];
let flashId = 0;
const buyer = 2_000_000_000 + Math.floor(Math.random() * 1_000_000);
try {
  for (let k = 0; k < STORES; k++) {
    const [s] = await admin`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
        latitude, longitude, onboarding_completed, approval_status, has_customer_visible_menu, is_active, is_available, is_accepting_orders)
      VALUES (${`GMIB-${RUN}-${k}`}, ${parent!.id}, ${`bench ${k}`}, 'synthetic', 'Benchcity', 'Benchstate', '700001',
        ${HOME.lat + 0.009 * (1 + (k % 4))}, ${HOME.lng + 0.002 * k}, TRUE, 'APPROVED', TRUE, TRUE, TRUE, TRUE) RETURNING id`;
    const store = Number(s!.id);
    stores.push(store);
    for (let i = 0; i < 3; i++) {
      const [it] = await admin`INSERT INTO merchant_menu_items (store_id, item_id, item_name, base_price, selling_price, approval_status, is_active, food_type)
        VALUES (${store}, ${`${RUN}-${k}-${i}`}, ${`bench ${k} ${i}`}, ${90 + 20 * i}, ${90 + 20 * i}, 'APPROVED', TRUE, 'veg') RETURNING id`;
      if (i === 0) firstItem.push(Number(it!.id));
    }
    if (k % 2 === 0) {
      const [o] = await admin`INSERT INTO merchant_offers (offer_id, store_id, offer_title, offer_type, discount_percentage, valid_from, valid_till, is_active, offer_metadata)
        VALUES (${`${RUN}-${k}`}, ${store}, 'bench boost', 'PERCENTAGE', 10, now() - interval '1 hour', now() + interval '1 day', TRUE, ${admin.json({ conditions_mode: "boost" })})
        RETURNING id`;
      if (k % 4 === 0) {
        await admin`INSERT INTO merchant_offer_applicability (offer_id, applicability_type, menu_item_id) VALUES (${o!.id}, 'SPECIFIC_ITEMS', ${firstItem[k]!})`;
      }
    }
  }
  const flashStores = stores.filter((_, k) => k % 3 === 0);
  const [f] = await admin`INSERT INTO billing_platform_offers (name, coupon_code, offer_kind, service_type, target_scope, merchant_ids, conditions, is_active)
    VALUES ('bench flash', ${`IB${RUN}`.toUpperCase()}, 'FLASH_SALE', 'FOOD', 'MERCHANT', ${admin.json(flashStores)},
      ${admin.json({ flash_sale_items: flashStores.map((s) => ({ menu_item_id: String(firstItem[stores.indexOf(s)]), flash_price: 40 })), max_flash_quantity: 1 })}, TRUE)
    RETURNING id`;
  flashId = Number(f!.id);
  await admin`INSERT INTO flash_sale_redemptions (platform_offer_id, customer_id, store_id, status) VALUES (${flashId}, ${buyer}, ${flashStores[0]!}, 'reserved')`;

  const S = await import("../src/modules/merchants/foodHomeItemsUnderPrice.service.js");
  const grouped = (customerId: number | null) =>
    S.listFoodItemsUnderPriceGrouped({ lat: HOME.lat, lng: HOME.lng, maxPrice: 200, maxStores: 50, itemsPerStore: 6, customerId });
  const flat = (customerId: number | null) =>
    S.listFoodItemsUnderPrice({ lat: HOME.lat, lng: HOME.lng, maxPrice: 200, limit: 60, customerId });

  const check = await grouped(null);
  const benchGroups = check.filter((g) => g.storePublicId.startsWith(`GMIB-${RUN}-`)).length;
  if (benchGroups !== STORES) throw new Error(`expected ${STORES} bench stores in the result, got ${benchGroups}`);
  for (let i = 0; i < 5; i++) await grouped(null); // warm pools, JIT, commission cache

  const results: Record<string, unknown> = { iterations: ITER, stores: STORES, itemsPerStore: 3 };
  const modes: Array<[string, () => Promise<unknown>]> = [
    ["groupedSignedOut", () => grouped(null)],
    ["groupedSignedIn", () => grouped(buyer)],
    ["flatSignedOut", () => flat(null)],
    ["flatSignedIn", () => flat(buyer)],
  ];
  for (const [name, call] of modes) {
    const lat: number[] = [];
    const s0 = await statements();
    const t0s = TABLE_STATS ? await tableStats() : null;
    for (let i = 0; i < ITER; i++) {
      const t0 = performance.now();
      await call();
      lat.push(performance.now() - t0);
    }
    const s1 = await statements();
    const t1s = TABLE_STATS ? await tableStats() : null;
    results[name] = {
      latency: fmt(lat),
      slowestMs: Math.max(...lat).toFixed(1),
      statementsPerCall: ((s1 - s0 - (TABLE_STATS ? 3 : 2)) / ITER).toFixed(2),
      ...(t0s && t1s ? { tables: tableDelta(t0s, t1s, ITER) } : {}),
    };
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  if (flashId) await admin`DELETE FROM billing_platform_offers WHERE id = ${flashId}`;
  for (const s of stores) await admin`DELETE FROM merchant_menu_items WHERE store_id = ${s}`;
  await admin`DELETE FROM merchant_parents WHERE id = ${parent!.id}`; // cascades to stores, offers, applicability
  if (insertedDefault) await admin`DELETE FROM store_onboarding_commission_config WHERE id = 1`;
  await admin.end({ timeout: 2 });
}
process.exit(0);

export {}; // a module, for top-level await
