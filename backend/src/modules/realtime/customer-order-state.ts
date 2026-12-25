/**
 * W10-01 — customer order-state hints (push instead of poll).
 *
 * When an order's customer-visible state changes, the backend publishes ONE small event on the
 * owning customer's channel `customer:{customers.id}` (Redis Pub/Sub → ws-gateway → that
 * customer's sockets):
 *
 *   { type: "order.state.changed.v1", v: 1, orderId, formattedOrderId, version, status, source, at }
 *
 * No personal data: the customer's own order id, a status word and a version. The event is a
 * HINT. The app answers it by fetching the authoritative order snapshot over REST; it never
 * renders state from the event. Redis Pub/Sub is not a source of truth: a lost event is covered
 * by the app's reconnect reconciliation and its slow fallback poll.
 *
 * Authorisation: the channel name comes only from the server-minted ws ticket (ws-ticket.routes),
 * which derives the customer id from the verified session, never from the request body. A
 * customer therefore cannot subscribe to another customer's channel.
 *
 * `version` is a hybrid logical clock per backend process: max(now ms, previous + 1). Events of
 * one order are published after the change commits, so a later event always carries a larger
 * version; the app drops any event whose version is not newer than the last one it handled for
 * that order (duplicate or delayed). Dropping an older event is always safe: the newer event's
 * refetch already returns state at least as new.
 *
 * Kill switches (default on): CUSTOMER_ORDER_STATE_PUSH=off stops publishing and stops adding the
 * customer channel to tickets (apps then keep their fast poll); CUSTOMER_ORDER_OWNER_CACHE=off
 * reads the order owner from PostgreSQL on every publish. REDIS_REALTIME_ENABLED=false (package
 * switch) also turns publishing into a no-op.
 */
import { publish } from "@gatimitra/redis";

export const CUSTOMER_ORDER_STATE_EVENT = "order.state.changed.v1";
/** Advertised in the ws ticket response so apps only slow their poll when push is really on. */
export const CUSTOMER_ORDER_STATE_FEATURE = "order-state-v1";

