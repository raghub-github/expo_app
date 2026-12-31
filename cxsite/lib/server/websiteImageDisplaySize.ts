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
 * be animated, GIF, SVG, PDF, keys without an extension) and `original=1` keep the
 * original bytes, exactly as before.
 */

export type WebsiteDisplaySize = { w: number; q: number }

/** Mirror of the backend WIDTH_LADDER (backend/src/routes/attachments.routes.ts). */
const WIDTH_LADDER = [64, 96, 128, 160, 200, 240, 320, 400, 480, 640, 800, 1080] as const
const QUALITIES = [60, 72, 82] as const

export const WEBSITE_MAX_IMAGE_WIDTH = 1080
export const WEBSITE_IMAGE_QUALITY = 82

const STILL_RASTER = /\.(png|jpe?g)$/i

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
  if (!STILL_RASTER.test(key)) return null

  const wRaw = Number(params.get('w'))
  const w = Number.isFinite(wRaw) && wRaw > 0 ? snapWidth(Math.round(wRaw)) : WEBSITE_MAX_IMAGE_WIDTH
  const qRaw = Number(params.get('q'))
  const q = (QUALITIES as readonly number[]).includes(qRaw) ? qRaw : WEBSITE_IMAGE_QUALITY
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
