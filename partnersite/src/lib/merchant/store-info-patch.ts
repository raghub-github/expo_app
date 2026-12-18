/**
 * Merchant-editable store profile fields (partner portal /partners/profile).
 *
 * The browser used to write merchant_stores directly through an RLS policy that
 * let *anyone* update *any* store (including approval/status columns). Writes now
 * go through PATCH /api/merchant/store-info, which accepts only this allowlist.
 *
 * Status: a merchant may toggle only between ACTIVE and INACTIVE, and only while
 * the store is already ACTIVE/INACTIVE — admin states (DELISTED, BLOCKED,
 * DRAFT, UNDER_VERIFICATION, …) cannot be left from the portal.
 *
 * Pure module (no imports) so it runs under `node --test`.
 */

export const MERCHANT_TOGGLEABLE_STATUSES = ['ACTIVE', 'INACTIVE'] as const
export const OPERATIONAL_STATUSES = ['OPEN', 'CLOSED'] as const

const TEXT_LIMITS = {
  store_name: 120,
  store_display_name: 120,
  store_description: 2000,
  store_email: 254,
  full_address: 500,
  landmark: 200,
  city: 100,
  state: 100,
  postal_code: 12,
} as const

/** NOT NULL columns: an empty value is rejected instead of written. */
const REQUIRED_TEXT = new Set(['store_name', 'full_address', 'city', 'state', 'postal_code'])

export type StoreInfoPatchResult =
  | { ok: true; patch: Record<string, unknown> }
  | { ok: false; error: string; field?: string }

export function buildStoreInfoPatch(
  updates: Record<string, unknown> | null | undefined,
  currentStatus: string | null | undefined
): StoreInfoPatchResult {
  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return { ok: false, error: 'updates must be an object' }
  }
  const patch: Record<string, unknown> = {}

  for (const [field, value] of Object.entries(updates)) {
    if (value === undefined) continue

    if (field in TEXT_LIMITS) {
      const limit = TEXT_LIMITS[field as keyof typeof TEXT_LIMITS]
      if (value !== null && typeof value !== 'string') return { ok: false, error: `${field} must be text`, field }
      const text = typeof value === 'string' ? value.trim() : ''
      if (!text) {
        if (REQUIRED_TEXT.has(field)) return { ok: false, error: `${field} is required`, field }
        patch[field] = null
        continue
      }
      if (text.length > limit) return { ok: false, error: `${field} is too long (max ${limit})`, field }
      if (field === 'store_email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
        return { ok: false, error: 'store_email is not a valid email', field }
      }
      if (field === 'postal_code' && !/^[0-9A-Za-z -]{3,12}$/.test(text)) {
        return { ok: false, error: 'postal_code is not valid', field }
      }
      patch[field] = text
      continue
    }

    switch (field) {
      case 'store_phones': {
        const list = value === null ? [] : Array.isArray(value) ? value : typeof value === 'string' ? [value] : null
        if (!list) return { ok: false, error: 'store_phones must be a list of phone numbers', field }
        const phones: string[] = []
        for (const p of list) {
          if (typeof p !== 'string') return { ok: false, error: 'store_phones must be a list of phone numbers', field }
          const t = p.trim()
          if (!t) continue
          if (!/^\+?[0-9][0-9 -]{5,19}$/.test(t)) return { ok: false, error: `invalid phone number: ${t}`, field }
          phones.push(t)
        }
        if (phones.length > 5) return { ok: false, error: 'at most 5 store phone numbers', field }
        patch.store_phones = phones
        break
      }
      case 'latitude':
      case 'longitude': {
        const n = value === null ? null : typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
        const max = field === 'latitude' ? 90 : 180
        if (n !== null && (!Number.isFinite(n) || n < -max || n > max)) {
          return { ok: false, error: `${field} is out of range`, field }
        }
        patch[field] = n
        break
      }
      case 'is_pure_veg': {
        if (typeof value !== 'boolean') return { ok: false, error: 'is_pure_veg must be true or false', field }
        patch.is_pure_veg = value
        break
      }
      case 'status': {
        const next = typeof value === 'string' ? value.trim().toUpperCase() : ''
        if (!(MERCHANT_TOGGLEABLE_STATUSES as readonly string[]).includes(next)) {
          return { ok: false, error: 'status can only be set to ACTIVE or INACTIVE', field }
        }
        const current = String(currentStatus ?? '').trim().toUpperCase()
        if (!(MERCHANT_TOGGLEABLE_STATUSES as readonly string[]).includes(current)) {
          return {
            ok: false,
            error: 'This store is under review or restricted; its status can only be changed by GatiMitra.',
            field,
          }
        }
        patch.status = next
        break
      }
      case 'operational_status': {
        const next = typeof value === 'string' ? value.trim().toUpperCase() : ''
        if (!(OPERATIONAL_STATUSES as readonly string[]).includes(next)) {
          return { ok: false, error: 'operational_status must be OPEN or CLOSED', field }
        }
        patch.operational_status = next
        break
      }
      default:
        return { ok: false, error: `${field} cannot be changed here`, field }
    }
  }

  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing to update' }
  return { ok: true, patch }
}
