/**
 * Contract tests for third-party order adapters, run against both MOCK adapters (no real partner
 * integration exists). Every future adapter must pass the same suite.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { hmacBase64, hmacHex, processExternalOrderDelivery, type ExternalOrderAdapter, type ExternalOrderDeps, type InboundDelivery } from "./external-order-adapter.js";
import { MOCK_AGGREGATOR_TOLERANCE_MS, mockAggregatorAdapter, mockPosAdapter } from "./mock-adapters.js";

const SECRET = "synthetic-test-secret-not-real";
const NOW = new Date("2026-12-30T10:00:00.000Z");

type Kind = "accepted" | "cancelled";
type Harness = {
  adapter: ExternalOrderAdapter;
  /** A correctly signed delivery for a GatiMitra order ref (or none). */
  delivery(eventId: string, kind: Kind, gmRef: string | null, opts?: { secret?: string; at?: Date }): InboundDelivery;
};

const pos: Harness = {
  adapter: mockPosAdapter,
  delivery(eventId, kind, gmRef, opts = {}) {
    const rawBody = JSON.stringify({ event_id: eventId, event: `order.${kind}`, pos_order_id: `POS-${eventId}`, gm_order_id: gmRef, at: NOW.toISOString() });
    return { rawBody, headers: { "x-mock-pos-signature": hmacHex(opts.secret ?? SECRET, rawBody) }, receivedAt: opts.at ?? NOW };
  },
};
const agg: Harness = {
  adapter: mockAggregatorAdapter,
  delivery(eventId, kind, gmRef, opts = {}) {
    const rawBody = JSON.stringify({ id: eventId, kind: kind === "accepted" ? "ACCEPT" : "CANCEL", data: { order: { ref: gmRef, partner_ref: `AGG-${eventId}` }, time: NOW.toISOString() } });
    const ts = Math.floor(NOW.getTime() / 1000);
    return {
      rawBody,
      headers: { "x-mock-agg-timestamp": String(ts), "x-mock-agg-signature": hmacBase64(opts.secret ?? SECRET, `${ts}.${rawBody}`) },
      receivedAt: opts.at ?? NOW,
    };
  },
};

