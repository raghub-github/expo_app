/**
 * Store access + staff-role permission in one call, for partner write routes.
 *
 *   1. assertStoreAccess — valid session, and the user may act on this store
 *      (owner, store staff limited to their own store, assigned area manager,
 *      or platform staff).
 *   2. Merchant staff RBAC — when the session resolves to a merchant account,
 *      its role must pass `allow` (e.g. STAFF cannot edit menu details).
 *      Platform staff and area managers are governed by step 1 only.
 */
import {
  assertStoreAccess,
  resolveAuthenticatedUser,
} from '@/lib/auth/assert-store-access'
import { validateMerchantFromSession } from '@/lib/auth/validate-merchant'

export type MerchantSessionValidation = Awaited<ReturnType<typeof validateMerchantFromSession>>

export type AssertStorePermissionResult =
  | {
      ok: true
      storeIdNum: number
      isPlatformStaff: boolean
      actor: { id: string; email: string | null; phone: string | null }
    }
  | { ok: false; error: string; status: number }

export async function assertStorePermission(
  storeIdParam: string | null,
  allow: (validation: MerchantSessionValidation) => boolean,
  deniedError: string
): Promise<AssertStorePermissionResult> {
  const access = await assertStoreAccess(storeIdParam)
  if (!access.ok) return access

  const resolved = await resolveAuthenticatedUser()
  if (!resolved.ok) return resolved
  const actor = {
    id: resolved.user.id,
    email: resolved.user.email ?? null,
    phone: resolved.user.phone ?? null,
  }

  if (access.isPlatformStaff) {
    return { ok: true, storeIdNum: access.storeIdNum, isPlatformStaff: true, actor }
  }

  const validation = await validateMerchantFromSession(actor)
  if (validation.isValid && !allow(validation)) {
    return { ok: false, error: deniedError, status: 403 }
  }
  return { ok: true, storeIdNum: access.storeIdNum, isPlatformStaff: false, actor }
}
