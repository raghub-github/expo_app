import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createAttachmentBytesCache } from './attachmentBytesCache'

const buf = (n: number) => Buffer.alloc(n, 1)

describe('createAttachmentBytesCache', () => {
  it('coalesces concurrent loads of the same key into one upstream call', async () => {
    const cache = createAttachmentBytesCache({ budgetBytes: 100, maxEntryBytes: 50, ttlMs: 1000 })
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const loader = async () => {
      calls++
      await gate
      return { body: buf(10), contentType: 'image/png' }
    }
    const all = Promise.all(Array.from({ length: 40 }, () => cache.load('k', loader)))
    release()
    const results = await all
    assert.equal(calls, 1)
    assert.ok(results.every((r) => r?.body.length === 10))
    assert.equal(cache.stats().inFlight, 0)
    // Now served from memory without calling the loader again.
    await cache.load('k', loader)
    assert.equal(calls, 1)
  })

  it('evicts least-recently-used entries to stay inside the byte budget', () => {
    const cache = createAttachmentBytesCache({ budgetBytes: 30, maxEntryBytes: 30, ttlMs: 1000 })
    cache.set('a', { body: buf(10), contentType: 'x' })
    cache.set('b', { body: buf(10), contentType: 'x' })
    cache.set('c', { body: buf(10), contentType: 'x' })
    assert.ok(cache.get('a')) // touch a → b is now oldest
    cache.set('d', { body: buf(10), contentType: 'x' })
    assert.equal(cache.get('b'), null)
    assert.ok(cache.get('a'))
    assert.ok(cache.get('c'))
    assert.ok(cache.get('d'))
    assert.equal(cache.stats().usedBytes, 30)
  })

  it('holds multi-MB originals (the old cache silently skipped anything > 2 MB)', () => {
    const cache = createAttachmentBytesCache({
      budgetBytes: 160 * 1024 * 1024,
      maxEntryBytes: 8 * 1024 * 1024,
      ttlMs: 1000,
    })
    cache.set('icon', { body: buf(3_019_771), contentType: 'image/png' })
    assert.equal(cache.get('icon')?.body.length, 3_019_771)
  })

  it('refuses entries above the per-entry cap and expires by TTL', () => {
    let t = 0
    const cache = createAttachmentBytesCache({ budgetBytes: 100, maxEntryBytes: 20, ttlMs: 50, now: () => t })
    cache.set('big', { body: buf(21), contentType: 'x' })
    assert.equal(cache.get('big'), null)
    cache.set('s', { body: buf(5), contentType: 'x' })
    t = 49
    assert.ok(cache.get('s'))
    t = 50
    assert.equal(cache.get('s'), null)
    assert.equal(cache.stats().usedBytes, 0)
  })

  it('does not cache a failed load, and lets the next caller retry', async () => {
    const cache = createAttachmentBytesCache({ budgetBytes: 100, maxEntryBytes: 50, ttlMs: 1000 })
    let calls = 0
    const failing = async () => {
      calls++
      throw new Error('r2 timeout')
    }
    await assert.rejects(cache.load('k', failing))
    assert.equal(cache.stats().inFlight, 0)
    assert.equal(await cache.load('k', async () => null), null)
    assert.equal(calls, 1)
  })
})
