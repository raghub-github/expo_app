/**
 * ETA route access through the real /v1/eta routes on REAL PostgreSQL (synthetic rows, removed
 * afterwards; local database only, gm_local_dev_marker). The ETA engines are stubbed: these tests
 * cover who is served, not the minutes.
 *
 * Per role: a signed-in caller is served for an order they may follow and refused (403) for
 * another; the audit routes refuse signed-in callers; anonymous callers are served while
 * ETA_ANONYMOUS_READS / ETA_ANONYMOUS_RECALC are on and refused (401) when off, and on the audit
 * routes only while ETA_ANONYMOUS_AUDIT_READS is on (default off); internal callers are served on
 * every route.
 */
import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { SignJWT } from "jose";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
const JWT_SECRET = "dev-jwt-secret-for-local-tests-only-0123456789";
const INTERNAL_TOKEN = "dev-internal-token-local-tests-only";
const SWITCHES = ["ETA_ANONYMOUS_READS", "ETA_ANONYMOUS_RECALC", "ETA_ANONYMOUS_AUDIT_READS", "ETA_CALLER_ACCESS"] as const;

/** Calls that reached the stubbed ETA engines (a refused request must add none). */
const engineCalls: string[] = [];
mock.module("./eta.repository.js", {
  namedExports: {
    getEtaForOrder: async (orderIdText: string) => (engineCalls.push(`view:${orderIdText}`), { orderIdText, live: null }),
    writeEtaPromiseToOrder: async () => undefined,
    appendEtaRecalc: async () => undefined,
    getLatestEtaHistoryMeta: async () => null,
  },
});
mock.module("./eta.live-engine.js", {
  namedExports: {
    runLiveEtaForOrder: async () => ({}),
    detectMerchantDelay: () => false,
    computeLiveEtaLegs: () => ({}),
    computeLiveEtaMinutes: () => 0,
    buildStageAwareFromContext: () => null,
    loadLiveOrderEtaContext: async () => null,
    recordDeliveryEtaAccuracy: async () => undefined,
  },
});
mock.module("./eta.recalc-service.js", {
  namedExports: {
    recalcOrderEta: async (orderIdText: string) => (
      engineCalls.push(`recalc:${orderIdText}`),
      { etaMinMinutes: 20, etaMaxMinutes: 30, promisedDeliveryAt: null, confidenceScore: 1, engineVersion: "test" }
    ),
  },
});
mock.module("./eta.history-service.js", {
  namedExports: {
    getEtaTimelineForOrder: async (orderIdText: string) => (engineCalls.push(`timeline:${orderIdText}`), { orderIdText, entries: [] }),
  },
});
mock.module("./eta.analytics.js", {
  namedExports: {
    getEtaDriftAnalytics: async () => (engineCalls.push("drift"), { days: 30 }),
    getEtaAnalyticsSummary: async () => ({}),
  },
});

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.toUpperCase();
const TAG = `GMET${RUN}`;
const lower = TAG.toLowerCase();
const STAFF_ID = 900_000_000 + (Date.now() % 1_000_000);

function riderPk(n: number): number {
  let h = 0;
  for (const ch of RUN) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 900_000_000 + ((h % 80_000_000) + n * 7919);
}
function phone(n: number): string {
  let h = 11;
  for (const ch of RUN) h = (h * 131 + ch.charCodeAt(0)) % 100_000_000;
  return `+9177${String((h + n * 104_729) % 100_000_000).padStart(8, "0")}`;
}

type Order = { pk: number; orderId: string; formatted: string | null };
type Seed = {
  customerA: string;
  customerB: string;
  parent1: string;
  parent2: string;
  store1a: number;
  rider1: number;
  rider2: number;
  /** customer A, store 1a (parent 1), rider 1 on orders_core. */
  o1: Order;
  /** customer A, store 1b (parent 1), rider 2 on orders_food only. */
  o2: Order;
  /** customer B, store 2 (parent 2), no rider. */
  o3: Order;
};

