/**
 * Resolve store by store_id (text e.g. GMMC1015), validate merchant owns it.
 * Use for menu/combos/modifier-groups etc. in partnersite.
 */
import { validateMerchantFromSession } from '@/lib/auth/validate-merchant'
import {
  partnerMissingUserStatus,
  requestHasPartnerAuthCookies,
  resolvePartnerUser,
} from '@/lib/auth/resolve-partner-user'
import { isValidPartnerStoreId } from '@/lib/partner-store-id-shared'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { client as pgClient } from '@/lib/drizzle'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'

// Lazy singleton — building this at module load fails during `next build`'s
// "Collecting page data" pass because process.env.NEXT_PUBLIC_SUPABASE_URL is
// not yet populated for routes that import this module. Defer until first
// request handler call.
let _supabase: SupabaseClient | null = null
function getSupabase(): SupabaseClient {
  if (_supabase) return _supabase
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error(
      'assertStoreAccess: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set',
    )
  }
  _supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return _supabase
}

export type AssertStoreResult =
  | { ok: true; storeIdNum: number; isPlatformStaff?: boolean }
  | { ok: false; error: string; status: number }

/** Active system_users with SUPER_ADMIN / ADMIN / SUPPORT / MANAGER — bypass merchant ownership. */
export async function isPlatformStaffEmail(userEmail: string | null | undefined): Promise<boolean> {
  return findSystemUserOverride(userEmail ?? null)
}

function normalizePhoneForLookup(phone: string): { e164: string; tenDigit: string } {
  const digits = phone.replace(/\D/g, '')
  const ten = digits.length > 10 ? digits.slice(-10) : digits
  const tenDigit = ten.length === 10 ? ten : ''
  const e164 = tenDigit ? `+91${tenDigit}` : phone.startsWith('+') ? phone : ''
  return { e164, tenDigit }
}

/** Store row when the logged-in user owns the store via supabase id, email, or phone. */
async function findStoreOwnedBySessionUser(
  storeIdPublic: string,
  user: { id: string; email?: string | null; phone?: string | null }
): Promise<{ id: number; parent_id: number } | null> {
  const emailNorm = user.email?.trim().toLowerCase() ?? ''
  const phoneRaw = user.phone?.trim() ?? ''
  const { e164, tenDigit } = phoneRaw ? normalizePhoneForLookup(phoneRaw) : { e164: '', tenDigit: '' }

  const rows = await pgClient`
    SELECT s.id, s.parent_id
    FROM merchant_stores s
    INNER JOIN merchant_parents p ON p.id = s.parent_id
    WHERE s.store_id = ${storeIdPublic.trim()}
      AND (
        p.supabase_user_id = ${user.id}
        OR (${emailNorm} <> '' AND lower(trim(coalesce(p.owner_email, ''))) = ${emailNorm})
        OR (${e164} <> '' AND p.registered_phone = ${e164})
        OR (${tenDigit} <> '' AND p.registered_phone_normalized = ${tenDigit})
      )
    LIMIT 1
  `

  const row = rows[0] as { id: unknown; parent_id: unknown } | undefined
  if (!row) return null
  const id = Number(row.id)
  const parent_id = Number(row.parent_id)
  if (!Number.isFinite(id) || !Number.isFinite(parent_id)) return null
  return { id, parent_id }
}

/**
 * Super-admins (and support / admin roles) can view any store, so they must
 * bypass the "does this merchant own this store" check that gates real
 * merchants. Falls through to the merchant path if the user isn't in
 * system_users at all.
 */
async function findSystemUserOverride(
  userEmail: string | null,
): Promise<boolean> {
  if (!userEmail?.trim()) return false
  try {
    const rows = await pgClient`
      SELECT primary_role, status
      FROM system_users
      WHERE lower(email) = ${userEmail.trim().toLowerCase()}
      LIMIT 1
    `
    const row = rows[0] as { primary_role: string | null; status: string | null } | undefined
    if (!row) return false
    if ((row.status ?? '').toUpperCase() !== 'ACTIVE') return false
    const role = (row.primary_role ?? '').toUpperCase()
    return role === 'SUPER_ADMIN' || role === 'ADMIN' || role === 'SUPPORT' || role === 'MANAGER'
  } catch {
    return false
  }
}

/**
 * True only on positive evidence that the signed-in user owns the store: the same two ownership
 * checks assertStoreAccess uses (direct owner join; owner session's merchant parent = the store's
 * parent). Platform staff and assigned area managers can pass assertStoreAccess without owning
 * the store; callers that grant owner-only rights should use this.
 */
