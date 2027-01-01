import test from "node:test";
import assert from "node:assert/strict";
import { orderDetailsForLedgerRow, type LedgerOrderDetails } from "./rider-wallet-ledger-app.js";

const ORDER: LedgerOrderDetails = { publicId: "GMP90002", orderIdText: "GM90000002", orderType: "person_ride" };

test("a wallet row shows the order it was posted for", () => {
  assert.equal(orderDetailsForLedgerRow({ orderIdText: "GM90000002" }, ORDER), ORDER);
  assert.equal(orderDetailsForLedgerRow({}, ORDER), ORDER, "older rows without an order number are kept");
  assert.equal(orderDetailsForLedgerRow(null, ORDER), ORDER);
});

test("a wallet row of an older order never takes the number of a later order with the same internal id", () => {
  assert.equal(orderDetailsForLedgerRow({ orderIdText: "GM90000001" }, ORDER), undefined);
});

test("settlement activity rows are built from the order itself and are always its own", () => {
  assert.equal(
    orderDetailsForLedgerRow({ orderIdText: "GMP90002", syntheticSettlementActivity: true }, ORDER),
    ORDER,
  );
});
