/**
 * W10-01 on REAL PostgreSQL (+ local Redis when REDIS_INTEGRATION_URL is set), with the synthetic
 * order fixtures:
 *
 *  - ws ticket: a customer gets `customer:{own id}` (never one named in the body) and only the
 *    order channels of their own orders; another customer asking for those orders gets none;
 *    kill switches restore the previous ticket; a rider ticket carries the rider's own channel and
 *    only the order channels of orders assigned to the rider (ws-ticket-order-access.ts).
 *  - publish path: a state-changing order event becomes one hint on the owner's channel (alias
 *    double-publish deduplicated), rider location does not, post-commit hints always go out, and
 *    the other customer's channel hears nothing.
 *
 * Local development database only (gm_local_dev_marker); rows are synthetic and removed.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { SignJWT } from "jose";
import {
  createOrderFixtures,
  cleanupOrderFixtures,
  orderFixtureTables,
  type FixtureKind,
  type FixtureState,
  type OrderFixtureSet,
} from "../../../test-support/order-fixtures.js";
import { pgTestSkip } from "../../../test-support/pg-required-tables.js";

const URL_ = (process.env.DB_INTEGRATION_URL ?? "").trim();
const REDIS_URL = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
const LOCAL = /^postgres(ql)?:\/\/[^@]+@(localhost|127\.0\.0\.1)(:\d+)?\//;
const LOCAL_REDIS = /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/;
if (URL_ && !LOCAL.test(URL_)) throw new Error("DB_INTEGRATION_URL must point at a local database");
if (REDIS_URL && !LOCAL_REDIS.test(REDIS_URL)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");
const KINDS: FixtureKind[] = ["food"];
const STATES: FixtureState[] = ["preparing", "picked_up"];
const skip = await pgTestSkip(URL_, orderFixtureTables({ kinds: KINDS, states: STATES }));
const JWT_SECRET = "dev-jwt-secret-for-local-tests-only-0123456789";

async function token(sub: string, role: string): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(new TextEncoder().encode(JWT_SECRET));
}

describe("W10-01 customer order push on real PostgreSQL", { skip }, () => {
  let sql: postgres.Sql;
  let lockConn: postgres.ReservedSql | null = null;
  let set: OrderFixtureSet | null = null;
  let app: FastifyInstance;

  before(async () => {
    sql = postgres(URL_, { max: 2, prepare: false, onnotice: () => undefined });
    lockConn = await sql.reserve();
    await lockConn`SELECT pg_advisory_lock(hashtext('gm-backend-pg-tests'))`;
    for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_") && k !== "REDIS_INTEGRATION_URL") delete process.env[k];
    Object.assign(process.env, {
      NODE_ENV: "test",
      DATABASE_URL: URL_,
      SUPABASE_URL: "http://127.0.0.1:9",
      SUPABASE_ANON_KEY: "dev-anon-key-local",
      SUPABASE_SERVICE_ROLE_KEY: "dev-placeholder-service",
      SUPABASE_JWT_SECRET: JWT_SECRET,
    });
    if (REDIS_URL) Object.assign(process.env, { REDIS_URL, REDIS_OPTIONAL: "true" });
    delete process.env.CUSTOMER_ORDER_STATE_PUSH;
    delete process.env.WS_TICKET_ORDER_OWNERSHIP;
    set = await createOrderFixtures(sql, { kinds: KINDS, states: STATES });
    const { wsTicketRoutes } = await import("../auth/ws-ticket.routes.js");
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(wsTicketRoutes, { prefix: "/v1" });
    await app.ready();
  });

  after(async () => {
    try {
      await app?.close();
      if (REDIS_URL) {
        const { closeRedis } = await import("@gatimitra/redis");
        await closeRedis().catch(() => undefined);
      }
      const { resetDbPoolAsync } = await import("../../db/client.js");
      await resetDbPoolAsync().catch(() => undefined);
      if (set) await cleanupOrderFixtures(sql, set);
    } finally {
      if (lockConn) {
        await lockConn`SELECT pg_advisory_unlock(hashtext('gm-backend-pg-tests'))`.catch(() => undefined);
        lockConn.release();
      }
      await sql.end({ timeout: 5 });
    }
  });

  async function mint(sub: string, role: string, body: Record<string, unknown>) {
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/ws-ticket",
      payload: body,
      headers: { authorization: `Bearer ${await token(sub, role)}` },
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as { channels: string[]; features: string[]; ticket: string };
  }

  test("a customer's ticket names their own channel and only their own orders", async () => {
    assert.ok(set);
    const own = set.orders[0]!;
    const ids = [own.orderIdText, own.formattedOrderId ?? own.orderIdText];
    const mine = await mint(set.customer.authSub, "customer", {
      orderIds: ids,
      // Not part of the schema: a body can never choose the customer channel.
      customerId: set.otherCustomer.pk,
    });
    assert.ok(mine.channels.includes(`customer:${set.customer.pk}`), JSON.stringify(mine.channels));
    assert.ok(!mine.channels.includes(`customer:${set.otherCustomer.pk}`));
    assert.ok(mine.channels.includes(`order:${own.orderIdText}`));
    if (own.formattedOrderId) assert.ok(mine.channels.includes(`order:${own.formattedOrderId.toUpperCase()}`));
    assert.deepEqual(mine.features, ["order-state-v1"]);

    const theirs = await mint(set.otherCustomer.authSub, "customer", { orderIds: ids });
    assert.ok(theirs.channels.includes(`customer:${set.otherCustomer.pk}`));
    assert.deepEqual(
      theirs.channels.filter((c) => c.startsWith("order:") || c === `customer:${set!.customer.pk}`),
      [],
      "another customer gets neither the owner's channel nor the owner's order channels",
    );
  });

  test("kill switches restore the earlier ticket", async () => {
    assert.ok(set);
    const own = set.orders[0]!;
    process.env.CUSTOMER_ORDER_STATE_PUSH = "off";
    process.env.WS_TICKET_ORDER_OWNERSHIP = "off";
    try {
      const t = await mint(set.otherCustomer.authSub, "customer", { orderIds: [own.orderIdText] });
      assert.deepEqual(t.features, []);
      assert.ok(!t.channels.some((c) => c.startsWith("customer:")));
      assert.ok(t.channels.includes(`order:${own.orderIdText}`), "previous rule, as before W10-01");
    } finally {
      delete process.env.CUSTOMER_ORDER_STATE_PUSH;
      delete process.env.WS_TICKET_ORDER_OWNERSHIP;
    }
  });

  test("rider tickets: own rider channel, order channels only for orders assigned to the rider", async () => {
    assert.ok(set);
    const assigned = set.orders.find((o) => o.state === "picked_up")!;
    const notAssigned = set.orders.find((o) => o.state === "preparing")!;
    const t = await mint(`usr_${set.rider.id}`, "rider", {
      riderId: set.rider.id,
      orderIds: [assigned.orderIdText, notAssigned.orderIdText],
    });
    assert.deepEqual(
      t.channels.sort(),
      [`order:${assigned.orderIdText.toUpperCase()}`, `rider:${set.rider.id}`, "config:referral"].sort(),
    );
    assert.deepEqual(t.features, [], "no customer channel or feature on a rider ticket");
  });

  test("state-changing order events reach the owner's channel once; location does not", { skip: REDIS_URL ? false : "REDIS_INTEGRATION_URL not set" }, async () => {
    assert.ok(set);
    const { default: Redis } = await import("ioredis");
    const sub = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    const got: Record<string, Array<Record<string, unknown>>> = {};
    const mineCh = `customer:${set.customer.pk}`;
    const otherCh = `customer:${set.otherCustomer.pk}`;
    try {
      await sub.connect();
      sub.on("message", (ch: string, msg: string) => (got[ch] ??= []).push(JSON.parse(msg)));
      await sub.subscribe(mineCh, otherCh);
      const { publishOrderEvent } = await import("./publish.js");
      const { hintOrderStateChanged, clearOrderOwnerCacheForTests } = await import("./customer-order-state.js");
      clearOrderOwnerCacheForTests();
      const order = set.orders.find((o) => o.state === "preparing")!;
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

      await publishOrderEvent(order.orderIdText, { type: "status_changed", status: "READY_FOR_PICKUP", source: "merchant" });
      if (order.formattedOrderId) {
        await publishOrderEvent(order.formattedOrderId, { type: "status_changed", status: "READY_FOR_PICKUP", source: "merchant" });
      }
      await publishOrderEvent(order.orderIdText, { type: "rider.location.updated.v1", lat: 1, lng: 2 });
      await publishOrderEvent(order.orderIdText, { type: "eta.updated.v1" });
      const deadline = Date.now() + 5_000;
      while ((got[mineCh]?.length ?? 0) < 1 && Date.now() < deadline) await wait(25);
      await wait(400);
      assert.equal(got[mineCh]?.length, 1, JSON.stringify(got));
      const ev = got[mineCh]![0]!;
      assert.equal(ev.type, "order.state.changed.v1");
      assert.equal(ev.orderId, order.orderIdText);
      assert.equal(ev.status, "READY_FOR_PICKUP");
      assert.equal(typeof ev.version, "number");

      hintOrderStateChanged(order.corePk, "RIDER_ASSIGNED", "rider");
      while ((got[mineCh]?.length ?? 0) < 2 && Date.now() < deadline + 5_000) await wait(25);
      assert.equal(got[mineCh]?.length, 2);
      assert.ok(Number(got[mineCh]![1]!.version) > Number(ev.version), "versions increase");
      await wait(200);
      assert.equal(got[otherCh], undefined, "the other customer's channel heard nothing");
    } finally {
      await sub.quit().catch(() => undefined);
    }
  });
});
