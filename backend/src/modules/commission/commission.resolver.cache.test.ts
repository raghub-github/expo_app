/**
 * Commission resolver: priority chain, cache behaviour and validity bounds.
 * No database and no Redis: getSql is a fake tagged template that answers by
 * query shape and counts round trips.
 */
import { afterEach, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

delete process.env.REDIS_URL; // never reach a real Redis from a unit test
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = "postgres://user:password@localhost:5432/testdb";

type Row = Record<string, unknown>;
const db: {
  manual: Row[];
  sub: Row[];
  promo: Row[];
  defaultPct: string | null;
  queries: number;
  failWith: { code: string } | null;
  /** cache_versions('commission'); null → table missing (42P01). */
  version: string | null;
  versionReads: number;
  /** Next scheduled rule start for the store. */
  next: Date | null;
} = { manual: [], sub: [], promo: [], defaultPct: "18", queries: 0, failWith: null, version: "1", versionReads: 0, next: null };

/** `queries` counts only the priority-chain round trips; version / next-rule reads are counted apart. */
function fakeSql(strings: TemplateStringsArray | unknown[]): Promise<Row[]> {
  if (!Array.isArray((strings as TemplateStringsArray).raw)) return strings as never; // sql(list) helper
  const text = (strings as TemplateStringsArray).join("?");
  if (text.includes("cache_versions")) {
    db.versionReads += 1;
    if (db.version === null) return Promise.reject(Object.assign(new Error("relation does not exist"), { code: "42P01" }));
    return Promise.resolve(text.includes(" IN ") ? [{ scope: "commission", v: db.version }] : [{ v: db.version }]);
  }
  if (text.includes("MIN(effective_from)")) return Promise.resolve([{ next: db.next }]);
  db.queries += 1;
  if (db.failWith && text.includes("merchant_store_commission_rules")) return Promise.reject(db.failWith);
  if (text.includes("'MANUAL_OVERRIDE'")) return Promise.resolve(db.manual);
  if (text.includes("merchant_subscriptions")) return Promise.resolve(db.sub);
  if (text.includes("'PROMOTIONAL'")) return Promise.resolve(db.promo);
  if (text.includes("store_onboarding_commission_config")) return Promise.resolve([{ pct: db.defaultPct }]);
  return Promise.reject(new Error(`unexpected query: ${text.slice(0, 80)}`));
}

let resolver: typeof import("./commission.resolver.js");
let cache: typeof import("./commission.cache.js");
let redisPkg: typeof import("@gatimitra/redis");

before(async () => {
  const realDb = await import("../../db/client.js");
  mock.module("../../db/client.js", { namedExports: { ...realDb, getSql: () => fakeSql } });
  resolver = await import("./commission.resolver.js");
  cache = await import("./commission.cache.js");
  redisPkg = await import("@gatimitra/redis");
});

let nextStore = 1000;
let storeId = 0;
beforeEach(() => {
  storeId = ++nextStore; // fresh cache key per test
  db.manual = [];
  db.sub = [];
  db.promo = [];
  db.defaultPct = "18";
  db.queries = 0;
  db.failWith = null;
  db.version = "1";
  db.versionReads = 0;
  db.next = null;
});
afterEach(() => {
  delete process.env.REDIS_CACHE_ENABLED;
});

const future = (ms: number) => new Date(Date.now() + ms);

test("priority: manual override beats subscription, promotion and default", async () => {
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  db.sub = [{ sub_id: 3, plan_id: 2, plan_name: "Gold", commission_percent_override: "5", expiry_date: null }];
  db.promo = [{ id: 8, commission_value: "4", effective_to: null }];
  const r = await resolver.resolveStoreCommission(storeId);
  assert.equal(r.percent, 9.5);
  assert.equal(r.sourceKind, "STORE_OVERRIDE");
  assert.equal(r.sourceRuleId, 7);
  assert.equal(db.queries, 1, "stops at the first match");
});

test("priority: subscription, then promotion, then the global default", async () => {
  db.sub = [{ sub_id: 3, plan_id: 2, plan_name: "Gold", commission_percent_override: "5", expiry_date: null }];
  db.promo = [{ id: 8, commission_value: "4", effective_to: null }];
  const a = await resolver.resolveStoreCommission(storeId);
  assert.deepEqual([a.sourceKind, a.percent, a.sourceLabel, a.sourcePlanId, a.sourceSubscriptionId], ["SUBSCRIPTION", 5, "Gold subscription", 2, 3]);

  storeId = ++nextStore;
  db.sub = [];
  const b = await resolver.resolveStoreCommission(storeId);
  assert.deepEqual([b.sourceKind, b.percent], ["PROMOTIONAL", 4]);

  storeId = ++nextStore;
  db.promo = [];
  const c = await resolver.resolveStoreCommission(storeId);
  assert.deepEqual([c.sourceKind, c.percent, c.validUntil], ["DEFAULT", 18, null]);
});

test("the default falls back to 15 % when the row is missing or out of range", async () => {
  db.defaultPct = null;
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 15);
  storeId = ++nextStore;
  db.defaultPct = "100";
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 15);
});

