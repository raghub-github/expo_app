/**
 * Run: node --import tsx --test cxsite/lib/server/searchMenuDishes.test.ts
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDishResults,
  resolveMenuItemImages,
  sanitizeSearchTerm,
  type SearchCategoryRow,
  type SearchItemRow,
  type SearchStoreRow,
} from './searchMenuDishes'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const FUTURE = '2026-12-16T18:00:00Z'
const PAST = '2026-12-16T06:00:00Z'

const stores: SearchStoreRow[] = [
  { id: 14, store_id: 'GMMC1001', public_slug: 'spice-hub', store_name: 'Spice Hub', store_display_name: null },
  { id: 15, store_id: 'GMMC1002', public_slug: null, store_name: 'Pizza Point', store_display_name: 'Pizza Point Kolkata' },
]
const categories: SearchCategoryRow[] = [
  { id: 1, category_name: 'Biryani', is_active: true, is_deleted: false },
  { id: 2, category_name: 'Pizza', is_active: true, is_deleted: false },
  { id: 3, category_name: 'Hidden', is_active: false, is_deleted: false },
  { id: 4, category_name: 'Sold out', is_active: true, is_deleted: false, out_of_stock_manual: true, out_of_stock_updated_at: 't1' },
]
const item = (over: Partial<SearchItemRow>): SearchItemRow => ({
  id: 100,
  item_name: 'Chicken Biryani',
  store_id: 14,
  category_id: 1,
  is_active: true,
  is_deleted: false,
  approval_status: 'APPROVED',
  in_stock: true,
  ...over,
})
const noImages = resolveMenuItemImages([])
const run = (items: SearchItemRow[], extra: Partial<Parameters<typeof buildDishResults>[0]> = {}) =>
  buildDishResults({ q: 'biryani', items, categories, stores, images: noImages, nearbyStoreIds: null, max: 20, now: NOW, ...extra })

describe('sanitizeSearchTerm', () => {
  it('strips PostgREST/ilike metacharacters but keeps words in any script', () => {
    assert.equal(sanitizeSearchTerm('  piz%za_(x),y.z*  '), 'piz za x y z')
    assert.equal(sanitizeSearchTerm("Mac & Cheese"), 'Mac & Cheese')
    assert.equal(sanitizeSearchTerm("chef's"), "chef's")
    assert.equal(sanitizeSearchTerm('বিরিয়ানি'), 'বিরিয়ানি')
    assert.equal(sanitizeSearchTerm('बिरयानी 2'), 'बिरयानी 2')
    assert.equal(sanitizeSearchTerm(''), '')
    assert.equal(sanitizeSearchTerm(null), '')
    assert.equal(sanitizeSearchTerm('a'.repeat(200)).length, 60)
  })
})

describe('buildDishResults visibility', () => {
  it('returns a visible dish with the store code, slug and name the UI links with', () => {
    const r = run([item({})])
    assert.equal(r.length, 1)
    assert.deepEqual(
      { ...r[0] },
      {
        type: 'dish',
        id: 100,
        item_name: 'Chicken Biryani',
        category: 'Biryani',
        category_item: null,
        restaurant_id: 'GMMC1001',
        public_slug: 'spice-hub',
        restaurant_name: 'Spice Hub',
        image_url: null,
        score: 100,
      }
    )
    assert.equal('price' in r[0], false, 'raw catalog price must not leak into search')
  })

  it('drops inactive, deleted and rejected items', () => {
    assert.equal(run([item({ is_active: false })]).length, 0)
    assert.equal(run([item({ is_deleted: true })]).length, 0)
    assert.equal(run([item({ approval_status: 'REJECTED' })]).length, 0)
    assert.equal(run([item({ approval_status: 'PENDING' })]).length, 1)
  })

  it('drops items of unlisted stores and outside the user area', () => {
    assert.equal(run([item({ store_id: 99 })]).length, 0)
    assert.equal(run([item({})], { nearbyStoreIds: new Set(['GMMC1002']) }).length, 0)
    assert.equal(run([item({})], { nearbyStoreIds: new Set(['GMMC1001']) }).length, 1)
  })

  it('drops items whose category is inactive, missing or out of stock', () => {
    assert.equal(run([item({ category_id: 3 })]).length, 0)
    assert.equal(run([item({ category_id: 777 })]).length, 0)
    assert.equal(
      run([item({ category_id: 4, out_of_stock_updated_at: 't1' })]).length,
      0,
      'category marked out of stock together with the item'
    )
    assert.equal(run([item({ category_id: null })]).length, 1, 'uncategorised items stay visible')
  })

  it('applies item out-of-stock rules (manual, timed, legacy in_stock=false)', () => {
    assert.equal(run([item({ out_of_stock_manual: true })]).length, 0)
    assert.equal(run([item({ out_of_stock_until: FUTURE })]).length, 0)
    assert.equal(run([item({ out_of_stock_until: PAST })]).length, 1)
    assert.equal(run([item({ in_stock: false })]).length, 0)
  })

  it('dedupes, scores and caps', () => {
    const items = [
      item({ id: 1, item_name: 'Veg Biryani Special', category_id: 2 }),
      item({ id: 2, item_name: 'Biryani' }),
      item({ id: 2, item_name: 'Biryani' }),
      item({ id: 3, item_name: 'Paneer Tikka', category_id: 1 }),
    ]
    const r = run(items)
    assert.deepEqual(r.map((x) => [x.id, x.score]), [[2, 100], [3, 100], [1, 60]])
    assert.equal(run(items, { max: 1 }).length, 1)
  })
})

describe('resolveMenuItemImages', () => {
  it('prefers approved primary, hides pending/rejected primaries, falls back to the column otherwise', () => {
    const images = resolveMenuItemImages([
      { menu_item_id: 1, image_url: 'old.jpg', is_primary: false, created_at: '2026-01-01', moderation_status: 'APPROVED' },
      { menu_item_id: 1, image_url: 'main.jpg', is_primary: true, created_at: '2025-01-01', moderation_status: 'APPROVED' },
      { menu_item_id: 2, image_url: 'new.jpg', is_primary: true, created_at: '2026-01-01', moderation_status: 'PENDING' },
      { menu_item_id: 'x', image_url: 'bad.jpg', is_primary: true, moderation_status: 'APPROVED' },
    ])
    assert.equal(images.approvedByItemId.get(1), 'main.jpg')
    assert.equal(images.approvedByItemId.has(2), false)
    assert.equal(images.pendingOrRejectedPrimary.has(2), true)

    const r = run(
      [
        item({ id: 1, item_image_url: 'raw1.jpg' }),
        item({ id: 2, item_image_url: 'raw2.jpg' }),
        item({ id: 3, item_image_url: 'raw3.jpg' }),
      ],
      { images, mapImageUrl: (u) => (u ? `https://cdn/${u}` : null) }
    )
    const byId = new Map(r.map((x) => [x.id, x.image_url]))
    assert.equal(byId.get(1), 'https://cdn/main.jpg')
    assert.equal(byId.get(2), null)
    assert.equal(byId.get(3), 'https://cdn/raw3.jpg')
  })
})
