import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  __resetStoreMemo,
  memoStoreRow,
  restShapedSelectList,
  toRestShape,
} from "./merchant-store-sql.js";

describe("toRestShape (postgres.js row → the JSON shape Supabase REST returned)", () => {
  it("turns bigint/numeric strings into numbers and Dates into ISO strings", () => {
    const row = toRestShape({
      id: "45",
      parent_id: "7",
      latitude: "29.37012345",
      longitude: "76.96",
      delivery_radius_km: "7.50",
      packaging_charge_amount: "10.00",
      delivery_charge_per_km: null,
      created_at: new Date("2026-12-19T10:00:00.000Z"),
      next_open_at: new Date("2026-12-19T04:30:00.000Z"),
      store_id: "GMMC1030",
      status: "ACTIVE",
      gallery_images: ["a.jpg"],
      is_active: true,
      avg_preparation_time_minutes: 20,
    });
    assert.equal(row.id, 45);
    assert.equal(row.parent_id, 7);
    assert.equal(row.latitude, 29.37012345);
    assert.equal(row.longitude, 76.96);
    assert.equal(row.delivery_radius_km, 7.5);
    assert.equal(row.packaging_charge_amount, 10);
    assert.equal(row.delivery_charge_per_km, null);
    assert.equal(row.created_at, "2026-12-19T10:00:00.000Z");
    assert.equal(row.next_open_at, "2026-12-19T04:30:00.000Z");
    // untouched
    assert.equal(row.store_id, "GMMC1030");
    assert.equal(row.status, "ACTIVE");
    assert.deepEqual(row.gallery_images, ["a.jpg"]);
    assert.equal(row.is_active, true);
    assert.equal(row.avg_preparation_time_minutes, 20);
  });

  it("keeps numbers as numbers and maps unparsable numerics / invalid dates to null", () => {
    const row = toRestShape({ id: 3, latitude: "abc", next_close_at: new Date("x") });
    assert.equal(row.id, 3);
    assert.equal(row.latitude, null);
    assert.equal(row.next_close_at, null);
  });

  it("does not coerce text columns that happen to look numeric", () => {
    const row = toRestShape({ postal_code: "132103", store_id: "123" });
    assert.equal(row.postal_code, "132103");
    assert.equal(row.store_id, "123");
  });
});

describe("memoStoreRow", () => {
  it("coalesces lookups of the same store within the TTL", async () => {
    __resetStoreMemo();
    let calls = 0;
    const load = async () => {
      calls++;
      return { id: 1 };
    };
    const [a, b] = await Promise.all([memoStoreRow("S1", load), memoStoreRow("S1", load)]);
    const c = await memoStoreRow("S1", load);
    assert.equal(calls, 1);
    assert.deepEqual(a, { id: 1 });
    assert.equal(a, b);
    assert.equal(a, c);
    await memoStoreRow("S2", load);
    assert.equal(calls, 2);
  });

  it("does not remember failures", async () => {
    __resetStoreMemo();
    let calls = 0;
    const failing = async () => {
      calls++;
      throw new Error("db down");
    };
    await assert.rejects(memoStoreRow("S1", failing));
    await assert.rejects(memoStoreRow("S1", failing));
    assert.equal(calls, 2);
  });
});

describe("restShapedSelectList", () => {
  it("renders timestamptz columns through to_json (PostgREST format) and quotes the rest", () => {
    assert.equal(
      restShapedSelectList(["id", "next_open_at", "store_type", "created_at"]),
      `"id", to_json("next_open_at") #>> '{}' AS "next_open_at", "store_type", to_json("created_at") #>> '{}' AS "created_at"`
    );
  });

  it("rejects anything that is not a plain column name", () => {
    assert.throws(() => restShapedSelectList(["id; drop table x"]));
    assert.throws(() => restShapedSelectList(['id"']));
  });
});