test("a missing rules schema (42703) degrades to the default instead of failing", async () => {
  db.failWith = { code: "42703" };
  const r = await resolver.resolveStoreCommission(storeId);
  assert.equal(r.sourceKind, "DEFAULT");
});

test("other database errors propagate and are not cached", async () => {
  db.failWith = { code: "57014" };
  await assert.rejects(resolver.resolveStoreCommission(storeId));
  db.failWith = null;
  const r = await resolver.resolveStoreCommission(storeId);
  assert.equal(r.sourceKind, "DEFAULT");
});

test("second resolve is served from cache (no queries); concurrent misses share one resolution", async () => {
  const all = await Promise.all(Array.from({ length: 25 }, () => resolver.resolveStoreCommission(storeId)));
  assert.equal(db.queries, 4, "one resolution: manual, subscription, promotion, default");
  assert.ok(all.every((r) => r.percent === 18));
  await resolver.resolveStoreCommission(storeId);
  assert.equal(db.queries, 4);
});

test("a cached override expires exactly at its effective_to, not 30 s later", async () => {
  db.manual = [{ id: 7, commission_value: "9", effective_to: future(80) }];
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 9);
  db.manual = []; // the rule has ended
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 9, "still valid: cached");
  await new Promise((r) => setTimeout(r, 120));
  const after = await resolver.resolveStoreCommission(storeId);
  assert.equal(after.sourceKind, "DEFAULT");
});

test("invalidateStoreCommission makes the next resolve read the database", async () => {
  await resolver.resolveStoreCommission(storeId);
  db.manual = [{ id: 9, commission_value: "7", effective_to: null }];
  resolver.invalidateStoreCommission(storeId);
  await new Promise((r) => setImmediate(r));
  const r = await resolver.resolveStoreCommission(storeId);
  assert.equal(r.percent, 7);
});

test("invalidateAll drops every store", async () => {
  const other = ++nextStore;
  await resolver.resolveStoreCommission(storeId);
  await resolver.resolveStoreCommission(other);
  db.defaultPct = "12";
  await cache.invalidateAll();
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 12);
  assert.equal((await resolver.resolveStoreCommission(other)).percent, 12);
});

test("bypassCache resolves from the database and leaves the cache alone", async () => {
  await resolver.resolveStoreCommission(storeId); // cached 18
  db.defaultPct = "11";
  assert.equal((await resolver.resolveStoreCommission(storeId, { bypassCache: true })).percent, 11);
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 18, "cache untouched");
});

test("the cache uses no Redis unless L2 is enabled", async () => {
  const before = redisPkg.getRedisStats().commands;
  await resolver.resolveStoreCommission(storeId);
  await resolver.resolveStoreCommission(storeId);
  const after = redisPkg.getRedisStats().commands;
  assert.deepEqual(after, before, "no Redis command attempted");
});

/* ─── versioned entries (migration 0661) ───────────────────────────────── */

test("authoritative: same version → cached entry, one version read, no resolution queries", async () => {
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  await resolver.resolveStoreCommission(storeId); // warm (display)
  db.queries = 0;
  db.versionReads = 0;
  const r = await resolver.resolveStoreCommission(storeId, { authoritative: true });
  assert.equal(r.percent, 9.5);
  assert.equal(db.queries, 0);
  assert.equal(db.versionReads, 1);
});

