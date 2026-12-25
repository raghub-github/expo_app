/**
 * Realtime merchant_stores listener: store lists are refetched only when a store's list
 * visibility changes, not on every row rewrite (schedule heartbeats).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStoreListVisibilityTracker, listsContainStore } from "./storeListVisibilityTracker";

const visible = { hidden: false, hasVisibleMenu: true };
const listed = () => true;
const notListed = () => false;
const NONE = { invalidateLists: false, dropDetail: false };

describe("createStoreListVisibilityTracker", () => {
  it("ignores repeated rewrites of a listed, visible store (schedule heartbeats)", () => {
    const t = createStoreListVisibilityTracker();
    for (let i = 0; i < 20; i += 1) {
      assert.deepEqual(t.decide("GMMC1", visible, listed), NONE, `event ${i}`);
    }
  });

  it("refetches once for a visible store that no cached list shows yet", () => {
    const t = createStoreListVisibilityTracker();
    assert.deepEqual(t.decide("GMMC2", visible, notListed), { invalidateLists: true, dropDetail: false });
    assert.deepEqual(t.decide("GMMC2", visible, notListed), NONE);
    assert.deepEqual(t.decide("GMMC2", visible, notListed), NONE);
  });

  it("menu empty <-> non-empty transitions refetch, repeats do not", () => {
    const t = createStoreListVisibilityTracker();
    t.decide("GMMC3", visible, listed);
    const empty = { hidden: false, hasVisibleMenu: false };
    assert.deepEqual(t.decide("GMMC3", empty, listed), { invalidateLists: true, dropDetail: true });
    assert.deepEqual(t.decide("GMMC3", empty, listed), NONE);
    assert.deepEqual(t.decide("GMMC3", visible, listed), { invalidateLists: true, dropDetail: false });
    assert.deepEqual(t.decide("GMMC3", visible, listed), NONE);
  });

  it("first event with an empty menu refetches once (the store may still be listed)", () => {
    const t = createStoreListVisibilityTracker();
    const empty = { hidden: false, hasVisibleMenu: false };
    assert.deepEqual(t.decide("GMMC4", empty, notListed), { invalidateLists: true, dropDetail: true });
    assert.deepEqual(t.decide("GMMC4", empty, notListed), NONE);
  });

  it("delisting refetches once; relisting refetches again", () => {
    const t = createStoreListVisibilityTracker();
    t.decide("GMMC5", visible, listed);
    const hidden = { hidden: true, hasVisibleMenu: true };
    assert.deepEqual(t.decide("GMMC5", hidden, listed), { invalidateLists: true, dropDetail: true });
    assert.deepEqual(t.decide("GMMC5", hidden, listed), NONE);
    assert.deepEqual(t.decide("GMMC5", visible, listed).invalidateLists, true);
    assert.deepEqual(t.decide("GMMC5", visible, listed), NONE);
  });

  it("a payload without the menu column never refetches on menu grounds", () => {
    const t = createStoreListVisibilityTracker();
    const noColumn = { hidden: false, hasVisibleMenu: undefined };
    assert.deepEqual(t.decide("GMMC6", noColumn, notListed), NONE);
    assert.deepEqual(t.decide("GMMC6", { hidden: false, hasVisibleMenu: null }, notListed), NONE);
    // A later empty-menu event is still a transition from "unknown".
    assert.equal(t.decide("GMMC6", { hidden: false, hasVisibleMenu: false }, notListed).invalidateLists, true);
    // ...and the last known menu value survives a payload without the column.
    assert.deepEqual(t.decide("GMMC6", noColumn, notListed), NONE);
    assert.equal(t.decide("GMMC6", visible, notListed).invalidateLists, true);
  });

  it("stores are tracked independently and clear() forgets everything", () => {
    const t = createStoreListVisibilityTracker();
    t.decide("A", visible, notListed);
    assert.equal(t.decide("B", visible, notListed).invalidateLists, true);
    assert.equal(t.size, 2);
    t.clear();
    assert.equal(t.size, 0);
    assert.equal(t.decide("A", visible, notListed).invalidateLists, true);
  });
});

describe("listsContainStore", () => {
  it("finds the store in any cached array and skips non-arrays", () => {
    const entries: Array<[unknown, unknown]> = [
      [["merchants", "x"], undefined],
      [["merchants", "y"], { pages: [] }],
      [["merchants", "z"], [{ id: "GMMC1" }, { id: 7 }]],
    ];
    assert.equal(listsContainStore(entries, "GMMC1"), true);
    assert.equal(listsContainStore(entries, "7"), true);
    assert.equal(listsContainStore(entries, "GMMC9"), false);
    assert.equal(listsContainStore([], "GMMC1"), false);
  });
});
