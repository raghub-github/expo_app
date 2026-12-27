/**
 * U-11: partnersite's Send-SMS / staff OTP guard with the backend's central limiter.
 * The real backend endpoint end to end is in
 * backend/src/modules/auth/otpGuardInternal.routes.test.ts; here `fetch` is stubbed.
 *
 * Run: node --import tsx --test partnersite/src/lib/auth/otp-guard-backend.test.ts
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { __resetSmsSendGuardForTests, checkAndRecordSmsSendAsync } from "./sms-send-guard";
import { __resetOtpGuardClientForTests, checkOtpSendWithBackend } from "./otp-guard-backend";

const SECRET = "partnersite-test-guard-secret-0123456789";
const CONFIGURED = { OTP_GUARD_BACKEND_URL: "https://api.example.test", OTP_GUARD_INTERNAL_SECRET: SECRET };

type Call = { url: string; headers: Record<string, string>; body: string };
const realFetch = globalThis.fetch;
let calls: Call[] = [];
let warnings: string[] = [];
const realWarn = console.warn;

function stubFetch(answer: (c: Call) => Promise<{ status: number; body?: unknown }>) {
  globalThis.fetch = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const c = { url: String(url), headers: init.headers, body: init.body };
    calls.push(c);
    const r = await answer(c);
    return { status: r.status, json: async () => r.body };
  }) as unknown as typeof fetch;
}

describe("partnersite OTP guard → backend central limiter", () => {
  beforeEach(() => {
    calls = [];
    warnings = [];
    console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));
    __resetSmsSendGuardForTests();
    __resetOtpGuardClientForTests();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
  });

  it("decided: the backend's answer is used as is, and nothing is recorded locally", async () => {
    stubFetch(async () => ({ status: 200, body: { allowed: false, reason: "window_1h", retryAfterSec: 120.4 } }));
    const r = await checkAndRecordSmsSendAsync("+91 98100 00001", CONFIGURED);
    assert.deepEqual(r, { allowed: false, reason: "window_1h", retryAfterSec: 121 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.example.test/v1/auth/internal/otp-send-guard");
    assert.equal(calls[0]!.headers["x-gm-otp-guard-secret"], SECRET);
    assert.deepEqual(JSON.parse(calls[0]!.body), { phone: "+91 98100 00001", app: "partnersite" });
    // Not recorded locally: without the backend the same phone is allowed once.
    assert.deepEqual(await checkAndRecordSmsSendAsync("+91 98100 00001", {}), { allowed: true });
  });

  it("unreachable: the send is refused (fail closed), not passed to a per-app limiter; one warning per failure streak", async () => {
    stubFetch(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    const a = await checkAndRecordSmsSendAsync("+919810000002", CONFIGURED);
    const b = await checkAndRecordSmsSendAsync("+919810000012", CONFIGURED);
    for (const r of [a, b]) {
      assert.equal(r.allowed, false, "even a first send for a fresh number");
      assert.equal(!r.allowed && r.reason, "cooldown");
      assert.equal(!r.allowed && r.retryAfterSec, 60);
    }
    assert.equal(warnings.length, 1, "warns once, not per send");
    assert.ok(!warnings[0]!.includes(SECRET) && !warnings[0]!.includes("9810000002"), "no secret or phone in the log");
    // Nothing was recorded locally: without the central limiter the number is allowed once.
    assert.deepEqual(await checkAndRecordSmsSendAsync("+919810000002", {}), { allowed: true });
    // Backend back: its decision is used again, and a new failure streak warns again.
    stubFetch(async () => ({ status: 200, body: { allowed: true } }));
    assert.deepEqual(await checkAndRecordSmsSendAsync("+919810000022", CONFIGURED), { allowed: true });
    stubFetch(async () => ({ status: 503, body: {} }));
    await checkAndRecordSmsSendAsync("+919810000032", CONFIGURED);
    assert.equal(warnings.length, 2);
  });

  it("a malformed or non-200 reply is treated as unreachable, not as 'allowed'", async () => {
    for (const reply of [
      { status: 200, body: { allowed: "yes" } },
      { status: 200, body: { allowed: false, reason: "made_up", retryAfterSec: 5 } },
      { status: 200, body: null },
      { status: 500, body: { allowed: true } },
      { status: 401, body: { allowed: true } },
    ]) {
      stubFetch(async () => reply);
      const r = await checkOtpSendWithBackend("+919810000003", "partnersite", CONFIGURED);
      assert.equal(r.kind, "unreachable", JSON.stringify(reply));
    }
  });

  it("unconfigured (no URL or no secret): previous behaviour, no request made", async () => {
    stubFetch(async () => ({ status: 200, body: { allowed: true } }));
    const a = await checkAndRecordSmsSendAsync("+919810000004", { OTP_GUARD_BACKEND_URL: "https://api.example.test" });
    const b = await checkAndRecordSmsSendAsync("+919810000004", {});
    assert.deepEqual(a, { allowed: true });
    assert.equal(!b.allowed && b.reason, "cooldown");
    assert.equal(calls.length, 0);
  });

  it("the client never sends the secret over plain http to another machine", async () => {
    stubFetch(async () => ({ status: 200, body: { allowed: true } }));
    const r = await checkOtpSendWithBackend("+919810000005", "partnersite", {
      OTP_GUARD_BACKEND_URL: "http://api.example.test",
      OTP_GUARD_INTERNAL_SECRET: SECRET,
    });
    assert.deepEqual(r, { kind: "unconfigured" });
    assert.equal(calls.length, 0);
  });
});
