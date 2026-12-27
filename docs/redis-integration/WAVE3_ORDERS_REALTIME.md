# Wave 3, workstream D: active orders, realtime, ride and parcel

Branch `wave3/d-orders-realtime`, rebased onto `feat/redis-wave2` at `6428ac47` (originally based on
`c720af45`). Sections 1-5: local Docker PostgreSQL 17 (schema only, migrations to 0665) and local Redis.
Section 6: GitHub Actions `pg-integration` (PostgreSQL 17.6), because local Docker was down. No
production access, no deploys, no app builds. All rows are synthetic and removed after each run.

Tasks: D-01 (server cost of an open order screen), W10-01 (order-state push with polling as the
fallback), W11-01 (ride and parcel operational state: supply freshness and assignment concurrency), and
the follow-up W14-01 finding 2.1 (store schedule writes, section 6).

---

## 1. Synthetic order fixtures (`backend/test-support/order-fixtures.ts`)

`createOrderFixtures(sql, { kinds?, states? })` creates, under one run id (`GMFX<run>`), in one
transaction:

- two customers (the owner and a second customer for authorisation tests);
- a merchant parent with a restaurant store and a grocery store, a category and two menu items each;
- a rider (`riders.id` is GENERATED ALWAYS with a >= 1000 trigger, so the row uses
  `OVERRIDING SYSTEM VALUE` with an id >= 900000000), a vehicle and a live location;
- one order per (kind, state): kinds food, grocery (a food order from a GROCERY store; the schema has no
  separate grocery type), ride (person_ride) and parcel; states placed, accepted, preparing, assigned,
  picked_up, delivered, cancelled, refunded (ride and parcel skip accepted/preparing, they have no
  merchant). Each order has the rows the detail, tracking and ETA handlers read: orders_core with the
  service row, item lines, a rider trail point, an ETA snapshot and a completed refund row for
  `refunded`. Ride/parcel orders are stored as paid where the detail handler would otherwise start a
  gateway reconciliation, so no run reaches an external service.

`createFixtureRiders(sql, runId, n)` adds up to 16 dispatch-ready riders (onboarding complete, a verified
bike for food, parcel and person_ride, duty ON, a fresh location). `cleanupOrderFixtures(sql, runOrSet)`
removes one run exactly (every text-keyed order table and every restricting foreign key is found from
the catalog), `cleanupAllOrderFixtures` removes every run. Both refuse a database without
`gm_local_dev_marker`.

Test: `backend/test-support/order-fixtures.pg.test.ts`, 2/2 pass (create all kinds and states, assert
rows, clean up twice, zero rows left).

---

## 2. D-01: server cost of one open live-order screen

### Method

`backend/test-support/order-poll-bench.ts` mounts the real customer routes (orders, ETA, rides) in one
process against the local database with the fixtures, and counts statements exactly with
`backend/test-support/pg-wire-counter.ts`: a TCP proxy in front of PostgreSQL that counts the
frontend Execute and simple Query messages and the bytes of this process only, so other workstreams
using the same database cannot distort the numbers (pg_stat_database could not separate them). Work a
request starts in the background is attributed to it by waiting until the connection is quiet. Two
warm-up requests, then five measured requests per endpoint per order. Latency is local and indicative
only (shared 12 GB host under memory pressure).

The per-minute part is a virtual-time simulation of the app's loops for one open order screen (app in
front, screen focused) over ten minutes, averaged over 40 phase offsets between the app-wide loop and
the screen's loop. "Before" encodes the loops of `c720af45`:

| loop | file | cadence |
|---|---|---|
| order detail (screen) | `app/orders/[id].tsx` | 4 s food, 5 s ride/parcel |
| extra detail tick (food screen) | `components/orders/FoodLiveTrackingScreen.tsx` | 8 s |
| app-wide status poll (detail, plus ETA while the socket is down) | `hooks/useOrderRealtime.ts` | 4 s |
| tracking (while the location socket is down) | `app/orders/[id].tsx`, root fallback | 5 s, 20 s |
| ETA (screen) | `app/orders/[id].tsx` | 30 s |
| my-orders list (dock hydration) | `hooks/useActiveOrdersHydration.ts` | 8 s |
| ride / parcel status | `RideAcceptedTrackingScreen.tsx`, `ParcelLiveTrackingScreen.tsx` | 15 s |
| partner chat unread | `hooks/usePartnerChatUnread.ts` | 30 s |

"After" uses the shipped policy in `apps/customer_app/lib/orderLiveCadence.ts` (section 3).

### Per request (exact statements for this process)

Selected rows (full table in the bench output; every endpoint answered 200):

| order | endpoint | statements | response bytes | DB wire bytes |
|---|---|---|---|---|
| food placed / preparing | detail | 17 | 2,076–2,146 | 12.2 KB |
| food assigned / picked up | detail | 22–23 | 2,315–2,414 | 14.8 KB |
| food delivered | detail | 22–25 | 2,480 | 35.6 KB |
| ride assigned / in progress | detail | 22 | 1,963–2,061 | 14.5 KB |
| parcel assigned / picked up | detail | 21 | 1,911–2,009 | 14.4 KB |
| any, no rider | tracking | 3 | 44 | 1.5 KB |
| any, with rider | tracking | 4 | 171 | 2.1 KB |
| live order | ETA | 5 | ~1,270 | 4.5 KB |
| finished order | ETA | 10 | ~1,130 | 10.9 KB |
| ride searching / assigned | ride status | 4 / 8 | 595 / 786 | 2.6 / 4.7 KB |
| any | partner chat unread | 3–4 | 36 | 1.5–1.9 KB |
| customer with 30 orders | my-orders list | 40.8 | 28,998 | 58.4 KB |

