/**
 * Route-level: POST /v1/rider/onboarding/update-stage cannot be used to bypass rider
 * activation. A session may only move its OWN onboarding stage, and never to APPROVAL or
 * ACTIVE (those are reached only through the server-side document + payment checks).
 *
 * Nothing real is touched: env is a plain object with a test-only signing key, the database
 * is an in-memory stub that records writes, and the token is signed in-test.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createSecretKey } from "node:crypto";
import Fastify from "fastify";
import { SignJWT } from "jose";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";

// Test-only signing key (never a real secret).
const TEST_JWT_SECRET = "test-only-jwt-secret-for-rider-stage-route-0123456789";

type StubRider = { id: number; onboardingStage: string; status: string };

async function buildApp(t: TestContext, riderRow: StubRider | null) {
  const env = new Proxy(
    { NODE_ENV: "test", SUPABASE_JWT_SECRET: TEST_JWT_SECRET } as Record<string, unknown>,
    { get: (o, k) => (o as Record<string | symbol, unknown>)[k] },
  );
  t.mock.module("../../config/env.js", { namedExports: { getEnv: () => env } });

  const writes: unknown[] = [];
  const reads: unknown[] = [];
  const stubDb = {
    select: () => ({
      from: () => ({
        where: (cond: unknown) => ({
          limit: async () => {
            reads.push(cond);
            return riderRow ? [riderRow] : [];
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => ({
        where: async () => {
          writes.push(values);
        },
      }),
    }),
  };
  const realClient = await import("../../db/client.js");
  t.mock.module("../../db/client.js", {
    namedExports: { ...realClient, getDb: () => stubDb },
  });

  const { riderRoutes } = await import(`./rider.routes.js?v=${Math.random()}`);
  const app = Fastify({ logger: false });
  // Same compilers src/index.ts installs (never import src/index.ts: it loads backend/.env).
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(riderRoutes, { prefix: "/v1/rider" });
  await app.ready();
  t.after(() => app.close());
  return { app, writes, reads };
}

async function riderToken(riderId: number): Promise<string> {
  return new SignJWT({ role: "rider" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(`usr_${riderId}`)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(createSecretKey(Buffer.from(TEST_JWT_SECRET, "utf-8")));
}

const updateStage = async (app: Awaited<ReturnType<typeof buildApp>>["app"], token: string | null, body: object) =>
  app.inject({
    method: "POST",
    url: "/v1/rider/onboarding/update-stage",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    payload: body,
  });

test("no token: 401, nothing read or written", async (t) => {
  const { app, writes, reads } = await buildApp(t, { id: 101, onboardingStage: "KYC", status: "INACTIVE" });
  const res = await updateStage(app, null, { riderId: 101, stage: "KYC" });
  assert.equal(res.statusCode, 401);
  assert.equal(reads.length, 0);
  assert.equal(writes.length, 0);
});

test("another rider's id in the body: 403, nothing read or written", async (t) => {
  const { app, writes, reads } = await buildApp(t, { id: 202, onboardingStage: "PAYMENT", status: "INACTIVE" });
  const res = await updateStage(app, await riderToken(101), { riderId: 202, stage: "KYC" });
  assert.equal(res.statusCode, 403);
  assert.equal(res.json().error, "Rider mismatch");
  assert.equal(reads.length, 0);
  assert.equal(writes.length, 0);
});

for (const stage of ["ACTIVE", "APPROVAL"] as const) {
  test(`own rider requesting ${stage} directly: 400, stage not written`, async (t) => {
    const { app, writes } = await buildApp(t, { id: 101, onboardingStage: "PAYMENT", status: "INACTIVE" });
    const res = await updateStage(app, await riderToken(101), { riderId: 101, stage });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /Illegal onboarding stage transition/);
    assert.equal(writes.length, 0);
  });
}

test("own rider, allowed transition (MOBILE_VERIFIED -> KYC): 200 and the stage is written", async (t) => {
  const { app, writes } = await buildApp(t, { id: 101, onboardingStage: "MOBILE_VERIFIED", status: "INACTIVE" });
  const res = await updateStage(app, await riderToken(101), { riderId: 101, stage: "KYC" });
  assert.equal(res.statusCode, 200);
  assert.equal(writes.length, 1);
  assert.equal((writes[0] as { onboardingStage: string }).onboardingStage, "KYC");
});
