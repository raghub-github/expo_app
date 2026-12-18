/**
 * Dish search for GET /api/search.
 *
 * Reads the real menu tables (merchant_menu_items / merchant_menu_categories /
 * merchant_stores) and applies the same customer-visibility rules as the store
 * menu (GET /api/restaurants/[storeId]/menu), so search never surfaces a dish
 * the store page would hide:
 *   - item active, not deleted, approval APPROVED or PENDING
 *   - item effectively in stock (item + category out-of-stock rules)
 *   - category (when set) active, not deleted
 *   - store ACTIVE + APPROVED (and inside the user's area when coords are given)
 *   - image: moderated image only (approved first; none while the primary is pending/rejected)
 *
 * Prices are intentionally NOT returned: the store menu prices with commission
 * and live offers, so a raw catalog price here would disagree with the store page.
 *
 * Pure module (relative imports only) so it runs under `node --test`.
 */
import { isMenuItemEffectivelyInStock, type MenuOosRow } from '../menuEffectiveStock'

export const SEARCH_TERM_MAX_LENGTH = 60

/**
 * Normalise a user search term for PostgREST `ilike` / `or=(...)` filters.
 * Keeps letters, combining marks (Indic vowel signs: বিরিয়ানি, बिरयानी) and digits
 * in any script plus space, hyphen, ampersand and apostrophe; everything else
 * (`, . ( ) : * % _ \` …) would either break the filter grammar or act as a wildcard.
 */
export function sanitizeSearchTerm(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N}\s\-&']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SEARCH_TERM_MAX_LENGTH)
    .trim()
}

/** Score: exact = 100, startsWith = 80, includes = 60, otherwise 0. */
export function scoreText(text: string | null | undefined, q: string): number {
  if (!text || !q) return 0
  const t = text.toLowerCase()
  const qLower = q.toLowerCase()
  if (t === qLower) return 100
  if (t.startsWith(qLower)) return 80
  if (t.includes(qLower)) return 60
  return 0
}

export type MenuImageRow = {
  menu_item_id: number | string
  image_url: string | null
  is_primary?: boolean | null
  created_at?: string | null
  moderation_status?: string | null
}

export type MenuItemImageResolution = {
  /** Best moderated (APPROVED) image per item: primary first, then newest. */
  approvedByItemId: Map<number, string>
  /** Items whose primary image is still PENDING / REJECTED — never fall back to the raw column. */
  pendingOrRejectedPrimary: Set<number>
}

/** Shared with the store menu route so both apply identical image moderation rules. */
export function resolveMenuItemImages(rows: readonly MenuImageRow[] | null | undefined): MenuItemImageResolution {
  const approvedByItemId = new Map<number, string>()
  const pendingOrRejectedPrimary = new Set<number>()
  const grouped = new Map<number, MenuImageRow[]>()
  for (const img of rows ?? []) {
    const menuItemId = Number(img.menu_item_id)
    if (!Number.isFinite(menuItemId)) continue
    const list = grouped.get(menuItemId) ?? []
    list.push(img)
    grouped.set(menuItemId, list)
  }
  for (const [menuItemId, imgs] of grouped) {
    const primary = imgs.find((i) => i.is_primary)
    const primaryMod = String(primary?.moderation_status ?? 'PENDING').trim().toUpperCase()
    if (primaryMod === 'PENDING' || primaryMod === 'REJECTED') {
      pendingOrRejectedPrimary.add(menuItemId)
    }
    const approved = imgs.filter((i) => String(i.moderation_status ?? '').trim().toUpperCase() === 'APPROVED')
    const sorted = [...approved].sort((a, b) => {
      if (a.is_primary && !b.is_primary) return -1
      if (!a.is_primary && b.is_primary) return 1
      return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''))
    })
    const url = sorted[0]?.image_url
    if (url) approvedByItemId.set(menuItemId, url)
  }
  return { approvedByItemId, pendingOrRejectedPrimary }
}

/** Image the customer may see for an item (null when nothing moderated is available). */
export function customerVisibleItemImage(
  itemId: number,
  rawItemImageUrl: string | null | undefined,
  images: MenuItemImageResolution
): string | null {
  return (
    images.approvedByItemId.get(itemId) ??
    (images.pendingOrRejectedPrimary.has(itemId) ? null : (rawItemImageUrl ?? null))
  )
}

