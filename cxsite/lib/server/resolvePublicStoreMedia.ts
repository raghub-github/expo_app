import type { SupabaseClient } from '@supabase/supabase-js'
import {
  coerceStoreMediaList,
  resolveImageUrlList,
  toAbsoluteImageUrl,
  uniqueStoreMediaUrls,
} from '@/lib/mediaUrl'

type StoreMediaRow = Record<string, unknown>

/**
 * Onboarding previews can hold browser-only values (inline data: URIs of several hundred KB,
 * or blob: URLs). Those are not stored files and must never reach the public store page.
 */
export function isStoredMediaReference(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text) return false
  return !/^(data|blob):/i.test(text)
}

function firstResolvedUrl(candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (!isStoredMediaReference(candidate)) continue
    const resolved = toAbsoluteImageUrl(candidate)
    if (resolved) return resolved
  }
  return null
}

function storedMediaList(val: unknown): string[] {
  if (Array.isArray(val)) return coerceStoreMediaList(val.filter(isStoredMediaReference))
  if (typeof val === 'string' && !isStoredMediaReference(val)) return []
  return coerceStoreMediaList(val)
}

function galleryFromRow(row: StoreMediaRow): string[] {
  return uniqueStoreMediaUrls([
    ...coerceStoreMediaList(row.gallery_images),
    ...coerceStoreMediaList(row.ads_images),
  ])
}

function step5Banner(step5: Record<string, unknown>): string | null {
  return firstResolvedUrl([step5.banner_url, step5.banner_preview])
}

function step5Gallery(step5: Record<string, unknown>): string[] {
  const urls = storedMediaList(step5.gallery_image_urls)
  if (urls.length > 0) return resolveImageUrlList(urls)
  return resolveImageUrlList(storedMediaList(step5.gallery_previews))
}

async function loadStep5(
  client: SupabaseClient,
  storeId: number
): Promise<Record<string, unknown> | null> {
  const { data, error } = await client
    .from('merchant_store_registration_progress')
    .select('form_data')
    .eq('store_id', storeId)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  const form = (data as { form_data?: Record<string, unknown> | null }).form_data
  const step5 = form && typeof form.step5 === 'object' && form.step5 ? form.step5 : null
  return step5 && typeof step5 === 'object' ? (step5 as Record<string, unknown>) : null
}

async function loadRegistryMedia(
  client: SupabaseClient,
  storeId: number
): Promise<{ banner: string | null; gallery: string[] }> {
  const { data, error } = await client
    .from('merchant_store_media_files')
    .select('media_scope, r2_key, public_url, menu_url')
    .eq('store_id', storeId)
    .eq('is_active', true)
    .is('deleted_at', null)
    .in('media_scope', ['BANNER', 'GALLERY'])
    .order('created_at', { ascending: true })

  if (error || !data?.length) return { banner: null, gallery: [] }

  let banner: string | null = null
  const gallery: string[] = []
  for (const row of data as Array<Record<string, unknown>>) {
    const scope = String(row.media_scope ?? '').toUpperCase()
    const resolved = firstResolvedUrl([row.public_url, row.menu_url, row.r2_key])
    if (!resolved) continue
    if (scope === 'BANNER' && !banner) banner = resolved
    if (scope === 'GALLERY') gallery.push(resolved)
  }
  return { banner, gallery: uniqueStoreMediaUrls(gallery) }
}

/**
 * Public store photos: merchant_stores columns first, then onboarding step 5,
 * then BANNER/GALLERY rows in merchant_store_media_files.
 * Gallery stays separate from the banner so the store page can show both.
 */
export async function enrichPublicStoreMedia<T extends Record<string, unknown>>(
  client: SupabaseClient,
  row: StoreMediaRow,
  payload: T
): Promise<T & { banner_url: string | null; image_url: string | null; gallery_images: string[] }> {
  const storeId = Number(row.id)
  let bannerUrl =
    firstResolvedUrl([
      payload.banner_url,
      row.banner_url,
      row.store_banner_url,
      row.store_img,
      row.logo_url,
    ]) ?? null
  let gallery = uniqueStoreMediaUrls([
    ...coerceStoreMediaList(payload.gallery_images),
    ...galleryFromRow(row),
  ])

  if ((!bannerUrl || gallery.length === 0) && Number.isFinite(storeId) && storeId > 0) {
    try {
      const step5 = await loadStep5(client, storeId)
      if (step5) {
        if (!bannerUrl) bannerUrl = step5Banner(step5)
        if (gallery.length === 0) gallery = step5Gallery(step5)
      }
    } catch (err) {
      console.warn('[resolvePublicStoreMedia] registration progress fallback:', err)
    }
  }

  if ((!bannerUrl || gallery.length === 0) && Number.isFinite(storeId) && storeId > 0) {
    try {
      const registry = await loadRegistryMedia(client, storeId)
      if (!bannerUrl) bannerUrl = registry.banner
      if (gallery.length === 0) gallery = registry.gallery
    } catch (err) {
      console.warn('[resolvePublicStoreMedia] media files fallback:', err)
    }
  }

  return {
    ...payload,
    banner_url: bannerUrl,
    image_url: bannerUrl,
    gallery_images: gallery,
  }
}
