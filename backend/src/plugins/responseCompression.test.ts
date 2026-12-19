import assert from "node:assert/strict";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import Fastify from "fastify";
import { pickEncoding, responseCompression } from "./responseCompression.js";

const BIG = { items: Array.from({ length: 400 }, (_, i) => ({ id: i, name: `Item number ${i}` })) };

async function build() {
  const app = Fastify();
  await app.register(responseCompression);
  app.get("/big", async () => BIG);
  app.get("/small", async () => ({ ok: true }));
  app.get("/text", async (_req, reply) => reply.type("text/plain").send("x".repeat(5000)));
  app.get("/png", async (_req, reply) => reply.type("image/png").send(Buffer.alloc(5000, 1)));
  app.get("/304", async (_req, reply) => reply.code(304).send());
  app.get("/vary", async (_req, reply) => {
    reply.header("vary", "Origin");
    return BIG;
  });
  await app.ready();
  return app;
}

describe("pickEncoding", () => {
  it("prefers br, falls back to gzip, honours q=0 and wildcards", () => {
    assert.equal(pickEncoding("gzip, deflate, br"), "br");
    assert.equal(pickEncoding("gzip"), "gzip");
    assert.equal(pickEncoding("br;q=0, gzip"), "gzip");
    assert.equal(pickEncoding("gzip;q=0"), null);
    assert.equal(pickEncoding("identity"), null);
    assert.equal(pickEncoding("*"), "br");
    assert.equal(pickEncoding("*;q=0, gzip;q=0.5"), "gzip");
    assert.equal(pickEncoding(undefined), null);
    assert.equal(pickEncoding(""), null);
  });
});

describe("responseCompression plugin", () => {
  it("gzips large JSON for an Android-style client and the body round-trips", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/big", headers: { "accept-encoding": "gzip" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-encoding"], "gzip");
    assert.match(String(res.headers.vary), /Accept-Encoding/i);
    const body = zlib.gunzipSync(res.rawPayload).toString("utf8");
    assert.deepEqual(JSON.parse(body), BIG);
    assert.ok(res.rawPayload.length < Buffer.byteLength(JSON.stringify(BIG)) / 3);
    assert.equal(Number(res.headers["content-length"]), res.rawPayload.length);
    await app.close();
  });

  it("uses brotli when accepted and the body round-trips", async () => {
    const app = await build();
    const res = await app.inject({
      method: "GET",
      url: "/big",
      headers: { "accept-encoding": "gzip, deflate, br" },
    });
    assert.equal(res.headers["content-encoding"], "br");
    assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(res.rawPayload).toString("utf8")), BIG);
    await app.close();
  });

  it("sends identity when the client does not ask for compression (unchanged behaviour)", async () => {
    const app = await build();
    const res = await app.inject({ method: "GET", url: "/big" });
    assert.equal(res.headers["content-encoding"], undefined);
    assert.deepEqual(res.json(), BIG);
    await app.close();
  });

  it("leaves small bodies, images and 304s alone", async () => {
    const app = await build();
    const small = await app.inject({ method: "GET", url: "/small", headers: { "accept-encoding": "gzip" } });
    assert.equal(small.headers["content-encoding"], undefined);
    assert.deepEqual(small.json(), { ok: true });
    const png = await app.inject({ method: "GET", url: "/png", headers: { "accept-encoding": "gzip" } });
    assert.equal(png.headers["content-encoding"], undefined);
    assert.equal(png.rawPayload.length, 5000);
    const notModified = await app.inject({ method: "GET", url: "/304", headers: { "accept-encoding": "gzip" } });
    assert.equal(notModified.statusCode, 304);
    assert.equal(notModified.headers["content-encoding"], undefined);
    await app.close();
  });

  it("compresses text, keeps an existing Vary value and adds Server-Timing", async () => {
    const app = await build();
    const text = await app.inject({ method: "GET", url: "/text", headers: { "accept-encoding": "gzip" } });
    assert.equal(text.headers["content-encoding"], "gzip");
    assert.equal(zlib.gunzipSync(text.rawPayload).toString("utf8"), "x".repeat(5000));
    assert.match(String(text.headers["server-timing"]), /^app;dur=\d+(\.\d)?$/);
    const vary = await app.inject({ method: "GET", url: "/vary", headers: { "accept-encoding": "gzip" } });
    assert.equal(vary.headers.vary, "Origin, Accept-Encoding");
    await app.close();
  });
});
