/**
 * Run: node --import tsx --test partnersite/src/lib/merchant/store-info-patch.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStoreInfoPatch } from "./store-info-patch";

describe("buildStoreInfoPatch", () => {
  it("accepts every field the profile page edits", () => {
    const r = buildStoreInfoPatch(
      {
        store_name: "  Spice Hub ",
        store_email: "owner@spice.example",
        store_phones: ["+91 98300 00000", " ", "9830000001"],
        store_description: "Biryani house",
        full_address: "12 Park Street",
        city: "Kolkata",
        state: "West Bengal",
        landmark: "",
        postal_code: "700016",
        latitude: "22.55",
        longitude: 88.35,
        is_pure_veg: false,
      },
      "ACTIVE"
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.ok && r.patch, {
      store_name: "Spice Hub",
      store_email: "owner@spice.example",
      store_phones: ["+91 98300 00000", "9830000001"],
      store_description: "Biryani house",
      full_address: "12 Park Street",
      city: "Kolkata",
      state: "West Bengal",
      landmark: null,
      postal_code: "700016",
      latitude: 22.55,
      longitude: 88.35,
      is_pure_veg: false,
    });
  });

  it("rejects admin / approval / system columns", () => {
    for (const field of [
      "approval_status",
      "approved_by",
      "deleted_at",
      "is_active",
      "is_accepting_orders",
      "parent_id",
      "store_type",
      "delist_reason",
      "bank_account_number",
      "commission_percent",
    ]) {
      const r = buildStoreInfoPatch({ [field]: "x" }, "ACTIVE");
      assert.equal(r.ok, false, field);
      assert.equal(!r.ok && r.field, field);
    }
  });

  it("lets a merchant toggle ACTIVE <-> INACTIVE only from those states", () => {
    assert.equal(buildStoreInfoPatch({ status: "INACTIVE", operational_status: "CLOSED" }, "ACTIVE").ok, true);
    assert.equal(buildStoreInfoPatch({ status: "active", operational_status: "open" }, "INACTIVE").ok, true);
    for (const current of ["DELISTED", "BLOCKED", "DRAFT", "UNDER_VERIFICATION", "REJECTED", null]) {
      assert.equal(buildStoreInfoPatch({ status: "ACTIVE" }, current).ok, false, `from ${current}`);
    }
    for (const next of ["APPROVED", "DELISTED", "BLOCKED", ""]) {
      assert.equal(buildStoreInfoPatch({ status: next }, "ACTIVE").ok, false, `to ${next}`);
    }
    assert.equal(buildStoreInfoPatch({ operational_status: "PAUSED" }, "ACTIVE").ok, false);
  });

  it("validates values", () => {
    assert.equal(buildStoreInfoPatch({ store_name: "" }, "ACTIVE").ok, false, "required");
    assert.equal(buildStoreInfoPatch({ store_name: "x".repeat(121) }, "ACTIVE").ok, false, "too long");
    assert.equal(buildStoreInfoPatch({ store_email: "not-an-email" }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({ store_phones: ["call me"] }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({ latitude: 91 }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({ longitude: "abc" }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({ is_pure_veg: "yes" }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({ store_name: 5 }, "ACTIVE").ok, false);
    assert.equal(buildStoreInfoPatch({}, "ACTIVE").ok, false, "empty");
    assert.equal(buildStoreInfoPatch(null, "ACTIVE").ok, false);
    assert.deepEqual(buildStoreInfoPatch({ latitude: null }, "ACTIVE"), { ok: true, patch: { latitude: null } });
  });
});
