/**
 * Server-side session checks for partner-site attachment access (proxy + signed-URL routes).
 * Kept apart from attachment-proxy-access.ts so that module stays unit-testable without cookies
 * or a database.
 */
import { NextResponse } from "next/server";
import { assertStoreAccessByAnyId, resolveAuthenticatedUser } from "@/lib/auth/assert-store-access";
import { authorizePartnerAttachment, type PartnerAttachmentAccess, type PartnerSessionChecks } from "@/lib/attachment-proxy-access";

export const partnerSessionChecks: PartnerSessionChecks = {
  isSignedIn: async () => (await resolveAuthenticatedUser()).ok,
  canAccessStore: async (storeRef) => (await assertStoreAccessByAnyId(storeRef)).ok,
};

/**
 * Routes that hand out a storage URL for a key (signed-url / renew-signed-url): the same rules as
 * the proxy. A backend signature is not accepted here — these routes mint long-lived URLs.
 */
export async function authorizePartnerStorageUrl(rawKey: unknown): Promise<PartnerAttachmentAccess> {
  return authorizePartnerAttachment({
    rawKey,
    exp: null,
    sig: null,
    signingKey: null,
    nowMs: Date.now(),
    checks: partnerSessionChecks,
  });
}

export function attachmentDeniedResponse(access: { status: number; error: string }): NextResponse {
  return NextResponse.json({ error: access.error }, { status: access.status, headers: { "Cache-Control": "no-store" } });
}
