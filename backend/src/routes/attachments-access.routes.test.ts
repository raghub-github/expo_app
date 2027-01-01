/**
 * GET /v1/attachments/proxy access control, end to end through the real route with an
 * in-memory storage mock: public catalogue keys redirect, private documents need the API's
 * signature, malformed/traversal keys are refused, and a refused request never reaches storage.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { deriveAttachmentSigningKey, signAttachmentKey } from "../lib/attachment-access-policy.js";

const SECRET = "route-test-secret-long-enough-1234";
const UUID = "3f2b8c1e-9a4d-4e21-b7c3-5d6e7f8a9b0c";
const RIDER_DL = "riders/1002/documents/dl/front.jpg";

async function buildApp(t: TestContext, env: Record<string, unknown> = { R2_SECRET_KEY: SECRET }) {
  const storageCalls: string[] = [];
  t.mock.module("../services/r2/r2Service.js", {
    namedExports: {
      getR2SignedUrl: async (key: string) => {
        storageCalls.push(`sign:${key}`);
        return `https://r2.test/${key}?X-Amz-Signature=1`;
      },
      getObjectByKey: async (key: string) => {
        storageCalls.push(`get:${key}`);
        return null;
      },
      uploadToR2: async (_b: Buffer, key: string) => {
        storageCalls.push(`put:${key}`);
        return key;
      },
      objectExists: async (key: string) => {
        storageCalls.push(`head:${key}`);
        return key.startsWith("_derivatives/");
      },
    },
  });
  t.mock.module("../config/env.js", { namedExports: { getEnv: () => env } });
  // Fresh copies so the cached signing key follows this test's env.
  t.mock.module("../lib/attachment-signing-key.js", {
    namedExports: {
      attachmentSigningKey: () =>
        deriveAttachmentSigningKey(String(env.ATTACHMENT_URL_SIGNING_SECRET || env.R2_SECRET_KEY || "")),
    },
  });
  const { attachmentsRoutes } = await import(`./attachments.routes.js?t=${Math.random()}`);
  const app = Fastify();
  await app.register(attachmentsRoutes, { prefix: "/v1" });
  t.after(() => app.close());
  return { app, storageCalls };
}

const proxy = (key: string, extra = "") => `/v1/attachments/proxy?key=${encodeURIComponent(key)}${extra}`;
function signed(key: string, nowMs = Date.now()) {
  const { exp, sig } = signAttachmentKey(deriveAttachmentSigningKey(SECRET)!, key, nowMs);
  return `&exp=${exp}&sig=${sig}`;
}

test("public catalogue and store-front keys still redirect without a signature", async (t) => {
  const { app } = await buildApp(t);
  for (const key of [
    "merchant-menu/stores/GMMC1/items/1/images/a.jpg",
    "docs/merchants/44/stores/GMMC1/onboarding/assets/banner/b.png",
    "admin/order-acceptance-sound/cafe-1.wav",
  ]) {
    const res = await app.inject({ method: "GET", url: proxy(key, "&original=1") });
    assert.equal(res.statusCode, 302, key);
    assert.equal(res.headers.location, `https://r2.test/${key}?X-Amz-Signature=1`);
  }
});

test("UUID-named customer uploads stay loadable by key (installed apps build these URLs)", async (t) => {
  const { app } = await buildApp(t);
  const res = await app.inject({ method: "GET", url: proxy(`tickets/images/79/${UUID}photo-1.jpg`) });
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers["cache-control"], "private, no-store");
});

test("private documents without a valid signature are refused before storage is touched", async (t) => {
  const { app, storageCalls } = await buildApp(t);
  const keys = [
    RIDER_DL,
    "riders/1002/documents/aadhaar/front.jpg",
    "riders/1002/documents/selfie/latest.jpg",
    "verification/cashfree/verif_1/x.jpg",
    "docs/merchants/44/stores/GMMC1/onboarding/documents/fssai_image_1.png",
    "docs/merchants/44/stores/GMMC1/onboarding/bank/bank_proof_1.png",
    "docs/merchants/44/stores/GMMC1/onboarding/agreement/contract.pdf",
    "orders/GM12345678/delivery-proof/1.jpg",
    "tickets/images/79/photo-1.jpg",
    "something-new/x.png",
  ];
  for (const key of keys) {
    for (const url of [proxy(key), proxy(key, "&w=320"), proxy(key, "&original=1")]) {
      const res = await app.inject({ method: "GET", url });
      assert.equal(res.statusCode, 403, url);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.equal(res.headers.location, undefined);
    }
  }
  const stale = proxy(RIDER_DL, signed(RIDER_DL, Date.now() - 40 * 86_400_000));
  assert.equal((await app.inject({ method: "GET", url: stale })).statusCode, 403, "expired signature");
  const otherKey = proxy("riders/1003/documents/dl/front.jpg", signed(RIDER_DL));
  assert.equal((await app.inject({ method: "GET", url: otherKey })).statusCode, 403, "signature for another key");
  const forged = proxy(RIDER_DL, `&exp=${Math.floor(Date.now() / 1000) + 86_400}&sig=${"A".repeat(32)}`);
  assert.equal((await app.inject({ method: "GET", url: forged })).statusCode, 403, "forged signature");
  assert.deepEqual(storageCalls, [], "a refused request must never reach storage");
});

test("traversal, encoded traversal and malformed keys are 400 and never reach storage", async (t) => {
  const { app, storageCalls } = await buildApp(t);
  const urls = [
    `/v1/attachments/proxy?key=merchant-menu/../${RIDER_DL}`,
    `/v1/attachments/proxy?key=merchant-menu%2F..%2F${encodeURIComponent(RIDER_DL)}`,
    `/v1/attachments/proxy?key=merchant-menu%252F..%252F${encodeURIComponent(encodeURIComponent(RIDER_DL))}`,
    `/v1/attachments/proxy?key=merchant-menu/%2e%2e/${RIDER_DL}`,
    `/v1/attachments/proxy?key=merchant-menu%5C..%5C${encodeURIComponent(RIDER_DL)}`,
    `/v1/attachments/proxy?key=merchant-menu//x.png`,
    `/v1/attachments/proxy?key=merchant-menu/x.png%2500`,
    `/v1/attachments/proxy?key=merchant-menu/x%E0%A4%A.png`,
    `/v1/attachments/proxy?key=https%3A%2F%2Fevil.example%2Fx.png`,
    `/v1/attachments/proxy?key=merchant-menu/a.png&key=${encodeURIComponent(RIDER_DL)}`,
    `/v1/attachments/proxy?key=`,
    `/v1/attachments/proxy`,
  ];
  for (const url of urls) {
    const res = await app.inject({ method: "GET", url });
    assert.equal(res.statusCode, 400, url);
  }
  assert.deepEqual(storageCalls, []);
});

test("a correctly signed private document is served, never as a public or shared-cache URL", async (t) => {
  const { app } = await buildApp(t);
  const res = await app.inject({ method: "GET", url: proxy(RIDER_DL, signed(RIDER_DL)) });
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, `https://r2.test/${RIDER_DL}?X-Amz-Signature=1`);
  assert.equal(res.headers["cache-control"], "private, no-store");

  // Resized copy of a private image: signed storage URL, private cache policy.
  const sized = await app.inject({ method: "GET", url: proxy(RIDER_DL, `&w=320${signed(RIDER_DL)}`) });
  assert.equal(sized.statusCode, 302);
  assert.match(String(sized.headers.location), /^https:\/\/r2\.test\/_derivatives\/v1\/w320q72\/riders\/1002\//);
  assert.equal(sized.headers["cache-control"], "private, no-store");
});

test("no signing secret configured → private documents are never served (fail closed)", async (t) => {
  const { app } = await buildApp(t, {});
  const res = await app.inject({ method: "GET", url: proxy(RIDER_DL, signed(RIDER_DL)) });
  assert.equal(res.statusCode, 403);
  const pub = await app.inject({ method: "GET", url: proxy("merchant-menu/x.png", "&original=1") });
  assert.equal(pub.statusCode, 302, "public catalogue keeps working");
});
