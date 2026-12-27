/**
 * U-11: the central OTP send limiter the web apps call (server-to-server).
 * Without REDIS_URL (development) the guard runs its in-process limiter; with
 * Redis configured but failing it uses the database ledger or fails closed
 * (tested below without a ledger). The Redis paths (atomic limiter, hashed
 * keys, legacy cut-over) are in otpSendGuard.cutover.redis.test.ts, the ledger
 * SQL in otpSendDbLimiter.pg.test.ts.
 *
 *   node --import tsx/esm --test src/modules/auth/otpGuardInternal.routes.test.ts
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";

for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];

const { otpGuardInternalRoutes, otpGuardSecretMatches, OTP_GUARD_SECRET_HEADER } = await import("./otpGuardInternal.routes.js");
const { __resetOtpSendGuardMemoryForTests } = await import("./otpSendGuard.js");

const SECRET = "test-otp-guard-secret-0123456789abcdef";
let seq = 0;
const phone = () => `+91 98${String(10_000_000 + (++seq * 7919) % 89_999_999).padStart(8, "0")}`;

async function server(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(otpGuardInternalRoutes, { prefix: "/v1/auth" });
  await app.ready();
  return app;
}

function call(app: FastifyInstance, body: unknown, secret: string | null = SECRET) {
  return app.inject({
    method: "POST",
    url: "/v1/auth/internal/otp-send-guard",
    headers: secret == null ? {} : { [OTP_GUARD_SECRET_HEADER]: secret },
    payload: body as Record<string, unknown>,
  });
}

describe("POST /v1/auth/internal/otp-send-guard", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    process.env.OTP_GUARD_INTERNAL_SECRET = SECRET;
    __resetOtpSendGuardMemoryForTests();
    app = await server();
  });
  afterEach(async () => {
    await app.close();
    delete process.env.OTP_GUARD_INTERNAL_SECRET;
  });

  it("refuses without the secret, with a wrong one, and when the backend has none (503)", async () => {
    assert.equal((await call(app, { phone: phone(), app: "cxsite" }, null)).statusCode, 401);
    assert.equal((await call(app, { phone: phone(), app: "cxsite" }, `${SECRET}x`)).statusCode, 401);
    assert.equal((await call(app, { phone: phone(), app: "cxsite" }, SECRET.slice(0, -1))).statusCode, 401);
    process.env.OTP_GUARD_INTERNAL_SECRET = "short-secret";
    const r = await call(app, { phone: phone(), app: "cxsite" }, "short-secret");
    assert.equal(r.statusCode, 503, "a secret under 32 characters is not configured");
    assert.equal(otpGuardSecretMatches("short-secret"), false);
  });

  it("rejects a missing or short phone; never echoes the phone or the secret", async () => {
    assert.equal((await call(app, { app: "cxsite" })).statusCode, 400);
    assert.equal((await call(app, { phone: "12345", app: "cxsite" })).statusCode, 400);
    const p = phone();
    const r = await call(app, { phone: p, app: "cxsite" });
    assert.equal(r.statusCode, 200);
    assert.ok(!r.body.includes(p.replace(/\D/g, "").slice(-10)));
    assert.ok(!r.body.includes(SECRET));
    assert.equal(r.headers["cache-control"], "no-store");
  });

  it("one budget per phone across apps: the second app is in the first app's cooldown", async () => {
    const p = phone();
    const a = await call(app, { phone: p, app: "cxsite" });
    assert.deepEqual(a.json(), { allowed: true });
    const b = await call(app, { phone: p.replace(/\s/g, "").replace("+91", "0091"), app: "partnersite" });
    const bj = b.json();
    assert.equal(bj.allowed, false);
    assert.equal(bj.reason, "cooldown");
    assert.ok(bj.retryAfterSec > 0 && bj.retryAfterSec <= 60);
    const other = await call(app, { phone: phone(), app: "dashboard" });
    assert.deepEqual(other.json(), { allowed: true }, "another phone is not affected");
  });

  it("concurrent requests for one phone: exactly one allowed", async () => {
    const p = phone();
    const rs = await Promise.all(
      ["cxsite", "partnersite", "dashboard", "cxsite", "partnersite", "dashboard", "cxsite", "partnersite"].map((a) =>
        call(app, { phone: p, app: a }),
      ),
    );
    assert.equal(rs.filter((r) => r.json().allowed === true).length, 1);
    assert.ok(rs.every((r) => r.statusCode === 200));
  });

  it("an unauthenticated caller never consumes a phone's budget", async () => {
    const p = phone();
    for (const secret of [null, "", "x".repeat(SECRET.length), `${SECRET} `]) {
      const r = await call(app, { phone: p, app: "cxsite" }, secret);
      assert.equal(r.statusCode, 401, JSON.stringify(secret));
      assert.deepEqual(r.json(), { error: "unauthorized" });
    }
    assert.deepEqual((await call(app, { phone: p, app: "cxsite" })).json(), { allowed: true }, "budget untouched by the refused calls");
  });

  for (const flag of [undefined, "on"] as const) {
    it(`Redis unreachable and no database ledger (no HMAC secret, 0671 absent), OTP_GUARD_DB_LEDGER ${flag ?? "unset"}: limited, never unlimited, never refuse-all`, async () => {
      process.env.REDIS_URL = "redis://127.0.0.1:1/9";
      process.env.REDIS_OPTIONAL = "true";
      if (flag) process.env.OTP_GUARD_DB_LEDGER = flag;
      try {
        const p = phone();
        const first = (await call(app, { phone: p, app: "cxsite" })).json();
        assert.deepEqual(first, { allowed: true }, "a first send is allowed: sends are not all refused");
        const again = (await call(app, { phone: p, app: "partnersite" })).json();
        assert.equal(again.allowed, false, "the same phone right after: limited, not unlimited");
        assert.equal(again.reason, "cooldown");
        assert.ok(again.retryAfterSec > 0);
        assert.deepEqual((await call(app, { phone: phone(), app: "dashboard" })).json(), { allowed: true }, "another phone is not refused");
      } finally {
        const { closeRedis } = await import("@gatimitra/redis");
        await closeRedis().catch(() => undefined);
        delete process.env.REDIS_URL;
        delete process.env.REDIS_OPTIONAL;
        delete process.env.OTP_GUARD_DB_LEDGER;
      }
    });
  }
});

// ── End to end over real HTTP, through the three web apps' own client copies ──

// The web apps are CommonJS-typed packages, so a .ts file of theirs cannot be
// import()ed under --import tsx/esm. The client has no imports: load each app's
// own copy as an ES module from a temporary .mts copy of it.
type WebClient = typeof import("../../../../partnersite/src/lib/auth/otp-guard-backend.ts");
const { copyFileSync, mkdtempSync, rmSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { fileURLToPath, pathToFileURL } = await import("node:url");
const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const clientDir = mkdtempSync(join(tmpdir(), "gm-otp-guard-client-"));
process.once("exit", () => rmSync(clientDir, { recursive: true, force: true }));
async function loadClient(app: string, rel: string): Promise<WebClient> {
  const copy = join(clientDir, `${app}.mts`);
  copyFileSync(join(repoRoot, rel), copy);
  return (await import(pathToFileURL(copy).href)) as WebClient;
}
const cx = await loadClient("cxsite", "cxsite/lib/server/otpGuardBackend.ts");
const ps = await loadClient("partnersite", "partnersite/src/lib/auth/otp-guard-backend.ts");
const ds = await loadClient("dashboard", "dashboard/src/lib/otp-guard-backend.ts");

describe("web app clients → backend limiter (real HTTP on 127.0.0.1)", () => {
  let app: FastifyInstance;
  let base = "";
  beforeEach(async () => {
    process.env.OTP_GUARD_INTERNAL_SECRET = SECRET;
    __resetOtpSendGuardMemoryForTests();
    for (const c of [cx, ps, ds]) c.__resetOtpGuardClientForTests();
    app = await server();
    base = await app.listen({ host: "127.0.0.1", port: 0 });
  });
  afterEach(async () => {
    await app.close();
    delete process.env.OTP_GUARD_INTERNAL_SECRET;
  });

  const env = () => ({ OTP_GUARD_BACKEND_URL: base, OTP_GUARD_INTERNAL_SECRET: SECRET });

  it("cxsite, partnersite and dashboard share one budget for a phone", async () => {
    const p = phone();
    const a = await cx.checkOtpSendWithBackend(p, "cxsite", env());
    const b = await ps.checkOtpSendWithBackend(p, "partnersite", env());
    const c = await ds.checkOtpSendWithBackend(p, "dashboard", env());
    assert.deepEqual(a, { kind: "decided", decision: { allowed: true } });
    for (const r of [b, c]) {
      assert.equal(r.kind, "decided");
      assert.equal(r.kind === "decided" && r.decision.allowed, false);
      assert.equal(r.kind === "decided" && !r.decision.allowed && r.decision.reason, "cooldown");
    }
  });

  it("a burst from all three apps at once: exactly one send allowed", async () => {
    const p = phone();
    const clients = [cx, ps, ds, cx, ps, ds, cx, ps, ds];
    const rs = await Promise.all(clients.map((c, i) => c.checkOtpSendWithBackend(p, ["cxsite", "partnersite", "dashboard"][i % 3]!, env())));
    assert.ok(rs.every((r) => r.kind === "decided"));
    assert.equal(rs.filter((r) => r.kind === "decided" && r.decision.allowed).length, 1);
  });

  it("wrong secret, backend without a secret, or backend down: 'unreachable' (the caller then refuses the send)", async () => {
    const wrong = await ps.checkOtpSendWithBackend(phone(), "partnersite", { ...env(), OTP_GUARD_INTERNAL_SECRET: `${SECRET}-other` });
    assert.deepEqual(wrong, { kind: "unreachable", why: "status 401" });
    process.env.OTP_GUARD_INTERNAL_SECRET = "";
    const off = await ps.checkOtpSendWithBackend(phone(), "partnersite", env());
    assert.deepEqual(off, { kind: "unreachable", why: "status 503" });
    process.env.OTP_GUARD_INTERNAL_SECRET = SECRET;
    const url = base;
    await app.close();
    const down = await cx.checkOtpSendWithBackend(phone(), "cxsite", { OTP_GUARD_BACKEND_URL: url, OTP_GUARD_INTERNAL_SECRET: SECRET });
    assert.equal(down.kind, "unreachable");
    app = await server(); // afterEach closes it
  });

  it("a backend that never answers: 'unreachable' after the timeout, not a hang", async () => {
    const { createServer } = await import("node:http");
    const silent = createServer(() => undefined);
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    try {
      const port = (silent.address() as { port: number }).port;
      const t0 = Date.now();
      const r = await ds.checkOtpSendWithBackend(phone(), "dashboard", { OTP_GUARD_BACKEND_URL: `http://127.0.0.1:${port}`, OTP_GUARD_INTERNAL_SECRET: SECRET }, fetch as never, 300);
      assert.deepEqual(r, { kind: "unreachable", why: "timeout" });
      assert.ok(Date.now() - t0 < 5_000);
    } finally {
      silent.closeAllConnections();
      await new Promise((r) => silent.close(r));
    }
  });

  it("the secret is only ever sent over https, or plain http to this machine / a Docker service name", () => {
    const e = (u: string) => ps.otpGuardEndpoint({ OTP_GUARD_BACKEND_URL: u, OTP_GUARD_INTERNAL_SECRET: SECRET });
    assert.equal(e("https://api.example.com/"), "https://api.example.com/v1/auth/internal/otp-send-guard");
    assert.equal(e("http://backend:4000"), "http://backend:4000/v1/auth/internal/otp-send-guard");
    assert.ok(e("http://localhost:4000"));
    assert.ok(e("http://127.0.0.1:4000"));
    assert.equal(e("http://api.example.com"), null, "plain http to a public name");
    assert.equal(e("http://203.0.113.7:4000"), null, "plain http to an IP on another machine");
    assert.equal(e("http://[2001:db8::1]:4000"), null, "plain http to an IPv6 address");
    assert.equal(e("ftp://backend"), null);
    assert.equal(e("not a url"), null);
    assert.equal(ps.otpGuardEndpoint({ OTP_GUARD_BACKEND_URL: "https://api.example.com" }), null, "no secret → unconfigured");
    assert.equal(ps.otpGuardEndpoint({ OTP_GUARD_BACKEND_URL: "https://api.example.com", OTP_GUARD_INTERNAL_SECRET: "short" }), null);
  });
});
