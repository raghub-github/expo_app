/**
 * Contract for future third-party order sources (POS systems, aggregators) — KOT side.
 *
 * NOTHING here is a real integration. No Petpooja, Rebel or other partner integration exists in
 * this codebase; the two adapters in mock-adapters.ts are test doubles that exercise the contract.
 * This module is not wired to any route.
 *
 * The rule that keeps printing single: a third-party source never creates print jobs. When it
 * accepts a GatiMitra order it goes through the normal acceptance path (the same one the merchant
 * app uses), which writes orders_food; the database trigger then creates the one automatic KOT
 * job, with the unique index kot_print_jobs_one_auto_per_order_uq as the final guard. A
 * GatiMitra acceptance plus a third-party acceptance of the same order therefore yields one job.
 *
 * What an adapter must provide:
 *   - verify(): authenticate the delivery (signature over the raw body, timestamp tolerance,
 *     constant-time comparison); an unverified delivery is dropped before parsing;
 *   - parse(): map the partner payload to an ExternalOrderEvent, or null when it is not an order
 *     event we act on;
 *   - a stable event id from the partner, used for durable de-duplication (redeliveries).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type ExternalOrderEventType = "ORDER_ACCEPTED" | "ORDER_CANCELLED" | "ORDER_UPDATED";

export type ExternalOrderEvent = {
  source: string;
  /** Partner's unique id for this delivery/event (de-duplication key with `source`). */
  eventId: string;
  type: ExternalOrderEventType;
  /** The GatiMitra order this event is about (public order id), when the partner carries it. */
  gatimitraOrderRef: string | null;
  /** Partner's own order id, kept for audit. */
  externalOrderId: string;
  occurredAt: string;
};

export type InboundDelivery = { rawBody: string; headers: Record<string, string | undefined>; receivedAt: Date };

export interface ExternalOrderAdapter {
  readonly source: string;
  verify(delivery: InboundDelivery, secret: string): boolean;
  parse(rawBody: string): ExternalOrderEvent | null;
}

/** What processing needs from the outside world (a real integration backs these with the database). */
export type ExternalOrderDeps = {
  /**
   * Records (source, eventId) once. MUST be durable and atomic in a real integration (a unique
   * key, INSERT … ON CONFLICT DO NOTHING); returns false for a redelivery.
   */
  recordEventOnce(source: string, eventId: string): Promise<boolean>;
  /** Resolves a GatiMitra order reference to the store's food order, or null when unknown. */
  resolveOrder(ref: string): Promise<{ ordersFoodId: number; storeId: number } | null>;
  /** The normal acceptance path (never a print call). */
  acceptOrder(order: { ordersFoodId: number; storeId: number }, source: string): Promise<"ACCEPTED" | "ALREADY_ACCEPTED" | "NOT_ACCEPTABLE">;
};

export type ExternalOrderOutcome =
  | { result: "REJECTED_SIGNATURE" }
  | { result: "IGNORED_UNPARSEABLE" }
  | { result: "DUPLICATE_DELIVERY"; eventId: string }
  | { result: "IGNORED_NOT_GATIMITRA_ORDER"; eventId: string }
  | { result: "IGNORED_EVENT_TYPE"; eventId: string; type: ExternalOrderEventType }
  | { result: "ACCEPTANCE_FORWARDED"; eventId: string; acceptance: "ACCEPTED" | "ALREADY_ACCEPTED" | "NOT_ACCEPTABLE" };

export async function processExternalOrderDelivery(
  adapter: ExternalOrderAdapter,
  delivery: InboundDelivery,
  secret: string,
  deps: ExternalOrderDeps,
): Promise<ExternalOrderOutcome> {
  if (!secret || !adapter.verify(delivery, secret)) return { result: "REJECTED_SIGNATURE" };
  const ev = adapter.parse(delivery.rawBody);
  if (!ev || ev.source !== adapter.source || !ev.eventId) return { result: "IGNORED_UNPARSEABLE" };
  if (!(await deps.recordEventOnce(ev.source, ev.eventId))) return { result: "DUPLICATE_DELIVERY", eventId: ev.eventId };
  if (ev.type !== "ORDER_ACCEPTED") return { result: "IGNORED_EVENT_TYPE", eventId: ev.eventId, type: ev.type };
  if (!ev.gatimitraOrderRef) return { result: "IGNORED_NOT_GATIMITRA_ORDER", eventId: ev.eventId };
  const order = await deps.resolveOrder(ev.gatimitraOrderRef);
  if (!order) return { result: "IGNORED_NOT_GATIMITRA_ORDER", eventId: ev.eventId };
  return { result: "ACCEPTANCE_FORWARDED", eventId: ev.eventId, acceptance: await deps.acceptOrder(order, ev.source) };
}

/** Constant-time comparison of two hex/base64 strings. */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

export const hmacHex = (secret: string, data: string) => createHmac("sha256", secret).update(data, "utf8").digest("hex");
export const hmacBase64 = (secret: string, data: string) => createHmac("sha256", secret).update(data, "utf8").digest("base64");