async function token(sub: string, claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(new TextEncoder().encode(JWT_SECRET));
}

async function hasMarker(url: string): Promise<boolean> {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => undefined, connect_timeout: 10 });
  try {
    const [r] = await sql<{ m: string | null }[]>`SELECT to_regclass('public.gm_local_dev_marker')::text AS m`;
    return Boolean(r?.m);
  } finally {
    await sql.end({ timeout: 2 });
  }
}

const skip = !URL_ ? "DB_INTEGRATION_URL not set" : (await hasMarker(URL_)) ? false : "not the local development database";

async function seed(root: postgres.Sql): Promise<Seed> {
  return (await root.begin(async (tx) => {
    const sql = tx as unknown as postgres.Sql;
    // The order insert triggers call pgcrypto, which lives in the `extensions` schema.
    await sql`SET LOCAL search_path = public, extensions`;
    const customer = async (n: number, suffix: string) => {
      const authSub = `${lower}-cust-${suffix}`;
      const [c] = await sql<{ id: string }[]>`
        INSERT INTO customers (customer_id, full_name, primary_mobile, customer_uuid)
        VALUES (${authSub}, ${`ETA Customer ${suffix}`}, ${phone(n)}, gen_random_uuid()) RETURNING id`;
      return { pk: Number(c!.id), authSub };
    };
    const custA = await customer(1, "a");
    const custB = await customer(2, "b");
    const parent = async (n: number, suffix: string) => {
      const publicId = `${TAG}-${suffix}`;
      const [p] = await sql<{ id: string }[]>`
        INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
        VALUES (${publicId}, 'ETA Parent', 'ETA Owner', ${phone(n)}) RETURNING id`;
      return { pk: Number(p!.id), publicId };
    };
    const p1 = await parent(3, "P1");
    const p2 = await parent(4, "P2");
    const store = async (parentPk: number, suffix: string) => {
      const [s] = await sql<{ id: string }[]>`
        INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                     store_type, latitude, longitude)
        VALUES (${`${TAG}-${suffix}`}, ${parentPk}, 'ETA store', 'Synthetic address', 'Kolkata', 'West Bengal',
                '700001', 'RESTAURANT', 22.5726, 88.3639) RETURNING id`;
      return Number(s!.id);
    };
    const s1a = await store(p1.pk, "S1A");
    const s1b = await store(p1.pk, "S1B");
    const s2 = await store(p2.pk, "S2");
    const rider = async (n: number) => {
      const id = riderPk(n);
      await sql`
        INSERT INTO riders (id, mobile, name, status, availability_status, lat, lon)
        OVERRIDING SYSTEM VALUE
        VALUES (${id}, ${phone(10 + n)}, 'ETA Test Rider', 'ACTIVE', 'ONLINE', 22.579, 88.368)`;
      return id;
    };
    const r1 = await rider(1);
    const r2 = await rider(2);
    const order = async (seq: number, customerPk: number, storePk: number, parentPk: number, riderId: number | null) => {
      const orderId = `${TAG}${String(seq).padStart(2, "0")}`;
      const [o] = await sql<{ id: string; formatted_order_id: string | null }[]>`
        INSERT INTO orders_core (
          order_id, order_type, customer_id, merchant_store_id, merchant_parent_id, rider_id,
          pickup_address_raw, pickup_lat, pickup_lon, drop_address_raw, drop_lat, drop_lon,
          distance_km, status, current_status, grand_total, item_total, placed_at,
          payment_status, payment_method, delivery_address, delivery_otp, pickup_otp,
          billing_snapshot, checkout_metadata
        ) VALUES (
          ${orderId}, 'food', ${customerPk}, ${storePk}, ${parentPk}, ${riderId},
          'Synthetic pickup', 22.5726, 88.3639, 'Synthetic drop', 22.592, 88.376,
          2.4, 'accepted', ${riderId ? "RIDER_ASSIGNED" : "PREPARING"}, 250, 230, now() - interval '20 minutes',
          'completed', 'online', 'Synthetic drop', '4321', '8765',
          '{"tip_amount":0}'::jsonb, '{}'::jsonb
        ) RETURNING id, formatted_order_id`;
      return { pk: Number(o!.id), orderId, formatted: o!.formatted_order_id };
    };
    const o1 = await order(1, custA.pk, s1a, p1.pk, r1);
    const o2 = await order(2, custA.pk, s1b, p1.pk, null);
    const o3 = await order(3, custB.pk, s2, p2.pk, null);
    // The orders_core insert trigger creates the orders_food row; o2's rider is set there only.
    const food = await sql`UPDATE orders_food SET rider_id = ${r2} WHERE order_id = ${o2.pk} RETURNING id`;
    if (food.length !== 1) throw new Error("expected the orders_food row of a food order");
    return {
      customerA: custA.authSub,
      customerB: custB.authSub,
      parent1: p1.publicId,
      parent2: p2.publicId,
      store1a: s1a,
      rider1: r1,
      rider2: r2,
      o1,
      o2,
      o3,
    };
  })) as Seed;
}

