/**
 * Menu category writes for the partner portal (/partners/menu).
 *
 *   POST   { storeId, category_name, is_active?, parent_category_id? } → { category }
 *   PATCH  { id, category_name?, is_active? }                          → { category }
 *   DELETE ?id=<categoryId>                                            → { ok: true } | 409
 *
 * Replaces direct browser writes to merchant_menu_categories (which needed an
 * "any signed-in user may write any category" RLS policy). Every call proves
 * store access + menu-edit permission; PATCH/DELETE derive the store from the
 * category row itself, never from the client.
 */
import { NextRequest, NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { assertStorePermission } from '@/lib/auth/assert-store-permission'
import { partnerCanEditMenuDetails } from '@/lib/auth/merchant-staff-permissions'

export const runtime = 'nodejs'

const MAX_CATEGORY_NAME = 30
const MENU_EDIT_DENIED = 'Staff can mark items in or out of stock, but cannot edit menu categories.'

let _db: SupabaseClient | null = null
function getDb(): SupabaseClient {
  if (_db) return _db
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ''
  if (!url || !key) throw new Error('menu-categories: Supabase service role is not configured')
  _db = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  return _db
}

function parseCategoryName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!name) return { ok: false, error: 'Category name is required' }
  if (name.length > MAX_CATEGORY_NAME) {
    return { ok: false, error: `Category name must not exceed ${MAX_CATEGORY_NAME} characters` }
  }
  return { ok: true, name }
}

function parsePositiveInt(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Category row + its store's public id, or null when missing / deleted. */
async function loadCategoryWithStore(db: SupabaseClient, categoryId: number) {
  const { data: cat, error } = await db
    .from('merchant_menu_categories')
    .select('id, store_id, is_deleted')
    .eq('id', categoryId)
    .maybeSingle()
  if (error) throw error
  if (!cat || cat.is_deleted === true) return null
  const { data: store, error: storeErr } = await db
    .from('merchant_stores')
    .select('store_id')
    .eq('id', cat.store_id)
    .maybeSingle()
  if (storeErr) throw storeErr
  if (!store?.store_id) return null
  return { categoryId: Number(cat.id), storeIdNum: Number(cat.store_id), storePublicId: String(store.store_id) }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const storeId = typeof body.storeId === 'string' ? body.storeId.trim() : ''
    if (!storeId) return NextResponse.json({ error: 'storeId is required' }, { status: 400 })

    const parsed = parseCategoryName(body.category_name)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const access = await assertStorePermission(storeId, partnerCanEditMenuDetails, MENU_EDIT_DENIED)
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

    const db = getDb()
    const insert: Record<string, unknown> = {
      store_id: access.storeIdNum,
      category_name: parsed.name,
      is_active: body.is_active === undefined ? true : body.is_active === true,
    }
    if (body.parent_category_id != null) {
      const parentId = parsePositiveInt(body.parent_category_id)
      if (parentId == null) return NextResponse.json({ error: 'Invalid parent category' }, { status: 400 })
      const { data: parent, error: parentErr } = await db
        .from('merchant_menu_categories')
        .select('id')
        .eq('id', parentId)
        .eq('store_id', access.storeIdNum)
        .or('is_deleted.is.null,is_deleted.eq.false')
        .maybeSingle()
      if (parentErr) throw parentErr
      if (!parent) return NextResponse.json({ error: 'Parent category not found' }, { status: 400 })
      insert.parent_category_id = parentId
    }

    const { data, error } = await db.from('merchant_menu_categories').insert(insert).select().single()
    if (error) {
      console.error('[menu-categories POST]', error.message)
      return NextResponse.json({ error: 'Could not create category' }, { status: 500 })
    }
    return NextResponse.json({ category: data })
  } catch (e) {
    console.error('[menu-categories POST]', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const categoryId = parsePositiveInt(body.id)
    if (categoryId == null) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    const updates: Record<string, unknown> = {}
    if (body.category_name !== undefined) {
      const parsed = parseCategoryName(body.category_name)
      if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
      updates.category_name = parsed.name
    }
    if (body.is_active !== undefined) updates.is_active = body.is_active === true
    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    }

    const db = getDb()
    const target = await loadCategoryWithStore(db, categoryId)
    if (!target) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

    const access = await assertStorePermission(target.storePublicId, partnerCanEditMenuDetails, MENU_EDIT_DENIED)
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

    const { data, error } = await db
      .from('merchant_menu_categories')
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', target.categoryId)
      .eq('store_id', target.storeIdNum)
      .select()
      .single()
    if (error) {
      console.error('[menu-categories PATCH]', error.message)
      return NextResponse.json({ error: 'Could not update category' }, { status: 500 })
    }
    return NextResponse.json({ category: data })
  } catch (e) {
    console.error('[menu-categories PATCH]', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Soft delete; blocked while the category still has live subcategories or items (same rule as the backend). */
export async function DELETE(req: NextRequest) {
  try {
    const categoryId = parsePositiveInt(req.nextUrl.searchParams.get('id'))
    if (categoryId == null) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    const db = getDb()
    const target = await loadCategoryWithStore(db, categoryId)
    if (!target) return NextResponse.json({ error: 'Category not found' }, { status: 404 })

    const access = await assertStorePermission(target.storePublicId, partnerCanEditMenuDetails, MENU_EDIT_DENIED)
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: access.status })

    const [subs, items] = await Promise.all([
      db
        .from('merchant_menu_categories')
        .select('id', { count: 'exact', head: true })
        .eq('parent_category_id', target.categoryId)
        .eq('store_id', target.storeIdNum)
        .or('is_deleted.is.null,is_deleted.eq.false'),
      db
        .from('merchant_menu_items')
        .select('id', { count: 'exact', head: true })
        .eq('category_id', target.categoryId)
        .eq('store_id', target.storeIdNum)
        .or('is_deleted.is.null,is_deleted.eq.false'),
    ])
    if (subs.error) throw subs.error
    if (items.error) throw items.error
    if ((subs.count ?? 0) > 0) {
      return NextResponse.json(
        { error: 'Remove or move its subcategories first.', code: 'HAS_SUBCATEGORIES' },
        { status: 409 }
      )
    }
    if ((items.count ?? 0) > 0) {
      return NextResponse.json(
        { error: 'Cannot delete a category that still has menu items.', code: 'HAS_ITEMS' },
        { status: 409 }
      )
    }

    const { error } = await db
      .from('merchant_menu_categories')
      .update({ is_deleted: true, updated_at: new Date().toISOString() })
      .eq('id', target.categoryId)
      .eq('store_id', target.storeIdNum)
    if (error) {
      console.error('[menu-categories DELETE]', error.message)
      return NextResponse.json({ error: 'Could not delete category' }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  } catch (e) {
    console.error('[menu-categories DELETE]', e)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