test("authoritative: a version bump (dashboard write) re-resolves at once; display keeps the old value until the poll", async () => {
  const versions = await import("../../lib/cache-versions.js");
  versions.__resetCacheVersionsForTests();
  cache.registerCommissionVersionListener();
  await versions.pollCacheVersionsOnce(["commission"]); // instance has seen v1
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 9.5);

  db.manual = [{ id: 8, commission_value: "12", effective_to: null }]; // another app changed the rule
  db.version = "2"; // its trigger bumped the counter
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 9.5, "display: cached until the poll");
  assert.equal((await resolver.resolveStoreCommission(storeId, { authoritative: true })).percent, 12, "money path: never the superseded rule");

  const other = ++nextStore;
  db.manual = [{ id: 9, commission_value: "11", effective_to: null }];
  const otherBefore = await resolver.resolveStoreCommission(other);
  assert.equal(otherBefore.percent, 11);
  db.manual = [{ id: 10, commission_value: "13", effective_to: null }];
  db.version = "3";
  await versions.pollCacheVersionsOnce(["commission"]); // the poller sees v3 → listener drops every entry
  await new Promise((r) => setImmediate(r));
  assert.equal((await resolver.resolveStoreCommission(other)).percent, 13, "display: fresh after the poll");
  versions.__resetCacheVersionsForTests();
});

test("authoritative without versioning (table missing) always reads the database", async () => {
  db.version = null;
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  await resolver.resolveStoreCommission(storeId, { authoritative: true });
  db.manual = [{ id: 8, commission_value: "12", effective_to: null }];
  db.queries = 0;
  const r = await resolver.resolveStoreCommission(storeId, { authoritative: true });
  assert.equal(r.percent, 12);
  assert.equal(db.queries, 1, "resolved from the database, not the cache");
  const versions = await import("../../lib/cache-versions.js");
  versions.__resetCacheVersionsForTests();
});

test("a scheduled rule starting later ends the cached entry then (no write, no version bump)", async () => {
  db.defaultPct = "18";
  db.next = future(120);
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 18);
  db.promo = [{ id: 30, commission_value: "6", effective_to: null }]; // the promotion has started
  db.next = null;
  await new Promise((r) => setTimeout(r, 160));
  assert.equal((await resolver.resolveStoreCommission(storeId)).percent, 6, "display");
  assert.equal((await resolver.resolveStoreCommission(storeId, { authoritative: true })).percent, 6, "money path");
});

test("authoritative re-resolves an entry within 1 s of its own end (clock-skew margin)", async () => {
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: future(600) }];
  await resolver.resolveStoreCommission(storeId);
  db.manual = [];
  db.queries = 0;
  const r = await resolver.resolveStoreCommission(storeId, { authoritative: true });
  assert.equal(r.sourceKind, "DEFAULT");
  assert.ok(db.queries >= 1);
});

test("display: an entry older than the counter this instance has seen is refreshed once", async () => {
  const versions = await import("../../lib/cache-versions.js");
  versions.__resetCacheVersionsForTests();
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  await resolver.resolveStoreCommission(storeId); // entry v1
  db.manual = [{ id: 8, commission_value: "12", effective_to: null }];
  db.version = "2";
  await versions.pollCacheVersionsOnce(["commission"]); // seen v2 (no listener registered here)
  const results = await Promise.all(Array.from({ length: 20 }, () => resolver.resolveStoreCommission(storeId)));
  assert.ok(results.every((r) => r.percent === 12));
  versions.__resetCacheVersionsForTests();
});

test("authoritative: the version comparison alone catches a superseded entry (no listener, e.g. a Redis copy)", async () => {
  const versions = await import("../../lib/cache-versions.js");
  versions.__resetCacheVersionsForTests(); // no listener registered
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: null }];
  await resolver.resolveStoreCommission(storeId);
  db.manual = [{ id: 8, commission_value: "12", effective_to: null }];
  db.version = "2";
  assert.equal((await resolver.resolveStoreCommission(storeId, { authoritative: true })).percent, 12);
  versions.__resetCacheVersionsForTests();
});

test("timestamps as strings (how the shared client really returns them) resolve, they do not throw", async () => {
  // drizzle() switches the shared postgres.js client to raw timestamp strings.
  db.manual = [{ id: 7, commission_value: "9.5", effective_to: "2099-01-01 00:00:00+00" }];
  const r = await resolver.resolveStoreCommission(storeId, { bypassCache: true });
  assert.equal(r.validUntil, "2099-01-01T00:00:00.000Z");
  const other = ++nextStore;
  storeId = other;
  db.manual = [];
  db.sub = [{ sub_id: 3, plan_id: 2, plan_name: "Gold", commission_percent_override: "5", expiry_date: "2099-06-01T10:00:00.000Z" }];
  assert.equal((await resolver.resolveStoreCommission(other, { authoritative: true })).validUntil, "2099-06-01T10:00:00.000Z");
});
