/**
 * Route-level check of the display cap (no `w`) in GET /v1/attachments/proxy, with real
 * sharp and an in-memory R2 mock: still images become a 480 px WebP derivative, an
 * animated WebP is stored unchanged (it keeps playing), explicit widths keep the old
 * resize path, and `original=1` never builds a derivative.
 */
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import sharp from "sharp";

type Upload = { key: string; body: Buffer; contentType: string };

async function fixtures() {
  const frame = (bg: string, width = 8) =>
    sharp({ create: { width, height: 8, channels: 4, background: bg } }).png().toBuffer();
  const [red, green, widePng] = await Promise.all([frame("#ff0000"), frame("#00ff00"), frame("#0000ff", 900)]);
  const animatedWebp = await sharp([red, green], { join: { animated: true } }).webp().toBuffer();
  return { animatedWebp, widePng };
}

async function buildApp(t: TestContext, objects: Map<string, Buffer>) {
  const uploads: Upload[] = [];
  t.mock.module("../services/r2/r2Service.js", {
    namedExports: {
      getR2SignedUrl: async (key: string) => `https://r2.test/${key}?sig=1`,
      getObjectByKey: async (key: string) => {
        const body = objects.get(key);
        return body ? { buffer: body, contentType: "application/octet-stream" } : null;
      },
      uploadToR2: async (body: Buffer, key: string, contentType: string) => {
        uploads.push({ key, body, contentType });
        objects.set(key, body);
        return key;
      },
      objectExists: async (key: string) => objects.has(key),
    },
  });
  t.mock.module("../config/env.js", { namedExports: { getEnv: () => ({}) } });
  const { attachmentsRoutes } = await import(`./attachments.routes.js?t=${Math.random()}`);
  const app = Fastify();
  await app.register(attachmentsRoutes, { prefix: "/v1" });
  t.after(() => app.close());
  return { app, uploads };
}

const proxy = (key: string, extra = "") => `/v1/attachments/proxy?key=${encodeURIComponent(key)}${extra}`;

test("no width: an animated category WebP is stored unchanged as its derivative", async (t) => {
  const { animatedWebp } = await fixtures();
  const key = "user-app-categories/FOOD/anim.webp";
  const { app, uploads } = await buildApp(t, new Map([[key, animatedWebp]]));

  const res = await app.inject({ method: "GET", url: proxy(key) });

  assert.equal(res.statusCode, 302);
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].key, /^_derivatives\/v1\/w480q82\/user-app-categories\/FOOD\/anim\.webp/);
  assert.equal(uploads[0].contentType, "image/webp");
  assert.ok(uploads[0].body.equals(animatedWebp), "animated original must be stored byte-for-byte");
  assert.equal((await sharp(uploads[0].body).metadata()).pages, 2);
  assert.match(String(res.headers.location), /_derivatives\/v1\/w480q82\//);
});

test("no width: a still category image (PNG bytes, .webp name) becomes a 480 px WebP", async (t) => {
  const { widePng } = await fixtures();
  const key = "user-app-categories/FOOD/really-a-png.webp";
  const { app, uploads } = await buildApp(t, new Map([[key, widePng]]));

  const res = await app.inject({ method: "GET", url: proxy(key) });

  assert.equal(res.statusCode, 302);
  assert.equal(uploads.length, 1);
  const info = await sharp(uploads[0].body).metadata();
  assert.equal(info.format, "webp");
  assert.equal(info.width, 480);
  assert.match(String(res.headers.location), /_derivatives\/v1\/w480q82\//);
});

test("explicit width keeps the existing resize path (no animation copy)", async (t) => {
  const { animatedWebp } = await fixtures();
  const key = "user-app-categories/FOOD/anim.webp";
  const { app, uploads } = await buildApp(t, new Map([[key, animatedWebp]]));

  const res = await app.inject({ method: "GET", url: proxy(key, "&w=128&q=72&f=webp") });

  assert.equal(res.statusCode, 302);
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].key, /^_derivatives\/v1\/w128q72\//);
  assert.ok(!uploads[0].body.equals(animatedWebp), "explicit widths are resized as before");
});

test("original=1 redirects to the upload and builds no derivative", async (t) => {
  const { widePng } = await fixtures();
  const key = "user-app-categories/FOOD/a.png";
  const { app, uploads } = await buildApp(t, new Map([[key, widePng]]));

  const res = await app.inject({ method: "GET", url: proxy(key, "&original=1") });

  assert.equal(res.statusCode, 302);
  assert.equal(uploads.length, 0);
  assert.equal(String(res.headers.location), `https://r2.test/${key}?sig=1`);
});
