# PostgreSQL query plans and hot statements (W14-01)

Measured 2026-12-25 on production, read-only: `pg_stat_statements` (counters since 2026-10-26, about 60 days),
`pg_stat_user_tables`, and `EXPLAIN (ANALYZE, BUFFERS)` inside `READ ONLY` transactions with a 10 s statement
timeout. Only statistics and plans were read; no row data was printed. Times are database execution times.

## 1. Where the database time goes (application statements)

| # | Statement (normalised) | Calls | Total | Mean | Notes |
|---|---|---|---|---|---|
| 1 | Supabase Realtime change decoding (`SELECT wal->>… FROM` the replication slot) | 2.18 M | 6.3 h | 10.4 ms | by far the largest cost; driven by row changes on the 17 published tables (§2.1) |
| 2 | push dedup: `notification_dispatch_logs WHERE metadata @> … AND queued_at >= now() - …` | 1.55 M | 17 min | 0.65 ms | indexed; fine |
| 3 | `geo_platform_offer_ids_effective_for_location(level, id)` | 275 k | 11.8 min | 2.6 ms | once per bill; W7-01 (ruleset snapshot) candidate |
| 4 | postgres.js array-type lookup on every new connection | 206 k | 11.0 min | 3.2 ms | 280 M rows returned in total (§2.3) |
| 5 | `geo_billing_discount_ids_effective_for_location(level, id)` | 275 k | 9.1 min | 2.0 ms | as #3 |
| 13 | `geo_resolve_pincode(…)` | 41 k | 2.2 min | 3.3 ms | |
| 17 | outbox relay poll (`… FOR UPDATE SKIP LOCKED`) | 2.58 M | 1.6 min | 0.04 ms | fine |
| 19 | notification template lookup | 1.55 M | 1.2 min | 0.05 ms | fine |
| 20 | store schedule: `UPDATE merchant_stores SET live_schedule_phase …, live_status_updated_at = NOW()` | 125 k | 1.1 min | 0.5 ms | cheap itself, but each write feeds #1 (§2.1) |
| 25, 34 | notification inbox list and unread count | 5.3 k each | 1.2 min | 7.9 / 5.7 ms | 4–6 k buffers per call; **fixed** (§2.2) |
| 11 | `pg_advisory_xact_lock(rider)` in the accept capacity guard | 16 | 2.6 min | 9.8 s | max 92 s (§2.4) |
| 28 | nearest post office (`WITH near AS …`) | 41 | 35 s | 857 ms | max 3.0 s; low volume (§2.5) |
| 27… | dashboard Transactions (`WITH all_txn AS …`), several variants | 0.8–1.4 k | 30 s each | 22–41 ms | admin only; 5–7 M buffers per call |

Not application traffic: Supabase Studio and management introspection (table privileges, type and extension
catalogs, constraints, `pg_timezone_names`, table browsing with `OFFSET`), about 1.4 h in total, and a few
`pg_sleep` calls. No action.

## 2. Findings

### 2.1 Realtime decoding is fed almost entirely by store schedule heartbeats (fixed in code, not deployed)

Row changes on the `supabase_realtime` publication (cumulative table counters):

| Table | Inserts | Updates (HOT) |
|---|---|---|
| `merchant_store_availability` | 6 | 126,706 (124,466) |
| `merchant_stores` | 6 | 126,411 (467) |
| `orders_core` | 64 | 2,134 (364) |
| `unified_tickets` | 25 | 1,436 |
| 13 other tables | — | under 300 each |

More than 98 % of the published row changes are the schedule engine's per-tick writes. Realtime decodes each
one and forwards it to every subscriber: customer devices listen to `merchant_stores` (the customer app now
ignores no-op events, U-30), and partnersite's dashboard and food-orders pages refetch on every
`merchant_store_availability` UPDATE for their store. Most of these writes change nothing but a timestamp.
`updateStoreScheduleCursor` sets `last_schedule_evaluated_at` (read nowhere) and `updated_at` on every
evaluation. `syncLiveScheduleColumnsForStore` rewrites the five live columns with `live_status_updated_at = NOW()`,
which is read only as an `IS NULL` backfill check and passed through APIs; no UI shows it. The due-store query
re-selects, on every 30 s tick, any store whose schedule says closed while its flags say open, so a few such
stores produce most of the volume.

