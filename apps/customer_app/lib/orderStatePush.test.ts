import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIRM_REFETCH_DELAYS_MS,
  ORDER_STATE_EVENT,
  createCoalescedRunner,
  createOrderStateHintGate,
  isPushHealthy,
  needsConfirmRefetch,
  parseOrderStateEvent,
  pushHealthChangeActions,
  socketOpenActions,
} from "./orderStatePush";

const ev = (version: number, extra: Record<string, unknown> = {}) => ({
  type: ORDER_STATE_EVENT,
  v: 1,
  orderId: "GM1001",
  formattedOrderId: "GMF-1001",
  version,
  status: "ACCEPTED",
  ...extra,
});

test("parse accepts only well-formed order-state events", () => {
  assert.deepEqual(parseOrderStateEvent(ev(5)), {
    orderId: "GM1001",
    formattedOrderId: "GMF-1001",
    version: 5,
    status: "ACCEPTED",
  });
  assert.equal(parseOrderStateEvent({ ...ev(5), type: "status_changed" }), null);
  assert.equal(parseOrderStateEvent({ ...ev(5), orderId: "" }), null);
  assert.equal(parseOrderStateEvent({ ...ev(5), orderId: "GM 1" }), null);
  assert.equal(parseOrderStateEvent({ ...ev(0) }), null);
  assert.equal(parseOrderStateEvent({ ...ev(Number.NaN) }), null);
  assert.equal(parseOrderStateEvent(null), null);
  assert.equal(parseOrderStateEvent("x"), null);
  // A malformed status never reaches the app; the event still triggers a refetch.
  assert.equal(parseOrderStateEvent(ev(6, { status: "<b>x</b>" }))?.status, null);
});

test("gate: duplicate and delayed events are dropped, per order and across id aliases", () => {
  const gate = createOrderStateHintGate();
  const e = (version: number, extra: Record<string, unknown> = {}) => parseOrderStateEvent(ev(version, extra))!;
  assert.equal(gate.accept(e(10)), true);
  assert.equal(gate.accept(e(10)), false, "duplicate");
  assert.equal(gate.accept(e(9)), false, "delayed (older)");
  // The same event arriving under the formatted id only is still the same order.
  assert.equal(gate.accept(e(10, { orderId: "GMF-1001", formattedOrderId: null })), false);
  assert.equal(gate.accept(e(11, { orderId: "gmf-1001", formattedOrderId: null })), true, "newer, alias, lower case");
  assert.equal(gate.accept(e(10)), false, "older than the alias' newest");
  // Another order is independent.
  assert.equal(gate.accept(e(1, { orderId: "GM2002", formattedOrderId: null })), true);
  // Only the aliases an event names move forward; a later event naming both uses the newest.
  assert.equal(gate.lastVersion("GMF-1001"), 11);
  assert.equal(gate.lastVersion("GM1001"), 10);
});

test("gate memory is bounded", () => {
  const gate = createOrderStateHintGate(3);
  for (let i = 0; i < 10; i++) gate.accept(parseOrderStateEvent(ev(1, { orderId: `GM${i}0`, formattedOrderId: null }))!);
  assert.equal(gate.size(), 3);
});

test("coalescer: a burst of hints costs one run plus exactly one follow-up", async () => {
  const runs: string[] = [];
  const release = new Map<string, () => void>();
  const runner = createCoalescedRunner(
    (key) =>
      new Promise<void>((resolve) => {
        runs.push(key);
        release.set(key, resolve);
      }),
    { minGapMs: 0 },
  );
  runner.request("A");
  for (let i = 0; i < 5; i++) runner.request("A");
  runner.request("B");
  assert.deepEqual(runs, ["A", "B"]);
  release.get("A")!();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(runs, ["A", "B", "A"], "one follow-up for the hints that arrived in flight");
});

test("coalescer: consecutive hints for one order are spaced by the minimum gap", async () => {
  let t = 1_000;
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const runs: number[] = [];
  const runner = createCoalescedRunner(
    async () => {
      runs.push(t);
    },
    { minGapMs: 750, now: () => t, schedule: (fn, ms) => scheduled.push({ fn, ms }) },
  );
  runner.request("A");
  await new Promise((r) => setTimeout(r, 0));
  t = 1_200;
  runner.request("A");
  runner.request("A");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0]!.ms, 550);
  t = 1_750;
  scheduled[0]!.fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(runs, [1_000, 1_750]);
});

test("confirm refetch only while the snapshot is behind the announced state", () => {
  const rank = (s: string | null | undefined) =>
    ({ ACCEPTED: 1, PREPARING: 2, OUT_FOR_DELIVERY: 5, DELIVERED: 7, CANCELLED: 99 })[String(s)] ?? -1;
  assert.equal(needsConfirmRefetch("DELIVERED", "OUT_FOR_DELIVERY", rank), true);
  assert.equal(needsConfirmRefetch("DELIVERED", "DELIVERED", rank), false);
  assert.equal(needsConfirmRefetch("ACCEPTED", "PREPARING", rank), false, "snapshot already ahead");
  assert.equal(needsConfirmRefetch(null, "ACCEPTED", rank), false);
  assert.equal(needsConfirmRefetch("SOMETHING_NEW", "ACCEPTED", rank), false, "unknown status: one refetch only");
  assert.equal(needsConfirmRefetch("CANCELLED", null, rank), true, "failed refetch counts as behind");
  assert.ok(CONFIRM_REFETCH_DELAYS_MS.length <= 3, "bounded retries");
});

test("push is healthy only with socket, ticket feature, gateway feature and customer channel", () => {
  const ok = {
    socketOpen: true,
    ticketFeatures: ["order-state-v1"],
    gatewayFeatures: ["order-state-v1"],
    subscribedChannels: ["customer:7", "order:GM1"],
  };
  assert.equal(isPushHealthy(ok), true);
  assert.equal(isPushHealthy({ ...ok, socketOpen: false }), false, "socket down");
  assert.equal(isPushHealthy({ ...ok, ticketFeatures: [] }), false, "backend push off (kill switch)");
  assert.equal(isPushHealthy({ ...ok, gatewayFeatures: undefined }), false, "older gateway without customer:*");
  assert.equal(isPushHealthy({ ...ok, subscribedChannels: ["order:GM1"] }), false, "no customer channel");
});

test("socket (re)open always reconciles order status", () => {
  assert.deepEqual(socketOpenActions(true), { reconcileStatus: true, refreshEta: true, fetchLocation: false });
  assert.deepEqual(socketOpenActions(false), { reconcileStatus: true, refreshEta: false, fetchLocation: true });
});

test("losing push in the foreground re-plans the poll and fetches at once", () => {
  assert.deepEqual(pushHealthChangeActions(true, false, true), { reschedule: true, catchUpFetch: true });
  assert.deepEqual(pushHealthChangeActions(true, false, false), { reschedule: true, catchUpFetch: false });
  assert.deepEqual(pushHealthChangeActions(false, true, true), { reschedule: true, catchUpFetch: false });
  assert.deepEqual(pushHealthChangeActions(true, true, true), { reschedule: false, catchUpFetch: false });
});
