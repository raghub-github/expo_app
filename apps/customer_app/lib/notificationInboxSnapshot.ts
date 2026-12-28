/**
 * D-5: the inbox page the notification list just loaded, kept in memory so opening a
 * notification does not download the same 100-item inbox again.
 *
 * Memory only (never written to disk) and stamped with the customer it was loaded for:
 * after a sign-out / account switch, or once it is older than INBOX_SNAPSHOT_MAX_AGE_MS,
 * the detail screen loads the inbox itself exactly as before. The snapshot is only used
 * when it contains the notification being opened (a push tap for a newer notification
 * falls back to the network).
 */

import { getActiveCustomerScopeId } from "@/lib/customerScope";

export const INBOX_SNAPSHOT_MAX_AGE_MS = 60_000;

type Snapshot = { ownerId: string; savedAt: number; items: ReadonlyArray<{ notification_id: string }> };

let snapshot: Snapshot | null = null;

/** Remember the page the list loaded. No signed-in customer → nothing is kept. */
export function rememberInboxPage<T extends { notification_id: string }>(
  items: ReadonlyArray<T>,
  now: number = Date.now(),
  ownerId: string | null = getActiveCustomerScopeId()
): void {
  if (!ownerId) {
    snapshot = null;
    return;
  }
  snapshot = { ownerId, savedAt: now, items: items.slice() };
}

/**
 * The remembered page when it belongs to the signed-in customer, is fresh, and contains
 * `notificationId`; otherwise null (load from the network).
 */
export function inboxPageForDetail<T extends { notification_id: string }>(
  notificationId: string,
  now: number = Date.now(),
  activeCustomerId: string | null = getActiveCustomerScopeId()
): T[] | null {
  const snap = snapshot;
  if (!snap || !notificationId) return null;
  if (!activeCustomerId || activeCustomerId !== snap.ownerId) return null;
  const age = now - snap.savedAt;
  if (!(age >= 0 && age <= INBOX_SNAPSHOT_MAX_AGE_MS)) return null;
  if (!snap.items.some((n) => n.notification_id === notificationId)) return null;
  return snap.items.slice() as T[];
}

/** Drop the snapshot (sign-out, or after a change that makes it wrong). */
export function clearInboxSnapshot(): void {
  snapshot = null;
}
