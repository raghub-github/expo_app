import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '@/lib/supabase'
import { getSupabaseServiceRole } from '@/lib/supabaseServiceRole'
import { DEFAULT_SERVICE_RADIUS_KM, filterStoreRowsByUserGeo } from '@/lib/server/merchantStoreGeo'
import { toAbsoluteImageUrl } from '@/lib/mediaUrl'
import { sanitizePublicSearchRestaurant } from '@/lib/server/sanitizePublicStoreResponse'
import {
  buildDishResults,
  resolveMenuItemImages,
  sanitizeSearchTerm,
  scoreText,
  type MenuImageRow,
  type SearchCategoryRow,
  type SearchItemRow,
  type SearchStoreRow,
} from '@/lib/server/searchMenuDishes'

// Answers depend on the query string. Without this, `next build` tries to prerender the route once.
export const dynamic = 'force-dynamic'

const MAX_ITEMS = 20
const MAX_RESTAURANTS = 10
const MAX_RADIUS_KM = 50
const BBOX_DEGREE_APPROX = 0.1
const ITEM_FETCH_LIMIT = 60
const CATEGORY_MATCH_LIMIT = 100

const ITEM_COLUMNS =
  'id, item_name, store_id, category_id, item_image_url, is_active, is_deleted, approval_status, in_stock, out_of_stock_manual, out_of_stock_until, out_of_stock_updated_at'

/** Server-side reads: menu tables are not readable with the public key (RLS), use the service role. */
function getDb() {
  return getSupabaseServiceRole() ?? supabase
}

