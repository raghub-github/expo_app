import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coreRowForLedger, resolveOrderPublicIdFromLedger } from "./rider-ledger-resolve";

const NEWER = { id: 23, orderType: "person_ride", formattedOrderId: "GMP90002", orderId: "GM90000002", externalRef: null };

describe("order number of a wallet row", () => {
  it("is the order's public number", () => {
    const metadata = { orderIdText: "GM90000002" };
    const coreRow = coreRowForLedger(metadata, NEWER);
    assert.equal(
      resolveOrderPublicIdFromLedger({ ref: "rider_earn:delivery:23", refType: "order", metadata, coreRow }),
      "GMP90002"
    );
  });

  it("of an older order is its own, not that of a later order with the same internal id", () => {
    const metadata = { orderIdText: "GM90000001" };
    const coreRow = coreRowForLedger(metadata, NEWER);
    assert.equal(coreRow, null);
    assert.equal(
      resolveOrderPublicIdFromLedger({ ref: "rider_earn:delivery:23", refType: "order", metadata, coreRow }),
      "GM90000001"
    );
  });
});
