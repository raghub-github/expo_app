/**
 * Realtime publishers — backend → Redis pub/sub → ws-gateway → connected clients.
 *
 * Channel naming convention:
 *   order:GM10000042   — every customer-visible event for one order
 *   rider:42           — rider's own assignment / location updates
 *   store:45           — store-wide events (kitchen busy, schedule flip)
 *   zone:grid:lat_lng  — rain weather updates for a grid cell
 *
 * Event envelope:
 *   { type: <verb>, at: <ISO>, ...payload }
 *
 * Failures are tolerated — a realtime publish must never roll back the
 * domain transaction that produced it. Worst case: client polls and catches
 * up on next interval.
 */
import { publish } from "@gatimitra/redis";
import {
  ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE,
  publishCustomerOrderStateHint,
} from "./customer-order-state.js";

type RealtimeEvent = Record<string, unknown> & { type: string };

async function safePublish(channel: string, event: RealtimeEvent): Promise<void> {
  try {
    await publish(channel, { ...event, at: new Date().toISOString() });
  } catch (err) {
    console.warn("[realtime] publish failed (tolerated)", channel, (err as Error).message);
  }
}

export async function publishOrderEvent(
  orderIdText: string,
  event: RealtimeEvent,
): Promise<void> {
  if (!orderIdText) return;
  await safePublish(`order:${orderIdText}`, event);
  // W10-01: a state-changing order event is also announced on the owner's customer channel
  // (additive; the order-channel event above is unchanged for rider/merchant/dashboard clients).
  if (ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE.has(String(event.type))) {
    const status =
      typeof event.status === "string"
        ? event.status
        : event.type === "tracking.autocancel.v1"
          ? "CANCELLED"
          : null;
    void publishCustomerOrderStateHint({
      orderRef: orderIdText,
      status,
      source: typeof event.source === "string" ? event.source : String(event.type).split(/[._]/)[0],
      // Merchant status changes are published once per order-id alias: one hint is enough.
      dedupe: true,
    });
  }
}

export async function publishRiderEvent(
  riderId: number | string,
  event: RealtimeEvent,
): Promise<void> {
  if (riderId == null) return;
  await safePublish(`rider:${riderId}`, event);
}

export async function publishStoreEvent(
  storeId: number | string,
  event: RealtimeEvent,
): Promise<void> {
  if (storeId == null) return;
  await safePublish(`store:${storeId}`, event);
}

/** Rain-affected grid cells — `zone:{zoneKey}` e.g. zone:grid:25.58_85.52 */
export async function publishZoneWeatherEvent(
  zoneKey: string,
  event: RealtimeEvent,
): Promise<void> {
  if (!zoneKey?.trim()) return;
  await safePublish(`zone:${zoneKey.trim()}`, event);
}
