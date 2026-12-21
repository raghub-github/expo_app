/**
 * Public config cache benchmark (local database only, synthetic rows removed
 * afterwards): active subscription plans and category tiles, cache off vs on.
 *   DB_INTEGRATION_URL=postgres://…@127.0.0.1:5433/… node --import tsx/esm test-support/public-config-bench.ts [iterations]
 */
const DB = (process.env.DB_INTEGRATION_URL ?? "").trim();
if (!/^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//.test(DB)) throw new Error("DB_INTEGRATION_URL must be a local database");
const ITER = Math.max(20, Number(process.argv[2] ?? 300));
const RUN = `pb${Date.now().toString(36)}`;
for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: DB, SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_ANON_KEY: "dev-anon-key-local",
  SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service", SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
});
const postgres = (await import("postgres")).default;
const admin = postgres(DB, { max: 1, prepare: false, onnotice: () => undefined });
if (!(await admin`SELECT to_regclass('public.gm_local_dev_marker') AS m`)[0]?.m) throw new Error("refusing: not the local development database");

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;
const fmt = (xs: number[]) => `p50 ${pct(xs, 50).toFixed(2)} ms  p95 ${pct(xs, 95).toFixed(2)} ms  p99 ${pct(xs, 99).toFixed(2)} ms`;
async function commits(): Promise<number> {
  await new Promise((r) => setTimeout(r, 1200));
  await admin`SELECT pg_stat_clear_snapshot()`;
  return Number((await admin`SELECT xact_commit::bigint AS n FROM pg_stat_database WHERE datname = current_database()`)[0]!.n);
}

const planIds: number[] = [];
for (let i = 0; i < 3; i++) {
  const [p] = await admin`INSERT INTO subscription_plans (code, name, is_active, plan_audience, display_order) VALUES (${`${RUN}-${i}`}, ${`Bench ${i}`}, TRUE, 'CUSTOMER', ${i}) RETURNING id`;
  planIds.push(Number(p!.id));
  await admin`INSERT INTO subscription_plan_prices (plan_id, billing_cycle, amount, is_active, gst_percent) VALUES (${p!.id}, 'monthly', 99, TRUE, 18), (${p!.id}, 'yearly', 999, TRUE, 18)`;
  for (let b = 0; b < 4; b++) await admin`INSERT INTO subscription_plan_benefits (plan_id, benefit_key, benefit_value, display_order) VALUES (${p!.id}, ${`k${b}`}, 'v', ${b})`;
}
for (let i = 0; i < 10; i++) await admin`INSERT INTO user_app_category (name, store_type, status, display_order) VALUES (${`${RUN} cat ${i}`}, 'FASHION'::store_type, 'active', ${i})`;

const Plans = await import("../src/modules/subscription/customer-subscription.service.js");
const Cat = await import("../src/modules/merchants/userAppCategory.service.js");
const out: Record<string, unknown> = { iterations: ITER, plans: 3, categories: 10 };
try {
  for (const [label, fn] of [
    ["subscriptionPlans", () => Plans.listCustomerSubscriptionPlans(true)],
    ["userAppCategories", () => Cat.listUserAppCategories({ storeType: "FASHION" })],
  ] as const) {
    for (const mode of ["off", "on"] as const) {
      if (mode === "off") process.env.PUBLIC_CONFIG_CACHE = "off"; else delete process.env.PUBLIC_CONFIG_CACHE;
      for (let i = 0; i < 10; i++) await fn();
      const c0 = await commits();
      const t: number[] = [];
      for (let i = 0; i < ITER; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
      const c1 = await commits();
      out[`${label}.${mode}`] = { latency: fmt(t), statementsPerRequest: ((c1 - c0 - 2) / ITER).toFixed(2) };
    }
  }
} finally {
  await admin`DELETE FROM user_app_category WHERE name LIKE ${RUN + "%"}`;
  await admin`DELETE FROM subscription_plan_benefits WHERE plan_id IN ${admin(planIds)}`;
  await admin`DELETE FROM subscription_plan_prices WHERE plan_id IN ${admin(planIds)}`;
  await admin`DELETE FROM subscription_plans WHERE id IN ${admin(planIds)}`;
  await admin.end({ timeout: 2 });
}
console.log(JSON.stringify(out, null, 2));
process.exit(0);