/** Every consumer renders the body as a list, so failures still answer with an (empty) array. */
function listResponse(body: unknown[], status = 200, cache = true) {
  return NextResponse.json(body, {
    status,
    headers: cache
      ? { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=30' }
      : { 'Cache-Control': 'no-store' },
  })
}

// GET /api/search?q=burger[&lat=..&lon=..] — global search: dishes + restaurants, score-based
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const q = sanitizeSearchTerm(searchParams.get('q'))
    if (!q) return listResponse([])

    const radiusKm = Math.min(
      MAX_RADIUS_KM,
      Math.max(
        1,
        parseInt(searchParams.get('radius_km') ?? String(DEFAULT_SERVICE_RADIUS_KM), 10) ||
          DEFAULT_SERVICE_RADIUS_KM
      )
    )
    const latParam = searchParams.get('lat')
    const lonParam = searchParams.get('lon')
    const userLat = latParam != null ? parseFloat(latParam) : NaN
    const userLon = lonParam != null ? parseFloat(lonParam) : NaN
    const hasValidCoords =
      !Number.isNaN(userLat) &&
      !Number.isNaN(userLon) &&
      userLat >= -90 &&
      userLat <= 90 &&
      userLon >= -180 &&
      userLon <= 180

    const db = getDb()
    const like = `%${q}%`

    const nearbyPromise = hasValidCoords
      ? (() => {
          const delta = BBOX_DEGREE_APPROX * (radiusKm / 10)
          return db
            .from('merchant_stores')
            .select('store_id, latitude, longitude, delivery_radius_km, is_active, status, approval_status')
            .eq('status', 'ACTIVE')
            .eq('approval_status', 'APPROVED')
            .not('latitude', 'is', null)
            .not('longitude', 'is', null)
            .gte('latitude', userLat - delta)
            .lte('latitude', userLat + delta)
            .gte('longitude', userLon - delta)
            .lte('longitude', userLon + delta)
        })()
      : null

    const [nearbyRes, itemsByNameRes, matchedCategoriesRes, storesByNameRes] = await Promise.all([
      nearbyPromise,
      db
        .from('merchant_menu_items')
        .select(ITEM_COLUMNS)
        .or(`item_name.ilike.${like},cuisine_type.ilike.${like}`)
        .in('approval_status', ['APPROVED', 'PENDING'])
        .not('is_deleted', 'is', true)
        .limit(ITEM_FETCH_LIMIT),
      db
        .from('merchant_menu_categories')
        .select('id')
        .ilike('category_name', like)
        .eq('is_active', true)
        .not('is_deleted', 'is', true)
        .limit(CATEGORY_MATCH_LIMIT),
      db
        .from('merchant_stores')
        .select('store_id, public_slug, store_name, store_display_name, banner_url, full_address')
        .eq('status', 'ACTIVE')
        .eq('approval_status', 'APPROVED')
        .or(`store_name.ilike.${like},store_display_name.ilike.${like},full_address.ilike.${like}`)
        .limit(30),
    ])

    if (itemsByNameRes.error) {
      console.error('[api/search] menu items query failed:', itemsByNameRes.error.message)
      return listResponse([], 500, false)
    }

    let nearbyStoreIds: Set<string> | null = null
    if (nearbyRes && !nearbyRes.error) {
      const allowed = filterStoreRowsByUserGeo(nearbyRes.data ?? [], userLat, userLon, radiusKm)
      nearbyStoreIds = new Set(
        allowed
          .map((row: { store_id?: unknown }) => String(row?.store_id ?? '').trim())
          .filter((id: string) => id.length > 0)
      )
    }

    // Dishes in categories whose name matches ("biryani" → everything in a Biryani category).
    const categoryIds = (matchedCategoriesRes.data ?? []).map((c: { id: number }) => c.id)
    let itemsByCategory: SearchItemRow[] = []
    if (categoryIds.length > 0) {
      const res = await db
        .from('merchant_menu_items')
        .select(ITEM_COLUMNS)
        .in('category_id', categoryIds)
        .in('approval_status', ['APPROVED', 'PENDING'])
        .not('is_deleted', 'is', true)
        .limit(ITEM_FETCH_LIMIT)
      if (res.error) console.error('[api/search] category items query failed:', res.error.message)
      else itemsByCategory = (res.data ?? []) as SearchItemRow[]
    }

    const items = [...((itemsByNameRes.data ?? []) as SearchItemRow[]), ...itemsByCategory]
    const storeIds = [...new Set(items.map((i) => Number(i.store_id)).filter(Number.isFinite))]
    const itemCategoryIds = [
      ...new Set(items.map((i) => Number(i.category_id)).filter((n) => Number.isFinite(n) && n > 0)),
    ]
    const itemIds = [...new Set(items.map((i) => Number(i.id)).filter(Number.isFinite))]

    const [itemStoresRes, itemCategoriesRes, imagesRes] = await Promise.all([
      storeIds.length
        ? db
            .from('merchant_stores')
            .select('id, store_id, public_slug, store_name, store_display_name')
            .in('id', storeIds)
            .eq('status', 'ACTIVE')
            .eq('approval_status', 'APPROVED')
        : null,
      itemCategoryIds.length
        ? db
            .from('merchant_menu_categories')
            .select('id, category_name, is_active, is_deleted, out_of_stock_manual, out_of_stock_until, out_of_stock_updated_at')
            .in('id', itemCategoryIds)
        : null,
      itemIds.length
        ? db
            .from('merchant_menu_item_images')
            .select('menu_item_id, image_url, is_primary, created_at, moderation_status')
            .in('menu_item_id', itemIds)
        : null,
    ])

    const dishResults = buildDishResults({
      q,
      items,
      categories: (itemCategoriesRes?.data ?? []) as SearchCategoryRow[],
      stores: (itemStoresRes?.data ?? []) as SearchStoreRow[],
      images: resolveMenuItemImages((imagesRes?.data ?? []) as MenuImageRow[]),
      nearbyStoreIds,
      max: MAX_ITEMS,
      mapImageUrl: (url) => toAbsoluteImageUrl(url) ?? url,
    })

    const stores = (storesByNameRes.data || []) as Array<{
      store_id: string
      public_slug?: string | null
      store_name?: string
      store_display_name?: string | null
      banner_url?: string | null
      full_address?: string
    }>
    const filteredStores =
      nearbyStoreIds == null
        ? stores
        : stores.filter((s) => nearbyStoreIds!.has(String(s.store_id ?? '').trim()))

    const restaurantResults = filteredStores
      .map((r) => {
        const name = r.store_display_name || r.store_name || ''
        const score = scoreText(name, q) || scoreText(r.full_address, q) || 40
        return sanitizePublicSearchRestaurant({
          type: 'restaurant' as const,
          id: r.store_id,
          restaurant_id: r.store_id,
          public_slug: r.public_slug ?? null,
          restaurant_name: name,
          name,
          image_url: toAbsoluteImageUrl(r.banner_url ?? null) ?? undefined,
          address: r.full_address,
          score,
        })
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_RESTAURANTS)

    const combined = [...dishResults, ...restaurantResults].sort((a, b) => b.score - a.score)
    return listResponse(combined)
  } catch (err) {
    console.error('[api/search] failed:', err)
    return listResponse([], 500, false)
  }
}
