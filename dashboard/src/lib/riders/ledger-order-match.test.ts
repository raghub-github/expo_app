import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ledgerRowBelongsToOrder } from "./ledger-order-match";

/**
 * Internal order ids were reused once, so a wallet row found by id can belong to an older
 * order. The public order number in the row's metadata is never reused.
 */
describe("ledgerRowBelongsToOrder", () => {
  it("a row that names this order, or names none, belongs to it", () => {
    assert.equal(ledgerRowBelongsToOrder({ orderIdText: "GMF900079" }, "GMF900079"), true);
    assert.equal(ledgerRowBelongsToOrder({}, "GMF900079"), true);
    assert.equal(ledgerRowBelongsToOrder(null, "GMF900079"), true);
  });

  it("a row that names another order does not", () => {
    assert.equal(ledgerRowBelongsToOrder({ orderIdText: "GM90000001" }, "GMP90002"), false);
  });

  it("with no public number to compare, the row is kept", () => {
    assert.equal(ledgerRowBelongsToOrder({ orderIdText: "GM90000001" }, null), true);
  });
});
