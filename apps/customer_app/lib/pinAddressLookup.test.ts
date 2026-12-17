import { describe, it, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createPinAddressLookup } from "./pinAddressLookup";

type Result = { name: string } | null;
const A = { latitude: 24.88671, longitude: 85.54286 };
const B = { latitude: 24.9, longitude: 85.56 };
const C = { latitude: 24.95, longitude: 85.6 };
const SEA = { latitude: 5.5, longitude: 85.54286 };

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  mock.timers.tick(ms);
  await flush();
};

function setup(answer: (lat: number, lng: number) => Promise<Result> | Result) {
  const calls: number[] = [];
  const log: string[] = [];
  const lookup = createPinAddressLookup<Result>({
    lookup: async (lat, lng) => {
      calls.push(lat);
      return answer(lat, lng);
    },
    isUnresolved: (r) => r == null,
    onBusy: (b) => log.push(b ? "busy" : "idle"),
    onResolved: (r) => log.push(`ok:${r!.name}`),
    onUnresolved: () => log.push("none"),
  });
  return { calls, log, lookup };
}

describe("createPinAddressLookup", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());

  it("does not loop when there is no address and the map keeps settling on the same pin", async () => {
    const { calls, log, lookup } = setup(() => null);
    lookup.seed(A);
    // The recorded bug: every lookup toggled the panel, resized the map, and settled it again.
    for (let i = 0; i < 300; i++) {
      lookup.settle(SEA);
      await advance(200);
    }
    assert.equal(calls.length, 3, "one question and two retries in 60 s, not one every 0.65 s");
    assert.deepEqual(log, ["busy", "none", "idle"]);
  });

  it("shows the loading state once, then fills the address in from a quiet retry", async () => {
    let n = 0;
    const { log, lookup } = setup(() => (++n < 2 ? null : { name: "Nawada" }));
    lookup.settle(A);
    await advance(250);
    assert.deepEqual(log, ["busy", "none", "idle"]);
    await advance(1_500);
    assert.deepEqual(log, ["busy", "none", "idle", "ok:Nawada"]);
    assert.equal(lookup.matches(A), true);
  });

  it("a thrown lookup counts as no answer", async () => {
    const { log, lookup } = setup(async () => {
      throw new Error("offline");
    });
    lookup.settle(A);
    await advance(250);
    assert.deepEqual(log, ["busy", "none", "idle"]);
  });

  it("keeps the newest pin when an older answer arrives late", async () => {
    const waiting = new Map<number, (r: Result) => void>();
    const { log, lookup } = setup((lat) => new Promise<Result>((res) => waiting.set(lat, res)));
    lookup.settle(B);
    await advance(250);
    lookup.settle(C);
    await advance(250);
    waiting.get(C.latitude)!({ name: "C" });
    await flush();
    waiting.get(B.latitude)!({ name: "B" });
    await flush();
    assert.deepEqual(log, ["busy", "ok:C", "idle"]);
    assert.equal(lookup.matches(C), true);
    assert.equal(lookup.matches(B), false);
  });

  it("asks once for a burst of settles and skips a pin that is already answered", async () => {
    const { calls, lookup } = setup(() => ({ name: "x" }));
    lookup.seed(A);
    lookup.settle(A);
    lookup.settle({ latitude: A.latitude + 0.0001, longitude: A.longitude });
    await advance(1_000);
    assert.equal(calls.length, 0, "within 25 m of the known address");
    lookup.settle(C);
    await advance(100);
    lookup.settle(B);
    await advance(100);
    lookup.settle(B);
    await advance(400);
    assert.deepEqual(calls, [B.latitude]);
  });

  it("drops the question when the pin goes straight back", async () => {
    const { calls, log, lookup } = setup(() => ({ name: "x" }));
    lookup.seed(A);
    lookup.settle(B);
    await advance(100);
    lookup.settle(A);
    await advance(2_000);
    assert.equal(calls.length, 0);
    assert.deepEqual(log, []);
    assert.equal(lookup.matches(A), true);
  });

  it("asks again for a known pin after the screen was told another one has no address", async () => {
    const { calls, log, lookup } = setup((lat) => (lat === A.latitude ? { name: "A" } : null));
    lookup.seed(A);
    lookup.settle(SEA);
    await advance(250);
    lookup.settle(A);
    await advance(10_000);
    assert.deepEqual(calls, [SEA.latitude, A.latitude]);
    assert.equal(log.at(-2), "ok:A");
    assert.equal(lookup.matches(A), true);
  });

  it("does nothing after dispose", async () => {
    const { calls, log, lookup } = setup(() => null);
    lookup.settle(A);
    lookup.dispose();
    await advance(10_000);
    lookup.settle(B);
    await advance(10_000);
    assert.equal(calls.length, 0);
    assert.deepEqual(log, []);
  });
});
