import { getEnv } from "../config/env.js";
import { deriveAttachmentSigningKey } from "./attachment-access-policy.js";

let cached: { secret: string; key: Buffer | null } | null = null;

/**
 * Key that signs private attachment proxy URLs. ATTACHMENT_URL_SIGNING_SECRET when set, else a
 * key derived from R2_SECRET_KEY (every proxy already holds it, so the partner site and the
 * website verify the same signatures). Null → private objects are never served (fail closed).
 */
export function attachmentSigningKey(): Buffer | null {
  const env = getEnv() as { ATTACHMENT_URL_SIGNING_SECRET?: string; R2_SECRET_KEY?: string };
  const secret = String(env.ATTACHMENT_URL_SIGNING_SECRET || env.R2_SECRET_KEY || "");
  if (cached && cached.secret === secret) return cached.key;
  cached = { secret, key: deriveAttachmentSigningKey(secret) };
  return cached.key;
}
