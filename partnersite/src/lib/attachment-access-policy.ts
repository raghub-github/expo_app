/**
 * Who may load which storage object through a public attachment proxy.
 *
 * ONE set of rules for every proxy that serves bucket objects without a login:
 *   backend/src/lib/attachment-access-policy.ts     (this file — canonical)
 *   partnersite/src/lib/attachment-access-policy.ts (byte-identical copy)
 *   cxsite/lib/server/attachment-access-policy.ts   (byte-identical copy)
 * `attachment-access-policy.copies.test.ts` fails the backend suite when a copy drifts.
 * The file imports nothing but node:crypto so the same text compiles in all three apps.
 *
 * Key classes:
 *   public        catalogue, brand and store-front media — anyone may load it.
 *   user_content  customer uploads whose file name carries a random UUID (support-ticket photos,
 *                 address photos, profile pictures). Installed apps build these URLs from the raw
 *                 key, so they stay loadable by key; without the UUID they are private.
 *   private       everything else: rider and merchant KYC, bank proofs, agreements, verification
 *                 selfies, delivery proofs, unknown folders. Served only with a signature the
 *                 backend adds to URLs it returns to someone allowed to see them (see
 *                 mayReceiveSignedAttachmentUrl), or — on the partner site — to a signed-in user
 *                 with access to the store.
 *
 * The key that is classified is exactly the key that is read from storage: percent-encoding is
 * decoded until stable BEFORE any check, and dot segments, empty segments, backslashes and
 * control characters are refused instead of being "cleaned".
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type AttachmentKeyClass = "public" | "user_content" | "private";

export type AttachmentKeyRejection =
  | "missing"
  | "too_long"
  | "bad_encoding"
  | "control_char"
  | "backslash"
  | "url_like"
  | "query_or_fragment"
  | "directory"
  | "too_deep"
  | "empty_segment"
  | "dot_segment";

export type NormalizedAttachmentKey =
  | { ok: true; key: string }
  | { ok: false; reason: AttachmentKeyRejection };

export const ATTACHMENT_KEY_MAX_LENGTH = 1024;
const MAX_SEGMENTS = 16;
const MAX_DECODE_ROUNDS = 3;

// C0/C1 controls, zero-width and bidi-override characters (a key must print as what it is).
// eslint-disable-next-line no-control-regex
const CONTROL_OR_FORMAT = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const PERCENT_ESCAPE = /%[0-9a-f]{2}/i;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Canonical storage key for a proxy `key` value, or why it is refused. */
export function normalizeAttachmentKey(raw: unknown): NormalizedAttachmentKey {
  if (typeof raw !== "string") return { ok: false, reason: "missing" };
  let key = raw.trim();
  if (!key) return { ok: false, reason: "missing" };
  if (key.length > ATTACHMENT_KEY_MAX_LENGTH * 3) return { ok: false, reason: "too_long" };

  // `%2e%2e`, `%252e%252e` and `..` must all be judged the same way.
  for (let round = 0; round < MAX_DECODE_ROUNDS && PERCENT_ESCAPE.test(key); round++) {
    try {
      key = decodeURIComponent(key);
    } catch {
      return { ok: false, reason: "bad_encoding" };
    }
  }
  if (PERCENT_ESCAPE.test(key)) return { ok: false, reason: "bad_encoding" };

  if (CONTROL_OR_FORMAT.test(key)) return { ok: false, reason: "control_char" };
  if (key.includes("\\")) return { ok: false, reason: "backslash" };
  // Stored values sometimes carry a leading slash; a key never starts with one.
  key = key.replace(/^\/+/, "");
  if (!key) return { ok: false, reason: "missing" };
  if (key.length > ATTACHMENT_KEY_MAX_LENGTH) return { ok: false, reason: "too_long" };
  if (URL_SCHEME.test(key)) return { ok: false, reason: "url_like" };
  if (key.includes("?") || key.includes("#")) return { ok: false, reason: "query_or_fragment" };
  if (key.endsWith("/")) return { ok: false, reason: "directory" };

  const segments = key.split("/");
  if (segments.length > MAX_SEGMENTS) return { ok: false, reason: "too_deep" };
  for (const segment of segments) {
    if (segment === "") return { ok: false, reason: "empty_segment" };
    if (segment === "." || segment === "..") return { ok: false, reason: "dot_segment" };
  }
  // An old upload path recorded `docs/docs/merchants/…` for files stored under
  // `docs/merchants/…`. The access decision is then made on the corrected key.
  return { ok: true, key: key.replace(/^docs\/docs\/(?=merchants\/)/, "docs/") };
}

/** Catalogue, brand and campaign folders: every object in them is meant for the public. */
export const PUBLIC_ATTACHMENT_PREFIXES: readonly string[] = [
  "merchant-menu/",
  "user-app-categories/",
  "app-static-assets/",
  "cxapp-home/",
  "home-ads/",
  "notifications/campaigns/",
  "admin/order-acceptance-sound/",
  "learning-centre/",
  "offers/",
];