export type SearchItemRow = MenuOosRow & {
  id: number | string
  item_name: string | null
  store_id: number | string
  category_id: number | string | null
  item_image_url?: string | null
  is_active?: boolean | null
  is_deleted?: boolean | null
  approval_status?: string | null
}

export type SearchCategoryRow = MenuOosRow & {
  id: number | string
  category_name: string | null
  is_active?: boolean | null
  is_deleted?: boolean | null
}

export type SearchStoreRow = {
  id: number | string
  store_id: string | null
  public_slug?: string | null
  store_name?: string | null
  store_display_name?: string | null
}

export type DishSearchResult = {
  type: 'dish'
  id: number
  item_name: string
  category: string | null
  category_item: string | null
  restaurant_id: string
  public_slug: string | null
  restaurant_name: string
  image_url: string | null
  score: number
}

const VISIBLE_ITEM_APPROVAL = new Set(['APPROVED', 'PENDING'])

export function buildDishResults(input: {
  q: string
  items: readonly SearchItemRow[]
  categories: readonly SearchCategoryRow[]
  /** Only stores that are customer-listable (ACTIVE + APPROVED); items of other stores are dropped. */
  stores: readonly SearchStoreRow[]
  images: MenuItemImageResolution
  /** Public store codes within the user's area, or null when no coordinates were given. */
  nearbyStoreIds: ReadonlySet<string> | null
  max: number
  now?: number
  /** Optional URL normaliser (e.g. toAbsoluteImageUrl). */
  mapImageUrl?: (url: string | null) => string | null
}): DishSearchResult[] {
  const now = input.now ?? Date.now()
  const categoriesById = new Map<number, SearchCategoryRow>()
  for (const c of input.categories) categoriesById.set(Number(c.id), c)
  const storesById = new Map<number, SearchStoreRow>()
  for (const s of input.stores) storesById.set(Number(s.id), s)

  const seen = new Set<number>()
  const out: DishSearchResult[] = []
  for (const item of input.items) {
    const id = Number(item.id)
    if (!Number.isFinite(id) || seen.has(id)) continue
    seen.add(id)

    if (item.is_active === false || item.is_deleted === true) continue
    const approval = String(item.approval_status ?? '').trim().toUpperCase()
    if (approval && !VISIBLE_ITEM_APPROVAL.has(approval)) continue

    const store = storesById.get(Number(item.store_id))
    const storeCode = String(store?.store_id ?? '').trim()
    if (!store || !storeCode) continue
    if (input.nearbyStoreIds && !input.nearbyStoreIds.has(storeCode)) continue

    let category: SearchCategoryRow | null = null
    if (item.category_id != null) {
      category = categoriesById.get(Number(item.category_id)) ?? null
      if (!category || category.is_active === false || category.is_deleted === true) continue
    }

    const inStock = isMenuItemEffectivelyInStock(
      {
        in_stock: item.in_stock,
        out_of_stock_manual: item.out_of_stock_manual,
        out_of_stock_until: item.out_of_stock_until,
        out_of_stock_updated_at: item.out_of_stock_updated_at,
        category_out_of_stock_manual: category?.out_of_stock_manual ?? null,
        category_out_of_stock_until: category?.out_of_stock_until ?? null,
        category_out_of_stock_updated_at: category?.out_of_stock_updated_at ?? null,
      },
      category,
      now
    )
    if (!inStock) continue

    const itemName = String(item.item_name ?? '').trim()
    if (!itemName) continue
    const categoryName = category?.category_name ? String(category.category_name) : null
    const storeName = String(store.store_display_name || store.store_name || '').trim()
    const score =
      Math.max(scoreText(itemName, input.q), scoreText(categoryName, input.q)) || 40
    const image = customerVisibleItemImage(id, item.item_image_url, input.images)

    out.push({
      type: 'dish',
      id,
      item_name: itemName,
      category: categoryName,
      category_item: null,
      restaurant_id: storeCode,
      public_slug: store.public_slug ? String(store.public_slug) : null,
      restaurant_name: storeName,
      image_url: input.mapImageUrl ? input.mapImageUrl(image) : image,
      score,
    })
  }

  return out
    .sort((a, b) => b.score - a.score || a.item_name.length - b.item_name.length)
    .slice(0, input.max)
}