Finding D-01-a (fixed in this branch): every food order detail and every my-orders list request also
made one HTTPS request to the Supabase Data API (`getStoresByIdsForOrder` reads `merchant_stores`
through PostgREST). The wire counter does not see it (it is not on the backend pool), and locally the
unreachable Data API costs about 7 s per request in client retries (four attempts), which is why the
local food detail and list latency was ~7.1 s while ride and parcel detail were 35–130 ms. In
production it is one extra HTTPS round trip and a PostgREST transaction on every poll of an open food
order screen. `backend/src/modules/orders/order-store-lookup.ts` now reads the same columns by primary
key with one indexed statement on the backend pool and maps them exactly as the merchants module does;
if that read fails, the Data API read runs as before. Kill switch `ORDER_STORE_LOOKUP_PG=off` (default
on). Only the two polled endpoints (detail, list) use it; invoices, receipts and placement are
unchanged. Effect on the numbers above: +1 counted statement per food detail and per list request,
minus one HTTPS round trip and the PostgREST statements; local latency in section 2.1.

### Per minute, one open screen

| order | scenario | requests/min | statements/min | response KB/min | WS hints/min |
|---|---|---|---|---|---|
| food preparing | before, socket down | 79.0 | 1,087 | 312.7 | 0 |
| food preparing | before, socket up | 49.0 | 967 | 293.5 | 0 |
| food preparing | after, push down | 69.6 | 926 | 293.1 | 0 |
| food preparing | after, push healthy | 8.5 | 153 | 65.4 | 0.8 |
| food assigned / picked up | before, socket up | 49.0 | 1,157 | 299.8–303.3 | 0 |
| food assigned / picked up | after, push healthy | 8.5 | 173 | 66.0–66.3 | 0.8 |
| ride assigned / in progress | before, socket up | 40.5 | 942 | 269.7–272.4 | 0 |
| ride assigned / in progress | after, push healthy | 10.3 | 190 | 67.2–67.6 | 0.5 |
| parcel assigned / picked up | before, socket up | 42.5 | 975 | 272.8–275.7 | 0 |
| parcel assigned / picked up | after, push healthy | 12.3 | 249 | 71.7–72.4 | 0.6 |

With push healthy, one open food screen drops from 49 to 8.5 requests per minute (−83 %) and from 967 to
153 statements per minute (−84 %); ride −75 % requests / −80 % statements; parcel −71 % / −74 %. With
push down the app keeps today's cadence; the small reduction there comes only from the app-wide loop
skipping an order whose detail the screen fetched within 2.5 s (the two loops used to fetch the same
detail twice). The biggest single remaining cost is the my-orders list (40.8 statements and 29 KB per
request for a customer with 30 orders, 2 per minute with push healthy). WebSocket hint traffic is one
frame of about 200 bytes per state change (8 transitions over a food order's life, 5 for a ride, 6 for a
parcel), on top of the gateway's existing heartbeat.

### 2.1 Rerun after the store lookup fix (same harness, same fixtures)

| endpoint | statements, before -> after | local p50, before -> after |
|---|---|---|
| food detail, placed / accepted / preparing | 17 -> 18 | ~7,100 ms -> 66-87 ms |
| food detail, assigned / picked up / delivered | 22-23 -> 23 | ~7,100 ms -> 79-122 ms |
| food detail, cancelled / refunded | 16 / 15 -> 17 / 16 | ~7,076 ms -> 59-99 ms |
| my-orders list, 30 orders | 40.8 -> 41 | 7,168 ms -> 109 ms |
| ride and parcel detail (no store) | unchanged | unchanged (63-154 ms) |

Per minute for one open screen with the extra statement included: food preparing 999 statements/min
before (socket up) and 157 after (push healthy, -84 %); food assigned 1,188 -> 176 (-85 %); ride
assigned 944 -> 191 (-80 %); parcel assigned 977 -> 249 (-75 %). The local latency is indicative only
(local Docker database, no network); in production the change removes one PostgREST HTTPS round trip
from every food detail and list poll. Raw output: the bench prints both tables
(`node --import tsx/esm test-support/order-poll-bench.ts 5`).

---

## 3. W10-01: order-state push, polling as the fallback

### Server

- Event `order.state.changed.v1` on the owner's channel `customer:{customers.id}`:
  `{ type, v: 1, orderId, formattedOrderId, version, status, source, at }`. No personal data. Status and
  source are sanitised word tokens (never free text). `version` is a per-process hybrid logical clock
  (max(now ms, previous + 1)).
- Published (never throws, never blocks the request) from: `publishOrderEvent` for status_changed,
  rider_assigned, force_assignment_completed, tracking.autocancel.v1 and ride_fare_paid (merchant status
  changes publish once per id alias; those are deduplicated within 1.5 s); the rider routes after each
  successful step (accept, reached pickup, pickup OTP / acknowledge / barcode / without verification,
  start ride, complete ride, reached customer, parcel cash collected, delivery OTP, rider cancel); every
  cancellation (`recordOrderCancellation`: customer, merchant, dispatch exhausted, acceptance timeout,
  ride/parcel placement) and refund completion (`syncOrderRefundCompletionMarkers`). Where those two are
  called inside a transaction the hint is sent 1 s later so it normally lands after the commit; the app
  also re-checks when the snapshot still lags the announced status (1.5 s and 4 s).
- The order owner (order id and aliases → customers.id) is cached in process (immutable mapping, 5,000
  entries, 12 h). Redis Pub/Sub carries the hint only; it is never a source of truth.
- `backend/src/modules/realtime/customer-order-state.ts`, wired in `publish.ts`, `rider.routes.ts`,
  `record-order-cancellation.ts`, `order-refund-completion-sync.ts`.

### Authorisation (security fix)

Before: a customer ws ticket listed `order:{id}` for any order id in the request body, unchecked. Order
ids are sequential (`GM10000042`) and order channels carry the rider's live location, so a customer
could follow another customer's rider. Now a customer ticket names only order channels of orders that
customer owns (one indexed query; on a database error no order channels), plus `customer:{own id}` from
the verified session (never from the body). Rider, merchant and dashboard tickets are unchanged. The
response adds `features: ["order-state-v1"]`.

### ws-gateway

