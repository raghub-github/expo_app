/**
 * W10-01 — order-state push, client side (pure logic; no React, no React Native).
 *
 * The backend publishes `order.state.changed.v1` on the customer's own channel when an order's
 * visible state changes. The event is only a HINT: the app refetches the authoritative order
 * snapshot over REST and never renders state from the event itself.
 *
 *  - parseOrderStateEvent: validates a frame (anything else is ignored).
 *  - createOrderStateHintGate: drops duplicate and delayed events per order (by version, across
 *    the order-id aliases), so one transition costs at most one refetch.
 *  - createCoalescedRunner: one refetch in flight per order; a hint that arrives meanwhile
 *    triggers exactly one more refetch afterwards (never a queue of them).
 *  - needsConfirmRefetch: if the refetched snapshot is still BEHIND the state the event announced
 *    (the event overtook the commit), the hook refetches once more shortly after.
 *  - isPushHealthy: push only counts as healthy when the socket is open, the ticket carried the
 *    customer channel, the backend said push is on, and the gateway said it forwards it.
 */

export const ORDER_STATE_EVENT = "order.state.changed.v1";
export const ORDER_STATE_FEATURE = "order-state-v1";

export type OrderStateEvent = {
  orderId: string;
  formattedOrderId: string | null;
  version: number;
  status: string | null;
};

const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export function parseOrderStateEvent(raw: unknown): OrderStateEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.type !== ORDER_STATE_EVENT) return null;
  const orderId = typeof r.orderId === "string" ? r.orderId.trim() : "";
  if (!ID_RE.test(orderId)) return null;
  const version = typeof r.version === "number" ? r.version : Number(r.version);
  if (!Number.isFinite(version) || version <= 0) return null;
  const formatted =
    typeof r.formattedOrderId === "string" && ID_RE.test(r.formattedOrderId.trim())
      ? r.formattedOrderId.trim()
      : null;
  const status =
    typeof r.status === "string" && /^[A-Za-z_]{2,40}$/.test(r.status) ? r.status.toUpperCase() : null;
  return { orderId, formattedOrderId: formatted, version, status };
}

export function orderStateEventAliases(ev: Pick<OrderStateEvent, "orderId" | "formattedOrderId">): string[] {
  const out = [ev.orderId.toUpperCase()];
  if (ev.formattedOrderId && ev.formattedOrderId.toUpperCase() !== out[0]) out.push(ev.formattedOrderId.toUpperCase());
  return out;
}

/** Per-order highest version seen; `accept` is true only for a strictly newer version. */
export function createOrderStateHintGate(maxOrders = 200) {
  const last = new Map<string, number>();
  return {
    accept(ev: OrderStateEvent): boolean {
      const keys = orderStateEventAliases(ev);
      let newest = 0;
      for (const k of keys) newest = Math.max(newest, last.get(k) ?? 0);
      if (ev.version <= newest) return false;
      for (const k of keys) {
        last.delete(k);
        last.set(k, ev.version);
      }
      while (last.size > maxOrders) {
        const oldest = last.keys().next().value;
        if (oldest === undefined) break;
        last.delete(oldest);
      }
      return true;
    },
    lastVersion(orderId: string): number {
      return last.get(orderId.toUpperCase()) ?? 0;
    },
    forget(orderIds: readonly string[]): void {
      for (const id of orderIds) last.delete(String(id).toUpperCase());
    },
    size(): number {
      return last.size;
    },
  };
}
export type OrderStateHintGate = ReturnType<typeof createOrderStateHintGate>;

/**
 * Single flight per key. `request(key)` runs `run(key)` now, or — if a run for that key is in
 * progress — marks it dirty so exactly one more run follows. `minGapMs` spaces consecutive runs
 * for one key (a burst of hints costs at most one request per gap).
 */
export function createCoalescedRunner(
  run: (key: string) => Promise<void>,
  opts: { minGapMs?: number; now?: () => number; schedule?: (fn: () => void, ms: number) => unknown } = {},
) {
  const minGapMs = opts.minGapMs ?? 750;
  const now = opts.now ?? (() => Date.now());
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const state = new Map<string, { running: boolean; dirty: boolean; lastStart: number; timer: boolean }>();

  const start = (key: string) => {
    const s = state.get(key)!;
    s.running = true;
    s.dirty = false;
    s.lastStart = now();
    void run(key)
      .catch(() => undefined)
      .finally(() => {
        s.running = false;
        if (s.dirty) request(key);
      });
  };

  function request(key: string): void {
    let s = state.get(key);
    if (!s) {
      s = { running: false, dirty: false, lastStart: -Infinity, timer: false };
      state.set(key, s);
    }
    if (s.running || s.timer) {
      s.dirty = true;
      return;
    }
    const wait = s.lastStart + minGapMs - now();
    if (wait > 0) {
      s.timer = true;
      const st = s;
      schedule(() => {
        st.timer = false;
        start(key);
      }, wait);
      return;
    }
    start(key);
  }

  return { request, pending: (key: string) => Boolean(state.get(key)?.running || state.get(key)?.timer) };
}

/**
 * True when the snapshot is still behind the state the event announced (the event can overtake
 * the database commit it describes). `rank` is the app's status rank (unknown status → -1).
 */
export function needsConfirmRefetch(
  eventStatus: string | null | undefined,
  snapshotStatus: string | null | undefined,
  rank: (s: string | null | undefined) => number,
): boolean {
  if (!eventStatus) return false;
  const want = rank(eventStatus);
  if (want < 0) return false;
  return rank(snapshotStatus) < want;
}

export const CONFIRM_REFETCH_DELAYS_MS = [1_500, 4_000] as const;

export type PushHealthInput = {
  socketOpen: boolean;
  ticketFeatures: readonly string[] | null | undefined;
  gatewayFeatures: readonly string[] | null | undefined;
  subscribedChannels: readonly string[] | null | undefined;
};

export function isPushHealthy(input: PushHealthInput): boolean {
  if (!input.socketOpen) return false;
  if (!(input.ticketFeatures ?? []).includes(ORDER_STATE_FEATURE)) return false;
  if (!(input.gatewayFeatures ?? []).includes(ORDER_STATE_FEATURE)) return false;
  return (input.subscribedChannels ?? []).some((c) => typeof c === "string" && c.startsWith("customer:"));
}

/**
 * What the app does when the socket (re)opens. Hints sent while it was closed are lost, so the
 * order snapshots are ALWAYS reconciled; after a long gap ETA caches are refreshed too, otherwise
 * one location fetch fills the map until the next socket frame.
 */
export function socketOpenActions(catchUpReason: boolean): {
  reconcileStatus: true;
  refreshEta: boolean;
  fetchLocation: boolean;
} {
  return { reconcileStatus: true, refreshEta: catchUpReason, fetchLocation: !catchUpReason };
}

/**
 * Push health changed: re-plan the status poll at once (never wait out a 30 s tick) and, when
 * push was lost while the app is in front, fetch immediately — a hint may have been missed.
 */
export function pushHealthChangeActions(
  wasHealthy: boolean,
  isHealthy: boolean,
  appActive: boolean,
): { reschedule: boolean; catchUpFetch: boolean } {
  if (wasHealthy === isHealthy) return { reschedule: false, catchUpFetch: false };
  return { reschedule: true, catchUpFetch: wasHealthy && !isHealthy && appActive };
}
