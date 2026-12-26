/**
 * Client for the backend's central OTP send limiter (U-11):
 * POST {OTP_GUARD_BACKEND_URL}/v1/auth/internal/otp-send-guard.
 *
 * One budget per phone across every app: the backend applies the same atomic
 * Redis limiter (HMAC-keyed phone) its own OTP paths use. Server-side only:
 * OTP_GUARD_BACKEND_URL and OTP_GUARD_INTERNAL_SECRET are server env (never
 * NEXT_PUBLIC_), and the secret is only sent over https (or plain http to
 * localhost / a single-label Docker service name on the private network).
 *
 * Outcomes (the caller decides what to do):
 *   decided       the backend answered: use its decision as is;
 *   unreachable   configured, but no valid answer within the timeout (network,
 *                 5xx, 401, 503 not configured): the caller REFUSES the send
 *                 (otpGuardFailClosed) — limiting is never switched off, and no
 *                 per-app count can multiply the budget;
 *   unconfigured  URL or secret not set: previous behaviour, unchanged.
 * The phone number is never logged.
 */
export type OtpGuardDecision =
  | { allowed: true }
  | { allowed: false; reason: "cooldown" | "window_15m" | "window_1h" | "daily_cap"; retryAfterSec: number }

export type OtpGuardOutcome =
  | { kind: 'decided'; decision: OtpGuardDecision }
  | { kind: 'unreachable'; why: string }
  | { kind: 'unconfigured' }

type Env = Record<string, string | undefined>
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ status: number; json: () => Promise<unknown> }>

const PATH = '/v1/auth/internal/otp-send-guard'
const REASONS = new Set(['cooldown', 'window_15m', 'window_1h', 'daily_cap'])
let failing = false

/** The endpoint URL, or null when not configured or not safe to send the secret to. */
export function otpGuardEndpoint(env: Env = process.env): string | null {
  const base = String(env.OTP_GUARD_BACKEND_URL ?? '').trim().replace(/\/+$/, '')
  const secret = String(env.OTP_GUARD_INTERNAL_SECRET ?? '').trim()
  if (!base || secret.length < 32) return null
  let u: URL
  try {
    u = new URL(base)
  } catch {
    return null
  }
  const h = u.hostname
  // Plain http only to this machine or a single-label service name (Docker network).
  const privateHost = h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || /^[a-z0-9-]+$/i.test(h)
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && privateHost)) return null
  return `${base}${PATH}`
}

function parseDecision(raw: unknown): OtpGuardDecision | null {
  const r = raw as { allowed?: unknown; reason?: unknown; retryAfterSec?: unknown } | null
  if (!r || typeof r.allowed !== 'boolean') return null
  if (r.allowed) return { allowed: true }
  const reason = String(r.reason ?? '')
  const retry = Number(r.retryAfterSec)
  if (!REASONS.has(reason) || !Number.isFinite(retry)) return null
  return { allowed: false, reason: reason as 'cooldown', retryAfterSec: Math.max(1, Math.ceil(retry)) }
}

export async function checkOtpSendWithBackend(
  phone: string,
  app: string,
  env: Env = process.env,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  timeoutMs: number = Number(env.OTP_GUARD_TIMEOUT_MS) > 0 ? Number(env.OTP_GUARD_TIMEOUT_MS) : 2000,
): Promise<OtpGuardOutcome> {
  const url = otpGuardEndpoint(env)
  if (!url) return { kind: 'unconfigured' }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-gm-otp-guard-secret': String(env.OTP_GUARD_INTERNAL_SECRET).trim(),
      },
      body: JSON.stringify({ phone, app }),
      signal: ctl.signal,
    })
    if (res.status !== 200) return unreachable(`status ${res.status}`)
    const decision = parseDecision(await res.json())
    if (!decision) return unreachable('bad reply')
    failing = false
    return { kind: 'decided', decision }
  } catch (err) {
    return unreachable((err as Error)?.name === 'AbortError' ? 'timeout' : 'network')
  } finally {
    clearTimeout(timer)
  }
}

function unreachable(why: string): OtpGuardOutcome {
  if (!failing) console.warn(`[otp-guard] central limiter unavailable (${why}); OTP sends refused until it answers`)
  failing = true
  return { kind: 'unreachable', why }
}

/** The decision when the central limiter is configured but cannot be reached: no SMS. */
export function otpGuardFailClosed(): OtpGuardDecision {
  return { allowed: false, reason: 'cooldown', retryAfterSec: 60 }
}

/** Test-only. */
export function __resetOtpGuardClientForTests(): void {
  failing = false
}