/**
 * Store-front media a merchant publishes (logo, banner, gallery, offer art, menu item photos).
 * Everything else under a merchant folder — KYC documents, bank proofs, agreements, menu
 * reference uploads — is private.
 */
const MERCHANT_PUBLIC_MEDIA = new RegExp(
  "^(?:docs/)?merchants/[^/]+/(?:" +
    "logo/|assets/|" +
    "draft/onboarding/(?:assets/(?:banner|gallery|logo)/|store-media/|store-media-gallery/)|" +
    "stores/[^/]+/(?:" +
    "onboarding/(?:assets/(?:banner|gallery|logo)/|store-media/|store-media-gallery/)|" +
    "assets/|store-media/|store-media-gallery/|offers/|menu/items/" +
    ")" +
    ")",
);

const USER_CONTENT_PREFIXES: readonly string[] = ["tickets/", "customer-addresses/", "customers/profile-images/"];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DERIVATIVE = /^_derivatives\/v1\/w\d{1,4}q\d{1,3}\/(.+)\.(?:webp|jpg)$/;

function derivativeSource(key: string): string | null {
  const m = DERIVATIVE.exec(key);
  const inner = m?.[1];
  return inner && !inner.startsWith("_derivatives/") ? inner : null;
}

/** Class of a key that already passed normalizeAttachmentKey. Unknown folders are private. */
export function classifyAttachmentKey(key: string): AttachmentKeyClass {
  if (key.startsWith("_derivatives/")) {
    const inner = derivativeSource(key);
    return inner ? classifyAttachmentKey(inner) : "private";
  }
  if (PUBLIC_ATTACHMENT_PREFIXES.some((p) => key.startsWith(p))) return "public";
  if (MERCHANT_PUBLIC_MEDIA.test(key)) return "public";
  if (USER_CONTENT_PREFIXES.some((p) => key.startsWith(p))) {
    const file = key.slice(key.lastIndexOf("/") + 1);
    return UUID.test(file) ? "user_content" : "private";
  }
  return "private";
}

// ── Signatures ───────────────────────────────────────────────────────────────
// HMAC over (key, expiry) with a key derived from a server secret every proxy already holds.
// The expiry is rounded to a UTC day so a URL stays identical (cacheable) for a day and then
// remains valid for 30 more.
export const ATTACHMENT_SIGNATURE_PARAMS = { exp: "exp", sig: "sig" } as const;
const DAY_S = 86_400;
const VALID_DAYS = 30;
const MAX_AHEAD_S = (VALID_DAYS + 2) * DAY_S;
const SIG_LENGTH = 32;

/** Signing key for attachment URLs, or null when no usable secret is configured (fail closed). */
export function deriveAttachmentSigningKey(secret: string | null | undefined): Buffer | null {
  const s = typeof secret === "string" ? secret.trim() : "";
  if (s.length < 16) return null;
  return createHmac("sha256", s).update("gatimitra/attachment-proxy/v1").digest();
}

export function attachmentSignatureExpiry(nowMs: number): number {
  return (Math.floor(nowMs / 1000 / DAY_S) + VALID_DAYS + 1) * DAY_S;
}

function mac(signingKey: Buffer, key: string, exp: number): string {
  return createHmac("sha256", signingKey).update(`v1\n${key}\n${exp}`).digest("base64url").slice(0, SIG_LENGTH);
}

export function signAttachmentKey(signingKey: Buffer, key: string, nowMs: number): { exp: number; sig: string } {
  const exp = attachmentSignatureExpiry(nowMs);
  return { exp, sig: mac(signingKey, key, exp) };
}