`services/ws-gateway/src/app.ts` (testable core) and a thin `index.ts`. Adds `customer:*` to the Redis
pattern subscription and advertises `features` in the ready frame. Existing patterns, ticket checks,
close codes (4001 invalid ticket, 4002 replay) and heartbeat are unchanged.

### Customer app

- `lib/orderStatePush.ts`: event parsing; per-order version gate across id aliases (drops duplicate and
  delayed events, bounded to 200 orders); a coalesced single-flight refetch runner (a burst costs one
  fetch plus one follow-up); confirm refetch while the snapshot lags; push health = socket open AND the
  ticket advertises the feature AND the gateway's ready frame advertises it AND the customer channel is
  subscribed (so an old gateway or a backend with the kill switch off never slows polling).
- `hooks/useOrderRealtime.ts`: applies hints (refetch the order snapshot; an unknown order refreshes the
  my-orders list), reconciles every order on socket (re)open, re-plans its poll immediately when push
  health changes (and fetches at once when push is lost in the foreground).
- `lib/orderLiveCadence.ts`: one place for every cadence. Push healthy: detail, app-wide status and
  my-orders list every 30 s, screen ETA every 60 s, the food screen's extra 8 s tick off. Push not
  healthy: exactly the previous cadence. App in background or screen not focused: no polling. The
  finished ride whose fare is still open keeps its 3 s poll regardless (money path, U-30 owner decision
  pending).
- Wired in `app/orders/[id].tsx`, `components/orders/FoodLiveTrackingScreen.tsx`,
  `hooks/useActiveOrdersHydration.ts`. Old app builds ignore the new event type
  (`isCustomerOrderStatusEventType` does not match it) and keep polling as today.

### Kill switches (all default on)

| switch | off means |
|---|---|
| `CUSTOMER_ORDER_STATE_PUSH` | no hints, no customer channel in tickets; apps keep the fast cadence |
| `WS_TICKET_ORDER_OWNERSHIP` | customer tickets accept any order id again (previous behaviour) |
| `CUSTOMER_ORDER_OWNER_CACHE` | owner read from PostgreSQL on every hint |
| `ORDER_STORE_LOOKUP_PG` | order detail and list read store fields through the Data API again |
| `REDIS_REALTIME_ENABLED=false` (existing) | every realtime publish is a no-op |

### Deploy order

Backend and ws-gateway first (either order), then the app. Any mix is safe: the app slows polling only
when both the ticket and the gateway advertise `order-state-v1` and the customer channel is subscribed.

### Tests

| test | result |
|---|---|
| `backend/src/modules/realtime/customer-order-state.test.ts` | 8/8 |
| `backend/src/modules/realtime/customer-order-push.pg.test.ts` (local PostgreSQL + Redis) | 4/4 |
| `services/ws-gateway` `npm test` (with `REDIS_INTEGRATION_URL`) | 6/6 (5/5 without Redis) |
| `apps/customer_app/lib/orderStatePush.test.ts` + `orderLiveCadence.test.ts` | 15/15 at `1d79d17c`; 16/16 with the list cadence (`3db52175`); full `npm test` 469/469; `tsc` clean |

Covered: another customer cannot get a customer's channel or order channels; kill switches restore the
old ticket; rider tickets unchanged; a status change reaches the owner once (alias double-publish
deduplicated), rider location does not, the other customer hears nothing; duplicate, delayed and missing
events; reconnect reconciliation; socket down → previous cadence; background → paused.

Sabotage runs (backup, break, run, restore, `cmp` byte-identical each time):

| safeguard broken | test that failed |
|---|---|
| ticket ownership filter accepts any id (`ws-ticket.routes.ts`) | push.pg: "a customer's ticket names their own channel and only their own orders" |
| gateway no longer subscribes `customer:*` (`app.ts`) | gateway: pattern unit test and the real-Redis delivery test |
| hint gate accepts an equal version (`orderStatePush.ts`) | "gate: duplicate and delayed events are dropped" |
| app-wide poll keeps running in the background (`orderLiveCadence.ts`) | "background or hidden screen: nothing polls" |
| alias dedupe window 0 (`customer-order-state.ts`) | "dedupe applies only when asked (alias double-publish)" |

Typechecks: backend `tsc` clean; customer app `tsc` clean; ws-gateway `tsc` clean (after the named `ioredis` import fix).

---

## 4. W11-01: ride and parcel operational state

### 4.1 Stale or offline riders counted as available (fixed)

`GET /v1/rides/availability` (`getNearbyRideSupply`, used by the customer ride and parcel booking
screens to list vehicle options, nearby rider markers and `nearbyRiderCount`) counted every duty-ON
rider in the pickup box with a GPS fix of ANY age, plus riders known only from a duty-log point of the
last 24 h or from their HOME address. `RIDER_LOCATION_MAX_AGE_MINUTES = 15` was declared and never
used. Dispatch never offers a new order to such riders: `loadRiderGps` requires a
`rider_current_locations` fix no older than `RIDER_DISPATCH_LOCATION_STALE_MAX_AGE_SECONDS` (default
3600 s), measured from `COALESCE(gps_captured_at, updated_at)`. So a customer could be shown a vehicle
option and riders that dispatch would never offer the booking to, and the booking would end in "no
rider found".

Fix (`backend/src/modules/rides/ride.availability.service.ts`): a rider counts as available only with
duty ON and a `rider_current_locations` fix inside the dispatch offer window, measured exactly like
dispatch (`rideSupplyLocationMaxAgeSeconds()` returns `riderDispatchLocationStaleMaxAgeSeconds()`, so
the two can never drift). The duty-log and home-address fallbacks no longer count. Same single
statement; dispatch, pricing, cancellation and payout rules are untouched. Kill switch
`RIDE_SUPPLY_LOCATION_FRESHNESS=off` restores the earlier listing. Product question Q-W11-1 below.

Test `backend/src/modules/rides/ride-supply-freshness.pg.test.ts` (local PostgreSQL, seven synthetic
riders: fresh, inside the window, stale fix, old fix delivered late, duty-log only, home only, duty OFF):
4/4 pass with the fix; with the previous query (sabotage: HEAD version swapped in) 3/4 fail (stale,
duty-log-only and home-only riders were listed); restored byte-identical (`cmp`).

