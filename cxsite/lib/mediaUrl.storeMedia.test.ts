/**
 * Run: node --import tsx --test cxsite/lib/mediaUrl.storeMedia.test.ts
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  coerceStoreMediaList,
  resolveImageUrlList,
  storeMediaIdentity,
  uniqueStoreMediaUrls,
} from './mediaUrl'

describe('store media urls', () => {
  it('reads gallery arrays and JSON strings', () => {
    assert.deepEqual(coerceStoreMediaList([' /a.png ', '', 2]), ['/a.png'])
    assert.deepEqual(coerceStoreMediaList('["/a.png","/b.png"]'), ['/a.png', '/b.png'])
  })

  it('treats encoded proxy URLs for the same key as one image', () => {
    const key = 'docs/merchants/1/stores/GMMC0001/onboarding/assets/banner/banner'
    const encoded = `/api/attachments/proxy?key=${encodeURIComponent(key)}`
    const raw = `/api/attachments/proxy?key=${key}`
    assert.equal(storeMediaIdentity(encoded), storeMediaIdentity(raw))
    assert.deepEqual(uniqueStoreMediaUrls([encoded, raw, '/gallery.png']), [encoded, '/gallery.png'])
  })

  it('keeps banner and a different gallery image', () => {
    const banner = '/api/attachments/proxy?key=docs%2Fmerchants%2F1%2Fstores%2FGMMC0001%2Fonboarding%2Fassets%2Fbanner%2Fbanner'
    const gallery = '/api/attachments/proxy?key=docs%2Fmerchants%2F1%2Fstores%2FGMMC0001%2Fonboarding%2Fassets%2Fgallery%2Fgallery_1798363884385_1.png'
    assert.deepEqual(resolveImageUrlList([banner, gallery, banner]), [banner, gallery])
  })
})