Proposal: write only when a value changes (`… WHERE store_id = $1 AND (status_reason_code IS DISTINCT FROM $2
OR next_schedule_transition_at IS DISTINCT FROM $3)`, and the same for the five live columns, keeping the
`live_status_updated_at IS NULL` backfill). Not changed yet: the engine decides whether stores are open, so this
needs a real-PostgreSQL harness for the tick (synthetic store, hours, availability; run the tick repeatedly and
assert no new row versions while nothing changes, and the same open/closed outcome as today).

Status (branch `wave3/d-orders-realtime`, commits 6040756b and 93a1e9fd; evidence in `WAVE3_ORDERS_REALTIME.md`
section 6): the cursor, the outside-hours cleanup, the vacation close and the live columns are now written
only when a value changes, with `STORE_SCHEDULE_CONDITIONAL_WRITES=on` (default off until Q-SS-2). Harness
`store-schedule-writes.pg.test.ts` on CI PostgreSQL 17.6: before, every steady tick wrote 1 `merchant_stores`
and 1-2 `merchant_store_availability` row versions in all 10 cases (run 51979979494); after, none, with the
same outcomes and unchanged transition writes (run 51980399429). Readers of the affected columns were checked
first (section 6.3 there). The due query still re-selects stuck stores (`is_active` alone TRUE) every tick;
they now cost reads only (question Q-SS-1).

### 2.2 Inbox twin check could not use its index (fixed)

The inbox hides a push-only row when an in_app twin was queued within 30 s, using
`abs(extract(epoch from (i.queued_at - d.queued_at))) < 30`, which no index can bound. For the heaviest
recipient (408 rows) one unread count read **41,095 buffers in 33 ms**. Rewritten as the equivalent range
(`i.queued_at > d.queued_at - 30 s AND i.queued_at < d.queued_at + 30 s`), the existing
`(recipient_user_id, queued_at)` index bounds it: **1,363 buffers, 2.0 ms**, same result (65). Both the list and
the count use it (`backend/src/modules/notifications/inbox-twin-window.ts`). The test checks equivalence with the
old predicate at every boundary and with NULLs (`inbox-twin-window.pg.test.ts`). No migration.

### 2.3 Array-type lookup on every new backend connection (open)

The backend keeps `fetch_types: true` (arrays as parameters need it), so every new pooled connection runs the
type lookup: 206 k times in 60 days (connections are recycled after 20 s idle and 8 min of life), returning about
1,360 rows each. postgres.js keeps the result in pool-wide maps, so every lookup after the first is redundant. An
option is a further patch that skips the lookup once the pool has the types; it is not made, because the cost
is modest (11 min of database time in 60 days).

### 2.4 Accept capacity guard: long advisory-lock waits (open)

`assertRiderServiceCapacityInTx` takes `pg_advisory_xact_lock(rider)` and then reads the rider's active orders
and the limits configuration on other pool connections while it holds the lock. 16 calls in 60 days, mean wait
9.8 s, max 92 s. Proposal: a transaction-local `lock_timeout` (`set_config('lock_timeout', '5s', true)`) before
the lock, and the two reads on the transaction's own connection, so a held lock cannot stall accepts for more
than the timeout and a busy pool cannot stall the holder. Dispatch-accept path: needs its own concurrency test
before any change.

### 2.5 Nearest post office (open, low volume)

41 calls, mean 857 ms, max 3.0 s. A bounding-box filter on `post_offices` and then a window ordered by squared
distance, joined up to `states`. At this call volume it is not urgent. It is the first candidate for an index on
`post_offices (latitude, longitude)` or a geo index, if traffic grows.

## 3. Summary

| Finding | Status |
|---|---|
| 2.1 Store-schedule heartbeat writes feed realtime decoding | fixed in code with a real-PostgreSQL harness and sabotage run (CI); not deployed |
| 2.2 Inbox twin check (16× fewer buffers) | fixed in code, test with sabotage check |
| 2.3 Redundant type lookups | open: optional patch |
| 2.4 Accept capacity guard lock waits | open: proposal; needs a concurrency test |
| 2.5 Nearest post office | open: low volume |
| #3/#5 geo offer and discount functions per bill | input to W7-01 |
