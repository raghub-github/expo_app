/**
 * W10-01 customer order-state hints (unit; no database, no Redis: owner lookup and publish are
 * injected).
 */
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  CUSTOMER_ORDER_STATE_EVENT,
  DUPLICATE_HINT_WINDOW_MS,
  ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE,
  buildOrderStateHint,
  clearOrderOwnerCacheForTests,
  customerChannel,
  isDuplicateHint,
  nextOrderStateVersion,
  publishCustomerOrderStateHint,
  resolveOrderOwner,
  type OrderOwner,
} from "./customer-order-state.js";

const OWNER: OrderOwner = { customerPk: 42, orderIdText: "GM100", formattedOrderId: "GMF-100" };

function deps() {
  const published: Array<{ channel: string; payload: Record<string, unknown> }> = [];
  let loads = 0;
  return {
    published,
    loads: () => loads,
    d: {
      loadOwner: async (ref: string) => {
        loads += 1;
        return ref === "GM100" || ref === "GMF-100" || ref === "7" ? OWNER : null;
      },
      publishFn: async (channel: string, payload: unknown) => {
        published.push({ channel, payload: payload as Record<string, unknown> });
      },
    },
  };
}

beforeEach(() => {
  clearOrderOwnerCacheForTests();
  delete process.env.CUSTOMER_ORDER_STATE_PUSH;
  delete process.env.CUSTOMER_ORDER_OWNER_CACHE;
});

test("versions strictly increase even within one millisecond or with a clock step back", () => {
  const a = nextOrderStateVersion(1_000);
  const b = nextOrderStateVersion(1_000);
  const c = nextOrderStateVersion(900);
  const d = nextOrderStateVersion(5_000);
  assert.ok(a < b && b < c && c < d, `${a} ${b} ${c} ${d}`);
  assert.equal(d, 5_000);
});

test("the hint goes to the owner's customer channel and carries no personal data", async () => {
  const t = deps();
  const ev = await publishCustomerOrderStateHint({ orderRef: "GM100", status: "accepted", source: "merchant" }, t.d);
  assert.ok(ev);
  assert.equal(t.published.length, 1);
  assert.equal(t.published[0]!.channel, "customer:42");
  assert.equal(customerChannel(42), "customer:42");
  assert.deepEqual(Object.keys(t.published[0]!.payload).sort(), [
    "at",
    "formattedOrderId",
    "orderId",
    "source",
    "status",
    "type",
    "v",
    "version",
  ]);
  assert.equal(ev.type, CUSTOMER_ORDER_STATE_EVENT);
  assert.equal(ev.orderId, "GM100");
  assert.equal(ev.formattedOrderId, "GMF-100");
  assert.equal(ev.status, "ACCEPTED");
  assert.equal(ev.source, "merchant");
});

test("status and source are sanitised (never free text)", () => {
  const ev = buildOrderStateHint(OWNER, "Rider Ravi +91 98…", "Some Source!", 1);
  assert.equal(ev.status, null);
  assert.equal(ev.source, null);
});

test("unknown order, failing publish and kill switch: nothing sent, never throws", async () => {
  const t = deps();
  assert.equal(await publishCustomerOrderStateHint({ orderRef: "NOPE" }, t.d), null);
  assert.equal(await publishCustomerOrderStateHint({ orderRef: null }, t.d), null);
  assert.equal(
    await publishCustomerOrderStateHint(
      { orderRef: "GM100" },
      { ...t.d, publishFn: async () => Promise.reject(new Error("redis down")) },
    ),
    null,
  );
  clearOrderOwnerCacheForTests(); // otherwise the owner cached just above answers without the database
  assert.equal(
    await publishCustomerOrderStateHint(
      { orderRef: "GM100" },
      { ...t.d, loadOwner: async () => Promise.reject(new Error("db down")) },
    ),
    null,
  );
  process.env.CUSTOMER_ORDER_STATE_PUSH = "off";
  assert.equal(await publishCustomerOrderStateHint({ orderRef: "GM100", status: "ACCEPTED" }, t.d), null);
  assert.equal(t.published.length, 0);
});

test("owner lookups are cached across id aliases; kill switch reads every time", async () => {
  const t = deps();
  await resolveOrderOwner("GM100", t.d.loadOwner);
  await resolveOrderOwner("GM100", t.d.loadOwner);
  await resolveOrderOwner("GMF-100", t.d.loadOwner);
  assert.equal(t.loads(), 1);
  process.env.CUSTOMER_ORDER_OWNER_CACHE = "off";
  await resolveOrderOwner("GM100", t.d.loadOwner);
  await resolveOrderOwner("GM100", t.d.loadOwner);
  assert.equal(t.loads(), 3);
});

test("dedupe applies only when asked (alias double-publish), never to post-commit hints", async () => {
  const t = deps();
  await publishCustomerOrderStateHint({ orderRef: "GM100", status: "ACCEPTED", dedupe: true }, t.d);
  await publishCustomerOrderStateHint({ orderRef: "GMF-100", status: "ACCEPTED", dedupe: true }, t.d);
  assert.equal(t.published.length, 1, "the alias repeat inside the window is dropped");
  await publishCustomerOrderStateHint({ orderRef: "GM100", status: "ACCEPTED" }, t.d);
  assert.equal(t.published.length, 2, "an explicit post-commit hint is always sent");
  await publishCustomerOrderStateHint({ orderRef: "GM100", status: "PREPARING", dedupe: true }, t.d);
  assert.equal(t.published.length, 3, "a different status is a different transition");
  const versions = t.published.map((p) => Number(p.payload.version));
  assert.deepEqual([...versions].sort((a, b) => a - b), versions, "versions increase in publish order");
});

test("duplicate window expires", () => {
  assert.equal(isDuplicateHint("GMX", "A", 10_000), false);
  assert.equal(isDuplicateHint("GMX", "A", 10_000 + DUPLICATE_HINT_WINDOW_MS - 1), true);
  assert.equal(isDuplicateHint("GMX", "A", 10_000 + DUPLICATE_HINT_WINDOW_MS + 5), false);
});

test("only state-changing order events are forwarded as customer hints", () => {
  for (const t of ["status_changed", "rider_assigned", "force_assignment_completed", "tracking.autocancel.v1", "ride_fare_paid"]) {
    assert.ok(ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE.has(t), t);
  }
  for (const t of ["rider.location.updated.v1", "eta.updated.v1", "partner_chat_message", "tracking.event.v1", "tracking.warning.v1"]) {
    assert.ok(!ORDER_EVENT_TYPES_THAT_CHANGE_CUSTOMER_STATE.has(t), t);
  }
});