### 4.2 Assignment concurrency on PostgreSQL

The accept path (`acceptOrderForRider`) claims an order with a conditional UPDATE
(`... WHERE id = $1 AND rider_id IS NULL ...`) inside a transaction that first takes
`pg_advisory_xact_lock(riderId)` (§43 per-rider capacity). The test
`backend/src/modules/rider/rider-accept-race.pg.test.ts` drives the real accept path on the local
database with deterministic interleavings: it holds the riders' advisory keys from its own session,
waits until `pg_locks` shows every accept parked at its claim (so every accept has already passed its
pre-check), changes the world, then releases.

- Several riders accepting the same order at once: exactly one owner, every other accept gets 409, and
  the service rows agree. The existing guard holds for food, parcel and ride (no double assignment).
- Found (fixed): a cancellation that commits between an accept's pre-check and its claim was
  overwritten for food and parcel. The food and parcel claim UPDATEs checked only `rider_id IS NULL`, so
  the late claim set `status = 'accepted'` on the cancelled order and attached the rider (the test saw a
  cancelled parcel come back as `accepted`). Ride was already safe (its claim also requires
  `status = 'assigned'`). Fix (`backend/src/modules/rider/rider.orders.service.ts`): the claim UPDATE now
  re-evaluates the pre-check's own availability rule atomically: food requires the orders_food row to
  be uncancelled and in the configured dispatchable statuses, parcel requires the same
  `current_status` list as its pre-check (one shared constant). No new rule; the late accept gets the
  existing 409 "Order already assigned".

Results: 6/6 pass with the fix. With the previous claim code swapped in (sabotage), the two
cancellation cases fail (food and parcel; the parcel case returns `status = 'accepted'` for a
cancelled order) and the four others pass; restored byte-identical. The first run on the unmodified
code showed the same parcel failure (the food cases could not run then because the local database
had no food rider-accept-flow row; the test now inserts it when missing and removes it).

### 4.3 Redis GEO / hashes / sorted sets for rider presence

Not implemented: not justified by the evidence. Production has 24 riders in total; the supply query
reads `rider_current_locations` (one row per rider) through a bounding box in one statement
(two statements per request (catalog + supply), 22–91 ms locally with 16 fresh riders in the box), and dispatch reads the same table. A Redis GEO index would add a second presence
store that must be kept consistent with PostgreSQL (the freshness rule above would have to be
duplicated), a network hop, and a failure mode, to save sub-millisecond work on a few dozen rows. Revisit
when the rider count is in the thousands or the supply query shows up in slow-query logs; the natural
shape then is a GEO set per city keyed by rider id with the fix time in a sorted set for expiry, written
by the location ping and read by availability only, with PostgreSQL staying authoritative for dispatch.

### 4.4 Per-step cost of the ride and parcel flow

`backend/test-support/ride-flow-bench.ts` (exact statements via the wire counter; every outbound
HTTP attempt counted per host and refused, so nothing leaves the machine):

| step | endpoint / function | result locally | statements | local ms | provider attempts |
|---|---|---|---|---|---|
| supply (person_ride) | GET `/v1/rides/availability` | 200, 16 riders | 2 | 40–91 | none |
| supply (parcel) | GET `/v1/rides/availability?serviceType=parcel` | 200, 16 riders | 2 | 22–38 | none |
| supply with trip length | GET `/v1/rides/availability?tripKm=` | 200, 16 riders | 2 | 23–25 | none |
| fare quote | POST `/v1/rides/quote` | 503 ROUTE_UNAVAILABLE | 0 | 3 | none |
| fare quote batch | POST `/v1/rides/quote-batch` | 503 ROUTE_UNAVAILABLE | 0 | 3 | none |
| rider accept (ride) | `acceptOrderForRider` | assigned | 79 | 540–738 | none |
| rider accept (parcel) | `acceptOrderForRider` | assigned | 69 | 429–476 | none |
| tracking, status, ETA, history per state | see section 2 | 200 | 3–22 | 10–160 | none |

The quote refuses before any statement because no routing engine is configured locally and the
bench sent no app distance (`modules/distance/authoritative-trip-distance.ts`: the server routes the
trip itself through the shared route cache; with no route a quote shows the app's distance as
unverified if one was sent, otherwise 503; a booking always needs the server route). Not measured
locally: booking (server route + fare engine), waiting, OTP, completion and payment (Razorpay) - they
need routing credentials, fare configuration or the payment gateway, which this workstream must not
use. Statements per step for those are a staging measurement (follow-up F-W11-2).

The accept path is the most statement-heavy single step (69–79 statements including its
post-accept side effects); it runs once per order, so it is a follow-up candidate, not a polling
cost.

---

## 5. Open questions and follow-ups