export async function isStoreOwnedBySession(
  storePublicId: string,
  user: { id: string; email?: string | null; phone?: string | null },
  ownerMerchantParentId: number | null | undefined,
): Promise<boolean> {
  if (await findStoreOwnedBySessionUser(storePublicId, user)) return true
  if (ownerMerchantParentId == null || !Number.isFinite(Number(ownerMerchantParentId))) return false
  const { data, error } = await getSupabase()
    .from('merchant_stores')
    .select('id')
    .eq('store_id', storePublicId.trim())
    .eq('parent_id', Number(ownerMerchantParentId))
    .maybeSingle()
  return !error && data?.id != null
}

export async function resolveAuthenticatedUser(): Promise<
  | { ok: true; user: { id: string; email?: string | null; phone?: string | null } }
  | { ok: false; error: string; status: number }
> {
  const cookieStore = await cookies();
  const reader = {
    get: (name: string) => cookieStore.get(name),
    getAll: () => cookieStore.getAll(),
  };
  let resolved = await resolvePartnerUser({ cookieReader: reader });
  if (!resolved.user?.id && requestHasPartnerAuthCookies({ cookies: reader })) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    resolved = await resolvePartnerUser({ cookieReader: reader });
  }
  if (resolved.user?.id) {
    return { ok: true, user: resolved.user };
  }
  const mapped = partnerMissingUserStatus(
    requestHasPartnerAuthCookies({ cookies: reader }),
    resolved.error,
  );
  return { ok: false, error: mapped.error, status: mapped.status };
}

/**
 * Same as assertStoreAccess, but also accepts the internal merchant_stores.id
 * (some legacy routes take either). Public codes are never purely numeric.
 */
export async function assertStoreAccessByAnyId(
  storeParam: string | number | null | undefined
): Promise<AssertStoreResult> {
  const raw = String(storeParam ?? '').trim()
  if (/^\d+$/.test(raw)) {
    const { data, error } = await getSupabase()
      .from('merchant_stores')
      .select('store_id')
      .eq('id', Number(raw))
      .maybeSingle()
    if (error) return { ok: false, error: 'Store lookup failed', status: 500 }
    if (!data?.store_id) return { ok: false, error: 'Store not found', status: 404 }
    return assertStoreAccess(String(data.store_id))
  }
  return assertStoreAccess(raw || null)
}

/** Access to the store that owns orders_food.id = ordersFoodId. */
export async function assertFoodOrderAccess(ordersFoodId: number): Promise<AssertStoreResult> {
  if (!Number.isFinite(ordersFoodId) || ordersFoodId < 1) {
    return { ok: false, error: 'Invalid order id', status: 400 }
  }
  const { data, error } = await getSupabase()
    .from('orders_food')
    .select('merchant_store_id')
    .eq('id', ordersFoodId)
    .maybeSingle()
  if (error) return { ok: false, error: 'Order lookup failed', status: 500 }
  if (data?.merchant_store_id == null) return { ok: false, error: 'Order not found', status: 404 }
  return assertStoreAccessByAnyId(Number(data.merchant_store_id))
}

/** Access to the store that owns orders_core.id = coreOrderId. */
export async function assertCoreOrderAccess(coreOrderId: number): Promise<AssertStoreResult> {
  if (!Number.isFinite(coreOrderId) || coreOrderId < 1) {
    return { ok: false, error: 'Invalid order id', status: 400 }
  }
  const { data, error } = await getSupabase()
    .from('orders_core')
    .select('merchant_store_id')
    .eq('id', coreOrderId)
    .maybeSingle()
  if (error) return { ok: false, error: 'Order lookup failed', status: 500 }
  if (data?.merchant_store_id == null) return { ok: false, error: 'Order not found', status: 404 }
  return assertStoreAccessByAnyId(Number(data.merchant_store_id))
}

/** JSON error response for a failed store-access check. */
export function storeAccessDeniedResponse(result: { error: string; status: number }): NextResponse {
  return NextResponse.json({ success: false, error: result.error }, { status: result.status })
}

