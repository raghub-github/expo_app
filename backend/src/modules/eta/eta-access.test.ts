/**
 * ETA route access rules without a database (the SQL runs in eta-access.pg.test.ts).
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "postgres";
import type { AuthContext } from "../../plugins/auth.js";
import { decideEtaAccess, etaInternalSecretMatches, type EtaRouteKind } from "./eta-access.js";

const SWITCHES = [
  "ETA_ANONYMOUS_READS",
  "ETA_ANONYMOUS_RECALC",
  "ETA_ANONYMOUS_AUDIT_READS",
  "ETA_CALLER_ACCESS",
  "WS_TICKET_ORDER_OWNERSHIP",
  "WS_TICKET_RIDER_ORDER_ACCESS",
  "WS_TICKET_MERCHANT_ORDER_ACCESS",
  "WS_TICKET_OTHER_ROLE_ORDER_ACCESS",
];
afterEach(() => {
  for (const k of SWITCHES) delete process.env[k];
});

/** A stand-in for postgres.js (tagged template and `unsafe`): answers each query from `answer(sqlText)`. */
function fakeSql(answer: (text: string) => unknown[] | Error): Sql & { calls: string[] } {
  const calls: string[] = [];
  const run = (text: string) => {
    calls.push(text);
    const out = answer(text);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  const fn = (strings: TemplateStringsArray) => run(strings.join("?"));
  return Object.assign(fn, { calls, unsafe: (text: string) => run(text) }) as unknown as Sql & { calls: string[] };
}

const CORE_ID = 4321;
/** The order-ref lookup (findEtaOrderRows), not the ownership queries, which select more columns. */
const LOOKUP = /^SELECT id, order_id FROM orders_core WHERE/;
/** Order lookup finds core id 4321; the ownership query answers `owned`. */
function orderSql(owned: boolean) {
  return fakeSql((text) => {
    if (LOOKUP.test(text)) return [{ id: CORE_ID }];
    if (text.includes("FROM customers")) return [{ id: 55 }];
    return owned ? [{ id: CORE_ID, order_id: "GMOWN1", formatted_order_id: null, store_id: 7 }] : [];
  });
}

const decide = (
  route: EtaRouteKind,
  auth: AuthContext | undefined,
  sql: Sql,
  opts: { internal?: boolean; orderRef?: string | null; offered?: number[] } = {},
) =>
  decideEtaAccess(
    { route, internal: opts.internal ?? false, auth, orderRef: opts.orderRef === undefined ? "GMOWN1" : opts.orderRef },
    {
      sql,
      offeredOrderRefs: async () => (opts.offered ?? []).map((id) => ({ id, order_id: `GM${id}`, formatted_order_id: null })),
    },
  );

const customer: AuthContext = { sub: "cust-a", role: "customer" };
const FORBIDDEN = { allowed: false, status: 403, error: "forbidden" };
const AUTH_REQUIRED = { allowed: false, status: 401, error: "authentication_required" };

test("internal callers are served on every route without a lookup", async () => {
  for (const route of ["order", "audit", "recalc"] as const) {
    process.env.ETA_ANONYMOUS_READS = "off";
    process.env.ETA_ANONYMOUS_RECALC = "off";
    const sql = fakeSql(() => new Error("no query expected"));
    assert.deepEqual(await decide(route, undefined, sql, { internal: true }), { allowed: true, caller: "internal" });
    assert.equal(sql.calls.length, 0);
  }
});

test("anonymous reads follow ETA_ANONYMOUS_READS, anonymous recalc ETA_ANONYMOUS_RECALC (both default on)", async () => {
  const sql = fakeSql(() => new Error("no query expected"));
  for (const route of ["order", "recalc"] as const) {
    assert.deepEqual(await decide(route, undefined, sql), { allowed: true, caller: "anonymous" });
  }
  process.env.ETA_ANONYMOUS_READS = "off";
  assert.deepEqual(await decide("order", undefined, sql), AUTH_REQUIRED);
  assert.deepEqual(await decide("audit", undefined, sql), AUTH_REQUIRED);
  assert.deepEqual(await decide("recalc", undefined, sql), { allowed: true, caller: "anonymous" });
  delete process.env.ETA_ANONYMOUS_READS;
  process.env.ETA_ANONYMOUS_RECALC = "0";
  assert.deepEqual(await decide("recalc", undefined, sql), AUTH_REQUIRED);
  assert.deepEqual(await decide("order", undefined, sql), { allowed: true, caller: "anonymous" });
  // A session without a subject or role is not a signed-in caller.
  assert.deepEqual(await decide("recalc", { sub: "", role: "" }, sql), AUTH_REQUIRED);
  assert.equal(sql.calls.length, 0);
});

test("anonymous audit reads follow ETA_ANONYMOUS_AUDIT_READS (default off), not ETA_ANONYMOUS_READS", async () => {
  const sql = fakeSql(() => new Error("no query expected"));
  assert.deepEqual(await decide("audit", undefined, sql), AUTH_REQUIRED, "default: refused");
  assert.deepEqual(await decide("audit", undefined, sql, { orderRef: null }), AUTH_REQUIRED, "drift: refused");
  for (const v of ["", "off", "false", "0", "yes"]) {
    process.env.ETA_ANONYMOUS_AUDIT_READS = v;
    assert.deepEqual(await decide("audit", undefined, sql), AUTH_REQUIRED, `value ${JSON.stringify(v)}: refused`);
  }
  for (const v of ["on", "true", "1", " ON "]) {
    process.env.ETA_ANONYMOUS_AUDIT_READS = v;
    assert.deepEqual(await decide("audit", undefined, sql), { allowed: true, caller: "anonymous" }, `value ${JSON.stringify(v)}`);
  }
  // The order-read switch does not open the audit routes, and the audit switch does not close order reads.
  delete process.env.ETA_ANONYMOUS_AUDIT_READS;
  process.env.ETA_ANONYMOUS_READS = "on";
  assert.deepEqual(await decide("audit", undefined, sql), AUTH_REQUIRED);
  assert.deepEqual(await decide("order", undefined, sql), { allowed: true, caller: "anonymous" });
  assert.deepEqual(await decide("audit", undefined, sql, { internal: true }), { allowed: true, caller: "internal" });
  assert.equal(sql.calls.length, 0);
});

test("signed-in callers: the audit routes are refused without a lookup", async () => {
  const sql = fakeSql(() => new Error("no query expected"));
  assert.deepEqual(await decide("audit", customer, sql), FORBIDDEN);
  assert.deepEqual(await decide("audit", { sub: "P1", role: "merchant" }, sql, { orderRef: null }), FORBIDDEN);
  assert.equal(sql.calls.length, 0);
});

test("signed-in callers: an order they may follow is served, another is refused", async () => {
  for (const route of ["order", "recalc"] as const) {
    assert.deepEqual(await decide(route, customer, orderSql(true)), { allowed: true, caller: "signed_in" });
    assert.deepEqual(await decide(route, customer, orderSql(false)), FORBIDDEN);
  }
});

test("rider: an order currently offered to the rider is served", async () => {
  const rider: AuthContext = { sub: "usr_77", role: "rider" };
  assert.deepEqual(await decide("order", rider, orderSql(false), { offered: [CORE_ID] }), { allowed: true, caller: "signed_in" });
  assert.deepEqual(await decide("order", rider, orderSql(false), { offered: [9999] }), FORBIDDEN);
});

test("other roles are refused", async () => {
  assert.deepEqual(await decide("order", { sub: "s1", role: "support" }, orderSql(true)), FORBIDDEN);
  assert.deepEqual(await decide("order", { sub: "a1", role: "admin" }, orderSql(true)), FORBIDDEN);
});

test("a ref naming several orders is served only when every one may be followed", async () => {
  const sql = fakeSql((text) => {
    if (LOOKUP.test(text)) return [{ id: CORE_ID }, { id: 9876 }];
    if (text.includes("FROM customers")) return [{ id: 55 }];
    return [{ id: CORE_ID, order_id: "GMOWN1", formatted_order_id: null }];
  });
  assert.deepEqual(await decide("order", customer, sql), FORBIDDEN);
});

test("unknown orders and failed lookups are refused", async () => {
  assert.deepEqual(await decide("order", customer, fakeSql(() => [])), FORBIDDEN);
  assert.deepEqual(await decide("order", customer, fakeSql(() => new Error("pool timeout"))), FORBIDDEN);
  const failsOnOwnership = fakeSql((text) => (LOOKUP.test(text) ? [{ id: CORE_ID }] : new Error("x")));
  assert.deepEqual(await decide("order", customer, failsOnOwnership), FORBIDDEN);
});

test("the ws-ticket switches do not change the ETA rules", async () => {
  process.env.WS_TICKET_ORDER_OWNERSHIP = "off";
  process.env.WS_TICKET_OTHER_ROLE_ORDER_ACCESS = "off";
  assert.deepEqual(await decide("order", customer, orderSql(false)), FORBIDDEN);
  assert.deepEqual(await decide("order", { sub: "s1", role: "support" }, orderSql(true)), FORBIDDEN);
});

test("ETA_CALLER_ACCESS off serves signed-in callers as requested", async () => {
  process.env.ETA_CALLER_ACCESS = "off";
  const sql = fakeSql(() => new Error("no query expected"));
  for (const route of ["order", "audit", "recalc"] as const) {
    assert.deepEqual(await decide(route, customer, sql), { allowed: true, caller: "signed_in" });
  }
  assert.equal(sql.calls.length, 0);
});

test("internal secret: either header, configured secrets only", () => {
  const secrets = ["internal-secret-0001", undefined, "tick-secret-000002"];
  assert.equal(etaInternalSecretMatches({ "x-internal-secret": "internal-secret-0001" }, secrets), true);
  assert.equal(etaInternalSecretMatches({ "x-internal-token": " tick-secret-000002 " }, secrets), true);
  assert.equal(etaInternalSecretMatches({ "x-internal-token": ["internal-secret-0001"] }, secrets), true);
  assert.equal(etaInternalSecretMatches({ "x-internal-secret": "internal-secret-0002" }, secrets), false);
  assert.equal(etaInternalSecretMatches({ authorization: "internal-secret-0001" }, secrets), false);
  assert.equal(etaInternalSecretMatches({ "x-internal-secret": "" }, ["", undefined]), false);
  assert.equal(etaInternalSecretMatches({ "x-internal-secret": "anything" }, []), false);
});