| id | question / follow-up | current behaviour kept |
|---|---|---|
| Q-W11-1 | Product: customer-visible ride/parcel supply now equals the dispatch offer window (duty ON and a fix no older than `RIDER_DISPATCH_LOCATION_STALE_MAX_AGE_SECONDS`, default 1 h). With 24 riders, fewer vehicle options may show at quiet times; that is the honest picture (dispatch would not offer to the hidden riders). Confirm, or set `RIDE_SUPPLY_LOCATION_FRESHNESS=off`. | dispatch rule unchanged |
| Q-W11-2 | A rider whose accept loses to a cancellation gets the existing 409 "Order already assigned" (the message used for every lost claim). A clearer "Order was cancelled" would need a rider app copy decision. | existing message |
| Q-W10-1 | `GET /v1/eta/orders/:id` has no authentication (no auth plugin in `eta.routes.ts`, no global hook in `index.ts`): anyone can read the ETA view (promise, stage, live and prep context) of any sequential order id, and each such call can trigger a live ETA recomputation for that order every 45 s. It needs the customer ownership rule (and rider/merchant equivalents) - the customer app already sends its session token. Not changed here because rider and merchant apps may call it too; needs their owners. | unchanged |
| Q-W10-2 | Rider, merchant and dashboard ws tickets still accept any order id (only customer tickets are now ownership-checked). Rider: should be limited to assigned/offered orders; merchant: own stores' orders. Needs those apps' owners. | unchanged |
| Q-W10-3 | `rider.orders.service.ts` publishes some `status_changed` events inside the transaction (about lines 7457 and 7604), i.e. before commit. The customer hint inherits that; the app's confirm refetch (1.5 s, 4 s) and the 30 s fallback cover it. Moving those publishes after commit is a rider-module change. | unchanged |
| Q-W10-4 | Payment finalisation hint for food checkout (webhook / verify) belongs to the checkout code (workstream C); `ride_fare_paid` is covered. Suggested: call `hintOrderStateChanged(orderId, null, "payment")` after the finalisation commits. | not added |
| Q-W10-5 | Hint versions are a per-process clock. With several backend replicas, clock skew could make a newer hint look stale on the app (it is dropped and the 30 s fallback poll catches up). If production runs more than one backend replica, a per-order sequence (e.g. `orders_core.updated_at` in ms) is the stronger version. | per-process clock |
| F-OUTBOX | No outbox change is required. Optional later: publish the customer hint from `services/outbox-relay` (after-commit by construction) once the relay's 2 s poll is acceptable for this path; the event shape stays the same. | not changed (not this workstream) |
| F-W11-1 | The accept path costs 69–79 statements per accept (once per order). Candidate for a later pass (batching the post-claim reads), no rule change. | unchanged |
| F-W11-2 | Statements per step for quote, booking, waiting, OTP, completion and payment need staging (routing credentials, fare configuration, payment gateway). | not measured |
| F-D01-1 | The my-orders list is now the largest remaining cost of an open screen (about 41 statements and 29 KB per request for a customer with 30 orders, 2 per minute with push healthy). A lighter "active orders only" variant for the dock would cut most of it. | unchanged |
| U-30 | The finished ride whose fare is still open keeps its 3 s poll regardless of push (money path; owner decision pending). | unchanged |

---

## 6. Store schedule writes (W14-01 finding 2.1, follow-up)

Production read-only data (60 days, `POSTGRES_QUERY_PLANS.md` section 2.1): Supabase Realtime change
decoding is the largest database cost (2.18 M calls, about 6.3 h), and more than 98 % of the published row
changes are store schedule writes: `merchant_store_availability` 126,706 updates and `merchant_stores`
126,411 (467 HOT). The harness below shows why: every evaluation of a due store rewrote the same values.

### 6.1 Where the per-tick writes came from

Per evaluation of a due store, before this change (the harness counts them, table in 6.4):

| writer | table | what it rewrote |
|---|---|---|
| `updateStoreScheduleCursor` (every evaluation, in `finally`) | `merchant_store_availability` | reason code, `last_schedule_evaluated_at = NOW()`, next transition, `updated_at` |
| outside-hours cleanup (`schedule_closed_cleanup`) | `merchant_store_availability` | six columns to NULL that were already NULL, `updated_at` |
| vacation close (every evaluation while a closure is active) | `merchant_store_availability` | the same closed values, `last_toggled_at = now`, `updated_at` |
| `syncLiveScheduleColumnsForStore` (every evaluation) | `merchant_stores` | five live columns, `live_status_updated_at = NOW()`; the trigger also moves `updated_at` |

`live_status_updated_at` has its own index (`merchant_stores_live_status_updated_at_idx`), so every one of
those `merchant_stores` updates is non-HOT, which matches the 467 HOT out of 126,411.

Which stores are evaluated every 30 s tick (due query in `runStoreScheduleTickOnce`): a cursor that is NULL
or within 45 s, a manual close or prompt about to expire, `live_status_updated_at IS NULL`, or "schedule
closed while any of `is_active`, `is_accepting_orders`, `is_available`, OPEN". Two kinds of store are
therefore evaluated on every tick indefinitely:
- 24-hour stores: their cursor is always NULL (the harness asserts it);
- the stuck case: phase closed and `merchant_stores.is_active` still TRUE with the other flags off. The
  engine deliberately does not treat `is_active` alone as online (`merchantStoresRowHasStaleOnlineFlags`,
  `storeRowShowsStaleOnlineSignals`), so nothing ever clears it, and the due query keeps selecting it.
Each such store cost 2 availability updates and 1 `merchant_stores` update per 30 s (8,640 a day).

### 6.2 Change

`store-schedule-engine.ts`: each of those four writes now has `IS DISTINCT FROM` on the values it writes
and is skipped when nothing differs. Open/close decisions, the due query and every transition write
(`applySchedule*`, `syncMerchantStoresOnlineTriple`, reconcile) are unchanged.
- Cursor: written when the reason code or the next transition changes. The "re-check in 6 h" fallback
  (`now + 6 h` for manual close without an end time, forced lock, no hours, auto-open off) moves on every
  evaluation, so a stored fallback is kept while it is still more than 45 s ahead and not later than the
  new one: the store is then re-evaluated no later than before, and that evaluation writes a fresh value.
- Outside-hours cleanup: only when one of the cleared columns still holds a value.
- Vacation close: only when one of the written columns differs. Re-applying an identical vacation close
  no longer moves `last_toggled_at`.
- Live columns: only when phase, next open, next close or the override flag changes, or to backfill
  `live_status_updated_at IS NULL` (kept, the due query relies on it).
Kill switch `STORE_SCHEDULE_CONDITIONAL_WRITES=off` (default on) restores the unconditional writes.

### 6.3 Readers checked (git grep over backend, apps, dashboard, partnersite, cxsite, Coredash, packages)

