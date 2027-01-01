/**
 * "Auto Print KOT" (merchant_store_settings.kot_auto_print) — the rules that decide
 * whether a device may print an accepted order's kitchen ticket by itself.
 *
 * The same rules run in the backend for the Merchant App
 * (backend/src/modules/merchant-partner/merchant-kot-auto-print.ts). Keep them in step.
 *
 * - Only orders the kitchen is working on (ACCEPTED / PREPARING), never cancelled ones.
 * - Only within 30 minutes of acceptance, so a device opened later does not print a backlog.
 * - Not while the server KOT engine serves the store: the engine prints those orders, and
 *   a second copy from this path would be a duplicate.
 * - Exactly one device per order: the claim is a conditional update of the order's
 *   pickup-token print counter (0 → 1), so a manual print, another tab or another device
 *   that got there first wins and this one does not print.
 */

export const KOT_AUTO_PRINT_WINDOW_MS = 30 * 60_000;
/** The engine trigger treats a sweep older than this as "engine off" (0678). */
export const KOT_ENGINE_HEARTBEAT_MS = 10 * 60_000;

const KITCHEN_STATUSES = new Set(['ACCEPTED', 'PREPARING']);

export type KotEngineState = {
  last_sweep_at?: string | Date | null;
  store_ids?: Array<number | string> | null;
} | null;

function toMs(v: string | Date | null | undefined): number | null {
  if (v == null) return null;
  const ms = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

/** Same test as gm_kot_enqueue_auto_job(): a fresh sweep that serves this store. */
export function kotEngineServesStore(state: KotEngineState, storeId: number, nowMs: number): boolean {
  if (!state) return false;
  const sweep = toMs(state.last_sweep_at ?? null);
  if (sweep == null || sweep <= nowMs - KOT_ENGINE_HEARTBEAT_MS) return false;
  if (state.store_ids == null) return true; // NULL = every store
  return state.store_ids.some((id) => Number(id) === storeId);
}

export type AutoPrintOrderFacts = {
  order_status?: string | null;
  cancelled_at?: string | Date | null;
  accepted_at?: string | Date | null;
  created_at?: string | Date | null;
};

export type AutoPrintRefusal =
  | 'auto_print_off'
  | 'platform_staff'
  | 'engine_active'
  | 'order_not_in_kitchen'
  | 'order_too_old'
  | 'already_printed'
  | 'no_token';

export function autoPrintOrderRefusal(order: AutoPrintOrderFacts | null, nowMs: number): AutoPrintRefusal | null {
  if (!order) return 'order_not_in_kitchen';
  const status = String(order.order_status ?? '').trim().toUpperCase();
  if (!KITCHEN_STATUSES.has(status) || order.cancelled_at) return 'order_not_in_kitchen';
  const since = toMs(order.accepted_at ?? null) ?? toMs(order.created_at ?? null);
  if (since == null || nowMs - since > KOT_AUTO_PRINT_WINDOW_MS) return 'order_too_old';
  return null;
}