/** In-memory deps that model the database rules: one record per (source, event), one acceptance per order. */
function fakeDeps() {
  const seen = new Set<string>();
  const accepted = new Map<number, string>();
  const acceptCalls: Array<{ ordersFoodId: number; source: string }> = [];
  const orders: Record<string, { ordersFoodId: number; storeId: number }> = { GMF1001: { ordersFoodId: 1001, storeId: 7 } };
  const deps: ExternalOrderDeps = {
    async recordEventOnce(source, eventId) {
      const k = `${source}\u0000${eventId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    },
    async resolveOrder(ref) {
      return orders[ref] ?? null;
    },
    async acceptOrder(o, source) {
      acceptCalls.push({ ordersFoodId: o.ordersFoodId, source });
      if (accepted.has(o.ordersFoodId)) return "ALREADY_ACCEPTED";
      accepted.set(o.ordersFoodId, source);
      return "ACCEPTED";
    },
  };
  return { deps, acceptCalls, accepted };
}

for (const h of [pos, agg]) {
  describe(`external order adapter contract: ${h.adapter.source}`, () => {
    test("a correctly signed acceptance of a GatiMitra order is forwarded to the normal acceptance path", async () => {
      const f = fakeDeps();
      const out = await processExternalOrderDelivery(h.adapter, h.delivery("e1", "accepted", "GMF1001"), SECRET, f.deps);
      assert.deepEqual(out, { result: "ACCEPTANCE_FORWARDED", eventId: "e1", acceptance: "ACCEPTED" });
      assert.deepEqual(f.acceptCalls, [{ ordersFoodId: 1001, source: h.adapter.source }]);
    });

    test("bad, missing or wrong-secret signatures are rejected before parsing", async () => {
      const f = fakeDeps();
      const good = h.delivery("e2", "accepted", "GMF1001");
      const tampered = { ...good, rawBody: good.rawBody.replace("GMF1001", "GMF9999") };
      const unsigned = { ...good, headers: {} };
      const wrong = h.delivery("e2", "accepted", "GMF1001", { secret: "another-secret" });
      for (const d of [tampered, unsigned, wrong]) {
        assert.deepEqual(await processExternalOrderDelivery(h.adapter, d, SECRET, f.deps), { result: "REJECTED_SIGNATURE" });
      }
      assert.deepEqual(await processExternalOrderDelivery(h.adapter, good, "", f.deps), { result: "REJECTED_SIGNATURE" }, "no secret configured → nothing accepted");
      assert.equal(f.acceptCalls.length, 0);
    });

    test("a redelivered event is processed once", async () => {
      const f = fakeDeps();
      const d = h.delivery("e3", "accepted", "GMF1001");
      await processExternalOrderDelivery(h.adapter, d, SECRET, f.deps);
      assert.deepEqual(await processExternalOrderDelivery(h.adapter, d, SECRET, f.deps), { result: "DUPLICATE_DELIVERY", eventId: "e3" });
      assert.equal(f.acceptCalls.length, 1);
    });

    test("a GatiMitra acceptance plus a partner acceptance is one acceptance (so one automatic KOT)", async () => {
      const f = fakeDeps();
      await f.deps.acceptOrder({ ordersFoodId: 1001, storeId: 7 }, "merchant_app");
      const out = await processExternalOrderDelivery(h.adapter, h.delivery("e4", "accepted", "GMF1001"), SECRET, f.deps);
      assert.deepEqual(out, { result: "ACCEPTANCE_FORWARDED", eventId: "e4", acceptance: "ALREADY_ACCEPTED" });
      assert.equal(f.accepted.get(1001), "merchant_app", "the first acceptance stands");
    });

    test("orders that are not GatiMitra orders, unknown refs and other event types are ignored", async () => {
      const f = fakeDeps();
      assert.equal((await processExternalOrderDelivery(h.adapter, h.delivery("e5", "accepted", null), SECRET, f.deps)).result, "IGNORED_NOT_GATIMITRA_ORDER");
      assert.equal((await processExternalOrderDelivery(h.adapter, h.delivery("e6", "accepted", "GMF404"), SECRET, f.deps)).result, "IGNORED_NOT_GATIMITRA_ORDER");
      assert.equal((await processExternalOrderDelivery(h.adapter, h.delivery("e7", "cancelled", "GMF1001"), SECRET, f.deps)).result, "IGNORED_EVENT_TYPE");
      assert.equal(f.acceptCalls.length, 0);
    });

    test("unparseable bodies with a valid signature are ignored, not crashed on", async () => {
      const f = fakeDeps();
      const d = h.delivery("e8", "accepted", "GMF1001");
      const junk = "not json";
      const signed =
        h === pos
          ? { ...d, rawBody: junk, headers: { "x-mock-pos-signature": hmacHex(SECRET, junk) } }
          : { ...d, rawBody: junk, headers: { "x-mock-agg-timestamp": d.headers["x-mock-agg-timestamp"], "x-mock-agg-signature": hmacBase64(SECRET, `${d.headers["x-mock-agg-timestamp"]}.${junk}`) } };
      assert.deepEqual(await processExternalOrderDelivery(h.adapter, signed, SECRET, f.deps), { result: "IGNORED_UNPARSEABLE" });
    });
  });
}

test("mock aggregator: a delivery outside the timestamp tolerance is rejected (replay window)", async () => {
  const f = fakeDeps();
  const late = new Date(NOW.getTime() + MOCK_AGGREGATOR_TOLERANCE_MS + 1_000);
  assert.deepEqual(await processExternalOrderDelivery(mockAggregatorAdapter, agg.delivery("t1", "accepted", "GMF1001", { at: late }), SECRET, f.deps), { result: "REJECTED_SIGNATURE" });
});
