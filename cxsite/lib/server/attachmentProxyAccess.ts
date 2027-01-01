/**
 * Access decision for the website attachment proxy (GET /api/attachments/proxy).
 *
 * Shared rules (attachment-access-policy.ts): catalogue and store-front media are public, UUID
 * customer uploads load by key, everything else needs the backend's URL signature — the website
 * has no sign-in for documents. Both `key=` and the legacy storage `url=` are judged, and the
 * request continues with ONE canonical query so the key that was checked is the key that is read.
 */
import {
  classifyAttachmentKey,
  decideAttachmentAccess,
  deriveAttachmentSigningKey,
  type AttachmentKeyClass,
} from './attachment-access-policy'

export type WebsiteAttachmentAccess =
  | {
      allow: true
      key: string
      keyClass: AttachmentKeyClass
      /** Canonical `?key=…` (+ backend signature for a private object) for every later step. */
      search: string
      /** Lookup variants may only widen a request to objects of the same standing. */
      allowCandidate: (candidate: string) => boolean
    }
  | { allow: false; status: 400 | 403 }

/** Raw object key from `key=` or a legacy storage `url=` (its path). */
export function rawKeyFromParams(params: URLSearchParams): string | null {
  const key = params.get('key')
  if (key) return key
  const raw = params.get('url')
  if (!raw) return null
  try {
    return new URL(raw).pathname
  } catch {
    return null
  }
}

export function websiteAttachmentSigningKey(): Buffer | null {
  return deriveAttachmentSigningKey(process.env.ATTACHMENT_URL_SIGNING_SECRET || process.env.R2_SECRET_KEY)
}

export function decideWebsiteAttachment(
  params: URLSearchParams,
  signingKey: Buffer | null,
  nowMs: number
): WebsiteAttachmentAccess {
  const decision = decideAttachmentAccess({
    rawKey: rawKeyFromParams(params),
    exp: params.get('exp'),
    sig: params.get('sig'),
    signingKey,
    nowMs,
  })
  if (!decision.allow) return { allow: false, status: decision.status }
  const canonical = new URLSearchParams({ key: decision.key })
  const signed = decision.via === 'signature'
  if (signed) {
    canonical.set('exp', params.get('exp') ?? '')
    canonical.set('sig', params.get('sig') ?? '')
  }
  return {
    allow: true,
    key: decision.key,
    keyClass: decision.keyClass,
    search: `?${canonical.toString()}`,
    allowCandidate: (candidate) => signed || classifyAttachmentKey(candidate) !== 'private',
  }
}
