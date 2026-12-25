/**
 * ws-gateway core: a socket hears exactly the channels in its signed ticket.
 *
 * Unit part: channel filtering, per-channel isolation, ready frame, ticket verification.
 * In-process part: the real Fastify websocket route with two customers' tickets.
 * Redis part (REDIS_INTEGRATION_URL, local only): a hint published through Redis Pub/Sub on
 * `customer:A` reaches customer A's socket and never customer B's.
 *
 *   node --import tsx/esm --test src/app.test.ts
 */
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { randomUUID } from "node:crypto";
import {
  GATEWAY_FEATURES,
  PATTERNS,
  buildGatewayApp,
  channelsFromClaims,
  createRegistry,
  createTicketVerifier,
  readyFrame,
  type Subscriber,
} from "./app.js";

const SECRET = "test-only-ws-gateway-secret-0123456789abcdef";

async function ticket(sub: string, channels: string[], opts: { secret?: string; aud?: string; exp?: string } = {}) {
  return new SignJWT({ channels, role: "customer" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("backend")
    .setAudience(opts.aud ?? "ws-gateway")
    .setSubject(sub)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "60s")
    .sign(new TextEncoder().encode(opts.secret ?? SECRET));
}

function fakeSub(userId: string): Subscriber & { got: string[] } {
  const got: string[] = [];
  return { got, send: (s) => got.push(s), close: () => {}, ping: () => {}, lastPong: Date.now(), channels: new Set(), userId };
}

describe("ws-gateway core (unit)", () => {
  test("customer:* is pattern-subscribed and advertised", () => {
    assert.ok((PATTERNS as readonly string[]).includes("customer:*"));
    const frame = JSON.parse(readyFrame(["customer:7"]));
    assert.deepEqual(frame, { type: "ready", channels: ["customer:7"], features: [...GATEWAY_FEATURES] });
    assert.ok(frame.features.includes("order-state-v1"));
  });

  test("only well-formed channel names from the ticket are opened", () => {
    assert.deepEqual(
      channelsFromClaims({ channels: ["customer:12", "order:GM1-A", "customer:12", "bad channel", "Customer:1", "x", 5 as never, "*"] }),
      ["customer:12", "order:GM1-A"],
    );
    assert.deepEqual(channelsFromClaims({ channels: undefined as never }), []);
  });

  test("a message on customer:A is delivered to A's sockets only", () => {
    const reg = createRegistry();
    const a = fakeSub("a");
    const b = fakeSub("b");
    reg.add(a);
    reg.add(b);
    reg.subscribe("customer:1", a);
    reg.subscribe("customer:2", b);
    assert.equal(reg.deliver("customer:1", "m1"), 1);
    assert.deepEqual(a.got, ["m1"]);
    assert.deepEqual(b.got, []);
    assert.equal(reg.deliver("customer:3", "nobody"), 0);
    reg.unsubscribeAll(a);
    assert.equal(reg.deliver("customer:1", "m2"), 0);
    assert.equal(reg.channelSubscribers.has("customer:1"), false);
  });

  test("tickets with a wrong secret, audience or expiry are refused", async () => {
    const verify = createTicketVerifier(SECRET);
    assert.ok(await verify(await ticket("u1", ["customer:1"])));
    assert.equal(await verify(await ticket("u1", ["customer:1"], { secret: "another-secret-0123456789abcdef0123" })), null);
    assert.equal(await verify(await ticket("u1", ["customer:1"], { aud: "backend" })), null);
    assert.equal(await verify(await ticket("u1", ["customer:1"], { exp: "-10s" })), null);
    assert.equal(await verify("not-a-jwt"), null);
    const rotating = createTicketVerifier("new-secret-0123456789abcdef0123456789", SECRET);
    assert.ok(await rotating(await ticket("u1", ["customer:1"])), "previous secret accepted during rotation");
  });
});

type Client = { ws: WebSocket; frames: Array<Record<string, unknown>>; closed: Promise<{ code: number; reason: string }> };

async function connect(base: string, t: string): Promise<Client> {
  const ws = new WebSocket(`${base}/v1/ws?ticket=${encodeURIComponent(t)}`);
  const frames: Array<Record<string, unknown>> = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.addEventListener("close", (e) => resolve({ code: e.code, reason: e.reason }));
  });
  ws.addEventListener("message", (e) => frames.push(JSON.parse(String(e.data))));
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    ws.addEventListener("open", done, { once: true });
    ws.addEventListener("close", done, { once: true });
  });
  return { ws, frames, closed };
}

