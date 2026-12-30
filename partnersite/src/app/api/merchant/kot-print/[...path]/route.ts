/**
 * Partner Site → backend KOT print engine (server-side proxy).
 *
 *   /api/merchant/kot-print/<path>?storeId=<public store id>
 *     → GATIMITRA_BACKEND_API_URL/v1/internal/kot-print/stores/<numeric id>/print/<path>
 *
 * The user's access to the store is checked here (resolveKotActor); the backend applies the same
 * role rules as for the merchant app. Only the listed paths are forwarded. The internal secret
 * never leaves this server. The browser's print-device id is passed through (format-checked).
 * Each user has a request budget per store (proxy-rate-limit.ts), and every change, refusal and
 * throttle is logged here without personal data (job history itself is in the backend's event log).
 */
import { NextRequest, NextResponse } from 'next/server'
import { resolveKotActor } from '@/lib/kot-print/resolve-kot-actor'
import { kotProxyLimiter } from '@/lib/kot-print/proxy-rate-limit'

const ALLOWED: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', /^overview$/],
  ['PUT', /^settings$/],
  ['POST', /^devices\/register$/],
  ['POST', /^devices\/heartbeat$/],
  ['POST', /^devices\/\d+\/revoke$/],
  ['POST', /^devices\/\d+\/remote-print$/],
  ['DELETE', /^devices\/\d+\/remote-print$/],
  ['POST', /^printers$/],
  ['PUT', /^printers\/\d+$/],
  ['DELETE', /^printers\/\d+$/],
  ['POST', /^printers\/\d+\/test$/],
  ['GET', /^jobs$/],
  ['GET', /^jobs\/\d+\/events$/],
  ['POST', /^jobs\/\d+\/(approve|retry|cancel|confirm-printed)$/],
  ['POST', /^reprint$/],
  ['GET', /^device\/jobs$/],
  ['POST', /^device\/jobs\/\d+\/(claim|report)$/],
]
const FORWARD_QUERY = ['status', 'limit', 'orders_food_id']
const DEVICE_ID_RE = /^[A-Za-z0-9_.:-]{8,128}$/
const MAX_BODY = 32 * 1024
/** High-frequency device traffic: already recorded per job in the backend event log. */
const QUIET = /^(devices\/heartbeat|device\/jobs(\/\d+\/(claim|report))?)$/

function auditLog(e: { method: string; path: string; storeIdNum: number; role: string; status: number }) {
  if ((e.method === 'GET' || QUIET.test(e.path)) && e.status < 400) return
  // Store id, role, route and outcome only: no user id, name, phone or ticket content.
  console.info(JSON.stringify({ evt: 'kot_print_proxy', ...e }))
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params
  const sub = (path ?? []).join('/')
  if (!ALLOWED.some(([m, re]) => m === req.method && re.test(sub))) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  const r = await resolveKotActor(req.nextUrl.searchParams.get('storeId'))
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })

  const budget = kotProxyLimiter.take(`${r.actor.sub}:${r.actor.storeIdNum}`)
  if (!budget.ok) {
    auditLog({ method: req.method, path: sub, storeIdNum: r.actor.storeIdNum, role: r.actor.role, status: 429 })
    return NextResponse.json(
      { error: 'rate_limited' },
      { status: 429, headers: { 'retry-after': String(budget.retryAfterSec), 'cache-control': 'no-store' } },
    )
  }

  const secret = (process.env.INTERNAL_API_TOKEN || '').trim()
  const base = (process.env.GATIMITRA_BACKEND_API_URL || '').trim().replace(/\/+$/, '') || 'http://127.0.0.1:3000'
  if (!secret) return NextResponse.json({ error: 'kot_print_engine_unavailable' }, { status: 503 })

  const qs = new URLSearchParams()
  for (const k of FORWARD_QUERY) {
    const v = req.nextUrl.searchParams.get(k)
    if (v != null && /^[A-Za-z0-9_]{1,32}$/.test(v)) qs.set(k, v)
  }
  let body: string | undefined
  if (req.method !== 'GET') {
    body = await req.text()
    if (body.length > MAX_BODY) return NextResponse.json({ error: 'too_large' }, { status: 413 })
    if (!body) body = '{}'
  }
  const deviceId = (req.headers.get('x-gm-device-id') || '').trim()
  const headers: Record<string, string> = {
    'x-internal-secret': secret,
    'x-gm-actor-sub': r.actor.sub,
    'x-gm-actor-role': r.actor.role,
    ...(r.actor.staffId ? { 'x-gm-actor-staff-id': String(r.actor.staffId) } : {}),
    ...(DEVICE_ID_RE.test(deviceId) ? { 'x-gm-device-id': deviceId } : {}),
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
  }
  try {
    const res = await fetch(`${base}/v1/internal/kot-print/stores/${r.actor.storeIdNum}/print/${sub}${qs.size ? `?${qs}` : ''}`, {
      method: req.method,
      headers,
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    })
    const text = await res.text()
    auditLog({ method: req.method, path: sub, storeIdNum: r.actor.storeIdNum, role: r.actor.role, status: res.status })
    return new NextResponse(text || '{}', { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-gm-kot-role': r.actor.role } })
  } catch {
    return NextResponse.json({ error: 'backend_unreachable' }, { status: 502 })
  }
}

export const GET = handle
export const POST = handle
export const PUT = handle
export const DELETE = handle
