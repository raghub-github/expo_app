import { normalizeAttachmentKey } from "../../lib/attachment-access-policy.js";

/**
 * Which storage keys a caller of /v1/storage may touch. Only the rider app uses these routes:
 * its own `riders/<id>/…` documents (upload, read, delete) and new parcel/delivery proof photos
 * under `orders/<ref>/(pickup|delivery)-proof/` (upload only). Every other caller or key is
 * refused.
 */
export type StorageAction = "upload" | "read" | "delete";

export type StorageKeyScope =
  | { ok: true; key: string }
  | { ok: false; status: 400 | 403; error: string };

const ORDER_PROOF = /^orders\/[A-Za-z0-9._-]{1,80}\/(?:pickup-proof|delivery-proof)\/[A-Za-z0-9._-]{1,120}$/;

export function riderIdFromAuth(auth: { role?: string; sub?: string } | undefined): number | null {
  if (!auth || auth.role !== "rider") return null;
  const sub = String(auth.sub ?? "").trim();
  const m = /^usr_(\d+)$/i.exec(sub);
  const n = m?.[1] ? Number(m[1]) : /^\d+$/.test(sub) ? Number(sub) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function scopeStorageKey(action: StorageAction, rawKey: unknown, riderId: number | null): StorageKeyScope {
  if (riderId == null) return { ok: false, status: 403, error: "Forbidden" };
  const normalized = normalizeAttachmentKey(rawKey);
  if (!normalized.ok) return { ok: false, status: 400, error: "Invalid key" };
  const key = normalized.key;
  if (key.startsWith(`riders/${riderId}/`)) return { ok: true, key };
  if (action === "upload" && ORDER_PROOF.test(key)) return { ok: true, key };
  return { ok: false, status: 403, error: "Forbidden" };
}

/** Key for an upload that named no key: always inside the caller's own folder. */
export function defaultRiderUploadKey(riderId: number, folder: unknown, nowMs: number, random: string): string {
  const safeFolder = String(folder ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "documents";
  const safeRandom = random.replace(/[^A-Za-z0-9]/g, "").slice(0, 12) || "x";
  return `riders/${riderId}/${safeFolder}/${nowMs}-${safeRandom}.jpg`;
}
