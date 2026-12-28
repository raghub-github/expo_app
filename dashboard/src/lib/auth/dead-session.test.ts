/**
 * A session that can never authenticate again must end in a login redirect, not
 * an endless 503 retry loop; a refresh race or an outage must never log out.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { isUnrecoverableSessionError } from "./session-errors.ts";
import { installDashboardAuthFetchGuard } from "./redirect-to-login.ts";

test("dead sessions are unrecoverable", () => {
  for (const err of [
    { name: "AuthApiError", code: "refresh_token_not_found", message: "Invalid Refresh Token: Refresh Token Not Found" },
    { name: "AuthApiError", code: "refresh_token_already_used", message: "Invalid Refresh Token: Already Used" },
    { name: "AuthSessionMissingError", message: "Auth session missing!" },
    { code: "session_not_found", message: "Session does not exist" },
    { code: "INVALID_SESSION_TOKEN", message: "Session token failed signature verification" },
  ]) {
    assert.equal(isUnrecoverableSessionError(err), true, err.message);
  }
});

test("outages, timeouts and rate limits stay retryable", () => {
  for (const err of [
    null,
    { name: "TimeoutError", code: "TIMEOUT", message: "Auth probe timeout" },
    { name: "NetworkError", code: "FETCH_FAILED", message: "fetch failed" },
    { status: 429, code: "over_request_rate_limit", message: "Request rate limit reached" },
    { status: 500, message: "Internal error" },
  ]) {
    assert.equal(isUnrecoverableSessionError(err), false);
  }
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const invalid = () => json(401, { success: false, code: "SESSION_INVALID" });

let calls: string[] = [];
let location: { pathname: string; search: string; origin: string; href: string };

function setup(probe: () => Response, api: (n: number) => Response) {
  calls = [];
  let apiCalls = 0;
  location = { pathname: "/dashboard", search: "", origin: "http://x.test", href: "" };
  const store = { getItem: () => null, setItem() {}, removeItem() {}, clear() {}, key: () => null, length: 0 };
  const fakeFetch = async (input: string) => {
    calls.push(input);
    if (input === "/api/auth/session-status") return probe();
    if (input === "/api/auth/logout") return json(200, {});
    return api(++apiCalls);
  };
  const g = globalThis as Record<string, unknown>;
  g.window = { location, fetch: fakeFetch, localStorage: store, sessionStorage: store };
  g.localStorage = store;
  g.sessionStorage = store;
  g.fetch = fakeFetch;
  installDashboardAuthFetchGuard();
}

const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  calls = [];
});

test("still dead on re-check: one probe for parallel calls, then login", async () => {
  setup(invalid, invalid);
  await Promise.all([window.fetch("/api/a"), window.fetch("/api/b")]);
  await settle();
  assert.equal(calls.filter((c) => c === "/api/auth/session-status").length, 1);
  assert.equal(calls.filter((c) => c === "/api/auth/logout").length, 1);
  assert.match(location.href, /^\/login\?expired=1/);
});

test("refresh race: session alive on re-check → request retried, no logout", async () => {
  setup(
    () => json(200, { success: true, authenticated: true }),
    (n) => (n === 1 ? invalid() : json(200, { success: true }))
  );
  assert.equal((await window.fetch("/api/a")).status, 200);
  await settle();
  assert.equal(location.href, "");
});

test("re-check cannot reach Auth → retryable 503, no logout", async () => {
  setup(() => json(503, { code: "SERVICE_UNAVAILABLE" }), invalid);
  assert.equal((await window.fetch("/api/a")).status, 503);
  await settle();
  assert.equal(location.href, "");
});
