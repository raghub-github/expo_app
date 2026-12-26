/**
 * U-11: cxsite's public OTP guard with the backend's central limiter (fetch stubbed;
 * the real endpoint end to end is in backend/src/modules/auth/otpGuardInternal.routes.test.ts).
 *
 * Run: node --import tsx --test cxsite/lib/server/otpSendGuard.central.test.ts
 */
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checkAndRecordCxOtpSend } from './otpSendGuard'
import { __resetOtpGuardClientForTests } from './otpGuardBackend'

const SECRET = 'cxsite-test-guard-secret-0123456789abcd'
const realFetch = globalThis.fetch
const realWarn = console.warn
const saved = { ...process.env }
let calls = 0

function stubFetch(answer: () => Promise<{ status: number; body?: unknown }>) {
  globalThis.fetch = (async () => {
    calls++
    const r = await answer()
    return { status: r.status, json: async () => r.body }
  }) as unknown as typeof fetch
}

describe('cxsite OTP guard → backend central limiter', () => {
  beforeEach(() => {
    calls = 0
    console.warn = () => undefined
    delete process.env.REDIS_URL
    process.env.OTP_GUARD_BACKEND_URL = 'https://api.example.test'
    process.env.OTP_GUARD_INTERNAL_SECRET = SECRET
    __resetOtpGuardClientForTests()
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    console.warn = realWarn
    for (const k of ['REDIS_URL', 'OTP_GUARD_BACKEND_URL', 'OTP_GUARD_INTERNAL_SECRET']) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it("decided: the backend's answer is used", async () => {
    stubFetch(async () => ({ status: 200, body: { allowed: false, reason: 'daily_cap', retryAfterSec: 300 } }))
    assert.deepEqual(await checkAndRecordCxOtpSend('+919820000001', '198.51.100.1'), {
      allowed: false,
      reason: 'daily_cap',
      retryAfterSec: 300,
    })
    assert.equal(calls, 1)
  })

  it('unreachable: refused (fail closed), never the per-process limiter', async () => {
    stubFetch(async () => {
      throw new Error('connect ECONNREFUSED')
    })
    const r = await checkAndRecordCxOtpSend('+919820000002', '198.51.100.2')
    assert.deepEqual(r, { allowed: false, reason: 'cooldown', retryAfterSec: 60 })
  })

  it('the per-IP cap still applies first, without calling the backend', async () => {
    stubFetch(async () => ({ status: 200, body: { allowed: true } }))
    const ip = '198.51.100.3'
    assert.deepEqual(await checkAndRecordCxOtpSend('+919820000003', ip), { allowed: true })
    const again = await checkAndRecordCxOtpSend('+919820000004', ip)
    assert.equal(again.allowed, false, 'the same IP within a second')
    assert.equal(!again.allowed && again.reason, 'ip_cap')
    assert.equal(calls, 1)
  })

  it('unconfigured: previous behaviour (local limiter), no request made', async () => {
    delete process.env.OTP_GUARD_BACKEND_URL
    stubFetch(async () => ({ status: 200, body: { allowed: true } }))
    assert.deepEqual(await checkAndRecordCxOtpSend('+919820000005', '198.51.100.5'), { allowed: true })
    const b = await checkAndRecordCxOtpSend('+919820000005', '198.51.100.6')
    assert.equal(!b.allowed && b.reason, 'cooldown')
    assert.equal(calls, 0)
  })
})
