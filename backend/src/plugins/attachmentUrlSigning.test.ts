/**
 * The response hook signs private attachment URLs in JSON for the caller allowed to see them,
 * runs before gzip/br compression, and leaves everything else untouched.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import Fastify from "fastify";
import { deriveAttachmentSigningKey, verifyAttachmentSignature } from "../lib/attachment-access-policy.js";

const SECRET = "hook-test-secret-long-enough-1234";
const KEY = deriveAttachmentSigningKey(SECRET)!;
const RIDER_DL = "riders/1002/documents/dl/front.jpg";
const FOREIGN = "riders/1001/documents/aadhaar/front.jpg";
const PUBLIC = "merchant-menu/stores/GMMC1/items/1/images/a.jpg";

async function buildApp(t: TestContext) {
  t.mock.module("../config/env.js", { namedExports: { getEnv: () => ({ R2_SECRET_KEY: SECRET }) } });
  const { attachmentUrlSigning } = await import(`./attachmentUrlSigning.js?t=${Math.random()}`);
  const { responseCompression } = await import(`./responseCompression.js?t=${Math.random()}`);
  const app = Fastify();
  await app.register(attachmentUrlSigning);
  await app.register(responseCompression);
  app.addHook("preHandler", async (req) => {
    const role = req.headers["x-test-role"];
    if (typeof role === "string") {
      (req as unknown as { auth: unknown }).auth = { role, sub: String(req.headers["x-test-sub"] ?? "") };
    }
  });
  const body = {
    dlFrontUrl: `https://api.example.com/v1/attachments/proxy?key=${encodeURIComponent(RIDER_DL)}`,
    typedByUser: `/v1/attachments/proxy?key=${encodeURIComponent(FOREIGN)}`,
    menu: `/v1/attachments/proxy?key=${encodeURIComponent(PUBLIC)}&w=320`,
    padding: "x".repeat(4096), // big enough for the compressor to act
  };
  app.get("/json", async () => body);
  app.get("/text", async (_req, reply) => reply.type("text/plain").send(body.dlFrontUrl));
  t.after(() => app.close());
  return { app, body };
}

test("the owner gets a signed URL for their own document; other URLs are unchanged", async (t) => {
  const { app, body } = await buildApp(t);
  const res = await app.inject({ method: "GET", url: "/json", headers: { "x-test-role": "rider", "x-test-sub": "usr_1002" } });
  const out = res.json() as typeof body;
  const u = new URL(out.dlFrontUrl);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, u.searchParams.get("exp"), u.searchParams.get("sig"), Date.now()), true);
  assert.equal(out.typedByUser, body.typedByUser, "another rider's document is never signed");
  assert.equal(out.menu, body.menu);
});

test("signing happens before compression (gzip body still carries the signature)", async (t) => {
  const { app } = await buildApp(t);
  const res = await app.inject({
    method: "GET",
    url: "/json",
    headers: { "x-test-role": "rider", "x-test-sub": "usr_1002", "accept-encoding": "gzip" },
  });
  assert.equal(res.headers["content-encoding"], "gzip");
  const out = JSON.parse(zlib.gunzipSync(res.rawPayload).toString("utf8")) as { dlFrontUrl: string };
  assert.match(out.dlFrontUrl, /&exp=\d+&sig=[A-Za-z0-9_-]{32}$/);
});

test("anonymous and unrelated callers get no signature for a rider document", async (t) => {
  const { app, body } = await buildApp(t);
  for (const headers of [{}, { "x-test-role": "customer", "x-test-sub": "usr_1002" }, { "x-test-role": "rider", "x-test-sub": "usr_1003" }]) {
    const out = (await app.inject({ method: "GET", url: "/json", headers })).json() as typeof body;
    assert.equal(out.dlFrontUrl, body.dlFrontUrl);
  }
});

test("non-JSON responses are left alone", async (t) => {
  const { app, body } = await buildApp(t);
  const res = await app.inject({ method: "GET", url: "/text", headers: { "x-test-role": "rider", "x-test-sub": "usr_1002" } });
  assert.equal(res.body, body.dlFrontUrl);
});