export async function assertStoreAccess(storeIdParam: string | null): Promise<AssertStoreResult> {
  if (!storeIdParam || String(storeIdParam).trim() === '') {
    return { ok: false, error: 'storeId required', status: 400 }
  }
  if (!isValidPartnerStoreId(storeIdParam)) {
    return { ok: false, error: 'Invalid storeId', status: 400 }
  }

  let user: { id: string; email?: string | null; phone?: string | null } | null = null
  try {
    const resolved = await resolveAuthenticatedUser()
    if (!resolved.ok) {
      return { ok: false, error: resolved.error, status: resolved.status }
    }
    user = resolved.user
  } catch (e) {
    const { isNetworkOrTransientError } = await import('@/lib/auth/session-errors')
    // DNS blips / connect timeouts to Supabase throw TypeError: fetch failed
    // instead of returning an AuthError — surface a clean status, don't crash the route.
    if (isNetworkOrTransientError(e)) {
      return { ok: false, error: 'Auth service unavailable', status: 503 }
    }
    throw e
  }
  if (!user) {
    return { ok: false, error: 'Not authenticated', status: 401 }
  }

  const storePublicId = String(storeIdParam).trim()
  const { data: storeRow, error: storeError } = await getSupabase()
    .from('merchant_stores')
    .select('id, parent_id, area_manager_id')
    .eq('store_id', storePublicId)
    .maybeSingle()

  if (storeError) {
    return { ok: false, error: 'Store lookup failed', status: 500 }
  }
  if (!storeRow?.id) {
    return { ok: false, error: 'Store not found', status: 404 }
  }
  const storeIdNum = Number(storeRow.id)
  if (!Number.isFinite(storeIdNum) || storeIdNum < 1) {
    return { ok: false, error: 'Store not found', status: 404 }
  }

  // Super-admins / admins / support / managers can browse any store.
  if (await findSystemUserOverride(user.email ?? null)) {
    return { ok: true, storeIdNum, isPlatformStaff: true }
  }

  // Direct ownership join first — handles multi-parent accounts where session
  // resolves to a different merchant_parents row than the selected store.
  const ownedDirect = await findStoreOwnedBySessionUser(storePublicId, user)
  if (ownedDirect) {
    return { ok: true, storeIdNum: ownedDirect.id }
  }

  const validation = await validateMerchantFromSession({
    id: user.id,
    email: user.email ?? null,
    phone: user.phone ?? null,
  })

  if (
    validation.isValid &&
    validation.accessRole &&
    validation.accessRole !== "OWNER" &&
    validation.storeId != null
  ) {
    if (Number(storeRow.id) !== Number(validation.storeId)) {
      return { ok: false, error: "This store is outside your staff access.", status: 403 };
    }
    return { ok: true, storeIdNum };
  }

  // Canonical ownership: session merchant parent owns this store.
  // Prefer parent_id match over re-joining auth fields (avoids false 403s when
  // email/phone formatting differs but supabase_user_id already resolved the parent).
  if (validation.isValid && validation.merchantParentId != null) {
    const parentId = Number(validation.merchantParentId);
    if (Number(storeRow.parent_id) === parentId) {
      return { ok: true, storeIdNum };
    }

    // Belt-and-suspenders: confirm ownership with a direct parent+store query.
    const { data: ownedRow } = await getSupabase()
      .from('merchant_stores')
      .select('id')
      .eq('store_id', storePublicId)
      .eq('parent_id', parentId)
      .maybeSingle();
    if (ownedRow?.id != null) {
      const ownedId = Number(ownedRow.id);
      if (Number.isFinite(ownedId) && ownedId > 0) {
        return { ok: true, storeIdNum: ownedId };
      }
    }
  }

  // Assigned area manager (same rule as getMerchantStoreById).
  try {
    const { getAreaManagerRecordIdForAuthUser } = await import(
      '@/lib/merchant/get-merchant-store'
    )
    const amId = await getAreaManagerRecordIdForAuthUser(getSupabase(), user.email ?? null)
    const storeAmId =
      storeRow.area_manager_id != null ? Number(storeRow.area_manager_id) : null
    if (amId != null && storeAmId != null && amId === storeAmId) {
      return { ok: true, storeIdNum }
    }
  } catch {
    /* ignore AM lookup failures */
  }

  // Legacy ownership join (phone / email edge cases) — belt-and-suspenders.
  const owned = await findStoreOwnedBySessionUser(storePublicId, user)
  if (owned) {
    return { ok: true, storeIdNum: owned.id }
  }

  if (!validation.isValid) {
    return { ok: false, error: validation.error ?? 'Merchant not found', status: 403 }
  }

  return { ok: false, error: 'Store does not belong to this merchant', status: 403 }
}
