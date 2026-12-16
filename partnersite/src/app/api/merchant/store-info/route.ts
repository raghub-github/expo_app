/**
 * PATCH /api/merchant/store-info   { storeId, updates: { …profile fields } }
 *
 * Store profile edits from the partner portal (/partners/profile). Replaces a
 * direct browser UPDATE on merchant_stores (open to anyone through RLS) with a
 * session + store-access + role check and a strict field allowlist
 * (lib/merchant/store-info-patch.ts).
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { assertStorePermission } from '@/lib/auth/assert-store-permission'
import { partnerSessionHasPermission } from '@/lib/auth/merchant-staff-permissions'
import { buildStoreInfoPatch } from '@/lib/merchant/store-info-patch'

export const runtime = 'nodejs'

let _db: SupabaseClient | null = null
function getDb(): SupabaseClient {
  if (_db) return _db
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (!url || !key) throw new Error('store-info: Supabase service role is not configured')
  _db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  return _db
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { storeId?: unknown; updates?: unknown }
    const storeId = typeof body.storeId === 'string' ? body.storeId.trim() : ''
    if (!storeId) return NextResponse.json({ error: 'storeId is required' }, { status: 400 })

    const access = await assertStorePermission(
      storeId,
      (v) => partnerSessionHasPermission(v, 'outlet'),
      'Only the owner or a manager can change store details.'
    )
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

    const db = getDb()
    const { data: current, error: curErr } = await db
      .from('merchant_stores')
      .select('id, status')
      .eq('id', access.storeIdNum)
      .maybeSingle()
    if (curErr) throw curErr
    if (!current) return NextResponse.json({ error: 'Store not found' }, { status: 404 })

    const built = buildStoreInfoPatch(body.updates as Record<string, unknown>, current.status as string)
    if (!built.ok) {
      return NextResponse.json({ error: built.error, field: built.field ?? null }, { status: 400 })
    }

    const { error } = await db
      .from('merchant_stores')
      .update({ ...built.patch, updated_at: new Date().toISOString() })
      .eq('id', access.storeIdNum)
    if (error) {
      console.error('[store-info PATCH]', error.message)
      return NextResponse.json({ error: 'Could not save store details' }, { status: 500 })
    }
    return NextResponse.json({ ok: true, updated: Object.keys(built.patch) })
  } catch (e) {
    console.error('[store-info PATCH]', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
