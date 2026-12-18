/**
 * Route-level: the older single-call POST /v1/orders never creates an unpaid order.
 * Current apps place orders only via /pending → payment → finalize.
 *
 * Nothing real is touched: env is a plain object and the database stub records whether
 * the handler reached it.
 */
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { SignJWT } from "jose";
import { createSecretKey } from "node:crypto";

const TEST_JWT_SECRET = "test-only-jwt-secret-for-legacy-order-tests-0123456789";
const state = { handlerDbCalls: 0 };
let app: FastifyInstance;

before(async () => {
  const env = new Proxy(
    { NODE_ENV: "test", SUPABASE_JWT_SECRET: TEST_JWT_SECRET, BILLING_RULES_ENABLED: false } as Record<string, unknown>,
    { get: (o, k) => (o as Record<string | symbol, unknown>)[k] }
  );
  const realEnv = await import("../../config/env.js");
  mock.module("../../config/env.js", { namedExports: { ...realEnv, getEnv: () => env } });
  const realDb = await import("../../db/client.js");
  let authLookups = 0;
  mock.module("../../db/client.js", {
    namedExports: {
      ...realDb,
      getDb: () => ({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                // First lookup per request is the auth plugin's session check.
                authLookups += 1;
                if (authLookups % 2 === 0) state.handlerDbCalls += 1;
                return [{ id: 1, sessionsInvalidBefore: null }];
              },
            }),
          }),
        }),
      }),
    },
  });
  const { orderRoutes } = await import("./order.routes.js");
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(orderRoutes, { prefix: "/v1/orders" });
  await app.ready();
});

after(async () => {
  await app?.close();
});

beforeEach(() => {
  state.handlerDbCalls = 0;
});

async function token(): Promise<string> {
  return new SignJWT({ role: "customer" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("00000000-0000-4000-8000-000000000002")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(createSecretKey(Buffer.from(TEST_JWT_SECRET, "utf-8")));
}

const unpaidBody = {
  merchantId: "1",
  items: [{ menuItemId: "1", itemName: "Item", quantity: 1, basePrice: 100 }],
  addressId: "1",
  paymentMethod: "online",
};

test("unpaid legacy placement is refused before any order work", async () => {
  const res = await app.inject({
    method: "POST",
    url: "/v1/orders",
    payload: unpaidBody,
    headers: { authorization: `Bearer ${await token()}` },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(state.handlerDbCalls, 0);
  const body = res.json() as { error?: string };
  if (body.error !== "PAYMENT_REQUIRED") {
    assert.fail(`expected PAYMENT_REQUIRED, got ${res.body.slice(0, 200)}`);
  }
});

test("unauthenticated callers are rejected", async () => {
  const res = await app.inject({ method: "POST", url: "/v1/orders", payload: unpaidBody });
  assert.equal(res.statusCode, 401);
});
