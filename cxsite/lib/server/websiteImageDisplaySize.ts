/**
 * Display size for images the customer website serves through /api/attachments/proxy.
 *
 * Measured on production (2026-12-30 16:54 → 2026-12-31 11:26 UTC): 1,516 proxy
 * responses carried 2.07 GB — median 1.8 MB, p90 2.5 MB each — because every store,
 * menu, category and CMS image went to browsers as the uploaded original. Phones on
 * mobile data alone took about 640 MB of it.
 *
 * Still raster images (PNG / JPEG) are now fetched as a WebP no wider than the
 * requested `w` (default 1080 px) through the backend's derivative cache
 * (GET /v1/attachments/proxy?key=…&w=…&q=…&f=webp). Anything else (WebP that may
 * be animated, GIF, SVG, PDF, most keys without an extension) and `original=1` keep the
 * original bytes, exactly as before.
 *
 * Dish photos, category tiles and app icons are only drawn small, so without a `w` they
 * get a smaller default than banners (see defaultSizeFor). Store banners uploaded
 * without a file extension are resized too: the backend looks at the bytes.
 */

export type WebsiteDisplaySize = { w: number; q: number }

/** Mirror of the backend WIDTH_LADDER (backend/src/routes/attachments.routes.ts). */
const WIDTH_LADDER = [64, 96, 128, 160, 200, 240, 320, 400, 480, 640, 800, 1080] as const
const QUALITIES = [60, 72, 82] as const

export const WEBSITE_MAX_IMAGE_WIDTH = 1080
export const WEBSITE_IMAGE_QUALITY = 82

const STILL_RASTER = /\.(png|jpe?g)$/i
const STORE_MEDIA =
  /^(?:docs\/){0,2}merchants\/[^/]+\/(?:draft\/onboarding|stores\/[^/]+(?:\/onboarding)?)\/assets\/(?:banners?|gallery|logo)\/[^/]+$/
const HAS_EXTENSION = /\.[a-z0-9]{2,5}$/i
const DISH_PHOTO = /^merchant-menu\/stores\/[^/]+\/items\/[^/]+\/images\/[^/]+$/
const SMALL_TILE =
  /^(?:user-app-categories\/|app-static-assets\/customer\/customer_(?:home_service|search|shop_product|ride_(?:auto|bike|cab|cab_premium|travel|map_[a-z]+))(?:_[a-z0-9_]+)?\/)/

/** Size when the page asks for none: what the photo is drawn at, doubled for sharp screens. */
function defaultSizeFor(key: string): WebsiteDisplaySize {
  if (DISH_PHOTO.test(key)) return { w: 640, q: 72 }
  if (SMALL_TILE.test(key)) return { w: 480, q: WEBSITE_IMAGE_QUALITY }
  if (STORE_MEDIA.test(key)) return { w: WEBSITE_MAX_IMAGE_WIDTH, q: 72 }
  return { w: WEBSITE_MAX_IMAGE_WIDTH, q: WEBSITE_IMAGE_QUALITY }
}

function snapWidth(px: number): number {
  for (const w of WIDTH_LADDER) if (px <= w) return w
  return WEBSITE_MAX_IMAGE_WIDTH
}

/** The size to request, or null to serve the original bytes. */
export function websiteDisplaySize(
  objectKey: string | null | undefined,
  params: URLSearchParams
): WebsiteDisplaySize | null {
  const original = (params.get('original') ?? '').trim().toLowerCase()
  if (original === '1' || original === 'true') return null
  const key = String(objectKey ?? '').trim().split(/[?#]/, 1)[0] ?? ''
  if (!key || key.includes('_derivatives/')) return null
  const storePhotoWithoutExtension = STORE_MEDIA.test(key) && !HAS_EXTENSION.test(key)
  if (!STILL_RASTER.test(key) && !storePhotoWithoutExtension) return null

  const fallback = defaultSizeFor(key)
  const wRaw = Number(params.get('w'))
  const w = Number.isFinite(wRaw) && wRaw > 0 ? snapWidth(Math.round(wRaw)) : fallback.w
  const qRaw = Number(params.get('q'))
  const q = (QUALITIES as readonly number[]).includes(qRaw) ? qRaw : fallback.q
  return { w, q }
}

/** Backend derivative URL for one key at one size. */
export function backendDerivativeUrl(origin: string, objectKey: string, size: WebsiteDisplaySize): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/v1/attachments/proxy?key=${encodeURIComponent(objectKey)}&w=${size.w}&q=${size.q}&f=webp`
}

/** Bytes-cache key for a sized response, kept apart from the original's. */
export function displaySizeCacheKey(search: string, size: WebsiteDisplaySize): string {
  return `${search}#w${size.w}q${size.q}`
}
