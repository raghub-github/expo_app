import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { TRUSTED_PROXY_CIDRS, isInternalCallerIp } from "./client-ip.js";

describe("isInternalCallerIp", () => {
  it("accepts loopback, RFC1918, Docker bridge and ULA addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "10.4.5.6",
      "172.16.2.7",
      "172.31.255.255",
      "192.168.1.10",
      "fd12:3456::1",
      "fc00::1",
    ]) {
      assert.equal(isInternalCallerIp(ip), true, ip);
    }
  });

  it("rejects public addresses and the edges of the private ranges", () => {
    for (const ip of [
      "49.36.10.20",
      "172.15.0.1",
      "172.32.0.1",
      "192.169.0.1",
      "11.0.0.1",
      "2401:4900::1",
      "fe80::1",
      "",
      null,
      undefined,
      "not-an-ip",
      "999.1.1.1",
    ]) {
      assert.equal(isInternalCallerIp(ip as string | null | undefined), false, String(ip));
    }
  });
});

/**
 * End-to-end through the real Fastify + @fastify/rate-limit wiring that
 * index.ts uses: proves the limiter keys on the REAL client behind nginx, that
 * a forged X-Forwarded-For cannot dodge it, that internal callers are exempt,
 * and that a rejection is a 429 (it was a 500 in prod).
 */
describe("rate limiting behind nginx", () => {
  const NGINX = "172.16.2.2";

  async function build(max: number) {
    const app = Fastify({ trustProxy: [...TRUSTED_PROXY_CIDRS] });
    await app.register(rateLimit, {
      max,
      timeWindow: "1 minute",
      allowList: (req) => isInternalCallerIp(req.ip),
      errorResponseBuilder: (_req, ctx) => ({
        statusCode: ctx.statusCode,
        error: "rate_limit_exceeded",
        message: `Rate limit exceeded. Max ${ctx.max} requests per configured window.`,
      }),
    });
    app.get("/ip", async (req) => ({ ip: req.ip }));
    await app.ready();
    return app;
  }

  const apps: Array<Awaited<ReturnType<typeof build>>> = [];
  after(async () => {
    await Promise.all(apps.map((a) => a.close()));
  });

  it("resolves request.ip to the real client nginx appended", async () => {
    const app = await build(100);
    apps.push(app);
    const res = await app.inject({
      url: "/ip",
      remoteAddress: NGINX,
      headers: { "x-forwarded-for": "49.36.10.20" },
    });
    assert.equal(res.json().ip, "49.36.10.20");
  });

  it("ignores a forged private hop to the left of the real peer", async () => {
    const app = await build(100);
    apps.push(app);
    const res = await app.inject({
      url: "/ip",
      remoteAddress: NGINX,
      headers: { "x-forwarded-for": "10.0.0.1, 49.36.10.20" },
    });
    assert.equal(res.json().ip, "49.36.10.20");
  });

  it("gives each public client its own bucket (one heavy phone cannot lock out others)", async () => {
    const app = await build(3);
    apps.push(app);
    const hit = (client: string) =>
      app.inject({ url: "/ip", remoteAddress: NGINX, headers: { "x-forwarded-for": client } });

    for (let i = 0; i < 3; i++) assert.equal((await hit("49.36.10.20")).statusCode, 200);
    const blocked = await hit("49.36.10.20");
    assert.equal(blocked.statusCode, 429, "over-limit must be 429, never 500");
    assert.equal(blocked.json().error, "rate_limit_exceeded");

    // A different user behind the same nginx is unaffected.
    assert.equal((await hit("106.200.1.1")).statusCode, 200);
  });

  it("cannot dodge the limit by rotating a forged X-Forwarded-For", async () => {
    const app = await build(2);
    apps.push(app);
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({
        url: "/ip",
        remoteAddress: NGINX,
        headers: { "x-forwarded-for": `8.8.8.${i}, 49.36.10.20` },
      });
      codes.push(res.statusCode);
    }
    assert.deepEqual(codes, [200, 200, 429, 429, 429]);
  });

  it("never limits internal callers (dashboard, workers, healthcheck)", async () => {
    const app = await build(1);
    apps.push(app);
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ url: "/ip", remoteAddress: "172.16.2.4" });
      assert.equal(res.statusCode, 200);
    }
    for (let i = 0; i < 5; i++) {
      const res = await app.inject({ url: "/ip", remoteAddress: "127.0.0.1" });
      assert.equal(res.statusCode, 200);
    }
  });
});
