/**
 * TEST DOUBLES for the external order adapter contract. These are not, and do not imitate, any
 * real partner's API: payload shapes, header names and signing schemes are invented for tests.
 */
import { hmacBase64, hmacHex, safeEqual, type ExternalOrderAdapter, type ExternalOrderEvent, type InboundDelivery } from "./external-order-adapter.js";

/** "Mock POS": JSON body, hex HMAC-SHA256 of the raw body in x-mock-pos-signature. */
export const mockPosAdapter: ExternalOrderAdapter = {
  source: "mock_pos",
  verify(d: InboundDelivery, secret: string) {
    const sig = d.headers["x-mock-pos-signature"] ?? "";
    return !!sig && safeEqual(sig, hmacHex(secret, d.rawBody));
  },
  parse(raw: string): ExternalOrderEvent | null {
    let b: { event_id?: unknown; event?: unknown; pos_order_id?: unknown; gm_order_id?: unknown; at?: unknown };
    try {
      b = JSON.parse(raw);
    } catch {
      return null;
    }
    const type = b.event === "order.accepted" ? "ORDER_ACCEPTED" : b.event === "order.cancelled" ? "ORDER_CANCELLED" : b.event === "order.updated" ? "ORDER_UPDATED" : null;
    if (!type || typeof b.event_id !== "string" || typeof b.pos_order_id !== "string") return null;
    return {
      source: "mock_pos",
      eventId: b.event_id,
      type,
      gatimitraOrderRef: typeof b.gm_order_id === "string" && b.gm_order_id ? b.gm_order_id : null,
      externalOrderId: b.pos_order_id,
      occurredAt: typeof b.at === "string" ? b.at : new Date(0).toISOString(),
    };
  },
};

/** "Mock aggregator": signature = base64 HMAC of `${timestamp}.${body}`, 5-minute tolerance. */
export const MOCK_AGGREGATOR_TOLERANCE_MS = 5 * 60_000;
export const mockAggregatorAdapter: ExternalOrderAdapter = {
  source: "mock_aggregator",
  verify(d: InboundDelivery, secret: string) {
    const ts = Number(d.headers["x-mock-agg-timestamp"]);
    const sig = d.headers["x-mock-agg-signature"] ?? "";
    if (!Number.isFinite(ts) || !sig) return false;
    if (Math.abs(d.receivedAt.getTime() - ts * 1000) > MOCK_AGGREGATOR_TOLERANCE_MS) return false;
    return safeEqual(sig, hmacBase64(secret, `${ts}.${d.rawBody}`));
  },
  parse(raw: string): ExternalOrderEvent | null {
    let b: { id?: unknown; kind?: unknown; data?: { order?: { ref?: unknown; partner_ref?: unknown }; time?: unknown } };
    try {
      b = JSON.parse(raw);
    } catch {
      return null;
    }
    const kinds: Record<string, ExternalOrderEvent["type"]> = { ACCEPT: "ORDER_ACCEPTED", CANCEL: "ORDER_CANCELLED", UPDATE: "ORDER_UPDATED" };
    const type = typeof b.kind === "string" ? kinds[b.kind] : undefined;
    const ref = b.data?.order?.ref;
    const partnerRef = b.data?.order?.partner_ref;
    if (!type || typeof b.id !== "string" || typeof partnerRef !== "string") return null;
    return {
      source: "mock_aggregator",
      eventId: b.id,
      type,
      gatimitraOrderRef: typeof ref === "string" && ref ? ref : null,
      externalOrderId: partnerRef,
      occurredAt: typeof b.data?.time === "string" ? b.data.time : new Date(0).toISOString(),
    };
  },
};