| column | readers | effect of writing it only on change |
|---|---|---|
| `merchant_store_availability.status_reason_code` | none outside the engine's own write | none |
| `merchant_store_availability.last_schedule_evaluated_at` | none | now "last evaluation that changed the cursor" |
| `merchant_store_availability.next_schedule_transition_at` | engine due query only; dashboard and Partner Site compute their own value (`computeNextScheduleTransitionIso`) | none (same value, or an earlier re-check for the 6 h fallback) |
| `merchant_store_availability.updated_at` | none found (no SELECT of it; writers only) | moves only on real changes |
| `merchant_store_availability.last_toggled_at` | merchant app header line "Last: Auto closed · time" (`MerchantHeader.tsx`, via `services/storeStatusApi.ts`), dashboard store status card "Last activity" and Partner Site dashboard (date and time) | vacation: keeps the moment the vacation close was applied instead of the last re-evaluation (all other writers already set it only on transitions) |
| `merchant_stores.live_status_updated_at` | engine `IS NULL` backfill check; passed through by `merchant-store-sql.ts` and Partner Site `store-operations`; no UI or app reads it | now "last time a live column changed" |
| `merchant_stores.updated_at` (set by trigger on every UPDATE) | customer menu version and ETag (`getMenuVersion`, `store_version`); dashboard store APIs pass it through and the area-manager store page shows it as "Updated At"; the subscription job's `ms.updated_at` is `merchant_subscriptions`, not this table | the menu version/ETag moves only when the store row really changes (fewer full menu refetches, same content); "Updated At" shows the last real change instead of the last evaluation for stores evaluated every tick |
| Realtime UPDATE events on both tables | Partner Site dashboard and food-orders pages refetch store status (1.5 s debounce); customer app ignores no-op events (U-30) | fewer refetches; transitions still emit events |

### 6.4 Evidence: real-PostgreSQL harness

`backend/src/modules/merchant-partner/store-schedule-writes.pg.test.ts` runs `runStoreScheduleTickForStore`
on synthetic stores: two settling ticks, then 5 steady ticks per case, asserting no new row version (xmin)
on either table, zero rows written on the wire, and the same visible state; transitions must write and
reach the outcome the engine produced before. Rows written per tick are counted from PostgreSQL's
CommandComplete replies (`test-support/pg-wire-counter.ts` now also parses the server side). The CI
baseline lacks the schedule tables, so `test-support/store-schedule-tables.ts` creates them for the run and
drops only what it created.

Results on GitHub Actions `pg-integration` (PostgreSQL 17.6, CI baseline schema), same harness on both
commits. Before: run 51979979494 on 6040756b (harness added, engine unchanged). After: run 51980399429 on
93a1e9fd (conditional writes). Rows written per steady tick (5 steady ticks per case, after 2 settling ticks):

| case | before: rows per steady tick | before: ticks with a new row version | after: rows per steady tick | after: ticks with a new row version |
|---|---|---|---|---|
| within slot, open | availability 1, stores 1 | 5/5 | none | 0/5 |
| outside hours, closed | availability 2, stores 1 | 5/5 | none | 0/5 |
| off day, closed | availability 2, stores 1 | 5/5 | none | 0/5 |
| stuck: closed, `is_active` TRUE | availability 2, stores 1 | 5/5 | none | 0/5 |
| manual close until a time | availability 1, stores 1 | 5/5 | none | 0/5 |
| manual close, no end time | availability 1, stores 1 | 5/5 | none | 0/5 |
| scheduled closure (vacation) | availability 2, stores 1 | 5/5 | none | 0/5 |
| 24-hour store, open | availability 1, stores 1 | 5/5 | none | 0/5 |
| after the schedule opened a store | availability 1, stores 1 | 5/5 | none | 0/5 |
| after the schedule closed a store | availability 2, stores 1 | 5/5 | none | 0/5 |
| kill switch off (within slot, open) | availability 1, stores 1 | 5/5 | availability 1, stores 1 | 5/5 |

Writes that must stay are unchanged in both runs: the opening tick writes status log 1, availability 2,
stores 2; the closing tick the same; a schedule edit that moves the slot away from now closes the store on
the next tick with the same writes. On the old engine every case failed only at the "no new row version"
assertion (`merchant_stores` xmin), after the visible-state and outcome assertions had passed, which shows
the open/closed outcome, reasons and live columns are the same with and without the change.

Test counts in the "Tests on the current production schema" step: before 32 pass / 13 fail (10 of them the
store schedule steady-state assertions, 3 pre-existing `financial-rules/process-event.pg.test.ts`
failures); after 42 pass / 3 fail (the same 3 pre-existing failures, also failing on the base commit
6428ac47 in run 51975600641), 2 skipped. Because that step fails on the pre-existing tests, the "after
pending migrations" step did not run in either run.

Sabotage protocol for the whole change: the new engine was backed up, the commit under test carried the
original engine (identical to 6428ac47), CI ran (before run above, 10 of 11 cases fail as expected, the
kill-switch case passes), the new engine was restored from the backup and compared byte-identical (`cmp`)
before it was committed. In-run check that the harness detects rewrites: the kill-switch case asserts 5/5
rewrites with `STORE_SCHEDULE_CONDITIONAL_WRITES=off` and passes in both runs.

What a production day loses: every evaluation of an unchanged store used to cost 1 `merchant_stores` and 1-2
`merchant_store_availability` row versions (each decoded by Realtime, the `merchant_stores` one never HOT);
it now costs none. A store that is evaluated on every tick (24-hour stores, stuck stores) went from 8,640
row versions a day to the ones its real transitions need. The exact production reduction needs the
counters after deploy (`pg_stat_user_tables.n_tup_upd` on the two tables, and the Realtime decode calls).

### 6.5 Questions (current behaviour kept)

