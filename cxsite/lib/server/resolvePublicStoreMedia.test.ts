/**
 * Run (from cxsite/): node --import tsx --test lib/server/resolvePublicStoreMedia.test.ts
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { SupabaseClient } from '@supabase/supabase-js'
import { enrichPublicStoreMedia, isStoredMediaReference } from './resolvePublicStoreMedia'

type Rows = Record<string, unknown[]>

/** Minimal stand-in for the two read-only selects enrichPublicStoreMedia makes. */
function fakeClient(rows: Rows): SupabaseClient {
  const from = (table: string) => {
    const data = rows[table] ?? []
    const chain: Record<string, unknown> = {}
    const self = () => chain
    for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit']) chain[m] = self
    chain.maybeSingle = async () => ({ data: data[0] ?? null, error: null })
    chain.then = (resolve: (v: unknown) => unknown) => resolve({ data, error: null })
    return chain
  }
  return { from } as unknown as SupabaseClient
}

const dataUri = `data:image/png;base64,${'A'.repeat(64)},${'B'.repeat(16)}`

describe('public store media fallback', () => {
  it('treats data: and blob: values as not stored', () => {
    assert.equal(isStoredMediaReference(dataUri), false)
    assert.equal(isStoredMediaReference('blob:https://example.com/1'), false)
    assert.equal(isStoredMediaReference('/api/attachments/proxy?key=a'), true)
    assert.equal(isStoredMediaReference('docs/a.png'), true)
    assert.equal(isStoredMediaReference(''), false)
  })

  it('keeps the store row banner and gallery without any fallback', async () => {
    const out = await enrichPublicStoreMedia(
      fakeClient({}),
      { id: 7, banner_url: '/b.png', gallery_images: ['/g1.png', '/g1.png', '/g2.png'] },
      {}
    )
    assert.equal(out.banner_url, '/b.png')
    assert.equal(out.image_url, '/b.png')
    assert.deepEqual(out.gallery_images, ['/g1.png', '/g2.png'])
  })

  it('never uses an onboarding data: preview as the public banner or gallery', async () => {
    const client = fakeClient({
      merchant_store_registration_progress: [
        {
          form_data: {
            step5: {
              banner_url: null,
              banner_preview: dataUri,
              gallery_image_urls: [],
              gallery_previews: [dataUri, 'blob:https://example.com/x'],
            },
          },
        },
      ],
    })
    const out = await enrichPublicStoreMedia(client, { id: 7 }, {})
    assert.equal(out.banner_url, null)
    assert.deepEqual(out.gallery_images, [])
  })

  it('falls back to stored step 5 paths, then the media registry', async () => {
    const client = fakeClient({
      merchant_store_registration_progress: [
        { form_data: { step5: { banner_url: dataUri, banner_preview: '/s5-banner.png' } } },
      ],
      merchant_store_media_files: [
        { media_scope: 'BANNER', public_url: '/reg-banner.png' },
        { media_scope: 'GALLERY', r2_key: 'docs/g1.png' },
      ],
    })
    const out = await enrichPublicStoreMedia(client, { id: 7 }, {})
    assert.equal(out.banner_url, '/s5-banner.png')
    assert.deepEqual(out.gallery_images, [
      `/api/attachments/proxy?key=${encodeURIComponent('docs/g1.png')}`,
    ])
  })
})
