/** Partner Site KOT proxy request budget (pure, no network). */
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createKotProxyLimiter } from './proxy-rate-limit'

describe('KOT proxy limiter', () => {
  test('allows the budget per key and window, then refuses with a retry time', () => {
    const l = createKotProxyLimiter({ windowMs: 60_000, max: 3 })
    const t0 = 1_000_000
    for (let i = 0; i < 3; i++) assert.deepEqual(l.take('user-a:12', t0 + i), { ok: true })
    assert.deepEqual(l.take('user-a:12', t0 + 10_000), { ok: false, retryAfterSec: 50 })
    // Another user, or the same user on another store, has its own budget.
    assert.deepEqual(l.take('user-b:12', t0 + 10_000), { ok: true })
    assert.deepEqual(l.take('user-a:13', t0 + 10_000), { ok: true })
    // A new window starts fresh.
    assert.deepEqual(l.take('user-a:12', t0 + 60_000), { ok: true })
  })

  test('the key map stays bounded', () => {
    const l = createKotProxyLimiter({ windowMs: 60_000, max: 1, maxKeys: 50 })
    for (let i = 0; i < 500; i++) l.take(`k${i}`, 5_000 + i)
    assert.ok(l.size() <= 50, `size ${l.size()}`)
    // Expired windows are dropped first.
    const l2 = createKotProxyLimiter({ windowMs: 1_000, max: 1, maxKeys: 10 })
    for (let i = 0; i < 9; i++) l2.take(`old${i}`, 0)
    l2.take('fresh', 5_000)
    l2.take('fresh2', 5_000)
    assert.ok(l2.size() <= 3, `size ${l2.size()}`)
  })
})
