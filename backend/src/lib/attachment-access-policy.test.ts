/**
 * Attachment access policy: key normalisation (traversal, encoded traversal, malformed keys),
 * folder classes, signatures, and who may be handed a signed URL.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachmentSignatureExpiry,
  classifyAttachmentKey,
  decideAttachmentAccess,
  deriveAttachmentSigningKey,
  mayReceiveSignedAttachmentUrl,
  normalizeAttachmentKey,
  signAttachmentKey,
  signAttachmentUrlsInText,
  signedAttachmentQuery,
  verifyAttachmentSignature,
} from "./attachment-access-policy.js";

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const KEY = deriveAttachmentSigningKey("test-secret-that-is-long-enough")!;
const OTHER_KEY = deriveAttachmentSigningKey("another-secret-long-enough-too")!;
const UUID = "3f2b8c1e-9a4d-4e21-b7c3-5d6e7f8a9b0c";
const RIDER_DL = "riders/1002/documents/dl/front.jpg";

function rejected(raw: string) {
  const r = normalizeAttachmentKey(raw);
  assert.equal(r.ok, false, `expected ${JSON.stringify(raw)} to be refused`);
  return r.ok ? null : r.reason;
}

test("traversal is refused in every spelling, never cleaned into a different key", () => {
  assert.equal(rejected(`merchant-menu/../${RIDER_DL}`), "dot_segment");
  assert.equal(rejected(`merchant-menu/./x.png`), "dot_segment");
  assert.equal(rejected(`merchant-menu/%2e%2e/${RIDER_DL}`), "dot_segment");
  assert.equal(rejected(`merchant-menu/%252e%252e/${RIDER_DL}`), "dot_segment");
  assert.equal(rejected(`merchant-menu%2F..%2F${RIDER_DL.replace(/\//g, "%2F")}`), "dot_segment");
  assert.equal(rejected(`merchant-menu/%2E%2E%2F${RIDER_DL}`), "dot_segment");
  assert.equal(rejected(`merchant-menu\\..\\${RIDER_DL}`), "backslash");
  assert.equal(rejected(`merchant-menu%5C..%5Criders`), "backslash");
  assert.equal(rejected("docs/merchants/44/stores/GMMC1/onboarding/assets/banner/../../documents/pan.png"), "dot_segment");
});

test("a merchant path recorded with docs/ twice points at the real file and keeps its access class", () => {
  const photo = normalizeAttachmentKey("docs/docs/merchants/44/stores/GMMC1/assets/gallery/g.jpeg");
  assert.deepEqual(photo, { ok: true, key: "docs/merchants/44/stores/GMMC1/assets/gallery/g.jpeg" });
  const pan = normalizeAttachmentKey("docs%2Fdocs%2Fmerchants/44/stores/GMMC1/onboarding/documents/pan.png");
  assert.ok(pan.ok);
  assert.equal(pan.key, "docs/merchants/44/stores/GMMC1/onboarding/documents/pan.png");
  assert.equal(classifyAttachmentKey(pan.key), "private");
  assert.deepEqual(normalizeAttachmentKey("docs/docs/other/x.png"), { ok: true, key: "docs/docs/other/x.png" });
});

test("malformed and smuggled keys are refused", () => {
  assert.equal(rejected(""), "missing");
  assert.equal(rejected("   "), "missing");
  assert.equal(rejected("/"), "missing");
  assert.equal(rejected("merchant-menu/x%E0%A4%A.png"), "bad_encoding");
  assert.equal(rejected("merchant-menu/%25252e%25252e/x.png"), "dot_segment"); // 3 layers decode to ".."
  assert.equal(rejected("merchant-menu/%2525252e%2525252e/x.png"), "bad_encoding"); // still encoded after 3 rounds
  assert.equal(rejected("merchant-menu/x.png%00.pdf"), "control_char");
  assert.equal(rejected("merchant-menu/x\u0000.png"), "control_char");
  assert.equal(rejected("merchant-menu/gpj.\u202eexe"), "control_char");
  assert.equal(rejected("merchant-menu/a\u200b/x.png"), "control_char");
  assert.equal(rejected("merchant-menu//x.png"), "empty_segment");
  assert.equal(rejected("merchant-menu/stores/"), "directory");
  assert.equal(rejected("https://evil.example/merchant-menu/x.png"), "url_like");
  assert.equal(rejected("javascript:alert(1)"), "url_like");
  assert.equal(rejected("merchant-menu/x.png?key=riders/1/x"), "query_or_fragment");
  assert.equal(rejected("merchant-menu/x.png%23frag"), "query_or_fragment");
  assert.equal(rejected(`merchant-menu/${"a/".repeat(20)}x.png`), "too_deep");
  assert.equal(rejected(`merchant-menu/${"a".repeat(1100)}.png`), "too_long");
  assert.equal(normalizeAttachmentKey(["a", "b"]).ok, false);
  assert.equal(normalizeAttachmentKey(undefined).ok, false);
});

test("legitimate keys normalise to themselves (leading slash and one layer of encoding tolerated)", () => {
  const keys = [
    "merchant-menu/stores/GMMC1017/items/01KMAD/images/1767000000000.jpg",
    "docs/merchants/44/stores/GMMC1039/onboarding/assets/banner/banner_1767000000000.png",
    `tickets/images/79/${UUID}photo-1.jpg`,
    "docs/merchants/12/logo/1766740000000_WhatsApp Image 2026-12-26 at 12.51.28.jpeg",
  ];
  for (const k of keys) {
    assert.deepEqual(normalizeAttachmentKey(k), { ok: true, key: k });
    assert.deepEqual(normalizeAttachmentKey(encodeURIComponent(k)), { ok: true, key: k });
    assert.deepEqual(normalizeAttachmentKey(encodeURIComponent(encodeURIComponent(k))), { ok: true, key: k });
  }
  assert.deepEqual(normalizeAttachmentKey("/merchant-menu/x.png"), { ok: true, key: "merchant-menu/x.png" });
});

test("catalogue and store-front folders are public; KYC, bank, agreements and unknown folders are private", () => {
  const publicKeys = [
    "merchant-menu/stores/GMMC1/items/1/images/a.jpg",
    "user-app-categories/FOOD/biryani.png",
    "app-static-assets/customer/customer_auth_logo/bundled.png",
    "cxapp-home/grid-first-hero/x/y.png",
    "home-ads/merchant/a.png",
    "notifications/campaigns/a.png",
    "admin/order-acceptance-sound/cafe-1-x.wav",
    "learning-centre/merchant/1_2.mp4",
    "offers/a.png",
    "docs/merchants/44/logo/1_hc-logo.png",
    "docs/merchants/44/assets/a.png",
    "docs/merchants/44/stores/GMMC1/onboarding/assets/banner/b.png",
    "docs/merchants/44/stores/GMMC1/onboarding/assets/gallery/g.png",
    "docs/merchants/44/stores/GMMC1/onboarding/assets/logo/l.png",
    "docs/merchants/44/stores/GMMC1/assets/banners/b.png",
    "docs/merchants/44/stores/GMMC1/store-media/logo/l.png",
    "docs/merchants/44/stores/GMMC1/offers/OFF-1.png",
    "docs/merchants/44/stores/GMMC1/menu/items/9/a.png",
    "docs/merchants/44/draft/onboarding/assets/gallery/g.png",
    "merchants/44/stores/GMMC1/assets/gallery/g.png",
    "_derivatives/v1/w480q82/user-app-categories/FOOD/a.png.webp",
  ];
  for (const k of publicKeys) assert.equal(classifyAttachmentKey(k), "public", k);

  const privateKeys = [
    RIDER_DL,
    "riders/1002/documents/aadhaar/front.jpg",
    "riders/1002/documents/selfie/latest.jpg",
    "verification/cashfree/verif_abc/x.jpg",
    "orders/GM12345678/delivery-proof/1767000000000.jpg",
    "docs/merchants/44/stores/GMMC1/onboarding/documents/fssai_image_1.png",
    "docs/merchants/44/stores/GMMC1/onboarding/bank/bank_proof_1.png",
    "docs/merchants/44/stores/GMMC1/onboarding/agreement/contract.pdf",
    "docs/merchants/44/stores/GMMC1/onboarding/menu/menu-ref-img.png",
    "docs/merchants/44/stores/GMMC1/menu/menu.pdf",
    "docs/merchants/44/draft/onboarding/documents/pan.png",
    "merchants/44/bank/proof_1.png",
    "documents/pan.png",
    "bank/proof.png",
    "tickets/images/79/photo-1.jpg", // no UUID → cannot rely on an unguessable name
    "customers/profile-images/GMC1/avatar.png",
    "Merchant-Menu/x.png", // keys are case-sensitive
    "merchant-menu-evil/x.png",
    "user-app-categoriesX/x.png",
    "_derivatives/v1/w480q82/riders/1002/documents/dl/front.jpg.webp",
    "_derivatives/v1/w480q82/_derivatives/v1/w480q82/merchant-menu/x.png.webp.webp",
    "_derivatives/junk/merchant-menu/x.png",
    "something-new/x.png",
  ];
  for (const k of privateKeys) assert.equal(classifyAttachmentKey(k), "private", k);

  for (const k of [`tickets/images/79/${UUID}photo-1.jpg`, `customer-addresses/25/10/${UUID}.jpeg`, `customers/profile-images/GMC1/${UUID}.png`]) {
    assert.equal(classifyAttachmentKey(k), "user_content", k);
  }
});

test("signatures bind the exact key and a bounded expiry", () => {
  const { exp, sig } = signAttachmentKey(KEY, RIDER_DL, NOW);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(exp), sig, NOW), true);
  assert.equal(verifyAttachmentSignature(KEY, "riders/1003/documents/dl/front.jpg", String(exp), sig, NOW), false);
  assert.equal(verifyAttachmentSignature(OTHER_KEY, RIDER_DL, String(exp), sig, NOW), false);
  assert.equal(verifyAttachmentSignature(null, RIDER_DL, String(exp), sig, NOW), false);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(exp + 1), sig, NOW), false);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(exp), sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A"), NOW), false);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(exp), sig.slice(1), NOW), false);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, undefined, sig, NOW), false);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, [String(exp)], sig, NOW), false);
  // Expired after ~31 days; a hand-made far-future expiry is refused.
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(exp), sig, (exp + 1) * 1000), false);
  const far = Math.floor(NOW / 1000) + 400 * 86_400;
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, String(far), sig, NOW), false);
  // Stable for the whole UTC day (cacheable URL), valid for 30+ days.
  assert.equal(attachmentSignatureExpiry(NOW), attachmentSignatureExpiry(NOW + 11 * 3600 * 1000));
  assert.ok(attachmentSignatureExpiry(NOW) - NOW / 1000 > 30 * 86_400);
  assert.equal(deriveAttachmentSigningKey("short"), null);
  assert.equal(deriveAttachmentSigningKey(undefined), null);
});

test("decideAttachmentAccess: public and UUID uploads by key, private only when signed", () => {
  const base = { signingKey: KEY, nowMs: NOW };
  assert.deepEqual(decideAttachmentAccess({ ...base, rawKey: "merchant-menu/x.png" }), {
    allow: true, key: "merchant-menu/x.png", keyClass: "public", via: "public",
  });
  assert.equal(decideAttachmentAccess({ ...base, rawKey: `tickets/images/1/${UUID}.jpg` }).allow, true);
  const denied = decideAttachmentAccess({ ...base, rawKey: RIDER_DL });
  assert.equal(denied.allow, false);
  assert.equal(!denied.allow && denied.status, 403);
  const { exp, sig } = signAttachmentKey(KEY, RIDER_DL, NOW);
  const ok = decideAttachmentAccess({ ...base, rawKey: encodeURIComponent(RIDER_DL), exp: String(exp), sig });
  assert.equal(ok.allow && ok.via, "signature");
  // A signature for a public key cannot be replayed onto a private one.
  const pub = signAttachmentKey(KEY, "merchant-menu/x.png", NOW);
  assert.equal(decideAttachmentAccess({ ...base, rawKey: RIDER_DL, exp: String(pub.exp), sig: pub.sig }).allow, false);
  // No secret configured → private never served.
  assert.equal(decideAttachmentAccess({ rawKey: RIDER_DL, exp: String(exp), sig, signingKey: null, nowMs: NOW }).allow, false);
  const bad = decideAttachmentAccess({ ...base, rawKey: `merchant-menu/../${RIDER_DL}` });
  assert.equal(!bad.allow && bad.status, 400);
});

test("a signed URL is only handed to someone allowed to see the object", () => {
  const rider1002 = { role: "rider", sub: "usr_1002" };
  const rider1003 = { role: "rider", sub: "usr_1003" };
  const customer = { role: "customer", sub: "cus_9" };
  const merchant = { role: "merchant", sub: "m_4" };
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, rider1002), true);
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, rider1003), false);
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, customer), false);
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, merchant), false);
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, null), false);
  assert.equal(mayReceiveSignedAttachmentUrl(RIDER_DL, { role: "customer", sub: "usr_1002" }), false);
  // Profile photo: shown on tracking (even the public share link) and merchant order cards.
  assert.equal(mayReceiveSignedAttachmentUrl("riders/1002/documents/selfie/latest.jpg", null), true);
  const proof = "orders/GM12345678/delivery-proof/1.jpg";
  assert.equal(mayReceiveSignedAttachmentUrl(proof, customer), true);
  assert.equal(mayReceiveSignedAttachmentUrl(proof, null), false);
  const kyc = "docs/merchants/44/stores/GMMC1/onboarding/documents/pan.png";
  assert.equal(mayReceiveSignedAttachmentUrl(kyc, merchant), true);
  assert.equal(mayReceiveSignedAttachmentUrl(kyc, customer), false);
  assert.equal(mayReceiveSignedAttachmentUrl(kyc, rider1002), false);
  assert.equal(mayReceiveSignedAttachmentUrl("verification/cashfree/verif_1/x.jpg", rider1002), false);
  assert.equal(mayReceiveSignedAttachmentUrl("verification/cashfree/verif_1/x.jpg", merchant), false);
  assert.equal(mayReceiveSignedAttachmentUrl("something-new/x.png", customer), false);
  assert.equal(mayReceiveSignedAttachmentUrl("_derivatives/v1/w320q72/riders/1002/documents/dl/front.jpg.webp", rider1002), true);
  assert.equal(mayReceiveSignedAttachmentUrl("_derivatives/v1/w320q72/riders/1002/documents/dl/front.jpg.webp", rider1003), false);
});

test("signAttachmentUrlsInText signs only what the requester may see and leaves the rest untouched", () => {
  const rider = { role: "rider", sub: "usr_1002" };
  const own = `/v1/attachments/proxy?key=${encodeURIComponent(RIDER_DL)}`;
  const foreign = `/v1/attachments/proxy?key=${encodeURIComponent("riders/1001/documents/aadhaar/front.jpg")}`;
  const pub = `https://api.example.com/v1/attachments/proxy?key=${encodeURIComponent("merchant-menu/x.png")}&w=320`;
  const body = JSON.stringify({ dlFrontUrl: `https://api.example.com${own}`, note: foreign, img: pub });

  const out = signAttachmentUrlsInText(body, KEY, rider, NOW);
  const parsed = JSON.parse(out) as { dlFrontUrl: string; note: string; img: string };
  const u = new URL(parsed.dlFrontUrl);
  assert.equal(u.searchParams.get("key"), RIDER_DL);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, u.searchParams.get("exp"), u.searchParams.get("sig"), NOW), true);
  assert.equal(parsed.note, foreign, "a URL for another rider's document typed into a field is never signed");
  assert.equal(parsed.img, pub, "public URLs stay byte-for-byte identical");

  // Re-signing replaces a stale signature instead of stacking a second one.
  const stale = `${own}&exp=1&sig=${"A".repeat(32)}&w=200`;
  const resigned = signAttachmentUrlsInText(JSON.stringify({ u: stale }), KEY, rider, NOW);
  const rq = new URL(`https://x${(JSON.parse(resigned) as { u: string }).u}`).searchParams;
  assert.equal(rq.getAll("sig").length, 1);
  assert.equal(rq.get("w"), "200");
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, rq.get("exp"), rq.get("sig"), NOW), true);

  // The partner-site/dashboard spelling and raw (unencoded) keys are recognised too.
  const apiForm = signAttachmentUrlsInText(`{"a":"/api/attachments/proxy?key=${RIDER_DL}"}`, KEY, rider, NOW);
  assert.match(apiForm, /&exp=\d+&sig=[A-Za-z0-9_-]{32}"/);
  // Nothing to do without a signing key or without a proxy URL.
  assert.equal(signAttachmentUrlsInText(body, null, rider, NOW), body);
  assert.equal(signAttachmentUrlsInText('{"a":1}', KEY, rider, NOW), '{"a":1}');
  // Malformed keys are never signed.
  const evil = `{"a":"/v1/attachments/proxy?key=riders%2F1002%2F..%2F..%2Fverification%2Fx.jpg"}`;
  assert.equal(signAttachmentUrlsInText(evil, KEY, rider, NOW), evil);
});

test("a stored signed URL loses its signature when read by someone who may not see the object", () => {
  // Rider 1002's app saved the signed URL it was given; another rider or a customer reads it back.
  const { exp, sig } = signAttachmentKey(KEY, RIDER_DL, NOW);
  const stored = `/v1/attachments/proxy?key=${encodeURIComponent(RIDER_DL)}&exp=${exp}&sig=${sig}&w=200`;
  const body = JSON.stringify({ u: stored });
  for (const reader of [
    { role: "rider", sub: "usr_1003" },
    { role: "customer", sub: "GM100123" },
    { role: null, sub: null },
  ]) {
    const out = (JSON.parse(signAttachmentUrlsInText(body, KEY, reader, NOW)) as { u: string }).u;
    const q = new URL(`https://x${out}`).searchParams;
    assert.equal(q.get("key"), RIDER_DL);
    assert.equal(q.get("sig"), null, `no signature for ${String(reader.role)}`);
    assert.equal(q.get("exp"), null);
    assert.equal(q.get("w"), "200");
  }
  // The owner gets a fresh signature.
  const own = (JSON.parse(signAttachmentUrlsInText(body, KEY, { role: "rider", sub: "usr_1002" }, NOW)) as { u: string }).u;
  const oq = new URL(`https://x${own}`).searchParams;
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, oq.get("exp"), oq.get("sig"), NOW), true);
});

test("signedAttachmentQuery builds a query the verifier accepts", () => {
  const q = new URLSearchParams(signedAttachmentQuery(KEY, RIDER_DL, NOW));
  assert.equal(q.get("key"), RIDER_DL);
  assert.equal(verifyAttachmentSignature(KEY, RIDER_DL, q.get("exp"), q.get("sig"), NOW), true);
});
