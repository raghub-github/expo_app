/**
 * Store load and prevent-services rule caches on getOrLoad: one query per
 * window, failures answer safely and are never cached, invalidation works.
 * No database and no Redis.
 */
import { before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

delete process.env.REDIS_URL;
if (!process.env.DATABASE_URL) process.env.DATABASE_URL = "postgres://user:password@localhost:5432/testdb";

const db = {
  activeOrders: "3" as string,
  loadQueries: 0,
  failLoad: null as Error | null,
  rules: [] as Array<Record<string, unknown>>,
  ruleQueries: 0,
  expireCalls: 0,
  failRules: null as Error | null,
};

function fakeSql(strings: TemplateStringsArray): Promise<unknown[]> {
  const text = strings.join("?");
  if (text.includes("FROM orders_core")) {
    db.loadQueries += 1;
    if (db.failLoad) return Promise.reject(db.failLoad);
    return new Promise((r) => setTimeout(() => r([{ active_orders: db.activeOrders }]), 5));
  }
  if (text.includes("prevent_services_expire_due")) {
    db.expireCalls += 1;
    return Promise.resolve([]);
  }
  if (text.includes("prevent_service_rules")) {
    db.ruleQueries += 1;
    if (db.failRules) return Promise.reject(db.failRules);
    return new Promise((r) => setTimeout(() => r(db.rules), 5));
  }
  return Promise.reject(new Error(`unexpected query: ${text.slice(0, 80)}`));
}

let load: typeof import("./restaurantLoad.js");
let prevent: typeof import("../prevent-services/preventServices.engine.js");

before(async () => {
  const realDb = await import("../../db/client.js");
  mock.module("../../db/client.js", { namedExports: { ...realDb, getSql: () => fakeSql } });
  load = await import("./restaurantLoad.js");
  prevent = await import("../prevent-services/preventServices.engine.js");
});

let store = 5000;
beforeEach(() => {
  store += 1;
  Object.assign(db, { activeOrders: "3", loadQueries: 0, failLoad: null, ruleQueries: 0, expireCalls: 0, failRules: null, rules: [] });
});

test("store load: 30 concurrent checkouts → one count query, then served from cache", async () => {
  const all = await Promise.all(Array.from({ length: 30 }, () => load.getActiveOrdersForStore(store)));
  assert.ok(all.every((n) => n === 3));
  assert.equal(db.loadQueries, 1);
  db.activeOrders = "9";
  assert.equal(await load.getActiveOrdersForStore(store), 3, "cached for the window");
  assert.equal(db.loadQueries, 1);
});

test("store load: zero is a real value and is cached", async () => {
  db.activeOrders = "0";
  assert.equal(await load.getActiveOrdersForStore(store), 0);
  assert.equal(await load.getActiveOrdersForStore(store), 0);
  assert.equal(db.loadQueries, 1);
});

test("store load: a failed query answers 0 and is not cached", async () => {
  db.failLoad = new Error('invalid input value for enum "order_status"');
  assert.equal(await load.getActiveOrdersForStore(store), 0);
  db.failLoad = null;
  assert.equal(await load.getActiveOrdersForStore(store), 3);
  assert.equal(db.loadQueries, 2);
});

test("store load: invalid ids answer 0 without a query", async () => {
  assert.equal(await load.getActiveOrdersForStore(0), 0);
  assert.equal(await load.getActiveOrdersForStore(Number.NaN), 0);
  assert.equal(db.loadQueries, 0);
});

const RULE = {
  rule_id: "r1",
  latitude: 22.57,
  longitude: 88.36,
  radius_meters: 500,
  location_name: "Stadium",
  blocked_services: ["food", "not_a_service"],
};

test("prevent rules: concurrent callers share one load (and one expire_due call)", async () => {
  await prevent.invalidatePreventServicesCache();
  db.ruleQueries = 0;
  db.expireCalls = 0;
  db.rules = [RULE];
  const all = await Promise.all(Array.from({ length: 20 }, () => prevent.loadActivePreventRulesCached()));
  assert.equal(db.ruleQueries, 1);
  assert.equal(db.expireCalls, 1);
  assert.deepEqual(all[0], [
    { ruleId: "r1", latitude: 22.57, longitude: 88.36, radiusMeters: 500, locationName: "Stadium", blockedServices: ["food"] },
  ]);
  await prevent.loadActivePreventRulesCached();
  assert.equal(db.ruleQueries, 1, "served from cache");
});

test("prevent rules: an admin write invalidates the cache", async () => {
  await prevent.invalidatePreventServicesCache();
  db.rules = [RULE];
  await prevent.loadActivePreventRulesCached();
  db.rules = [];
  await prevent.invalidatePreventServicesCache();
  assert.deepEqual(await prevent.loadActivePreventRulesCached(), []);
});

test("prevent rules: missing tables answer [] and are not cached; other errors propagate", async () => {
  await prevent.invalidatePreventServicesCache();
  db.failRules = new Error('relation "public.prevent_service_rules" does not exist');
  assert.deepEqual(await prevent.loadActivePreventRulesCached(), []);
  db.failRules = null;
  db.rules = [RULE];
  assert.equal((await prevent.loadActivePreventRulesCached()).length, 1, "not cached: next call reloads");

  await prevent.invalidatePreventServicesCache();
  db.failRules = new Error("connection reset");
  await assert.rejects(prevent.loadActivePreventRulesCached(), /connection reset/);
});
