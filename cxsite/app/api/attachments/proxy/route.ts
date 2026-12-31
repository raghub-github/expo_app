import { NextRequest, NextResponse } from 'next/server'
import {
  fetchAttachmentFromR2,
  r2KeyFromProxySearch,
  shouldRedirectAttachmentToR2,
  signR2GetUrl,
} from '@/lib/server/r2AttachmentProxy'
import {
  createAttachmentBytesCache,
  type CachedAttachment,
} from '@/lib/server/attachmentBytesCache'
import {
  backendDerivativeUrl,
  displaySizeCacheKey,
  websiteDisplaySize,
  type WebsiteDisplaySize,
} from '@/lib/server/websiteImageDisplaySize'

const PARTNER_ORIGIN =
  process.env.NEXT_PUBLIC_PARTNER_URL?.replace(/\/$/, '') || 'https://partner.gatimitra.com'

const BACKEND_ORIGIN = process.env.GATIMITRA_BACKEND_API_URL?.replace(/\/$/, '') || ''

const UPSTREAM_TIMEOUT_MS = 8_000

/**
 * One process-wide byte-budgeted LRU + request coalescing (see
 * attachmentBytesCache.ts). R2 keys are immutable per upload (re-uploads get a
 * new timestamped key), so a 30-min TTL is purely a memory-freshness bound.
 */
const bytesCache = createAttachmentBytesCache({
  budgetBytes: 160 * 1024 * 1024,
  maxEntryBytes: 8 * 1024 * 1024,
  ttlMs: 30 * 60 * 1000,
})

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=31536000, immutable',
}

const REDIRECT_HEADERS = {
  'Cache-Control': 'private, max-age=300',
}

function bytesResponse(a: CachedAttachment): NextResponse {
  // Zero-copy view over the cached Buffer (Node Buffers are never SharedArrayBuffer-backed).
  const view = new Uint8Array(a.body.buffer as ArrayBuffer, a.body.byteOffset, a.body.byteLength)
  return new NextResponse(view, {
    status: 200,
    headers: {
      'Content-Type': a.contentType,
      ...CACHE_HEADERS,
    },
  })
}

function upstreamProxyUrls(search: string): string[] {
  const upstreams: string[] = []
  if (BACKEND_ORIGIN) {
    upstreams.push(`${BACKEND_ORIGIN}/v1/attachments/proxy${search}`)
  }
  upstreams.push(`${PARTNER_ORIGIN}/api/attachments/proxy${search}`)
  return upstreams
}

/** Last resort when R2 credentials are missing / the key is absent there. */
async function fetchFromUpstreams(search: string): Promise<CachedAttachment | null> {
  for (const target of upstreamProxyUrls(search)) {
    try {
      const upstream = await fetch(target, {
        headers: { Accept: 'image/*,*/*' },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      })
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => {})
        continue
      }
      const contentType = upstream.headers.get('content-type') || ''
      if (contentType.includes('text/html')) {
        await upstream.body?.cancel().catch(() => {})
        continue
      }
      const body = Buffer.from(await upstream.arrayBuffer())
      return { body, contentType: contentType || 'application/octet-stream' }
    } catch {
      /* try next upstream */
    }
  }
  return null
}

/**
 * Display-sized WebP from the backend's derivative cache, or null to fall back to
 * the original path. Only a real WebP counts: when the derivative is still being
 * generated the backend answers with the original, and that is left to the
 * existing path so a multi-MB original is not cached under the sized key.
 */
async function fetchDisplaySizedFromBackend(
  objectKey: string,
  size: WebsiteDisplaySize
): Promise<CachedAttachment | null> {
  if (!BACKEND_ORIGIN) return null
  try {
    const upstream = await fetch(backendDerivativeUrl(BACKEND_ORIGIN, objectKey, size), {
      headers: { Accept: 'image/webp,image/*' },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    const contentType = upstream.headers.get('content-type') || ''
    if (!upstream.ok || !contentType.toLowerCase().startsWith('image/webp')) {
      await upstream.body?.cancel().catch(() => {})
      return null
    }
    const body = Buffer.from(await upstream.arrayBuffer())
    return body.byteLength > 0 ? { body, contentType } : null
  } catch {
    return null
  }
}

async function redirectToSignedOrUpstream(search: string, key: string): Promise<NextResponse | null> {
  const signed = await signR2GetUrl(key)
  if (signed) {
    const res = NextResponse.redirect(signed, 302)
    res.headers.set('Cache-Control', REDIRECT_HEADERS['Cache-Control'])
    return res
  }

  for (const target of upstreamProxyUrls(search)) {
    try {
      const upstream = await fetch(target, {
        headers: { Accept: 'image/*,*/*' },
        redirect: 'manual',
        signal: AbortSignal.timeout(4_000),
      })
      await upstream.body?.cancel().catch(() => {})
      const loc = upstream.headers.get('location')
      if (loc && upstream.status >= 300 && upstream.status < 400) {
        const res = NextResponse.redirect(loc, 302)
        res.headers.set('Cache-Control', REDIRECT_HEADERS['Cache-Control'])
        return res
      }
    } catch {
      /* try next */
    }
  }
  return null
}

/**
 * Serves store/menu/gallery/category images like the customer app attachment proxy.
 *
 * Always responds from a fully-buffered, cached copy (never a live R2 stream):
 * streaming leaked an R2 socket every time a visitor left mid-download, and
 * after enough of those the whole site's images hung (prod, Nov–Dec 2026).
 * Category/CMS keys fall back to a signed 302 if the buffered read fails.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const forceRedirect = url.searchParams.get('redirect') === '1'
  url.searchParams.delete('inline')
  url.searchParams.delete('redirect')
  const search = url.search
  const cacheKey = search
  const objectKey = r2KeyFromProxySearch(search)

  try {
    // Still PNG/JPEG: serve a display-sized WebP instead of the multi-MB upload.
    const display = forceRedirect ? null : websiteDisplaySize(objectKey, url.searchParams)
    if (objectKey && display) {
      const sized = await bytesCache.load(displaySizeCacheKey(cacheKey, display), () =>
        fetchDisplaySizedFromBackend(objectKey, display)
      )
      if (sized) return bytesResponse(sized)
    }

    if (objectKey && shouldRedirectAttachmentToR2(objectKey)) {
      if (!forceRedirect) {
        const loaded = await bytesCache.load(cacheKey, () => fetchAttachmentFromR2(search))
        if (loaded) return bytesResponse(loaded)
      }
      const redirected = await redirectToSignedOrUpstream(search, objectKey)
      if (redirected) return redirected
    }

    const loaded = await bytesCache.load(cacheKey, async () => {
      return (await fetchAttachmentFromR2(search)) ?? (await fetchFromUpstreams(search))
    })
    if (loaded) return bytesResponse(loaded)

    return NextResponse.json({ error: 'Attachment not found' }, {
      status: 404,
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    })
  } catch {
    return NextResponse.json({ error: 'Attachment proxy failed' }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    })
  }
}
