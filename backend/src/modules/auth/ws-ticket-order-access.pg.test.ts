/**
 * Order channel access in ws tickets, through the real POST /v1/auth/ws-ticket route on REAL
 * PostgreSQL (synthetic rows, removed afterwards; local database only, gm_local_dev_marker).
 *
 * Per role: the caller with access gets the order channels, another caller gets none, and the
 * role's kill switch off returns every requested channel. Internal (dashboard proxy) tickets are
 * as requested.
 */
import { after, before, describe, test } from "node:test";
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
const SWITCHES = [
  "WS_TICKET_ORDER_OWNERSHIP",
  "WS_TICKET_RIDER_ORDER_ACCESS",
  "WS_TICKET_MERCHANT_ORDER_ACCESS",
  "WS_TICKET_OTHER_ROLE_ORDER_ACCESS",
] as const;

const RUN = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`.toUpperCase();
const TAG = `GMWT${RUN}`;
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
        VALUES (${authSub}, ${`Ticket Customer ${suffix}`}, ${phone(n)}, gen_random_uuid()) RETURNING id`;
      return { pk: Number(c!.id), authSub };
    };
    const custA = await customer(1, "a");
    const custB = await customer(2, "b");
    const parent = async (n: number, suffix: string) => {
      const publicId = `${TAG}-${suffix}`;
      const [p] = await sql<{ id: string }[]>`
        INSERT INTO merchant_parents (parent_merchant_id, parent_name, owner_name, registered_phone)
        VALUES (${publicId}, 'Ticket Parent', 'Ticket Owner', ${phone(n)}) RETURNING id`;
      return { pk: Number(p!.id), publicId };
    };
    const p1 = await parent(3, "P1");
    const p2 = await parent(4, "P2");
    const store = async (parentPk: number, suffix: string) => {
      const [s] = await sql<{ id: string }[]>`
        INSERT INTO merchant_stores (store_id, parent_id, store_name, full_address, city, state, postal_code,
                                     store_type, latitude, longitude)
        VALUES (${`${TAG}-${suffix}`}, ${parentPk}, 'Ticket store', 'Synthetic address', 'Kolkata', 'West Bengal',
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
        VALUES (${id}, ${phone(10 + n)}, 'Ticket Test Rider', 'ACTIVE', 'ONLINE', 22.579, 88.368)`;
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
    SELECT id FROM riders WHERE id = ANY(${[riderPk(1), riderPk(2)]}::int[]) AND name = 'Ticket Test Rider'`;
  await deleteWithRefs(sql, "riders", riders.map((r) => Number(r.id)), "int");
  const stores = await sql<{ id: string }[]>`SELECT id FROM merchant_stores WHERE store_id LIKE ${like}`;
  await deleteWithRefs(sql, "merchant_stores", stores.map((s) => Number(s.id)), "bigint");
  const parents = await sql<{ id: string }[]>`SELECT id FROM merchant_parents WHERE parent_merchant_id LIKE ${like}`;
  await deleteWithRefs(sql, "merchant_parents", parents.map((p) => Number(p.id)), "bigint");
  const customers = await sql<{ id: string }[]>`SELECT id FROM customers WHERE customer_id LIKE ${`${lower}%`}`;
  await deleteWithRefs(sql, "customers", customers.map((c) => Number(c.id)), "bigint");
}

describe("ws ticket order channels on real PostgreSQL", { skip }, () => {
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
    const { wsTicketRoutes } = await import("./ws-ticket.routes.js");
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(wsTicketRoutes, { prefix: "/v1" });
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

  async function mint(headers: Record<string, string>, body: Record<string, unknown>): Promise<string[]> {
    const res = await app.inject({ method: "POST", url: "/v1/auth/ws-ticket", payload: body, headers });
    assert.equal(res.statusCode, 200, res.body);
    const json = res.json() as { channels: string[] };
    return json.channels.filter((c) => c.startsWith("order:") || c.startsWith("rider:")).sort();
  }
  const bearer = async (sub: string, claims: Record<string, unknown>) => ({
    authorization: `Bearer ${await token(sub, claims)}`,
  });
  const ch = (...ids: string[]) => ids.map((id) => `order:${id.toUpperCase()}`);
  const withSwitchOff = async (name: (typeof SWITCHES)[number], fn: () => Promise<void>) => {
    process.env[name] = "off";
    try {
      await fn();
    } finally {
      delete process.env[name];
    }
  };
  const all = () => [s!.o1.orderId, s!.o2.orderId, s!.o3.orderId];

  test("customer: own orders only (order id, formatted id and core id); another customer none; kill switch", async () => {
    const own = await bearer(s!.customerA, { role: "customer" });
    const formatted = s!.o1.formatted ? [s!.o1.formatted] : [];
    // A core id passes the ticket's id pattern only from 4 digits (a fresh CI database starts at 1).
    const corePk = String(s!.o2.pk).length >= 4 ? [String(s!.o2.pk)] : [s!.o2.orderId];
    assert.deepEqual(
      await mint(own, { orderIds: [s!.o1.orderId, ...formatted, ...corePk, s!.o3.orderId] }),
      ch(s!.o1.orderId, ...formatted, ...corePk).sort(),
    );
    const other = await bearer(s!.customerB, { role: "customer" });
    assert.deepEqual(await mint(other, { orderIds: [s!.o1.orderId, s!.o2.orderId] }), []);
    await withSwitchOff("WS_TICKET_ORDER_OWNERSHIP", async () => {
      assert.deepEqual(await mint(other, { orderIds: [s!.o1.orderId] }), ch(s!.o1.orderId));
    });
  });

  test("rider: assigned orders and own rider channel only; another rider none; kill switch", async () => {
    const r1 = await bearer(`usr_${s!.rider1}`, { role: "rider" });
    assert.deepEqual(
      await mint(r1, { riderId: s!.rider1, orderIds: all() }),
      [...ch(s!.o1.orderId), `rider:${s!.rider1}`].sort(),
    );
    const r2 = await bearer(`usr_${s!.rider2}`, { role: "rider" });
    assert.deepEqual(
      await mint(r2, { riderId: s!.rider2, orderIds: all() }),
      [...ch(s!.o2.orderId), `rider:${s!.rider2}`].sort(),
      "assigned through orders_food",
    );
    assert.deepEqual(await mint(r2, { riderId: s!.rider1, orderIds: [s!.o1.orderId] }), [], "not another rider's channel or order");
    await withSwitchOff("WS_TICKET_RIDER_ORDER_ACCESS", async () => {
      assert.deepEqual(
        await mint(r2, { riderId: s!.rider1, orderIds: [s!.o1.orderId] }),
        [...ch(s!.o1.orderId), `rider:${s!.rider1}`].sort(),
      );
    });
  });

  test("merchant: orders of the parent's stores; staff only their store; another merchant none; kill switch", async () => {
    const owner = await bearer(s!.parent1, { role: "merchant" });
    assert.deepEqual(await mint(owner, { orderIds: all() }), ch(s!.o1.orderId, s!.o2.orderId).sort());
    if (s!.o1.formatted) {
      assert.deepEqual(await mint(owner, { orderIds: [s!.o1.formatted] }), ch(s!.o1.formatted), "formatted id, as the app sends");
    }
    const staff = await bearer(s!.parent1, {
      role: "merchant",
      merchant_access_role: "STAFF",
      merchant_staff_id: STAFF_ID,
      merchant_store_id: s!.store1a,
    });
    assert.deepEqual(await mint(staff, { orderIds: all() }), ch(s!.o1.orderId));
    const other = await bearer(s!.parent2, { role: "merchant" });
    assert.deepEqual(await mint(other, { orderIds: [s!.o1.orderId, s!.o2.orderId] }), []);
    await withSwitchOff("WS_TICKET_MERCHANT_ORDER_ACCESS", async () => {
      assert.deepEqual(await mint(other, { orderIds: [s!.o1.orderId] }), ch(s!.o1.orderId));
    });
  });

  test("other roles: no order channels; kill switch", async () => {
    const support = await bearer(`${lower}-support`, { role: "support" });
    assert.deepEqual(await mint(support, { orderIds: [s!.o1.orderId], riderId: s!.rider1 }), []);
    await withSwitchOff("WS_TICKET_OTHER_ROLE_ORDER_ACCESS", async () => {
      assert.deepEqual(await mint(support, { orderIds: [s!.o1.orderId] }), ch(s!.o1.orderId));
    });
  });

  test("internal (dashboard proxy) tickets carry the requested order channels", async () => {
    const headers = { "x-internal-secret": INTERNAL_TOKEN, "x-actor-sub": `${lower}-admin`, "x-actor-role": "admin" };
    assert.deepEqual(await mint(headers, { orderIds: all() }), ch(...all()).sort());
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/ws-ticket",
      payload: { orderIds: all() },
      headers: { "x-internal-secret": "wrong-secret-value" },
    });
    assert.equal(res.statusCode, 401);
  });
});
