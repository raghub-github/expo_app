/**
 * Order channel access rules without a database (the SQL runs in ws-ticket-order-access.pg.test.ts).
 */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import type { Sql } from "postgres";
import {
  filterOwnedTicketOrderIds,
  normalizeTicketOrderIds,
  riderIdTextFromSub,
  ticketOrderAccess,
  type TicketOrderRef,
} from "./ws-ticket-order-access.js";
import { storeInMerchantScope } from "../merchant-partner/merchant-staff-access.js";

const SWITCHES = [
  "WS_TICKET_ORDER_OWNERSHIP",
  "WS_TICKET_RIDER_ORDER_ACCESS",
  "WS_TICKET_MERCHANT_ORDER_ACCESS",
  "WS_TICKET_OTHER_ROLE_ORDER_ACCESS",
];
afterEach(() => {
  for (const k of SWITCHES) delete process.env[k];
});

/** A tagged-template stand-in for postgres.js: answers each query from `answer(sqlText)`. */
function fakeSql(answer: (text: string) => unknown[] | Error): Sql & { calls: string[] } {
  const calls: string[] = [];
  const fn = (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    calls.push(text);
    const out = answer(text);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  return Object.assign(fn, { calls }) as unknown as Sql & { calls: string[] };
}

const ref = (id: number, orderId: string, formatted: string | null = null): TicketOrderRef => ({
  id,
  order_id: orderId,
  formatted_order_id: formatted,
});

test("ids are upper-cased, deduplicated and limited to the channel pattern", () => {
  assert.deepEqual(normalizeTicketOrderIds(["gm001", "GM001", " gmf123 ", "x", "bad id!", 12345]), ["GM001", "GMF123", "12345"]);
});

test("a requested id passes when it names a ref by order id, formatted id or core id", () => {
  const refs = [ref(4321, "GMAAA1", "GMF100001")];
  assert.deepEqual(filterOwnedTicketOrderIds(["GMAAA1", "GMF100001", "4321", "GMBBB2"], refs), ["GMAAA1", "GMF100001", "4321"]);
});

test("rider id is read from the session subject as the rider app reads it", () => {
  assert.equal(riderIdTextFromSub("usr_1234"), "1234");
  assert.equal(riderIdTextFromSub("cust_1"), null);
  assert.equal(riderIdTextFromSub(undefined), null);
});

test("store scope: owners any store, managers and staff only their own", () => {
  assert.equal(storeInMerchantScope({ sub: "P", role: "merchant" }, 7), true);
  assert.equal(storeInMerchantScope({ sub: "P", role: "merchant", merchant_access_role: "OWNER" }, 7), true);
  assert.equal(storeInMerchantScope({ sub: "P", role: "merchant", merchant_access_role: "STAFF", merchant_store_id: 7 }, 7), true);
  assert.equal(storeInMerchantScope({ sub: "P", role: "merchant", merchant_access_role: "STAFF", merchant_store_id: 7 }, 8), false);
  assert.equal(storeInMerchantScope({ sub: "P", role: "merchant", merchant_access_role: "MANAGER" }, 7), false);
});

test("rider: assigned and currently offered orders pass; others do not", async () => {
  const sql = fakeSql(() => [ref(1001, "GMASSIGNED")]);
  const out = await ticketOrderAccess(
    { auth: { sub: "usr_77", role: "rider" }, internal: false, orderIds: ["GMASSIGNED", "GMOFFERED", "GMOTHER"], riderIdText: "77" },
    { sql, offeredOrderRefs: async (riderId) => (riderId === 77 ? [ref(1002, "GMOFFERED")] : []) },
  );
  assert.deepEqual(out, { orderIds: ["GMASSIGNED", "GMOFFERED"], riderChannel: true });
});

test("rider: the offered list is not read when every id is assigned", async () => {
  let offeredReads = 0;
  const out = await ticketOrderAccess(
    { auth: { sub: "usr_77", role: "rider" }, internal: false, orderIds: ["GMASSIGNED"], riderIdText: "77" },
    { sql: fakeSql(() => [ref(1001, "GMASSIGNED")]), offeredOrderRefs: async () => (offeredReads++, []) },
  );
  assert.deepEqual(out.orderIds, ["GMASSIGNED"]);
  assert.equal(offeredReads, 0);
});

test("rider: another rider's channel is refused; a ticket without orders reads nothing", async () => {
  const sql = fakeSql(() => assert.fail("no query expected"));
  const out = await ticketOrderAccess(
    { auth: { sub: "usr_77", role: "rider" }, internal: false, orderIds: [], riderIdText: "78" },
    { sql },
  );
  assert.deepEqual(out, { orderIds: [], riderChannel: false });
  assert.equal(sql.calls.length, 0);
});

test("lookups fail closed", async () => {
  const warnings: string[] = [];
  const log = { warn: (_o: Record<string, unknown>, msg: string) => void warnings.push(msg) };
  const failing = fakeSql(() => new Error("db down"));
  const rider = await ticketOrderAccess(
    { auth: { sub: "usr_77", role: "rider" }, internal: false, orderIds: ["GMA1"], riderIdText: "77" },
    { sql: failing, offeredOrderRefs: async () => Promise.reject(new Error("pool down")), log },
  );
  assert.deepEqual(rider, { orderIds: [], riderChannel: true });
  const customer = await ticketOrderAccess(
    { auth: { sub: "c1", role: "customer", customerPk: 5 }, internal: false, orderIds: ["GMA1"], riderIdText: "" },
    { sql: failing, log },
  );
  assert.deepEqual(customer.orderIds, []);
  const merchant = await ticketOrderAccess(
    { auth: { sub: "P1", role: "merchant" }, internal: false, orderIds: ["GMA1"], riderIdText: "" },
    { sql: failing, log },
  );
  assert.deepEqual(merchant.orderIds, []);
  assert.deepEqual(warnings, [
    "ws_ticket_rider_assigned_orders_failed",
    "ws_ticket_rider_offered_orders_failed",
    "ws_ticket_order_ownership_failed",
    "ws_ticket_merchant_store_orders_failed",
  ]);
});

test("merchant: rows outside the staff member's store are dropped", async () => {
  const sql = fakeSql(() => [
    { ...ref(1, "GMSTORE7"), store_id: 7 },
    { ...ref(2, "GMSTORE8"), store_id: 8 },
  ]);
  const staff = await ticketOrderAccess(
    {
      auth: { sub: "P1", role: "merchant", merchant_access_role: "STAFF", merchant_store_id: 7 },
      internal: false,
      orderIds: ["GMSTORE7", "GMSTORE8"],
      riderIdText: "",
    },
    { sql },
  );
  assert.deepEqual(staff.orderIds, ["GMSTORE7"]);
  const owner = await ticketOrderAccess(
    { auth: { sub: "P1", role: "merchant" }, internal: false, orderIds: ["GMSTORE7", "GMSTORE8"], riderIdText: "" },
    { sql },
  );
  assert.deepEqual(owner.orderIds, ["GMSTORE7", "GMSTORE8"]);
});

test("internal callers and switched-off roles keep the requested ids without a lookup", async () => {
  const sql = fakeSql(() => assert.fail("no query expected"));
  const ids = ["GMA1", "GMB2"];
  assert.deepEqual(
    await ticketOrderAccess({ auth: { sub: "dashboard", role: "admin" }, internal: true, orderIds: ids, riderIdText: "" }, { sql }),
    { orderIds: ids, riderChannel: false },
  );
  process.env.WS_TICKET_ORDER_OWNERSHIP = "off";
  process.env.WS_TICKET_RIDER_ORDER_ACCESS = "false";
  process.env.WS_TICKET_MERCHANT_ORDER_ACCESS = "0";
  process.env.WS_TICKET_OTHER_ROLE_ORDER_ACCESS = "OFF";
  for (const role of ["customer", "merchant", "support"]) {
    const out = await ticketOrderAccess({ auth: { sub: "x", role }, internal: false, orderIds: ids, riderIdText: "" }, { sql });
    assert.deepEqual(out.orderIds, ids, role);
  }
  assert.deepEqual(
    await ticketOrderAccess({ auth: { sub: "usr_1", role: "rider" }, internal: false, orderIds: ids, riderIdText: "2" }, { sql }),
    { orderIds: ids, riderChannel: true },
  );
  assert.equal(sql.calls.length, 0);
});

test("other roles get no order channels", async () => {
  const sql = fakeSql(() => assert.fail("no query expected"));
  const out = await ticketOrderAccess(
    { auth: { sub: "x", role: "support" }, internal: false, orderIds: ["GMA1"], riderIdText: "1" },
    { sql },
  );
  assert.deepEqual(out, { orderIds: [], riderChannel: false });
});
