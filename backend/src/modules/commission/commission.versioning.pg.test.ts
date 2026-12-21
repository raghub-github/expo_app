/**
 * Commission versioning on REAL PostgreSQL (migration 0661 triggers, the real
 * resolver SQL, the real production constraints) and across two backend
 * processes. Runs only against DB_INTEGRATION_URL — a local database that has
 * the `gm_local_dev_marker` table (scripts/dev-db) — and only writes synthetic
 * rows it creates and deletes itself. Skipped otherwise.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const skip = URL_ ? false : "DB_INTEGRATION_URL not set";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN = `it${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const baseEnv = (): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("REDIS_")) delete env[k];
  return {
    ...env,
    NODE_ENV: "test",
    DATABASE_URL: URL_,
    SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: "dev-anon-key-local",
    SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
    SUPABASE_JWT_SECRET: "dev-jwt-secret-for-local-tests-only-0123456789",
    CACHE_VERSION_POLL_MS: "1000",
  };
};

class Instance {
  private seq = 0;
  private pending = new Map<number, (m: { ok: boolean; result?: unknown; error?: string }) => void>();
  constructor(readonly proc: ChildProcess) {
    proc.on("message", (m: { id?: number; ok: boolean; result?: unknown; error?: string }) => {
      if (typeof m.id === "number") this.pending.get(m.id)?.(m);
    });
  }
  static start(): Promise<Instance> {
    const proc = fork(path.join(HERE, "../../../test-support/commission-instance.ts"), [], {
      execArgv: ["--import", "tsx/esm"],
      env: baseEnv(),
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("instance did not start")), 30_000);
      proc.once("message", () => {
        clearTimeout(t);
        resolve(new Instance(proc));
      });
    });
  }
  call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => {
        this.pending.delete(id);
        if (m.ok) resolve(m.result as T);
        else reject(new Error(m.error));
      });
      this.proc.send({ id, op, args });
    });
  }
  async stop() {
    await this.call("exit").catch(() => undefined);
    await sleep(50);
    if (this.proc.exitCode === null) this.proc.kill();
  }
}

describe("commission versioning on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  const ids = { parent: 0, stores: [] as number[], plan: 0, insertedDefault: false };
  let R: typeof import("./commission.resolver.js");

  const version = async () => Number((await sql`SELECT version FROM cache_versions WHERE scope = 'commission'`)[0]?.version);
  const rule = (storeId: number, kind: "MANUAL_OVERRIDE" | "PROMOTIONAL", pct: number, fromSql = sql`now() - interval '1 minute'`) =>
    sql`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
        VALUES (${storeId}, 'ALL', 'PERCENTAGE', ${pct}, ${fromSql}, ${kind}, TRUE, 10) RETURNING id`;

  before(async () => {
    sql = postgres(URL_, { max: 4, prepare: false, onnotice: () => undefined });
    // Database test files share global rows (the default commission config): one file at a time.
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    const marker = await sql`SELECT to_regclass('public.gm_local_dev_marker') AS m, to_regclass('public.cache_versions') AS v`;
    assert.ok(marker[0]?.m, "refusing: not the local development database (marker table missing)");
    assert.ok(marker[0]?.v, "apply backend/drizzle/0661_cache_versions_commission.sql to the local database first");
    Object.assign(process.env, baseEnv());
    R = await import("./commission.resolver.js");

    const [p] = await sql`INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
      VALUES (${`GMIT-${RUN}`}, 'IT parent', 'IT owner', ${`+9199${String(Date.now()).slice(-8)}`}) RETURNING id`;
    ids.parent = Number(p.id);
    for (let i = 0; i < 3; i++) {
      const [s] = await sql`INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code)
        VALUES (${`GMIT-${RUN}-${i}`}, ${ids.parent}, ${`IT store ${i}`}, 'synthetic address', 'Testcity', 'Teststate', '700001') RETURNING id`;
      ids.stores.push(Number(s.id));
    }
    const [plan] = await sql`INSERT INTO merchant_plans (plan_name, plan_code, plan_type, commission_benefit_active, commission_percent_override)
      VALUES ('IT Gold', ${`IT-${RUN}`}, 'MERCHANT', TRUE, 7) RETURNING id`;
    ids.plan = Number(plan.id);
    const def = await sql`SELECT 1 FROM store_onboarding_commission_config WHERE id = 1`;
    if (def.length === 0) {
      ids.insertedDefault = true;
      await sql`INSERT INTO store_onboarding_commission_config (id, plan_name, standard_onboarding_fee, discounted_onboarding_fee, discount_percent, base_service_fee_percent, alert_notice, footer_note, support_contact)
        VALUES (1, 'IT', 0, 0, 0, 18, '', '', '')`;
    }
  });

  after(async () => {
    if (!sql) return;
    await sql`DELETE FROM merchant_subscriptions WHERE plan_id = ${ids.plan}`.catch(() => undefined);
    await sql`DELETE FROM merchant_plans WHERE id = ${ids.plan}`.catch(() => undefined);
    await sql`DELETE FROM merchant_parents WHERE id = ${ids.parent}`.catch(() => undefined); // cascades to stores + rules
    if (ids.insertedDefault) await sql`DELETE FROM store_onboarding_commission_config WHERE id = 1`.catch(() => undefined);
    const { getSql } = await import("../../db/client.js");
    await getSql().end({ timeout: 2 }).catch(() => undefined);
    if (lockConn) {
      await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
      lockConn.release();
    }
    await sql.end({ timeout: 2 });
  });

  test("triggers: one bump per statement on every commission table; unrelated columns do not bump", async () => {
    const [s0] = ids.stores;
    let v = await version();
    await sql`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
      SELECT ${s0}, 'ALL', 'PERCENTAGE', 1, now() + interval '10 years', 'PROMOTIONAL', FALSE, g FROM generate_series(1, 3) g`;
    assert.equal(await version(), v + 1, "3-row insert = 1 bump");
    v = await version();
    await sql`UPDATE merchant_plans SET commission_percent_override = 7 WHERE id = ${ids.plan}`;
    assert.equal(await version(), v + 1, "plan commission column");
    v = await version();
    await sql`UPDATE merchant_plans SET updated_at = now() WHERE id = ${ids.plan}`;
    assert.equal(await version(), v, "plan: unrelated column");
    v = await version();
    await sql`UPDATE store_onboarding_commission_config SET base_service_fee_percent = 18 WHERE id = 1`;
    assert.equal(await version(), v + 1, "global default");
    await sql`DELETE FROM merchant_store_commission_rules WHERE store_id = ${s0} AND is_active = FALSE`;
  });

  test("20 concurrent writers on separate connections → exactly 20 bumps (no lost update)", async () => {
    const [, s1] = ids.stores;
    const before = await version();
    const writers = postgres(URL_, { max: 20, prepare: false, onnotice: () => undefined });
    await Promise.all(Array.from({ length: 20 }, () =>
      writers`INSERT INTO merchant_store_commission_rules (store_id, service_type, commission_type, commission_value, effective_from, source_kind, is_active, priority)
        VALUES (${s1}, 'ALL', 'PERCENTAGE', 1, now() + interval '10 years', 'PROMOTIONAL', FALSE, 1)`));
    await writers.end({ timeout: 2 });
    assert.equal(await version(), before + 20);
    await sql`DELETE FROM merchant_store_commission_rules WHERE store_id = ${s1} AND is_active = FALSE`;
  });

  test("priority chain on the real schema: default → promotion → subscription → manual override", async () => {
    const [, , s2] = ids.stores;
    const auth = () => R.resolveStoreCommission(s2, { authoritative: true });
    assert.deepEqual([(await auth()).sourceKind, (await auth()).percent], ["DEFAULT", 18]);
    await rule(s2, "PROMOTIONAL", 6);
    assert.deepEqual([(await auth()).sourceKind, (await auth()).percent], ["PROMOTIONAL", 6]);
    await sql`INSERT INTO merchant_subscriptions (merchant_id, store_id, plan_id, start_date, expiry_date, is_active, subscription_status)
      VALUES (${ids.parent}, ${s2}, ${ids.plan}, now() - interval '1 day', now() + interval '30 days', TRUE, 'ACTIVE')`;
    assert.deepEqual([(await auth()).sourceKind, (await auth()).percent], ["SUBSCRIPTION", 7]);
    await rule(s2, "MANUAL_OVERRIDE", 9.5);
    assert.deepEqual([(await auth()).sourceKind, (await auth()).percent], ["STORE_OVERRIDE", 9.5]);
  });

  test("a promotion scheduled 1.5 s ahead applies on time with no write (cache expiry at nextChangeAt)", async () => {
    const [s0] = ids.stores;
    await sql`DELETE FROM merchant_store_commission_rules WHERE store_id = ${s0}`;
    assert.equal((await R.resolveStoreCommission(s0)).sourceKind, "DEFAULT");
    await rule(s0, "PROMOTIONAL", 4, sql`now() + interval '1500 milliseconds'`);
    assert.equal((await R.resolveStoreCommission(s0, { authoritative: true })).sourceKind, "DEFAULT", "not started yet");
    await sleep(1_700);
    assert.equal((await R.resolveStoreCommission(s0)).percent, 4, "display, without any version bump since");
    assert.equal((await R.resolveStoreCommission(s0, { authoritative: true })).percent, 4, "money path");
  });

  test("two backend processes: a dashboard-style SQL change is used by money paths at once and reaches display within one poll", async () => {
    const [, s1] = ids.stores;
    await sql`DELETE FROM merchant_store_commission_rules WHERE store_id = ${s1}`;
    const [a, b] = await Promise.all([Instance.start(), Instance.start()]);
    try {
      await sleep(1_200); // both pollers have seen the current counter
      for (const inst of [a, b]) {
        const r = await inst.call<{ percent: number }>("resolve", { storeId: s1 });
        assert.equal(r.percent, 18);
      }
      const t0 = Date.now();
      await rule(s1, "MANUAL_OVERRIDE", 11); // written straight to Postgres, no backend involved
      const moneyA = await a.call<{ percent: number }>("resolve", { storeId: s1, authoritative: true });
      assert.equal(moneyA.percent, 11, "instance A charges with the new rule immediately");
      let displayB = 18;
      while (displayB !== 11 && Date.now() - t0 < 5_000) {
        displayB = (await b.call<{ percent: number }>("resolve", { storeId: s1 })).percent;
        if (displayB !== 11) await sleep(50);
      }
      const ms = Date.now() - t0;
      assert.equal(displayB, 11);
      assert.ok(ms <= 2_500, `display propagation ${ms} ms with a 1 s poll`);
      console.log(`[measure] dashboard-style change: money path immediate; other instance's display after ${ms} ms (poll 1 s; production default 5 s)`);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  });
});