| id | question | kept |
|---|---|---|
| Q-SS-1 | Stuck stores (schedule closed, `is_active` TRUE, other flags off) are selected by the due query on every tick, but neither the evaluation nor the reconcile ever changes them (`is_active` alone is deliberately not "online"). After this change they cost a few reads and zero-row statements per tick each, no writes. Either drop `is_active` from the due query's "flags say open" clause or let the reconcile clear it; both are open/close-logic decisions for the engine owner. | unchanged |
| Q-SS-2 | Vacation: the "Last: Auto closed" time now stays at the moment the vacation close was applied instead of following the latest re-evaluation. What the merchant sees before and after: section 6.6. Confirm this is the intended time. | conditional (set `STORE_SCHEDULE_CONDITIONAL_WRITES=off` to restore) |
| Q-SS-3 | `ensureAvailabilityRow` runs `INSERT … ON CONFLICT DO NOTHING` on every evaluation; it writes no row version but consumes a sequence value each time. Harmless; an `INSERT … SELECT … WHERE NOT EXISTS` would avoid it. | unchanged |

### 6.6 Q-SS-2: what the merchant sees during a vacation, before and after

Where the time is shown (all read `merchant_store_availability.last_toggled_at` and
`last_toggle_type`, which is `AUTO_CLOSE` during a vacation):

- merchant app header, store offline: `Last: Auto closed · 03:41:12 pm` (time only, IST, no date);
- dashboard store status card, "Last activity", and Partner Site dashboard: the same moment with
  date and time.

When a vacation store is evaluated (each evaluation used to write `last_toggled_at = now()`):

- the merchant app's status poll: `GET /v1/merchant-partner/stores/:id/status` starts a background
  evaluation on every call. The app polls every 60 s while in the foreground and again when it
  comes back to the foreground. The response is read before that background evaluation finishes,
  so it carries the time written by the previous poll;
- the Partner Site status snapshot (at most one evaluation per store every 20 s while it polls);
- an operating-hours edit or a status change by the merchant, Partner Site or dashboard;
- the 30 s schedule tick only when the store is due. A store in vacation has all online flags off
  and its cursor at the vacation end, so the tick picks it up only in the last 45 s of the vacation.

Before (one vacation applied at 09:00:04, merchant app open from 15:40):

| moment | merchant app header | dashboard / Partner Site |
|---|---|---|
| 09:00:04, vacation applied | `Last: Auto closed · 09:00:04 am` | 27 Dec 2026, 09:00:04 am |
| 15:40:10, app opened (first poll) | `Last: Auto closed · 09:00:04 am`, or the time of the last Partner Site or dashboard evaluation | same |
| 15:41:12, next poll | `Last: Auto closed · 03:40:10 pm` (the previous poll) | 27 Dec 2026, 03:40:10 pm |
| every following minute while the app is open | the time of the previous poll, about one minute ago | the same, moving |
| day 3 of the vacation | the time of the last poll, any day | the date and time of the last poll |

After (default): the time is the moment the vacation close was applied, `Last: Auto closed ·
09:00:04 am`, on every poll and every day of the vacation (dashboard and Partner Site: 27 Dec 2026,
09:00:04 am). It moves only when something the vacation close writes really changes, and then to
that moment:

- the vacation end is changed (`manual_close_until` differs);
- someone opens or closes the store by hand during the vacation (`updated_by`, `last_toggle_type`
  or the online flags change), and the next evaluation applies the vacation close again;
- a manual override or schedule-end prompt is set on the row and the vacation close clears it.

Unchanged: the line text, `last_toggle_type` (`AUTO_CLOSE`), the store staying closed, the
vacation end shown elsewhere, and every non-vacation path (they already set `last_toggled_at` only
on a real open or close). With `STORE_SCHEDULE_CONDITIONAL_WRITES=off` the time follows the latest
evaluation again. Question for the owner: is "closed since the vacation began" the intended
meaning? The before-behaviour looks like an artefact of rewriting identical rows: the time
changed although nothing was toggled.

### 6.7 Tables the five skipped pg tests need in CI (`baseline-migrations.txt`)

The CI baseline (`backend/test-support/pg-ci/schema.sql`, 89 tables) lacked these. Each test lists only the tables its fixtures and awaited code path use
(`orderFixtureTables({ kinds, states })`), so the skip reason names exactly what is missing:

| test | missing in the CI baseline |
|---|---|
| `order-store-lookup.pg.test.ts` (food, grocery; preparing) | rider_current_locations |
| `customer-order-push.pg.test.ts` (food; preparing, picked_up) | rider_current_locations, order_rider_tracking |
| `ride-supply-freshness.pg.test.ts` | rider_current_locations, customer_ride_service_catalog |
| `test-support/order-fixtures.pg.test.ts` (every kind and state) | rider_current_locations, order_rider_tracking, orders_parcel, order_refunds |
| `rider-accept-race.pg.test.ts` | rider_current_locations, orders_parcel, platform_service_rider_accept_flow, platform_service_assignment_limits, platform_dispatch_assignment_settings, order_rider_dispatch_exclusions, order_rider_assignment_events, order_rider_assignments_current, delivery_assignments (static scan of the awaited path; the side effects after the claim are fail-open) |

Migrations per table. "Later" lists every migration in `backend/drizzle` and `dashboard/drizzle`
that changes the table (ALTER, index, constraint). "Clean" means it applies with `ON_ERROR_STOP`
on top of `schema.sql` plus the migrations before it in this table.

