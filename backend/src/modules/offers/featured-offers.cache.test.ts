/**
 * Shared parts of the home offers carousel (featured-offers.cache.ts) without a
 * database: the SQL client is a fake that answers the version read and counts it.
 *
 * Pins: a burst costs one version read (single flight); the memo window; the kill
 * switch and a missing version table (migration 0667 not applied, also when the
 * error is wrapped as drizzle wraps it, or an earlier copy without `enabled`) give
 * no version, and the table is not re-probed for 60 s; the scope row switched off
 * (the default) or absent gives no version, memoised like a version; other errors
 * are thrown. A shared part is never served at or
 * after its next boundary, never after the TTL, is not cached when already past,
 * costs one load per burst, and callers get copies.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

const NOW = 1_766_300_000_000;

type Answer = string | "missing" | "wrapped-missing" | "no-column" | "no-row" | "boom";

function fakeSql(state: { reads: number; answer: Answer; enabled?: boolean }) {
  const fake: any = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    return {
      then(res: (v: unknown) => unknown, rej: (e: unknown) => unknown) {
        return (async () => {
          if (!text.includes("offer_config_versions")) throw new Error(`unexpected query: ${text.slice(0, 80)}`);
          state.reads += 1;
          await new Promise((r) => setTimeout(r, 5));
          if (state.answer === "missing") throw Object.assign(new Error("relation does not exist"), { code: "42P01" });
          if (state.answer === "wrapped-missing") {
            throw Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("relation does not exist"), { code: "42P01" }) });
          }
          if (state.answer === "no-column") throw Object.assign(new Error('column "enabled" does not exist'), { code: "42703" });
          if (state.answer === "boom") throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
          if (state.answer === "no-row") return [];
          return [{ ms: state.answer, enabled: state.enabled ?? true }];
        })().then(res, rej);
      },
    };
  };
  return fake;
}

test("featured offers version: single flight, memo window, kill switch, missing table, errors", async (t) => {
  const state: { reads: number; answer: string; enabled?: boolean } = { reads: 0, answer: "1000" };
  t.mock.module("../../db/client.js", { namedExports: { getSql: () => fakeSql(state as any) } });
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  delete process.env.FEATURED_OFFERS_CACHE;
  delete process.env.FEATURED_OFFERS_VERSION_MEMO_MS; // default 2 s
  const F = await import(`./featured-offers.cache.js?unit=${Math.random()}`);
  F.__resetFeaturedOffersCacheForTests();
  t.mock.timers.enable({ apis: ["Date"], now: NOW });

  const burst = await Promise.all(Array.from({ length: 6 }, () => F.readFeaturedOffersVersion()));
  assert.deepEqual(burst, Array(6).fill("1000"));
  assert.equal(state.reads, 1, "one read for the burst");

  state.answer = "1001";
  t.mock.timers.tick(1_999);
  assert.equal(await F.readFeaturedOffersVersion(), "1000", "inside the memo window");
  assert.equal(state.reads, 1);
  t.mock.timers.tick(1);
  assert.equal(await F.readFeaturedOffersVersion(), "1001", "after the window: re-read");
  assert.equal(state.reads, 2);

  process.env.FEATURED_OFFERS_CACHE = "off";
  assert.equal(await F.readFeaturedOffersVersion(), null, "kill switch: no version, nothing shared");
  assert.equal(state.reads, 2, "kill switch reads nothing");
  delete process.env.FEATURED_OFFERS_CACHE;

  for (const missing of ["missing", "wrapped-missing", "no-column"]) {
    F.__resetFeaturedOffersCacheForTests();
    state.reads = 0;
    state.answer = missing;
    assert.equal(await F.readFeaturedOffersVersion(), null, `${missing}: no version`);
    t.mock.timers.tick(59_999);
    assert.equal(await F.readFeaturedOffersVersion(), null);
    assert.equal(state.reads, 1, `${missing}: not re-probed within 60 s`);
    state.answer = "2000";
    t.mock.timers.tick(1);
    assert.equal(await F.readFeaturedOffersVersion(), "2000", `${missing}: re-probed after 60 s`);
    assert.equal(state.reads, 2);
  }

  // The switch (offer_config_versions.enabled, default false): off is "no version", read
  // once per memo window like a version; on again gives the (moved) version.
  F.__resetFeaturedOffersCacheForTests();
  state.reads = 0;
  state.answer = "2500";
  state.enabled = false;
  const off = await Promise.all(Array.from({ length: 4 }, () => F.readFeaturedOffersVersion()));
  assert.deepEqual(off, Array(4).fill(null), "switched off: nothing shared");
  assert.equal(state.reads, 1, "one read for the burst while off");
  t.mock.timers.tick(1_999);
  assert.equal(await F.readFeaturedOffersVersion(), null);
  assert.equal(state.reads, 1, "off is memoised for the window");
  state.enabled = true;
  state.answer = "2501";
  t.mock.timers.tick(1);
  assert.equal(await F.readFeaturedOffersVersion(), "2501", "switched on: the version, after the window");
  assert.equal(state.reads, 2);
  F.__resetFeaturedOffersCacheForTests();
  state.answer = "no-row";
  assert.equal(await F.readFeaturedOffersVersion(), null, "no scope row: nothing shared");

  F.__resetFeaturedOffersCacheForTests();
  state.answer = "boom";
  await assert.rejects(() => F.readFeaturedOffersVersion(), /connection reset/, "other errors are not swallowed");
  state.answer = "3000";
  assert.equal(await F.readFeaturedOffersVersion(), "3000", "a failed read is not memoised");
});

test("featured offers shared part: expires at its boundary, the TTL bounds it, past values are not kept, copies, single flight", async (t) => {
  const state = { reads: 0, answer: "1" };
  t.mock.module("../../db/client.js", { namedExports: { getSql: () => fakeSql(state) } });
  for (const k of Object.keys(process.env)) if (k.startsWith("REDIS_")) delete process.env[k];
  delete process.env.FEATURED_OFFERS_CACHE_TTL_MS; // default 60 s
  const F = await import(`./featured-offers.cache.js?unit=${Math.random()}`);
  const R = await import("@gatimitra/redis");
  F.__resetFeaturedOffersCacheForTests();
  await R.invalidateL1Prefix("featured:");
  t.mock.timers.enable({ apis: ["Date"], now: NOW });

  let loads = 0;
  const loader = (nextChangeAt: (now: number) => number | null) => async () => {
    loads += 1;
    await new Promise((r) => setTimeout(r, 5));
    return { value: { n: loads, list: [1, 2] }, nextChangeAt: nextChangeAt(Date.now()) };
  };

  // Boundary 5 s ahead: served until 1 ms before it, reloaded at it.
  const atBoundary = loader((now) => now + 5_000);
  const burst = await Promise.all(Array.from({ length: 5 }, () => F.getSharedFeaturedPart("b:1", atBoundary)));
  assert.equal(loads, 1, "one load for the burst");
  assert.ok(burst.every((x: any) => x.value.n === 1));
  (burst[0] as any).value.list.push(99);
  t.mock.timers.tick(4_999);
  const before = await F.getSharedFeaturedPart("b:1", atBoundary);
  assert.equal(before.value.n, 1);
  assert.deepEqual(before.value.list, [1, 2], "callers get copies");
  t.mock.timers.tick(1);
  assert.equal((await F.getSharedFeaturedPart("b:1", atBoundary)).value.n, 2, "reloaded at the boundary");

  // No boundary: the TTL (60 s) bounds it.
  loads = 0;
  const noBoundary = loader(() => null);
  await F.getSharedFeaturedPart("t:1", noBoundary);
  t.mock.timers.tick(59_999);
  await F.getSharedFeaturedPart("t:1", noBoundary);
  assert.equal(loads, 1, "inside the TTL");
  t.mock.timers.tick(1);
  await F.getSharedFeaturedPart("t:1", noBoundary);
  assert.equal(loads, 2, "after the TTL");

  // A boundary beyond the TTL never extends it.
  loads = 0;
  const far = loader((now) => now + 3_600_000);
  await F.getSharedFeaturedPart("f:1", far);
  t.mock.timers.tick(60_000);
  await F.getSharedFeaturedPart("f:1", far);
  assert.equal(loads, 2, "TTL wins over a later boundary");

  // Already past when loaded: answered, never kept.
  loads = 0;
  const past = loader((now) => now);
  await F.getSharedFeaturedPart("p:1", past);
  await F.getSharedFeaturedPart("p:1", past);
  assert.equal(loads, 2, "a value past its boundary is not cached");

  assert.equal(F.nextBoundary(100, [50, 100, null, undefined, Number.NaN, 300, 150]), 150, "earliest instant strictly after now");
  assert.equal(F.nextBoundary(100, [10, 100]), null);
  const h = F.keyHash({ a: 1, b: [2, "x y"] });
  assert.match(h, /^[0-9a-f]{24}$/, "no whitespace, bounded");
  assert.equal(h, F.keyHash({ a: 1, b: [2, "x y"] }));
  assert.notEqual(h, F.keyHash({ a: 1, b: [2, "x z"] }));
});