export function verifyAttachmentSignature(
  signingKey: Buffer | null,
  key: string,
  exp: unknown,
  sig: unknown,
  nowMs: number,
): boolean {
  if (!signingKey) return false;
  if (typeof exp !== "string" || !/^\d{9,11}$/.test(exp)) return false;
  if (typeof sig !== "string" || sig.length !== SIG_LENGTH || !/^[A-Za-z0-9_-]+$/.test(sig)) return false;
  const expiry = Number(exp);
  const now = Math.floor(nowMs / 1000);
  if (expiry < now || expiry - now > MAX_AHEAD_S) return false;
  const expected = Buffer.from(mac(signingKey, key, expiry));
  const given = Buffer.from(sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

// ── Access decision for one proxy request ────────────────────────────────────
export type AttachmentAccessDecision =
  | { allow: true; key: string; keyClass: AttachmentKeyClass; via: "public" | "user_content" | "signature" }
  | { allow: false; status: 400; reason: AttachmentKeyRejection }
  | { allow: false; status: 403; reason: "signature_required"; key: string; keyClass: "private" };

export function decideAttachmentAccess(input: {
  rawKey: unknown;
  exp?: unknown;
  sig?: unknown;
  signingKey: Buffer | null;
  nowMs: number;
}): AttachmentAccessDecision {
  const normalized = normalizeAttachmentKey(input.rawKey);
  if (!normalized.ok) return { allow: false, status: 400, reason: normalized.reason };
  const key = normalized.key;
  const keyClass = classifyAttachmentKey(key);
  if (keyClass === "public") return { allow: true, key, keyClass, via: "public" };
  if (keyClass === "user_content") return { allow: true, key, keyClass, via: "user_content" };
  if (verifyAttachmentSignature(input.signingKey, key, input.exp, input.sig, input.nowMs)) {
    return { allow: true, key, keyClass, via: "signature" };
  }
  return { allow: false, status: 403, reason: "signature_required", key, keyClass: "private" };
}

// ── Who may be handed a signed URL ───────────────────────────────────────────
export type AttachmentRequester = { role?: string | null; sub?: string | null } | null | undefined;

function riderIdFromSub(sub: string | null | undefined): string | null {
  const t = String(sub ?? "").trim();
  const m = /^usr_(\d+)$/i.exec(t);
  if (m?.[1]) return String(Number(m[1]));
  return /^\d+$/.test(t) ? String(Number(t)) : null;
}

const SIGNED_IN_ROLES = new Set(["rider", "customer", "merchant"]);

/**
 * Whether a response to `requester` may carry a signed URL for private `key`. A URL can reach a
 * response from anything a user typed (ticket text, a saved "file URL"), so the signature must
 * depend on who is asking — not on the URL having appeared in a response.
 */
export function mayReceiveSignedAttachmentUrl(key: string, requester: AttachmentRequester): boolean {
  if (key.startsWith("_derivatives/")) {
    const inner = derivativeSource(key);
    return inner ? mayReceiveSignedAttachmentUrl(inner, requester) : false;
  }
  const role = String(requester?.role ?? "");
  const signedIn = SIGNED_IN_ROLES.has(role);

  const rider = /^riders\/(\d+)\/(.+)$/.exec(key);
  if (rider) {
    // The selfie is the rider's profile photo on order tracking and merchant order cards.
    if (rider[2]?.startsWith("documents/selfie/")) return true;
    return role === "rider" && riderIdFromSub(requester?.sub) === String(Number(rider[1]));
  }
  if (/^orders\/[^/]+\/(?:delivery-proof|pickup-proof)\//.test(key)) return signedIn;
  if (/^(?:docs\/)?merchants\//.test(key) || key.startsWith("documents/") || key.startsWith("bank/")) {
    return role === "merchant";
  }
  if (USER_CONTENT_PREFIXES.some((p) => key.startsWith(p))) return signedIn;
  return false; // verification selfies, unknown folders: never through a public proxy
}

const PROXY_URL_IN_TEXT = /\/(?:v1|api)\/attachments\/proxy\?([^"'\s<>\\]*)/g;

/**
 * Adds a fresh signature to every private proxy URL in `text` that `requester` may see; every
 * other URL is left byte-for-byte as it was. Stale signatures are replaced, not stacked.
 */
export function signAttachmentUrlsInText(
  text: string,
  signingKey: Buffer | null,
  requester: AttachmentRequester,
  nowMs: number,
): string {
  if (!signingKey || !text.includes("attachments/proxy?")) return text;
  return text.replace(PROXY_URL_IN_TEXT, (match: string, query: string) => {
    const signed = signedProxyQuery(query, signingKey, requester, nowMs);
    return signed == null ? match : match.slice(0, match.length - query.length) + signed;
  });
}

function signedProxyQuery(
  query: string,
  signingKey: Buffer,
  requester: AttachmentRequester,
  nowMs: number,
): string | null {
  const kept: string[] = [];
  let rawKey: string | null = null;
  let hadSignature = false;
  for (const part of query.split("&")) {
    const name = part.split("=", 1)[0];
    if (name === ATTACHMENT_SIGNATURE_PARAMS.exp || name === ATTACHMENT_SIGNATURE_PARAMS.sig) {
      hadSignature = true;
      continue;
    }
    if (name === "key" && rawKey == null) rawKey = part.slice(4);
    kept.push(part);
  }
  if (rawKey == null) return null;
  let value: string;
  try {
    value = decodeURIComponent(rawKey.replace(/\+/g, " "));
  } catch {
    return null;
  }
  const normalized = normalizeAttachmentKey(value);
  if (!normalized.ok || classifyAttachmentKey(normalized.key) !== "private") return null;
  // A signed URL can be stored (an app saves the URL it was given) and later read by someone
  // else: a requester who may not see the object gets the URL without any signature.
  if (!mayReceiveSignedAttachmentUrl(normalized.key, requester)) return hadSignature ? kept.join("&") : null;
  const { exp, sig } = signAttachmentKey(signingKey, normalized.key, nowMs);
  return `${kept.join("&")}&${ATTACHMENT_SIGNATURE_PARAMS.exp}=${exp}&${ATTACHMENT_SIGNATURE_PARAMS.sig}=${sig}`;
}

/** `?key=…&exp=…&sig=…` for a private key — for server code that builds a URL itself. */
export function signedAttachmentQuery(signingKey: Buffer, key: string, nowMs: number): string {
  const { exp, sig } = signAttachmentKey(signingKey, key, nowMs);
  return `key=${encodeURIComponent(key)}&${ATTACHMENT_SIGNATURE_PARAMS.exp}=${exp}&${ATTACHMENT_SIGNATURE_PARAMS.sig}=${sig}`;
}