async function until(pred: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("ws-gateway websocket route (in process)", () => {
  const registry = createRegistry();
  const burned = new Set<string>();
  let appClose: (() => Promise<void>) | null = null;
  after(async () => {
    await appClose?.();
  });

  test("each customer's socket receives its own customer channel only; replays are refused", async () => {
    const app = await buildGatewayApp({
      verifyTicket: createTicketVerifier(SECRET),
      burnTicket: async (jti) => {
        if (burned.has(jti)) return false;
        burned.add(jti);
        return true;
      },
      registry,
      health: () => ({ ok: true, redis: false }),
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    appClose = () => app.close();
    const port = (app.server.address() as { port: number }).port;
    const base = `ws://127.0.0.1:${port}`;

    const tA = await ticket("cust-a", ["customer:101"]);
    const a = await connect(base, tA);
    const b = await connect(base, await ticket("cust-b", ["customer:202"]));
    await until(() => a.frames.length > 0 && b.frames.length > 0);
    assert.deepEqual(a.frames[0], { type: "ready", channels: ["customer:101"], features: ["order-state-v1"] });
    assert.deepEqual((b.frames[0] as { channels: string[] }).channels, ["customer:202"]);

    registry.deliver("customer:101", JSON.stringify({ type: "order.state.changed.v1", orderId: "GMA1", version: 1 }));
    registry.deliver("customer:202", JSON.stringify({ type: "order.state.changed.v1", orderId: "GMB1", version: 1 }));
    await until(() => a.frames.length > 1 && b.frames.length > 1);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(a.frames.slice(1).map((f) => f.orderId), ["GMA1"]);
    assert.deepEqual(b.frames.slice(1).map((f) => f.orderId), ["GMB1"]);

    // The same ticket cannot open a second socket.
    const replay = await connect(base, tA);
    assert.equal((await replay.closed).code, 4002);
    const forged = await connect(base, await ticket("cust-b", ["customer:101"], { secret: "forged-secret-0123456789abcdef0123" }));
    assert.equal((await forged.closed).code, 4001);

    a.ws.close();
    b.ws.close();
    await Promise.all([a.closed, b.closed]);
    await until(() => registry.allSockets.size === 0);
  });
});

const REDIS_URL = (process.env.REDIS_INTEGRATION_URL ?? "").trim();
const LOCAL_REDIS = /^redis:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\d+)?$/;
if (REDIS_URL && !LOCAL_REDIS.test(REDIS_URL)) throw new Error("REDIS_INTEGRATION_URL must be a local Redis");

describe("ws-gateway with real Redis Pub/Sub", { skip: REDIS_URL ? false : "REDIS_INTEGRATION_URL not set" }, () => {
  test("a hint published on customer:A reaches A and not B", async () => {
    const { default: Redis } = await import("ioredis");
    const sub = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    const pub = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
    const registry = createRegistry();
    const app = await buildGatewayApp({
      verifyTicket: createTicketVerifier(SECRET),
      burnTicket: async () => true,
      registry,
      health: () => ({ ok: true, redis: true }),
    });
    try {
      await sub.connect();
      await pub.connect();
      sub.on("pmessage", (_p: string, channel: string, message: string) => registry.deliver(channel, message));
      await sub.psubscribe(...PATTERNS);
      await app.listen({ port: 0, host: "127.0.0.1" });
      const base = `ws://127.0.0.1:${(app.server.address() as { port: number }).port}`;
      const run = Date.now();
      const chA = `customer:${run}1`;
      const chB = `customer:${run}2`;
      const a = await connect(base, await ticket("a", [chA]));
      const b = await connect(base, await ticket("b", [chB]));
      await until(() => a.frames.length > 0 && b.frames.length > 0);
      await pub.publish(chA, JSON.stringify({ type: "order.state.changed.v1", orderId: "GMRA", version: 5 }));
      await until(() => a.frames.length > 1);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(a.frames[1]?.orderId, "GMRA");
      assert.equal(b.frames.length, 1, "customer B received nothing");
      a.ws.close();
      b.ws.close();
      await Promise.all([a.closed, b.closed]);
    } finally {
      await app.close();
      await sub.quit().catch(() => undefined);
      await pub.quit().catch(() => undefined);
    }
  });
});
