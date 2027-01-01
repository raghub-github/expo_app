/**
 * Partner-site attachment proxy access (GET /api/attachments/proxy).
 *
 * Shared rules (attachment-access-policy.ts): catalogue and store-front media are public, UUID
 * customer uploads load by key, everything else needs the backend's signature. The partner site
 * additionally serves a private object to a signed-in user — for store files only when that
 * user may access the store. Rider KYC, verification selfies and unknown folders are never
 * served from here without a signature.
 */
import {
  classifyAttachmentKey,
  decideAttachmentAccess,
  deriveAttachmentSigningKey,
  type AttachmentKeyClass,
} from "./attachment-access-policy";

export type PartnerAttachmentAccess =
  | { ok: true; key: string; keyClass: AttachmentKeyClass; anyCandidate: boolean }
  | { ok: false; status: 400 | 401 | 403; error: string };

export type PartnerSessionChecks = {
  isSignedIn: () => Promise<boolean>;
  canAccessStore: (storeRef: string) => Promise<boolean>;
};

export function partnerAttachmentSigningKey(): Buffer | null {
  return deriveAttachmentSigningKey(process.env.ATTACHMENT_URL_SIGNING_SECRET || process.env.R2_SECRET_KEY);
}

type SessionScope = { kind: "store"; storeRef: string } | { kind: "session" } | { kind: "never" };

/** Which signed-in check a private object needs on the partner site. */
export function partnerSessionScope(key: string): SessionScope {
  const store = /^(?:docs\/)?merchants\/[^/]+\/stores\/([^/]+)\//.exec(key);
  if (store?.[1]) return { kind: "store", storeRef: store[1] };
  // Legacy dashboard bank proofs: merchants/{store id}/bank/… (parents have no bank/ folder).
  const legacyStoreBank = /^(?:docs\/)?merchants\/([^/]+)\/bank\//.exec(key);
  if (legacyStoreBank?.[1]) return { kind: "store", storeRef: legacyStoreBank[1] };
  if (/^(?:docs\/)?merchants\//.test(key) || key.startsWith("documents/") || key.startsWith("bank/")) {
    return { kind: "session" };
  }
  if (/^orders\/[^/]+\/(?:delivery-proof|pickup-proof)\//.test(key)) return { kind: "session" };
  if (/^riders\/\d+\/documents\/selfie\//.test(key)) return { kind: "session" };
  if (key.startsWith("tickets/") || key.startsWith("customer-addresses/") || key.startsWith("customers/profile-images/")) {
    return { kind: "session" };
  }
  return { kind: "never" };
}

export async function authorizePartnerAttachment(input: {
  rawKey: unknown;
  exp: unknown;
  sig: unknown;
  signingKey: Buffer | null;
  nowMs: number;
  checks: PartnerSessionChecks;
}): Promise<PartnerAttachmentAccess> {
  const decision = decideAttachmentAccess(input);
  if (decision.allow) {
    return { ok: true, key: decision.key, keyClass: decision.keyClass, anyCandidate: decision.via === "signature" };
  }
  if (decision.status === 400) return { ok: false, status: 400, error: "Invalid key parameter" };
  const scope = partnerSessionScope(decision.key);
  if (scope.kind === "never") return { ok: false, status: 403, error: "Forbidden" };
  if (!(await input.checks.isSignedIn())) return { ok: false, status: 401, error: "Sign in to view this file" };
  if (scope.kind === "store" && !(await input.checks.canAccessStore(scope.storeRef))) {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  return { ok: true, key: decision.key, keyClass: "private", anyCandidate: true };
}

/**
 * Lookup variants (typo folders, legacy menu layouts) may only widen a request to objects of
 * the same standing: an anonymous request for a public key never reads a private variant.
 */
export function candidateAllowed(access: { keyClass: AttachmentKeyClass; anyCandidate: boolean }, candidate: string): boolean {
  return access.anyCandidate || classifyAttachmentKey(candidate) !== "private";
}
