/**
 * Who is acting on a store's KOT printing, for the backend's internal KOT print API.
 *
 * Store access is decided by the Partner Site's normal check (assertStoreAccess). The role is then
 * decided on positive evidence only:
 *   - invited managers / staff of THIS store keep their role (the narrower role wins when a session
 *     could also be the owner);
 *   - the store's owner (same ownership checks as assertStoreAccess) is OWNER;
 *   - everyone else who can open the store — platform staff, assigned area managers — is VIEWER
 *     (read-only on the backend).
 */
import { assertStoreAccess, isStoreOwnedBySession, resolveAuthenticatedUser } from '@/lib/auth/assert-store-access'
import { validateMerchantFromSession } from '@/lib/auth/validate-merchant'

export type KotActorRole = 'OWNER' | 'MANAGER' | 'STAFF' | 'VIEWER'
export type KotActor = { storeIdNum: number; sub: string; role: KotActorRole; staffId: number | null }

export async function resolveKotActor(
  storePublicId: string | null,
): Promise<{ ok: true; actor: KotActor } | { ok: false; error: string; status: number }> {
  const access = await assertStoreAccess(storePublicId)
  if (!access.ok) return access
  const user = await resolveAuthenticatedUser()
  if (!user.ok) return { ok: false, error: user.error, status: user.status }
  const base = { storeIdNum: access.storeIdNum, sub: user.user.id }

  if (access.isPlatformStaff) return { ok: true, actor: { ...base, role: 'VIEWER', staffId: null } }

  const v = await validateMerchantFromSession({ id: user.user.id, email: user.user.email ?? null, phone: user.user.phone ?? null })
  if (v.isValid && (v.accessRole === 'MANAGER' || v.accessRole === 'STAFF') && Number(v.storeId) === access.storeIdNum) {
    return { ok: true, actor: { ...base, role: v.accessRole, staffId: v.staffId != null ? Number(v.staffId) : null } }
  }
  const ownerParent = v.isValid && (v.accessRole ?? 'OWNER') === 'OWNER' ? v.merchantParentId : null
  const owner = await isStoreOwnedBySession(String(storePublicId), user.user, ownerParent)
  return { ok: true, actor: { ...base, role: owner ? 'OWNER' : 'VIEWER', staffId: null } }
}
