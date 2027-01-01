import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KOT_AUTO_PRINT_WINDOW_MS,
  KOT_ENGINE_HEARTBEAT_MS,
  autoPrintOrderRefusal,
  kotEngineServesStore,
} from './auto-print-claim';

const NOW = Date.parse('2027-01-01T10:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

test('engine off (no state row, stale sweep) never blocks Auto Print KOT', () => {
  assert.equal(kotEngineServesStore(null, 7, NOW), false);
  assert.equal(
    kotEngineServesStore({ last_sweep_at: new Date(NOW - KOT_ENGINE_HEARTBEAT_MS - 1).toISOString(), store_ids: null }, 7, NOW),
    false
  );
  assert.equal(kotEngineServesStore({ last_sweep_at: null, store_ids: null }, 7, NOW), false);
});

test('a live engine blocks only the stores it serves', () => {
  const fresh = minsAgo(1);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: null }, 7, NOW), true, 'NULL = every store');
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: [3, '7'] }, 7, NOW), true);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: [3] }, 7, NOW), false);
  assert.equal(kotEngineServesStore({ last_sweep_at: fresh, store_ids: [] }, 7, NOW), false, "'{}' = none");
});

test('only kitchen orders inside the 30-minute window may auto-print', () => {
  assert.equal(autoPrintOrderRefusal({ order_status: 'ACCEPTED', accepted_at: minsAgo(1) }, NOW), null);
  assert.equal(autoPrintOrderRefusal({ order_status: 'preparing', accepted_at: minsAgo(29) }, NOW), null);
  assert.equal(
    autoPrintOrderRefusal({ order_status: 'ACCEPTED', accepted_at: new Date(NOW - KOT_AUTO_PRINT_WINDOW_MS - 1).toISOString() }, NOW),
    'order_too_old'
  );
  // No accepted_at recorded: the order's age decides.
  assert.equal(autoPrintOrderRefusal({ order_status: 'ACCEPTED', accepted_at: null, created_at: minsAgo(5) }, NOW), null);
  assert.equal(autoPrintOrderRefusal({ order_status: 'ACCEPTED', accepted_at: null, created_at: null }, NOW), 'order_too_old');
});

test('placed, ready, delivered and cancelled orders never auto-print', () => {
  for (const order_status of ['PLACED', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED', '', null]) {
    assert.equal(autoPrintOrderRefusal({ order_status, accepted_at: minsAgo(1) }, NOW), 'order_not_in_kitchen', String(order_status));
  }
  assert.equal(
    autoPrintOrderRefusal({ order_status: 'ACCEPTED', accepted_at: minsAgo(1), cancelled_at: minsAgo(0) }, NOW),
    'order_not_in_kitchen'
  );
  assert.equal(autoPrintOrderRefusal(null, NOW), 'order_not_in_kitchen');
});
