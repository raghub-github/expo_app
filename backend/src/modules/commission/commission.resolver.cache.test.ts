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
} = { manual: [], sub: [], promo: [], defaultPct: "18", queries: 0, failWith: null };

function fakeSql(strings: TemplateStringsArray): Promise<Row[]> {
  db.queries += 1;
  const text = strings.join("?");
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
