/**
 * Razorpay signs the RAW webhook bytes. The webhook route used to HMAC
 * `JSON.stringify(req.body)` instead, which silently rejected every payload
 * whose JSON does not round-trip byte-for-byte (Razorpay escapes `/` as `\/`
 * and non-ASCII as `\uXXXX`). Prod: four captured payments lost all 15
 * redeliveries to WEBHOOK_REJECTED_INVALID_SIGNATURE.
 *
 * These tests drive a real Fastify instance with fastify-raw-body registered
 * exactly as src/index.ts does (global:false, opt-in via route config).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { afterEach, describe, it } from "node:test";
import Fastify from "fastify";
import fastifyRawBody from "fastify-raw-body";
import {
  resolveRazorpayWebhookSignedBody,
  verifyRazorpayWebhookSignature,
} from "./razorpayService.js";

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
  RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
};

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_ENV.NODE_ENV;
  process.env.RAZORPAY_KEY_SECRET = ORIGINAL_ENV.RAZORPAY_KEY_SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = ORIGINAL_ENV.RAZORPAY_WEBHOOK_SECRET;
});

const WEBHOOK_SECRET = "test_webhook_secret_12345";

function seedBaseEnv() {
  if (!process.env.DATABASE_URL) process.env.DATABASE_URL = "postgres://user:password@localhost:5432/testdb";
  if (!process.env.SUPABASE_URL) process.env.SUPABASE_URL = "https://example.supabase.co";
  if (!process.env.SUPABASE_ANON_KEY) process.env.SUPABASE_ANON_KEY = "anon_key_1234567890";
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) process.env.SUPABASE_SERVICE_ROLE_KEY = "service_role_key_1234567890";
  if (!process.env.SUPABASE_JWT_SECRET) process.env.SUPABASE_JWT_SECRET = "jwt_secret_12345678901234567890";
  if (!process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_KEY_SECRET.length < 10) {
    process.env.RAZORPAY_KEY_SECRET = "test_secret_key_12345";
  }
  process.env.NODE_ENV = "test";
  process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
}

function sign(raw: string): string {
  return crypto.createHmac("sha256", WEBHOOK_SECRET).update(raw, "utf8").digest("hex");
}

/**
 * Byte-for-byte what a PHP-style encoder emits: escaped slashes and \u escapes
 * for ₹ / emoji / Devanagari. JSON.parse → JSON.stringify yields different bytes.
 */
const RAZORPAY_STYLE_RAW =
  '{"entity":"event","account_id":"acc_test","event":"payment.captured","contains":["payment"],' +
  '"payload":{"payment":{"entity":{"id":"pay_T3st","amount":11800,"currency":"INR","status":"captured",' +
  '"order_id":"order_T3st","method":"upi","description":"Onboarding fee \\u20b9118 \\u2013 GatiMitra",' +
  '"notes":{"store":"\\u0936\\u0930\\u094d\\u092e\\u093e Dhaba","link":"https:\\/\\/gatimitra.com\\/s\\/42"},' +
  '"upi":{"vpa":"x@okaxis","flow":"intent"}}}},"created_at":1765600000}';

async function buildApp() {
  const app = Fastify();
  // Same options as src/index.ts.
  await app.register(fastifyRawBody, {
    field: "rawBody",
    global: false,
    encoding: "utf8",
    runFirst: true,
    routes: [],
  });
  app.post("/razorpay/webhook", { config: { rawBody: true } }, async (req, reply) => {
    const signature = String(req.headers["x-razorpay-signature"] ?? "");
    const signed = resolveRazorpayWebhookSignedBody(
      (req as { rawBody?: unknown }).rawBody,
      req.body
    );
    const legacy = JSON.stringify(req.body ?? {});
    return reply.send({
      ok: verifyRazorpayWebhookSignature(signed, signature),
      legacyOk: verifyRazorpayWebhookSignature(legacy, signature),
      event: (req.body as { event?: string })?.event ?? null,
    });
  });
  await app.ready();
  return app;
}

describe("Razorpay webhook raw-body signature", () => {
  it("the fixture really does not round-trip through JSON.parse/stringify", () => {
    assert.notEqual(JSON.stringify(JSON.parse(RAZORPAY_STYLE_RAW)), RAZORPAY_STYLE_RAW);
  });

  it("accepts a genuine signature over escaped/non-ASCII bytes (old code rejected it)", async () => {
    seedBaseEnv();
    const app = await buildApp();
    try {
      const res = await app.inject({
        method: "POST",
        url: "/razorpay/webhook",
        headers: { "content-type": "application/json", "x-razorpay-signature": sign(RAZORPAY_STYLE_RAW) },
        payload: RAZORPAY_STYLE_RAW,
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { ok: boolean; legacyOk: boolean; event: string };
      assert.equal(body.event, "payment.captured", "body is still parsed for the handler");
      assert.equal(body.ok, true, "raw-body verification must accept Razorpay's signature");
      assert.equal(body.legacyOk, false, "re-serialised body is the bug this fixes");
    } finally {
      await app.close();
    }
  });

  it("still accepts plain ASCII payloads", async () => {
    seedBaseEnv();
    const app = await buildApp();
    const raw = '{"event":"payment.failed","payload":{"payment":{"entity":{"id":"pay_A","order_id":"order_A"}}}}';
    try {
      const res = await app.inject({
        method: "POST",
        url: "/razorpay/webhook",
        headers: { "content-type": "application/json", "x-razorpay-signature": sign(raw) },
        payload: raw,
      });
      assert.equal((res.json() as { ok: boolean }).ok, true);
    } finally {
      await app.close();
    }
  });

  it("rejects a tampered body and a forged signature", async () => {
    seedBaseEnv();
    const app = await buildApp();
    try {
      const tampered = RAZORPAY_STYLE_RAW.replace('"amount":11800', '"amount":1');
      const res = await app.inject({
        method: "POST",
        url: "/razorpay/webhook",
        headers: { "content-type": "application/json", "x-razorpay-signature": sign(RAZORPAY_STYLE_RAW) },
        payload: tampered,
      });
      assert.equal((res.json() as { ok: boolean }).ok, false);

      const forged = await app.inject({
        method: "POST",
        url: "/razorpay/webhook",
        headers: { "content-type": "application/json", "x-razorpay-signature": "deadbeef" },
        payload: RAZORPAY_STYLE_RAW,
      });
      assert.equal((forged.json() as { ok: boolean }).ok, false);
    } finally {
      await app.close();
    }
  });

  it("resolveRazorpayWebhookSignedBody prefers raw bytes and only falls back without them", () => {
    assert.equal(resolveRazorpayWebhookSignedBody(RAZORPAY_STYLE_RAW, { a: 1 }), RAZORPAY_STYLE_RAW);
    assert.equal(resolveRazorpayWebhookSignedBody(Buffer.from("{\"x\":1}"), { a: 1 }), "{\"x\":1}");
    assert.equal(resolveRazorpayWebhookSignedBody(undefined, { a: 1 }), "{\"a\":1}");
    assert.equal(resolveRazorpayWebhookSignedBody("", { a: 1 }), "{\"a\":1}");
  });

  it("signature compare tolerates wrong-length and empty signatures without throwing", () => {
    seedBaseEnv();
    assert.equal(verifyRazorpayWebhookSignature("{}", ""), false);
    assert.equal(verifyRazorpayWebhookSignature("{}", "abc"), false);
    assert.equal(verifyRazorpayWebhookSignature("{}", sign("{}")), true);
  });
});