| table | created by | later changes | what else the migrations touch | clean on schema.sql |
|---|---|---|---|---|
| rider_current_locations | backend 0352 | backend 0541 (index), 0620 (`gps_captured_at`) | 0352: a `DO` block that copies and drops a legacy `rider_live_locations` table (absent in CI, so skipped), then creates the view `rider_live_locations`; it also adds 2 indexes to rider_location_events and creates `prune_rider_location_events`, so rider_location_events (0259) must come first. 0541, 0620: this table only. 0353 only names it in a comment. | yes after 0259 (needs `riders`, present) |
| customer_ride_service_catalog | backend 0265 (dashboard 0265 is identical) | none (0503, 0573-0575 only insert or update rows) | 0265 seeds 6 public catalog rows; nothing else | yes. Do not add 0503 (new assignments table), 0573/0574 (billing_pricing_rules, absent) or 0575 (app_static_assets, absent) |
| order_rider_tracking | backend 0084 | backend 0097 (default `orders_core`, which 0084 already sets), 0471 (adds session_id, assignment_id, service_type, sequence_number, source + an index) | 0084: also the view `order_rider_tracking_latest`. 0097: also order_events, order_eta_snapshots and order_kitchen_timeline (absent). 0471: also creates tracking_config (one seed row) and tracking_sessions. 0393 and 0483 (merchant store reset) only delete from it inside a function body | 0084 yes. 0097 no (order_kitchen_timeline). 0471 yes. Production's columns need 0084 and 0471 |
| platform_service_rider_accept_flow | backend 0277 | none | 0277 also creates order_rider_dispatch_assignment_audit, which references order_dispatch_sessions (created by 0276 with order_dispatch_rider_notifications and two wave-settings tables, each seeded) | only after 0276 (0276 is clean: orders_core, riders present) |
| platform_service_assignment_limits, platform_dispatch_assignment_settings | backend 0285 | backend 0286 (unique constraint; skips itself when 0285 already made it) | 0285 also creates two audit tables and their triggers, rider_dispatch_eligibility_audit, and alters order_rider_dispatch_assignment_audit's CHECK (from 0277) | only after 0276 and 0277 |
| order_rider_dispatch_exclusions | backend 0281 | none | this table only (orders_core, riders present) | yes |
| delivery_assignments | backend 0093 | none | 0093 also creates order_tracking_tokens, rider_location_history and a legacy rider_live_locations table (0352 later replaces it with a view, so 0093 must come before 0352) | yes, if ordered before 0352 |
| order_rider_assignment_events, order_rider_assignments_current | backend 0182 | none outside 0182 | 0182 creates 19 billing and ledger tables (ledger_*, payment_*, refund_*, order_*_lines, rider_tracking_points, ...) | no: references billing_tax_configs, absent |
| orders_parcel | none in backend/drizzle; dashboard 0067 | backend 0505 (43 columns, 3 CHECKs, 6 indexes; dashboard 0505 the same), 0533 (pickup_wait_seconds), 0648 (proof columns; dashboard 0648 the same) | dashboard 0067: also order_providers (4 seed rows), order_provider_mapping, no-op `IF NOT EXISTS` on orders_core/orders_food/orders_ride and their indexes, a guarded FK on orders_core. 0505: also adds 7 columns to orders_core (`IF NOT EXISTS`, already in the baseline). 0648: also changes order_delivery_images (absent) | 0067 would apply, but CI applies only backend/drizzle. 0505 and 0533 yes after 0067. 0648 no |
| order_refunds | backend 0008 (dashboard 0008 the same) | backend 0023 (indexes), 0029 (constraints), 0422, 0483_order_refunds_customer_capture, 0484, 0485 (unique index), 0523 (index); dashboard 0023, 0029, 0112 (indexes), 0113 (FK to orders_core). Data only: 0487. Tables that reference it: 0009, 0498 (dashboard 0487) | 0008 is the 1,615-line unified order schema: 17 tables (5 already in the baseline), 13 enum types, triggers, RLS | no: `CREATE TRIGGER order_rider_assignments_updated_at_trigger` and others already exist in the baseline |

Added to `baseline-migrations.txt` after a read-only production catalog check (2026-12-27):
0084, 0259, 0265, 0352, 0471, 0541 (geo_fresh_idx), 0620 (gps_captured_at), 0642, in that order.
Applied to an empty Postgres 17 (PGlite, with a `riders` stub) and compared line by line with the
production catalog (columns and their order, types, nullability, defaults, indexes, constraints,
view definitions, the prune function):

| object | result |
|---|---|
| rider_location_events (16 columns, 7 indexes) | matches: 0259 creates the table and 4 indexes, 0352 the other 2. 0262, 0350, 0353 and 0561 add nothing more |
| rider_current_locations (11 columns, 6 indexes, PK, UNIQUE, FK) | matches (0352, 0541, 0620) |
| view rider_live_locations, function prune_rider_location_events | match (0352) |
| order_rider_tracking (15 columns, 4 indexes) and view order_rider_tracking_latest | match (0084, 0471) |
| customer_ride_service_catalog (11 columns) | matches (0265; 6 seed rows of product configuration) |
| tracking_config (from 0471; 0642 adds 8 columns) | 22 of production's 26 columns, same order. Missing pickup_radius_m, drop_radius_m, enforce_pickup_geofence and enforce_drop_geofence: no migration creates them and no code reads them |
| tracking_sessions (from 0471) | 17 of 18 columns. Missing geo_state (0473), left out because 0473 also creates tracking_violations, which was not part of the check |

No test reads tracking_config or tracking_sessions: none of the 269 modules the three tests import
queries them. Row-level security is not part of the comparison (the tests connect as the table
owner, which it does not restrict).

In CI (run 52074797947) the store lookup, order push (3 of 4; the Redis case needs
`REDIS_INTEGRATION_URL`, which this workflow does not set) and ride supply (4) tests now run and
pass in both steps.

Sabotage run (52075433665, on a temporary branch, deleted afterwards). The two files were backed
up, changed, run in CI, restored and compared byte-identical (`cmp`):

- `getNearbyRideSupply` measured a fix's age from `updated_at` (server receive) instead of
  `COALESCE(gps_captured_at, updated_at)`. Two ride supply cases failed: the listing included
  `oldFixDeliveredLate`, and the assertion "capture time decides, as in loadRiderGps" failed. The
  kill-switch case still passed.
- `mapOrderStoreRow` returned latitude without `Number()`. The store lookup failed: the latitude
  type was `'string'`, expected `'number'`.

That step had 57 tests: 50 passed, 3 failed (exactly these), 4 skipped.

The full fixture test still needs orders_parcel and order_refunds, and neither
has a clean backend migration: keep it local-only unless the owner allows dashboard 0067 or some
other route. The accept race would also need 0276, 0277, 0285, 0286, 0281 and 0093 (each clean in
that order, with extra tables) and the 0182 tables, which have no clean route: keep it local-only
too, or decide separately.
