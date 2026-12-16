import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, createHmac, type KeyObject } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  ACCESS_TOKEN_EXPIRY_GRACE_SEC,
  resetVerifyAccessTokenCacheForTests,
  verifyPartnerAccessToken,
  type Jwk,
} from "./verify-access-token";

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
const owner = makeKey("kid-current");
const attacker = makeKey("kid-current"); // same kid, different private key
let fetches = 0;
const deps = {
  client,
  now: () => NOW,
  fetchJwks: async () => {
    fetches++;
    return [owner.jwk];
  },
};

const baseClaims = {
  sub: "11111111-2222-3333-4444-555555555555",
  role: "authenticated",
  aud: "authenticated",
  email: "owner@example.com",
  phone: "",
  exp: nowSec + 3600,
  iat: nowSec - 60,
  user_metadata: { email: "victim@example.com", phone: "+919999999999" },
};

beforeEach(() => {
  resetVerifyAccessTokenCacheForTests();
  fetches = 0;
});

test("valid ES256 token → identity from verified top-level claims only", async () => {
  const user = await verifyPartnerAccessToken(es256Token(owner.privateKey, "kid-current", baseClaims), deps);
  assert.deepEqual(user, { id: baseClaims.sub, email: "owner@example.com", phone: null });
});

test("token signed by another key with the same kid is rejected", async () => {
  const forged = es256Token(attacker.privateKey, "kid-current", { ...baseClaims, email: "admin@example.com" });
  assert.equal(await verifyPartnerAccessToken(forged, deps), null);
});

test("payload swapped onto a genuine signature is rejected", async () => {
  const genuine = es256Token(owner.privateKey, "kid-current", baseClaims).split(".");
  const swappedBody = b64url(JSON.stringify({ ...baseClaims, sub: "99999999-2222-3333-4444-555555555555" }));
  assert.equal(await verifyPartnerAccessToken(`${genuine[0]}.${swappedBody}.${genuine[2]}`, deps), null);
});

test("HS256 / alg-none / unknown kid are rejected without calling Auth", async () => {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(baseClaims));
  const hs = `${head}.${body}.${b64url(createHmac("sha256", "guess").update(`${head}.${body}`).digest())}`;
  assert.equal(await verifyPartnerAccessToken(hs, deps), null);
  const none = `${b64url(JSON.stringify({ alg: "none" }))}.${body}.x`;
  assert.equal(await verifyPartnerAccessToken(none, deps), null);
  const unknownKid = es256Token(owner.privateKey, "kid-unknown", baseClaims);
  assert.equal(await verifyPartnerAccessToken(unknownKid, deps), null);
  assert.equal(await verifyPartnerAccessToken(unknownKid, deps), null);
  assert.ok(fetches <= 1, `unknown kid must not refetch JWKS on every request (fetches=${fetches})`);
});

test("expired beyond grace rejected; within grace accepted", async () => {
  const within = es256Token(owner.privateKey, "kid-current", {
    ...baseClaims,
    exp: nowSec - ACCESS_TOKEN_EXPIRY_GRACE_SEC + 30,
  });
  assert.ok(await verifyPartnerAccessToken(within, deps));
  const beyond = es256Token(owner.privateKey, "kid-current", {
    ...baseClaims,
    exp: nowSec - ACCESS_TOKEN_EXPIRY_GRACE_SEC - 30,
  });
  assert.equal(await verifyPartnerAccessToken(beyond, deps), null);
});

test("non-user roles (anon / service_role) are rejected", async () => {
  for (const role of ["anon", "service_role"]) {
    const t = es256Token(owner.privateKey, "kid-current", { ...baseClaims, role });
    assert.equal(await verifyPartnerAccessToken(t, deps), null, role);
  }
});

test("garbage input is rejected", async () => {
  for (const t of [null, undefined, "", "abc", "a.b", "a.b.c.d", "....."]) {
    assert.equal(await verifyPartnerAccessToken(t as string, deps), null);
  }
});
