/**
 * Website attachment proxy access: catalogue images public, UUID uploads by key, private
 * documents only with the backend signature; both `key=` and legacy `url=` are judged, and the
 * request continues with one canonical query.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveAttachmentSigningKey, signAttachmentKey } from './attachment-access-policy'
import { decideWebsiteAttachment, rawKeyFromParams } from './attachmentProxyAccess'

const NOW = Date.UTC(2027, 0, 1, 12)
const KEY = deriveAttachmentSigningKey('website-test-secret-long-enough')!
const RIDER_DL = 'riders/1002/documents/dl/front.jpg'
const decide = (query: string) => decideWebsiteAttachment(new URLSearchParams(query), KEY, NOW)

test('catalogue and store-front images stay public, with a canonical query', () => {
  const r = decide(`key=${encodeURIComponent('merchant-menu/stores/GMMC1/items/1/images/a.jpg')}&w=320&inline=1`)
  assert.equal(r.allow, true)
  if (r.allow) {
    assert.equal(r.keyClass, 'public')
    assert.equal(r.search, `?key=${encodeURIComponent('merchant-menu/stores/GMMC1/items/1/images/a.jpg')}`)
  }
})

test('private documents are 403 without the signature — via key= and via url=', () => {
  assert.deepEqual(decide(`key=${encodeURIComponent(RIDER_DL)}`), { allow: false, status: 403 })
  assert.deepEqual(decide(`url=${encodeURIComponent(`https://evil.example/${RIDER_DL}`)}`), { allow: false, status: 403 })
  assert.deepEqual(decide(`key=${encodeURIComponent('verification/cashfree/verif_1/x.jpg')}`), { allow: false, status: 403 })
  assert.deepEqual(decide(`key=${encodeURIComponent('docs/merchants/44/stores/GMMC1/onboarding/bank/b.png')}`), { allow: false, status: 403 })
})

test('traversal and malformed keys are 400 (key= and url=)', () => {
  for (const q of [
    `key=merchant-menu/../${RIDER_DL}`,
    `key=merchant-menu%2F..%2F${encodeURIComponent(RIDER_DL)}`,
    `key=merchant-menu%252F%252e%252e%252F${encodeURIComponent(encodeURIComponent(RIDER_DL))}`,
    'key=merchant-menu//a.png',
    'key=',
    '',
  ]) {
    assert.equal(decide(q).allow, false, q)
    const r = decide(q)
    assert.equal(!r.allow && r.status, 400, q)
  }
})

test('url= paths are resolved by the URL parser first; the resolved key is judged and fetched', () => {
  // `merchant-menu/%2e%2e/riders/…` resolves to the rider document → refused, never a public read.
  const up = decide(`url=${encodeURIComponent(`https://x.r2.cloudflarestorage.com/merchant-menu/%2e%2e/${RIDER_DL}`)}`)
  assert.deepEqual(up, { allow: false, status: 403 })
  // Dots resolving onto a public key can only ever read that public key.
  const down = decide(`url=${encodeURIComponent('https://x.r2.cloudflarestorage.com/riders/1002/../../merchant-menu/a.png')}`)
  assert.equal(down.allow && down.key, 'merchant-menu/a.png')
})

test('a valid backend signature serves the private object and keeps the signature upstream', () => {
  const { exp, sig } = signAttachmentKey(KEY, RIDER_DL, NOW)
  const r = decide(`key=${encodeURIComponent(RIDER_DL)}&exp=${exp}&sig=${sig}`)
  assert.equal(r.allow, true)
  if (r.allow) {
    const q = new URLSearchParams(r.search.slice(1))
    assert.equal(q.get('key'), RIDER_DL)
    assert.equal(q.get('sig'), sig)
    assert.equal(r.allowCandidate('docs/' + RIDER_DL), true)
  }
  assert.equal(decideWebsiteAttachment(new URLSearchParams(`key=${encodeURIComponent(RIDER_DL)}&exp=${exp}&sig=${sig}`), null, NOW).allow, false)
})

test('lookup variants of an anonymous request never include private files', () => {
  const r = decide(`key=${encodeURIComponent('docs/merchants/44/stores/GMMC1/onboarding/assets/gallery/g.png')}`)
  assert.equal(r.allow, true)
  if (r.allow) {
    assert.equal(r.allowCandidate('docs/merchants/44/stores/GMMC1/assets/gallery/g.png'), true)
    assert.equal(r.allowCandidate('docs/merchants/44/stores/GMMC1/onboarding/documents/g.png'), false)
  }
  assert.equal(rawKeyFromParams(new URLSearchParams('url=not a url')), null)
})
