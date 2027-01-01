/**
 * /v1/storage: only riders may use it, and only for their own `riders/<id>/` keys (plus new
 * order proof photos on upload). Refused requests never reach storage.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import fp from "fastify-plugin";
import { defaultRiderUploadKey, riderIdFromAuth, scopeStorageKey } from "./storage-key-scope.js";
import { deriveAttachmentSigningKey, verifyAttachmentSignature } from "../../lib/attachment-access-policy.js";

const TEST_R2_SECRET = "test-r2-secret-for-signing-0123456789";

test("scopeStorageKey: own folder only; order proofs on upload only; traversal refused", () => {
  assert.deepEqual(scopeStorageKey("read", "riders/1002/documents/dl/front.jpg", 1002), {
    ok: true, key: "riders/1002/documents/dl/front.jpg",
  });
  assert.equal(scopeStorageKey("read", "riders/1001/documents/dl/front.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("delete", "riders/10021/documents/dl/front.jpg", 1002).ok, false, "prefix confusion");
  assert.equal(scopeStorageKey("read", "riders/1002/../1001/documents/dl/front.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("read", "riders%2F1002%2F..%2F1001%2Fx.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("upload", "merchant-menu/stores/GMMC1/items/1/images/a.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("upload", "verification/cashfree/x.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("upload", "orders/GMF100079/delivery-proof/1767000000000.jpg", 1002).ok, true);
  assert.equal(scopeStorageKey("upload", "orders/GMF100079/pickup-proof/1767000000000.jpg", 1002).ok, true);
  assert.equal(scopeStorageKey("read", "orders/GMF100079/delivery-proof/1767000000000.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("delete", "orders/GMF100079/delivery-proof/1767000000000.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("upload", "orders/GMF100079/invoice/1.jpg", 1002).ok, false);
  assert.equal(scopeStorageKey("read", "riders/1002/documents/dl/front.jpg", null).ok, false);
  assert.equal(riderIdFromAuth({ role: "rider", sub: "usr_1002" }), 1002);
  assert.equal(riderIdFromAuth({ role: "customer", sub: "usr_1002" }), null);
  assert.equal(riderIdFromAuth({ role: "merchant", sub: "7" }), null);
  assert.equal(riderIdFromAuth(undefined), null);
  assert.equal(defaultRiderUploadKey(1002, "../../merchant-menu", 5, "ab/c"), "riders/1002/merchant-menu/5-abc.jpg");
});

async function buildApp(t: TestContext, opts: { signing?: boolean } = {}) {
  const calls: string[] = [];
  t.mock.module("../../plugins/auth.js", {
    namedExports: {
      auth: fp(async (app) => {
        app.addHook("preHandler", async (req) => {
          const role = req.headers["x-test-role"];
          if (typeof role === "string") {
            (req as unknown as { auth: unknown }).auth = { role, sub: String(req.headers["x-test-sub"] ?? "") };
          }
        });
      }),
    },
  });
  t.mock.module("../../services/r2/r2Service.js", {
    namedExports: {
      uploadToR2: async (_b: Buffer, key: string) => {
        calls.push(`put:${key}`);
        return { key, signedUrl: `https://r2.test/${key}` };
      },
      getR2SignedUrl: async (key: string, ttl: number) => {
        calls.push(`sign:${key}:${ttl}`);
        return `https://r2.test/${key}`;
      },
      deleteFromR2: async (key: string) => {
        calls.push(`del:${key}`);
      },
      getR2Client: () => ({}),
      getBucketName: () => "bucket",
    },
  });
  t.mock.module("../../config/env.js", {
    namedExports: {
      getEnv: () => ({ NODE_ENV: "production", API_BASE_URL: "https://api.example.com", R2_SECRET_KEY: TEST_R2_SECRET }),
    },
  });
  const { storageRoutes } = await import(`./storage.routes.js?t=${Math.random()}`);
  const app = Fastify();
  const { validatorCompiler, serializerCompiler } = await import("fastify-type-provider-zod");
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  if (opts.signing) {
    const { attachmentUrlSigning } = await import(`../../plugins/attachmentUrlSigning.js?t=${Math.random()}`);
    await app.register(attachmentUrlSigning);
  }
  await app.register(storageRoutes, { prefix: "/v1/storage" });
  t.after(() => app.close());
  return { app, calls };
}

function multipart(fields: Record<string, string>) {
  const boundary = "----gmtest";
  const parts = Object.entries(fields).map(
    ([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
  );
  parts.push(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\nJPEGDATA\r\n`,
  );
  parts.push(`--${boundary}--\r\n`);
  return { payload: parts.join(""), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

const RIDER = { "x-test-role": "rider", "x-test-sub": "usr_1002" };
const CUSTOMER = { "x-test-role": "customer", "x-test-sub": "cus_1" };

test("signed-url / delete / upload refuse other people's keys and non-riders", async (t) => {
  const { app, calls } = await buildApp(t);
  const foreign = "riders/1001/documents/aadhaar/front.jpg";
  for (const headers of [RIDER, CUSTOMER]) {
    const r1 = await app.inject({ method: "POST", url: "/v1/storage/signed-url", headers, payload: { key: foreign } });
    assert.equal(r1.statusCode, 403);
    const r2 = await app.inject({ method: "DELETE", url: "/v1/storage/delete", headers, payload: { key: foreign } });
    assert.equal(r2.statusCode, 403);
    const mp = multipart({ folder: "documents", key: "merchant-menu/stores/GMMC1/items/1/images/a.jpg" });
    const r3 = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...headers, ...mp.headers }, payload: mp.payload });
    assert.equal(r3.statusCode, 403);
  }
  const customerOwnShape = await app.inject({
    method: "POST", url: "/v1/storage/signed-url", headers: CUSTOMER, payload: { key: "riders/1002/documents/dl/front.jpg" },
  });
  assert.equal(customerOwnShape.statusCode, 403);
  const traversal = await app.inject({
    method: "POST", url: "/v1/storage/signed-url", headers: RIDER, payload: { key: "riders/1002/../1001/documents/dl/front.jpg" },
  });
  assert.equal(traversal.statusCode, 400);
  assert.deepEqual(calls, [], "refused requests never reach storage");
});

test("a rider can still upload, read and delete their own documents and upload order proofs", async (t) => {
  const { app, calls } = await buildApp(t);
  const own = "riders/1002/documents/dl/front.jpg";
  const up = multipart({ folder: "documents", key: own });
  const r1 = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...RIDER, ...up.headers }, payload: up.payload });
  assert.equal(r1.statusCode, 200);
  assert.equal((r1.json() as { key: string }).key, own);
  const proof = multipart({ folder: "orders", key: "orders/GMF100079/delivery-proof/1767000000000.jpg" });
  const r2 = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...RIDER, ...proof.headers }, payload: proof.payload });
  assert.equal(r2.statusCode, 200);
  const r3 = await app.inject({ method: "POST", url: "/v1/storage/signed-url", headers: RIDER, payload: { key: own, expiresIn: 999999 } });
  assert.equal(r3.statusCode, 200);
  const r4 = await app.inject({ method: "DELETE", url: "/v1/storage/delete", headers: RIDER, payload: { key: own } });
  assert.equal(r4.statusCode, 200);
  assert.deepEqual(calls, [
    `put:${own}`,
    "put:orders/GMF100079/delivery-proof/1767000000000.jpg",
    `sign:${own}:3600`, // client-requested lifetime is capped
    `del:${own}`,
  ]);
  const unnamed = multipart({ folder: "../../merchant-menu" });
  const r5 = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...RIDER, ...unnamed.headers }, payload: unnamed.payload });
  assert.equal(r5.statusCode, 200);
  assert.match((r5.json() as { key: string }).key, /^riders\/1002\/merchant-menu\/\d+-[a-z0-9]+\.jpg$/);
});

test("the R2 debug route is not reachable in production", async (t) => {
  const { app } = await buildApp(t);
  const res = await app.inject({ method: "POST", url: "/v1/storage/test", headers: RIDER });
  assert.equal(res.statusCode, 404);
});

test("the upload response's proxyUrl comes back signed for the uploading rider", async (t) => {
  // Installed rider apps show the just-uploaded document from this proxyUrl (no auth header on
  // image loads), so it must carry a signature the proxy accepts.
  const { app } = await buildApp(t, { signing: true });
  const own = "riders/1002/documents/dl/front.jpg";
  const up = multipart({ folder: "documents", key: own });
  const res = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...RIDER, ...up.headers }, payload: up.payload });
  assert.equal(res.statusCode, 200);
  const { proxyUrl } = res.json() as { proxyUrl: string };
  const q = new URL(`https://api.example.com${proxyUrl}`).searchParams;
  assert.equal(q.get("key"), own);
  const signingKey = deriveAttachmentSigningKey(TEST_R2_SECRET);
  assert.ok(signingKey);
  assert.equal(verifyAttachmentSignature(signingKey, own, q.get("exp"), q.get("sig"), Date.now()), true);

  const proof = "orders/GMF100079/delivery-proof/1767000000000.jpg";
  const pp = multipart({ folder: "orders", key: proof });
  const r2 = await app.inject({ method: "POST", url: "/v1/storage/upload", headers: { ...RIDER, ...pp.headers }, payload: pp.payload });
  const pq = new URL(`https://api.example.com${(r2.json() as { proxyUrl: string }).proxyUrl}`).searchParams;
  assert.equal(verifyAttachmentSignature(signingKey, proof, pq.get("exp"), pq.get("sig"), Date.now()), true);
});