type FkRef = { tbl: string; col: string };
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

async function restrictingRefs(sql: postgres.Sql, target: string): Promise<FkRef[]> {
  return sql<FkRef[]>`
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${`public.${target}`}::regclass
      AND array_length(c.conkey, 1) = 1 AND c.confdeltype IN ('a', 'r') AND c.conrelid <> c.confrelid`;
}

async function deleteWithRefs(sql: postgres.Sql, table: string, pks: number[], type: "bigint" | "int"): Promise<void> {
  if (pks.length === 0) return;
  for (const { tbl, col } of await restrictingRefs(sql, table)) {
    await sql.unsafe(`DELETE FROM ${tbl} WHERE ${ident(col)} = ANY($1::${type}[])`, [pks]);
  }
  await sql.unsafe(`DELETE FROM ${ident(table)} WHERE id = ANY($1::${type}[])`, [pks]);
}

async function cleanup(sql: postgres.Sql): Promise<void> {
  const like = `${TAG}%`;
  const orders = await sql<{ id: string; order_id: string; formatted_order_id: string | null }[]>`
    SELECT id, order_id, formatted_order_id FROM orders_core WHERE order_id LIKE ${like}`;
  const textIds = orders.flatMap((o) => [o.order_id, o.formatted_order_id].filter((v): v is string => !!v));
  if (textIds.length > 0) {
    // Tables keyed by the order id text without a foreign key (event logs, timelines).
    const tables = await sql<FkRef[]>`
      SELECT c.table_name AS tbl, c.column_name AS col
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.table_name <> 'orders_core'
        AND c.column_name IN ('order_id', 'order_id_text', 'order_ref', 'formatted_order_id') AND c.data_type = 'text'`;
    for (const { tbl, col } of tables) {
      await sql.unsafe(`DELETE FROM ${ident(tbl)} WHERE ${ident(col)} = ANY($1::text[])`, [textIds]);
    }
  }
  await deleteWithRefs(sql, "orders_core", orders.map((o) => Number(o.id)), "bigint");
  const riders = await sql<{ id: number }[]>`
    SELECT id FROM riders WHERE id = ANY(${[riderPk(1), riderPk(2)]}::int[]) AND name = 'ETA Test Rider'`;
  await deleteWithRefs(sql, "riders", riders.map((r) => Number(r.id)), "int");
  const stores = await sql<{ id: string }[]>`SELECT id FROM merchant_stores WHERE store_id LIKE ${like}`;
  await deleteWithRefs(sql, "merchant_stores", stores.map((s) => Number(s.id)), "bigint");
  const parents = await sql<{ id: string }[]>`SELECT id FROM merchant_parents WHERE parent_merchant_id LIKE ${like}`;
  await deleteWithRefs(sql, "merchant_parents", parents.map((p) => Number(p.id)), "bigint");
  const customers = await sql<{ id: string }[]>`SELECT id FROM customers WHERE customer_id LIKE ${`${lower}%`}`;
  await deleteWithRefs(sql, "customers", customers.map((c) => Number(c.id)), "bigint");
}

