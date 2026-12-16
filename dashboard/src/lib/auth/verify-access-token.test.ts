/**
 * Dashboard identity must come only from a signature-verified access token.
 * Cookie contents are client-controlled: a forged `sb-*-auth-token` cookie whose
 * JSON `user` names an admin (or whose JWT payload claims an admin email) must
 * never authenticate. Tokens this project did not sign are rejected locally.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHmac, type KeyObject } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC,
  checkDashboardAccessToken,
  readVerifiedCookieUser,
  resetVerifyAccessTokenCacheForTests,
  verifyDashboardAccessToken,
  type Jwk,
} from "./verify-access-token.ts";

const b64url = (buf: Buffer | string) =>
  Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

function makeKey(kid: string): { privateKey: KeyObject; jwk: Jwk } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid, alg: "ES256", use: "sig" };
  return { privateKey, jwk };
}

function es256Token(privateKey: KeyObject, kid: string, claims: Record<string, unknown>): string {
  const head = b64url(JSON.stringify({ alg: "ES256", kid, typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64url(sig)}`;
}

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const nowSec = Math.floor(NOW / 1000);
const client = createClient("https://example.invalid", "anon-key-for-tests", {
  auth: { persistSession: false, autoRefreshToken: false },
});
const project = makeKey("kid-current");
const attacker = makeKey("kid-current"); // same kid, different private key
let fetches = 0;
const deps = {
  client,
  now: () => NOW,
  fetchJwks: async () => {
    fetches++;
    return [project.jwk];
  },
};

const ADMIN_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const MERCHANT_ID = "bbbbbbbb-0000-0000-0000-000000000002";
const merchantClaims = {
  sub: MERCHANT_ID,
  role: "authenticated",
  aud: "authenticated",
  email: "",
  phone: "919800000000",
  exp: nowSec + 3600,
  iat: nowSec - 60,
  app_metadata: { provider: "phone" },
  // user-editable — must never become identity
  user_metadata: { email: "superadmin@example.com" },
};

function sessionCookieReader(session: Record<string, unknown>) {
  const value = "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
  const jar = [{ name: "sb-proj-auth-token", value }];
  return {
    get: (name: string) => jar.find((c) => c.name === name),
    getAll: () => jar,
  };
}

beforeEach(() => {
  resetVerifyAccessTokenCacheForTests();
  fetches = 0;
});

test("genuine token → identity from verified top-level claims; metadata email ignored", async () => {
  const user = await verifyDashboardAccessToken(es256Token(project.privateKey, "kid-current", merchantClaims), deps);
  assert.ok(user);
  assert.equal(user.id, MERCHANT_ID);
  assert.equal(user.email, undefined, "user_metadata.email must not become the identity email");
  assert.equal(user.phone, "919800000000");
});

test("forged cookie: JSON `user` names an admin, token is unsigned → no identity", async () => {
  const unsigned = [
    b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    b64url(JSON.stringify({ ...merchantClaims, sub: ADMIN_ID, email: "superadmin@example.com" })),
    "unverifiedsignature",
  ].join(".");
  const reader = sessionCookieReader({
    access_token: unsigned,
    refresh_token: "r",
    expires_at: nowSec + 3600,
    user: { id: ADMIN_ID, email: "superadmin@example.com" },
  });
  assert.equal(await readVerifiedCookieUser(reader, deps), null);
  assert.equal(fetches, 0, "unsigned tokens must not even trigger a JWKS fetch");
});

test("genuine merchant token + cookie `user` claiming an admin → the VERIFIED merchant, not the admin", async () => {
  const reader = sessionCookieReader({
    access_token: es256Token(project.privateKey, "kid-current", merchantClaims),
    refresh_token: "r",
    expires_at: nowSec + 3600,
    user: { id: ADMIN_ID, email: "superadmin@example.com" },
  });
  const user = await readVerifiedCookieUser(reader, deps);
  assert.ok(user);
  assert.equal(user.id, MERCHANT_ID);
  assert.equal(user.email, undefined);
});

test("token signed by another key with the same kid → invalid", async () => {
  const forged = es256Token(attacker.privateKey, "kid-current", { ...merchantClaims, sub: ADMIN_ID });
  assert.deepEqual(await checkDashboardAccessToken(forged, deps), { status: "invalid" });
});

test("payload swapped onto a genuine signature → invalid", async () => {
  const genuine = es256Token(project.privateKey, "kid-current", merchantClaims).split(".");
  const swapped = b64url(JSON.stringify({ ...merchantClaims, sub: ADMIN_ID, email: "superadmin@example.com" }));
  assert.deepEqual(await checkDashboardAccessToken(`${genuine[0]}.${swapped}.${genuine[2]}`, deps), {
    status: "invalid",
  });
});

test("HS256 / alg none / unknown kid → invalid with at most one JWKS fetch", async () => {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(merchantClaims));
  const hs = `${head}.${body}.${b64url(createHmac("sha256", "guess").update(`${head}.${body}`).digest())}`;
  assert.deepEqual(await checkDashboardAccessToken(hs, deps), { status: "invalid" });
  const none = `${b64url(JSON.stringify({ alg: "none", typ: "JWT" }))}.${body}.`;
  assert.deepEqual(await checkDashboardAccessToken(none, deps), { status: "invalid" });
  assert.equal(fetches, 0);
  const other = makeKey("kid-unknown");
  for (let i = 0; i < 5; i++) {
    const t = es256Token(other.privateKey, "kid-unknown", merchantClaims);
    assert.deepEqual(await checkDashboardAccessToken(t, deps), { status: "invalid" });
  }
  assert.ok(fetches <= 1, `unknown kid refetched JWKS ${fetches} times`);
});

test("expired but signed: served within the 24h grace, 'expired' beyond it", async () => {
  const withinGrace = es256Token(project.privateKey, "kid-current", {
    ...merchantClaims,
    exp: nowSec - DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC + 60,
  });
  assert.equal((await checkDashboardAccessToken(withinGrace, deps)).status, "valid");
  const beyond = es256Token(project.privateKey, "kid-current", {
    ...merchantClaims,
    exp: nowSec - DASHBOARD_ACCESS_TOKEN_EXPIRY_GRACE_SEC - 60,
  });
  assert.deepEqual(await checkDashboardAccessToken(beyond, deps), { status: "expired" });
});

test("non-authenticated roles (anon / service_role) → invalid", async () => {
  for (const role of ["anon", "service_role"]) {
    const t = es256Token(project.privateKey, "kid-current", { ...merchantClaims, role });
    assert.deepEqual(await checkDashboardAccessToken(t, deps), { status: "invalid" });
  }
});

test("JWKS unreachable with nothing cached → unavailable (not invalid)", async () => {
  const t = es256Token(project.privateKey, "kid-current", merchantClaims);
  const down = { ...deps, fetchJwks: async () => { throw new Error("ECONNREFUSED"); } };
  assert.deepEqual(await checkDashboardAccessToken(t, down), { status: "unavailable" });
});

test("garbage → invalid", async () => {
  for (const g of ["", "abc", "a.b", "a.b.c.d", "....", "x.y.z"]) {
    assert.deepEqual(await checkDashboardAccessToken(g, deps), { status: "invalid" });
  }
});
