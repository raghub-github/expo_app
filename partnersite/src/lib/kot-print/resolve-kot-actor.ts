/**
 * Who is acting on a store's KOT printing, for the backend's internal KOT print API.
 *
 * Store access is decided by the Partner Site's normal check (assertStoreAccess). The role then
 * follows the merchant session: invited managers/staff keep their role; owners are OWNER;
 * platform staff browsing a merchant's store are VIEWER (read-only on the backend).
 * When a session could map to more than one role, the narrower one wins.
 */
import { assertStoreAccess, resolveAuthenticatedUser } from '@/lib/auth/assert-store-access'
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

  if (access.isPlatformStaff) {
    return { ok: true, actor: { storeIdNum: access.storeIdNum, sub: user.user.id, role: 'VIEWER', staffId: null } }
  }
  const v = await validateMerchantFromSession({ id: user.user.id, email: user.user.email ?? null, phone: user.user.phone ?? null })
  const staffRole = v.isValid && (v.accessRole === 'MANAGER' || v.accessRole === 'STAFF') ? v.accessRole : null
  return {
    ok: true,
    actor: {
      storeIdNum: access.storeIdNum,
      sub: user.user.id,
      role: staffRole ?? 'OWNER',
      staffId: staffRole && v.staffId != null ? Number(v.staffId) : null,
    },
  }
}
