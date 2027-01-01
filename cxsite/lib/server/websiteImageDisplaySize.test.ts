/**
 * Run: node --import tsx --test cxsite/lib/server/websiteImageDisplaySize.test.ts
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  WEBSITE_IMAGE_QUALITY,
  WEBSITE_MAX_IMAGE_WIDTH,
  backendDerivativeUrl,
  displaySizeCacheKey,
  websiteDisplaySize,
} from './websiteImageDisplaySize'

const p = (q = '') => new URLSearchParams(q)

describe('websiteDisplaySize', () => {
  it('caps still PNG/JPEG images at 1080 px by default', () => {
    for (const key of [
      'app-static-assets/customer/home_brand/1.PNG',
      'merchant-menu/stores/12/item.jpg',
    ]) {
      assert.deepEqual(websiteDisplaySize(key, p()), { w: WEBSITE_MAX_IMAGE_WIDTH, q: WEBSITE_IMAGE_QUALITY }, key)
    }
  })

  it('gives dishes, tiles and store photos the size they are drawn at', () => {
    assert.deepEqual(websiteDisplaySize('merchant-menu/stores/S1/items/I1/images/a.jpg', p()), { w: 640, q: 72 })
    assert.deepEqual(websiteDisplaySize('user-app-categories/FOOD/1_a.png', p()), { w: 480, q: 82 })
    assert.deepEqual(websiteDisplaySize('app-static-assets/customer/customer_search_pizza/1.png', p()), { w: 480, q: 82 })
    for (const key of [
      'docs/merchants/1/stores/GMMC0001/onboarding/assets/gallery/gallery_1.jpeg',
      'docs/merchants/1/stores/GMMC0001/onboarding/assets/banner/banner',
    ]) {
      assert.deepEqual(websiteDisplaySize(key, p()), { w: 1080, q: 72 }, key)
    }
    assert.deepEqual(websiteDisplaySize('merchant-menu/stores/S1/items/I1/images/a.jpg', p('w=320')), { w: 320, q: 72 })
  })

  it('honours a requested width (snapped up to the backend ladder) and quality', () => {
    assert.deepEqual(websiteDisplaySize('merchant-menu/a.png', p('w=300&q=72')), { w: 320, q: 72 })
    assert.deepEqual(websiteDisplaySize('merchant-menu/a.png', p('w=5000')), { w: 1080, q: 82 })
    assert.deepEqual(websiteDisplaySize('merchant-menu/a.png', p('w=abc&q=55')), { w: 1080, q: 82 })
  })

  it('keeps the original for original=1, other formats, extension-less keys and derivatives', () => {
    assert.equal(websiteDisplaySize('merchant-menu/a.png', p('original=1')), null)
    for (const key of [
      'merchant-menu/a.webp',
      'app-static-assets/customer/anim.gif',
      'docs/merchants/1/stores/GMMC0001/onboarding/documents/scan',
      'docs/merchants/1/legal/agreement.pdf',
      '_derivatives/v1/w1080q82/merchant-menu/a.png.webp',
      '',
    ]) {
      assert.equal(websiteDisplaySize(key, p()), null, key)
    }
    assert.equal(websiteDisplaySize(null, p()), null)
  })
})

describe('backendDerivativeUrl / displaySizeCacheKey', () => {
  it('builds the backend derivative request and a separate cache key', () => {
    assert.equal(
      backendDerivativeUrl('http://backend:3000/', 'user-app-categories/FOOD/a b.png', { w: 1080, q: 82 }),
      'http://backend:3000/v1/attachments/proxy?key=user-app-categories%2FFOOD%2Fa%20b.png&w=1080&q=82&f=webp'
    )
    assert.equal(displaySizeCacheKey('?key=x.png', { w: 320, q: 72 }), '?key=x.png#w320q72')
  })
})
