/**
 * Partner-site attachment proxy access: public media for anyone, private store files only for a
 * signed-in user with access to that store (or a backend signature), rider KYC never unsigned,
 * traversal refused, and lookup variants never widen an anonymous request to a private file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveAttachmentSigningKey, signAttachmentKey } from "./attachment-access-policy";
import { authorizePartnerAttachment, candidateAllowed, partnerSessionScope, type PartnerSessionChecks } from "./attachment-proxy-access";

const NOW = Date.UTC(2027, 0, 1, 12);
const KEY = deriveAttachmentSigningKey("partner-test-secret-long-enough")!;
const KYC = "docs/merchants/44/stores/GMMC1039/onboarding/documents/fssai_image_1.png";

function checks(opts: { signedIn: boolean; stores?: string[] }) {
  const calls: string[] = [];
  const c: PartnerSessionChecks = {
    isSignedIn: async () => {
      calls.push("session");
      return opts.signedIn;
    },
    canAccessStore: async (ref) => {
      calls.push(`store:${ref}`);
      return (opts.stores ?? []).includes(ref);
    },
  };
  return { c, calls };
}

const run = (rawKey: string, c: PartnerSessionChecks, extra: { exp?: string; sig?: string } = {}) =>
  authorizePartnerAttachment({ rawKey, exp: extra.exp ?? null, sig: extra.sig ?? null, signingKey: KEY, nowMs: NOW, checks: c });

test("public store-front media needs no session", async () => {
  const { c, calls } = checks({ signedIn: false });
  const r = await run("docs/merchants/44/stores/GMMC1039/onboarding/assets/banner/b.png", c);
  assert.deepEqual(r, { ok: true, key: "docs/merchants/44/stores/GMMC1039/onboarding/assets/banner/b.png", keyClass: "public", anyCandidate: false });
  assert.deepEqual(calls, []);
});

test("a store's KYC file: anonymous 401, other store's user 403, the store's user allowed", async () => {
  const anon = checks({ signedIn: false });
  assert.deepEqual(await run(KYC, anon.c), { ok: false, status: 401, error: "Sign in to view this file" });
  const other = checks({ signedIn: true, stores: ["GMMC9999"] });
  assert.deepEqual(await run(KYC, other.c), { ok: false, status: 403, error: "Forbidden" });
  assert.deepEqual(other.calls, ["session", "store:GMMC1039"]);
  const owner = checks({ signedIn: true, stores: ["GMMC1039"] });
  assert.deepEqual(await run(KYC, owner.c), { ok: true, key: KYC, keyClass: "private", anyCandidate: true });
});

test("legacy bank proofs are checked against the store in the path", async () => {
  assert.deepEqual(partnerSessionScope("merchants/1039/bank/proof_1.png"), { kind: "store", storeRef: "1039" });
  const other = checks({ signedIn: true, stores: [] });
  assert.equal((await run("merchants/1039/bank/proof_1.png", other.c)).ok, false);
});

test("rider KYC, verification selfies and unknown folders are never served unsigned", async () => {
  const staff = checks({ signedIn: true, stores: ["GMMC1039"] });
  for (const key of ["riders/1002/documents/dl/front.jpg", "verification/cashfree/verif_1/x.jpg", "something-new/x.png"]) {
    assert.deepEqual(await run(key, staff.c), { ok: false, status: 403, error: "Forbidden" }, key);
  }
  assert.deepEqual(staff.calls, [], "refused before any session lookup");
});

test("a backend signature opens a private file without a session", async () => {
  const { exp, sig } = signAttachmentKey(KEY, "riders/1002/documents/selfie/latest.jpg", NOW);
  const anon = checks({ signedIn: false });
  const r = await run("riders/1002/documents/selfie/latest.jpg", anon.c, { exp: String(exp), sig });
  assert.equal(r.ok, true);
  const wrong = await run("riders/1002/documents/dl/front.jpg", anon.c, { exp: String(exp), sig });
  assert.equal(wrong.ok, false);
});

test("traversal and malformed keys are 400 before any session lookup", async () => {
  const { c, calls } = checks({ signedIn: true, stores: ["GMMC1039"] });
  for (const key of [
    "docs/merchants/44/stores/GMMC1039/onboarding/assets/banner/../../documents/pan.png",
    "docs/merchants/44/stores/GMMC1039/onboarding/assets/banner/%2e%2e/%2e%2e/documents/pan.png",
    "docs/merchants/44//stores/x.png",
    "docs\\merchants\\44\\x.png",
  ]) {
    const r = await run(key, c);
    assert.equal(!r.ok && r.status, 400, key);
  }
  assert.deepEqual(calls, []);
});

test("lookup variants of a public request never include private files", () => {
  const anonymousPublic = { keyClass: "public" as const, anyCandidate: false };
  assert.equal(candidateAllowed(anonymousPublic, "docs/merchants/44/stores/GMMC1/assets/gallery/g.png"), true);
  assert.equal(candidateAllowed(anonymousPublic, "docs/merchants/44/stores/GMMC1/onboarding/documents/g.png"), false);
  assert.equal(candidateAllowed({ keyClass: "private", anyCandidate: true }, "docs/merchants/44/stores/GMMC1/onboarding/documents/g.png"), true);
});