export function customerOrderStatePushEnabled(): boolean {
  const v = (process.env.CUSTOMER_ORDER_STATE_PUSH ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

function ownerCacheEnabled(): boolean {
  const v = (process.env.CUSTOMER_ORDER_OWNER_CACHE ?? "").trim().toLowerCase();
  return !(v === "off" || v === "false" || v === "0");
}

export function customerChannel(customerPk: number): string {
  return `customer:${customerPk}`;
}

/* ─── Version clock ───────────────────────────────────────────────────── */

let lastVersion = 0;

/** Strictly increasing within this process, close to wall-clock ms across processes. */
export function nextOrderStateVersion(nowMs: number = Date.now()): number {
  lastVersion = Math.max(Math.floor(nowMs), lastVersion + 1);
  return lastVersion;
}

/* ─── Order owner lookup (immutable mapping, cached in process) ──────── */

export type OrderOwner = {
  customerPk: number;
  orderIdText: string;
  formattedOrderId: string | null;
};

const OWNER_CACHE_MAX = 5_000;
const OWNER_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const ownerCache = new Map<string, { owner: OrderOwner; at: number }>();

function cacheOwner(owner: OrderOwner, refs: string[]): void {
  const now = Date.now();
  for (const ref of refs) {
    if (!ref) continue;
    ownerCache.delete(ref);
    ownerCache.set(ref, { owner, at: now });
  }
  while (ownerCache.size > OWNER_CACHE_MAX) {
    const oldest = ownerCache.keys().next().value;
    if (oldest === undefined) break;
    ownerCache.delete(oldest);
  }
}

export function clearOrderOwnerCacheForTests(): void {
  ownerCache.clear();
  recentHints.clear();
  lastVersion = 0;
}

type LoadOwner = (ref: string) => Promise<OrderOwner | null>;

async function loadOwnerFromDb(ref: string): Promise<OrderOwner | null> {
  // Lazy: publish.ts imports this module, and many unit tests replace db/client.js.
  const { getSql } = await import("../../db/client.js");
  const sql = getSql();
  const rows = /^\d+$/.test(ref)
    ? await sql<Array<{ order_id: string | null; formatted_order_id: string | null; customer_id: string | number | null; id: string | number }>>`
        SELECT id, order_id, formatted_order_id, customer_id FROM orders_core WHERE id = ${Number(ref)} LIMIT 1`
    : await sql<Array<{ order_id: string | null; formatted_order_id: string | null; customer_id: string | number | null; id: string | number }>>`
        SELECT id, order_id, formatted_order_id, customer_id FROM orders_core
        WHERE order_id = ${ref} OR formatted_order_id = ${ref} LIMIT 1`;
  const row = rows[0];
  if (!row || row.customer_id == null) return null;
  const customerPk = Number(row.customer_id);
  if (!Number.isSafeInteger(customerPk) || customerPk <= 0) return null;
  return {
    customerPk,
    orderIdText: String(row.order_id ?? row.id).trim(),
    formattedOrderId: row.formatted_order_id ? String(row.formatted_order_id).trim() : null,
  };
}

export async function resolveOrderOwner(
  orderRef: string | number,
  load: LoadOwner = loadOwnerFromDb,
): Promise<OrderOwner | null> {
  const ref = String(orderRef ?? "").trim();
  if (!ref) return null;
  if (ownerCacheEnabled()) {
    const hit = ownerCache.get(ref);
    if (hit && Date.now() - hit.at < OWNER_CACHE_TTL_MS) return hit.owner;
  }
  const owner = await load(ref);
  if (owner && ownerCacheEnabled()) {
    cacheOwner(owner, [ref, owner.orderIdText, owner.formattedOrderId ?? ""]);
  }
  return owner;
}

/* ─── Duplicate suppression ───────────────────────────────────────────── */

/**
 * The same transition is often announced twice (once per order id alias, or by two code paths).
 * One hint per (order, status) inside this window is enough: the app refetches the snapshot.
 */
export const DUPLICATE_HINT_WINDOW_MS = 1_500;
const recentHints = new Map<string, number>();

export function isDuplicateHint(orderIdText: string, status: string, nowMs: number = Date.now()): boolean {
  const key = `${orderIdText}|${status}`;
  const prev = recentHints.get(key);
  if (prev != null && nowMs - prev < DUPLICATE_HINT_WINDOW_MS) return true;
  recentHints.set(key, nowMs);
  if (recentHints.size > 2_000) {
    for (const [k, at] of recentHints) {
      if (nowMs - at >= DUPLICATE_HINT_WINDOW_MS) recentHints.delete(k);
    }
  }
  return false;
}

/* ─── Event ───────────────────────────────────────────────────────────── */

export type OrderStateHintEvent = {
  type: typeof CUSTOMER_ORDER_STATE_EVENT;
  v: 1;
  orderId: string;
  formattedOrderId: string | null;
  version: number;
  status: string | null;
  source: string | null;
  at: string;
};

const STATUS_WORD = /^[A-Za-z_]{2,40}$/;
const SOURCE_WORD = /^[a-z_]{2,24}$/;

export function buildOrderStateHint(
  owner: OrderOwner,
  status: string | null | undefined,
  source: string | null | undefined,
  version: number,
  at: Date = new Date(),
): OrderStateHintEvent {
  const s = String(status ?? "").trim();
  const src = String(source ?? "").trim().toLowerCase();
  return {
    type: CUSTOMER_ORDER_STATE_EVENT,
    v: 1,
    orderId: owner.orderIdText,
    formattedOrderId: owner.formattedOrderId,
    version,
    status: STATUS_WORD.test(s) ? s.toUpperCase() : null,
    source: SOURCE_WORD.test(src) ? src : null,
    at: at.toISOString(),
  };
}

export type PublishHintDeps = {
  loadOwner?: LoadOwner;
  publishFn?: (channel: string, payload: unknown) => Promise<void>;
};

/**
 * Publish the hint for one order. Call it AFTER the change has committed. Never throws and never
 * blocks the caller for long: callers fire and forget (`void publishCustomerOrderStateHint(...)`).
 * Returns the published event, or null when nothing was sent (switch off, unknown order, duplicate).
 */
export async function publishCustomerOrderStateHint(
  input: {
    orderRef: string | number | null | undefined;
    status?: string | null;
    source?: string | null;
    /** Drop a repeat of the same (order, status) inside DUPLICATE_HINT_WINDOW_MS. */
    dedupe?: boolean;
  },
  deps: PublishHintDeps = {},
): Promise<OrderStateHintEvent | null> {
  try {
    if (!customerOrderStatePushEnabled()) return null;
    if (input.orderRef == null) return null;
    const owner = await resolveOrderOwner(input.orderRef, deps.loadOwner);
    if (!owner) return null;
    const statusKey = String(input.status ?? "").trim().toUpperCase() || "-";
    if (input.dedupe && isDuplicateHint(owner.orderIdText, statusKey)) return null;
    const event = buildOrderStateHint(owner, input.status, input.source, nextOrderStateVersion());
    await (deps.publishFn ?? publish)(customerChannel(owner.customerPk), event);
    return event;
  } catch (err) {
    console.warn("[realtime] customer order-state hint skipped", (err as Error)?.message ?? err);
    return null;
  }
}

/**
 * Fire-and-forget hint for a change that has COMMITTED (call it after the service returned).
 * Never deduplicated: an earlier in-transaction event for the same transition may have been
 * delivered before the commit, and this one is the hint that is guaranteed to be current.
 */
export function hintOrderStateChanged(
  orderRef: string | number | null | undefined,
  status: string | null,
  source: string,
): void {
  void publishCustomerOrderStateHint({ orderRef, status, source });
}

/**
 * Order-channel event types that mean the customer-visible state changed. `publishOrderEvent`
 * forwards these as a customer hint (rider location, ETA and chat frames are not state changes).
 */
export const ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE = new Set<string>([
  "status_changed",
  "rider_assigned",
  "force_assignment_completed",
  "tracking.autocancel.v1",
  "ride_fare_paid",
]);