describe("ETA route access on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let s: Seed | null = null;
  let app: FastifyInstance;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
    for (const k of SWITCHES) delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: JWT_SECRET,
      INTERNAL_API_TOKEN: INTERNAL_TOKEN,
    });
    s = await seed(sql);
    // store_staff is not in every schema: mark the synthetic staff member active in the
    // session cache the auth plugin reads first.
    const { writeMerchantStaffActiveCache } = await import("../../lib/merchant-staff-session.js");
    writeMerchantStaffActiveCache(STAFF_ID, true);
    const { etaRoutes } = await import("./eta.routes.js");
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(etaRoutes, { prefix: "/v1/eta" });
    await app.ready();
  });

  after(async () => {
    try {
      await app?.close();
      const { resetDbPoolAsync } = await import("../../db/client.js");
      await resetDbPoolAsync().catch(() => undefined);
      await cleanup(sql);
      const [left] = await sql<{ n: string }[]>`
        SELECT (SELECT count(*) FROM orders_core WHERE order_id LIKE ${`${TAG}%`})
             + (SELECT count(*) FROM customers WHERE customer_id LIKE ${`${lower}%`})
             + (SELECT count(*) FROM merchant_parents WHERE parent_merchant_id LIKE ${`${TAG}%`}) AS n`;
      assert.equal(Number(left!.n), 0, "synthetic rows removed");
    } finally {
      for (const k of SWITCHES) delete process.env[k];
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  const bearer = async (sub: string, claims: Record<string, unknown>) => ({
    authorization: `Bearer ${await token(sub, claims)}`,
  });
  type Headers = Record<string, string>;
  const view = (headers: Headers, ref: string) =>
    app.inject({ method: "GET", url: `/v1/eta/orders/${encodeURIComponent(ref)}`, headers });
  const timeline = (headers: Headers, ref: string) =>
    app.inject({ method: "GET", url: `/v1/eta/orders/${encodeURIComponent(ref)}/timeline`, headers });
  const history = (headers: Headers, ref: string) =>
    app.inject({ method: "GET", url: `/v1/eta/orders/${encodeURIComponent(ref)}/history?audience=admin`, headers });
  const drift = (headers: Headers) => app.inject({ method: "GET", url: "/v1/eta/analytics/drift?days=7", headers });
  const recalc = (headers: Headers, ref: string) =>
    app.inject({
      method: "POST",
      url: `/v1/eta/orders/${encodeURIComponent(ref)}/recalc`,
      headers,
      payload: { reason: "STATUS_CHANGE" },
    });

  type Res = Awaited<ReturnType<typeof view>>;
  const served = (res: Res, what: string) => assert.equal(res.statusCode, 200, `${what}: ${res.body}`);
  const forbidden = (res: Res, what: string) => {
    assert.equal(res.statusCode, 403, `${what}: ${res.body}`);
    assert.deepEqual(res.json(), { ok: false, error: "forbidden" }, what);
  };
  const authRequired = (res: Res, what: string) => {
    assert.equal(res.statusCode, 401, `${what}: ${res.body}`);
    assert.deepEqual(res.json(), { ok: false, error: "authentication_required" }, what);
  };
  /** Runs `fn` and asserts no stubbed ETA engine was reached. */
  const noEngineCalls = async (fn: () => Promise<void>) => {
    const before = engineCalls.length;
    await fn();
    assert.deepEqual(engineCalls.slice(before), [], "a refused request never reaches the ETA engines");
  };
  const withSwitchOff = async (name: (typeof SWITCHES)[number], fn: () => Promise<void>) => {
    process.env[name] = "off";
    try {
      await fn();
    } finally {
      delete process.env[name];
    }
  };

  test("customer: own orders (order id, formatted id, core id) on view, timeline and recalc; another customer refused", async () => {
    const a = await bearer(s!.customerA, { role: "customer" });
    for (const ref of [s!.o1.orderId, ...(s!.o1.formatted ? [s!.o1.formatted] : []), String(s!.o2.pk)]) {
      served(await view(a, ref), `customer A view ${ref}`);
    }
    served(await timeline(a, s!.o1.orderId), "customer A timeline");
    served(await recalc(a, s!.o1.orderId), "customer A recalc");
    await noEngineCalls(async () => {
      forbidden(await view(a, s!.o3.orderId), "customer A view of B's order");
      forbidden(await timeline(a, s!.o3.orderId), "customer A timeline of B's order");
      forbidden(await recalc(a, s!.o3.orderId), "customer A recalc of B's order");
    });
    const b = await bearer(s!.customerB, { role: "customer" });
    served(await view(b, s!.o3.orderId), "customer B view own");
    await noEngineCalls(async () => forbidden(await view(b, s!.o1.orderId), "customer B view of A's order"));
  });

  test("rider: assigned orders (orders_core or orders_food) served; others refused", async () => {
    const r1 = await bearer(`usr_${s!.rider1}`, { role: "rider" });
    served(await view(r1, s!.o1.orderId), "rider 1 view assigned");
    served(await recalc(r1, s!.o1.orderId), "rider 1 recalc assigned");
    const r2 = await bearer(`usr_${s!.rider2}`, { role: "rider" });
    served(await view(r2, s!.o2.orderId), "rider 2 view, assigned through orders_food");
    await noEngineCalls(async () => {
      forbidden(await view(r2, s!.o1.orderId), "rider 2 view of rider 1's order");
      forbidden(await view(r1, s!.o3.orderId), "rider 1 view of an order not assigned or offered");
      forbidden(await recalc(r2, s!.o1.orderId), "rider 2 recalc of rider 1's order");
    });
  });

  test("merchant: orders of the parent's stores; staff only their store; another merchant refused", async () => {
    const owner = await bearer(s!.parent1, { role: "merchant" });
    served(await view(owner, s!.o1.orderId), "owner view store 1a");
    served(await view(owner, s!.o2.orderId), "owner view store 1b");
    if (s!.o1.formatted) served(await view(owner, s!.o1.formatted), "owner view by formatted id, as the app sends");
    const staff = await bearer(s!.parent1, {
      role: "merchant",
      merchant_access_role: "STAFF",
      merchant_staff_id: STAFF_ID,
      merchant_store_id: s!.store1a,
    });
    served(await view(staff, s!.o1.orderId), "staff view own store");
    const other = await bearer(s!.parent2, { role: "merchant" });
    await noEngineCalls(async () => {
      forbidden(await view(owner, s!.o3.orderId), "owner view of another parent's store");
      forbidden(await view(staff, s!.o2.orderId), "staff view of another store of the parent");
      forbidden(await view(other, s!.o1.orderId), "another merchant");
      forbidden(await recalc(other, s!.o1.orderId), "another merchant recalc");
    });
  });

  test("other roles are refused; unknown orders are refused for signed-in callers", async () => {
    await noEngineCalls(async () => {
      for (const role of ["support", "admin"]) {
        const h = await bearer(`${lower}-${role}`, { role });
        forbidden(await view(h, s!.o1.orderId), `${role} view`);
        forbidden(await recalc(h, s!.o1.orderId), `${role} recalc`);
      }
      const a = await bearer(s!.customerA, { role: "customer" });
      forbidden(await view(a, `${TAG}99`), "unknown order");
    });
  });

  test("audit routes (history, drift) refuse signed-in callers", async () => {
    const a = await bearer(s!.customerA, { role: "customer" });
    const owner = await bearer(s!.parent1, { role: "merchant" });
    await noEngineCalls(async () => {
      forbidden(await history(a, s!.o1.orderId), "customer history of own order");
      forbidden(await history(owner, s!.o1.orderId), "merchant history");
      forbidden(await drift(a), "customer drift");
      forbidden(await drift(owner), "merchant drift");
    });
  });

  test("anonymous: served while the switches are on (default); refused with 401 when off", async () => {
    const none: Headers = {};
    const invalid: Headers = { authorization: "Bearer not-a-valid-token" };
    for (const h of [none, invalid]) {
      served(await view(h, s!.o1.orderId), "anonymous view");
      served(await timeline(h, s!.o1.orderId), "anonymous timeline");
      served(await recalc(h, s!.o1.orderId), "anonymous recalc");
      // The audit routes have their own switch, default off.
      await noEngineCalls(async () => {
        authRequired(await history(h, s!.o1.orderId), "anonymous history, audit reads off (default)");
        authRequired(await drift(h), "anonymous drift, audit reads off (default)");
      });
    }
    process.env.ETA_ANONYMOUS_AUDIT_READS = "on";
    try {
      for (const h of [none, invalid]) {
        served(await history(h, s!.o1.orderId), "anonymous history, audit reads on");
        served(await drift(h), "anonymous drift, audit reads on");
      }
    } finally {
      delete process.env.ETA_ANONYMOUS_AUDIT_READS;
    }
    await withSwitchOff("ETA_ANONYMOUS_READS", async () => {
      for (const h of [none, invalid]) {
        await noEngineCalls(async () => {
          authRequired(await view(h, s!.o1.orderId), "anonymous view, reads off");
          authRequired(await timeline(h, s!.o1.orderId), "anonymous timeline, reads off");
          authRequired(await history(h, s!.o1.orderId), "anonymous history, reads off");
          authRequired(await drift(h), "anonymous drift, reads off");
        });
        served(await recalc(h, s!.o1.orderId), "anonymous recalc keeps its own switch");
      }
      served(await view(await bearer(s!.customerA, { role: "customer" }), s!.o1.orderId), "signed-in owner still served");
    });
    await withSwitchOff("ETA_ANONYMOUS_RECALC", async () => {
      await noEngineCalls(async () => authRequired(await recalc(none, s!.o1.orderId), "anonymous recalc, recalc off"));
      served(await view(none, s!.o1.orderId), "anonymous reads keep their own switch");
    });
  });

  test("internal secret (either header) is served on every route, also with anonymous access off", async () => {
    process.env.ETA_ANONYMOUS_READS = "off";
    process.env.ETA_ANONYMOUS_RECALC = "off";
    try {
      for (const h of [{ "x-internal-secret": INTERNAL_TOKEN }, { "x-internal-token": INTERNAL_TOKEN }]) {
        served(await view(h, s!.o3.orderId), "internal view");
        served(await timeline(h, s!.o3.orderId), "internal timeline");
        served(await history(h, s!.o3.orderId), "internal history");
        served(await drift(h), "internal drift");
        served(await recalc(h, s!.o3.orderId), "internal recalc");
      }
      await noEngineCalls(async () => {
        authRequired(await recalc({ "x-internal-token": "wrong-secret-value" }, s!.o3.orderId), "wrong secret");
        authRequired(await history({ "x-internal-secret": "wrong-secret-value" }, s!.o3.orderId), "wrong secret");
      });
    } finally {
      delete process.env.ETA_ANONYMOUS_READS;
      delete process.env.ETA_ANONYMOUS_RECALC;
    }
  });

  test("ETA_CALLER_ACCESS off serves signed-in callers as requested", async () => {
    const b = await bearer(s!.customerB, { role: "customer" });
    await withSwitchOff("ETA_CALLER_ACCESS", async () => {
      served(await view(b, s!.o1.orderId), "customer B view of A's order, switch off");
      served(await history(b, s!.o1.orderId), "customer B history, switch off");
    });
    forbidden(await view(b, s!.o1.orderId), "switch back on");
  });
});
