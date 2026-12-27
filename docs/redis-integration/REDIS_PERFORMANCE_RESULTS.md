# Redis — Performance Results

Results measured on the implementation branches. **Nothing here is deployed yet, so there are no production
results.** Every row compares against `REDIS_PERFORMANCE_BASELINE.md` or states that it is a local measurement.
No percentage is claimed without both numbers.

## 1. Outage behaviour (local fake-RESP server, production mode)

Branch `feat/redis-wave2`, harness `failure-modes-v4` (scratchpad; not committed — it binds 127.0.0.1 only).

| Scenario | Baseline (`main`) | Now |
|---|---|---|
| Server accepts but never replies — first cache read | pending after 6 s | settles at 253 ms (cache deadline), returns a miss, caller uses the database |
| Same — first lock attempt | pending after 6 s | settles at 502 ms (command ceiling); money ticks skip, opted-in housekeeping ticks run locally (515 ms) |
| Same — calls after 5 failures | each call waits again | 0 ms: breaker open, calls go straight to the database |
| Connection refused | per-call reconnect attempts | first lock 8 ms, then 0 ms with the breaker open |
| Server recovers | — | breaker closes on the first successful probe; a fresh socket is opened |
| Blocking command on the command connection | unbounded | 501 ms (and never used by production code) |

## 2. Cache correctness and load shedding (local)

| Measurement | Result |
|---|---|
| 100 concurrent misses on one key (`getOrLoad`) | 1 loader call (single-flight) |
| 25 concurrent commission resolutions for one store | 4 queries total (one resolution), then 0 per call while cached |
| 30 concurrent store-load lookups for one store | 1 count query |
| 20 concurrent prevent-services rule loads | 1 rules query and 1 `prevent_services_expire_due()` call (previously one each per call when Redis was down) |
| Invalidation right after a large-value load (20 runs) | 0 stale values left in Redis; with the ordering fix removed, 20 of 20 runs left the old value (sabotage run) |
| Invalidation while a load is in flight | stale result answers its own waiters, is not cached; a caller arriving after the invalidation reloads |
| Commission rule ending at `effective_to` | leaves the cache at `effective_to` (test with an 80 ms rule); previously could stay cached up to 5 min |

## 3. Redis traffic removed by design (not yet measured in production)

These remove Redis round trips; the size of the saving in production must be measured after deployment against
§2 of the baseline (43 of 100 ops/s snapshot).

| Path | Before | After (L2 off, the default) |
|---|---|---|
| Commission lookup, L1 miss | Redis GET (+ SET on DB load) | none |
| Store load, L1 miss | Redis GET (+ SET) | none |
| Prevent-services rules, every call | Redis GET (no L1 at all) | none; L1 serves for 30 s |
| Route cache, memory miss | Redis GET (+ SET on compute) | none; memory → database table → upstream |
| Worker health probes | 3 new authenticated connections every 2 min (one per worker) | none (heartbeat file) |

## 3a. Real Redis 8 (local Docker), Waves 0–2

Local Windows + Docker Desktop; not comparable with the production network (VPS → Redis p50 2.52 ms).

| Measurement | Result |
|---|---|
| `getOrLoad` warm L1 | p50 0.032 ms, p95 0.069 ms, p99 0.093 ms |
| `getOrLoad` warm L2 (Redis) | p50 1.922 ms, p95 2.742 ms, p99 37.886 ms |
| 200 cold callers on 4 processes, one key | 4 database loads (L1 only); 1 load with the shared L2 |
| Cross-process invalidation | p50 6 ms, max 21 ms |
| Redis stalled (accepts, never replies) | cache read returns in 270 ms (250 ms deadline); lock in 510 ms (500 ms) |
| Redis refused | 100 callers → 1 database load in 32 ms; open breaker answers in < 5 ms; recovery 327 ms after Redis returns |
| Pub/Sub after a connection kill | resubscribed in 231 ms |
| BullMQ schedule after a non-persistent restart | re-registered 28–91 ms after Redis returns (`keepRepeatingScheduled`) |

## 3b. Customer menu (Wave 4), local benchmark

`backend/test-support/menu-bench.ts`: synthetic store with 129 items (the largest store in production today), 12
categories, 65 images, no orders; local PostgreSQL 17 and Redis 8 in Docker; 300 sequential requests per mode, each
request = `getMenuVersion` + `getMenuByStoreId` (the route's database work; rating, ETA and status reads not included).

| Mode | p50 | p95 | p99 | SQL statements per request |
|---|---|---|---|---|
| Cold — database every time (the path before Wave 4, minus its REST categories call) | 61.44 ms | 98.46 ms | 199.29 ms | 5.12 |
| Snapshot in process memory | 20.71 ms | 26.34 ms | 54.27 ms | 2.89 |
| Snapshot from Redis L2 (memory copy cleared before each request) | 23.81 ms | 30.17 ms | 47.77 ms | — (0 snapshot loads) |

Snapshot size: about 200 KB in memory for 129 items (UTF-16 estimate); 2.6 KB in Redis after brotli (synthetic text
compresses unusually well — real menus will be larger). The remaining ~20 ms per request is the version query and the
per-request pricing reads (offers, flash sales); commission is cached.

The REST categories call removed from the menu loader is not in the "cold" row: locally there is no REST server (the
call took 7.1 s to fail), and in production its cost was never measured separately. No production improvement is
claimed until it is measured after deployment.

**Reference runs on the current code (2026-12-23).** Same harness, 129 items, 300 requests per mode, local Redis 8
for the L2 row; three runs, all shown (p50 / p95 / p99 ms; statements per request).

| Mode | Run 1 | Run 2 | Run 3 (with a host probe) |
|---|---|---|---|
| Cold — menu rows from the database every request | 49.77 / 174.25 / 450.44; 3.18 | 40.22 / 84.67 / 134.27; 3.10 | 49.55 / 309.84 / 511.77; 3.22 |
| Snapshot in process memory | 11.44 / 18.71 / 28.93; 1.05 | 10.00 / 15.19 / 50.18; 1.03 | 9.93 / 13.76 / 65.43; 1.06 |
| Price inputs reloaded every request | 26.69 / 53.90 / 144.15; 4.04 | 24.58 / 35.70 / 86.41; 4.04 | 23.33 / 31.21 / 132.41; 4.04 |
| Signed-in customer, snapshot in memory | 17.52 / 66.83 / **7260.56**; 2.26 | 15.42 / 23.54 / 40.63; 2.09 | 14.72 / 20.57 / 28.98; 2.05 |
| Snapshot from Redis L2 (memory copy cleared every request) | 16.64 / 111.93 / 343.96; 1 database load | 38.52 / 208.34 / **5992.37**; 131 database loads | 13.97 / 18.19 / 28.72; 0 database loads |

The medians and statement counts agree across runs; the p99 values do not, and the two multi-second p99 values
(at least 4 requests of 300 each) were investigated rather than discarded:

* Every Redis call on these paths has a 250 ms deadline (`runCommand` → `withTimeout`), so Redis can add at most
  that per call. Runs 1 and 2 each logged one Redis `Command timed out` (the 500 ms command ceiling). In run 2 that
  opened the breaker, and the next 131 requests loaded the snapshot from the database instead of waiting for Redis
  (the designed fallback), which is where the 131 database loads come from.
* Run 3 logged every request over 500 ms with its start time (`BENCH_SLOW_MS=500`) while a separate process
  (`backend/test-support/host-stall-probe.mjs`: `SELECT 1` and `PING` every 50 ms on their own connections, no client
  timeouts) watched the same PostgreSQL and Redis containers. The 7 slow requests (0.5–3.9 s) were all in the
  warm-up and cold modes, which make no Redis reads, between 19:49:09 and 19:50:09 UTC. Between 19:48:51 and
  19:50:08 (the bench's data seeding, warm-up and cold modes) the probe saw 7 stalls of 304–496 ms, each starting on
  PostgreSQL **and** Redis at the same instant, and none in the remaining 6.5 minutes; its own event loop never
  lagged more than 85 ms. Probe totals: PostgreSQL p50 2.1 / p99 73.7 ms (7,387 calls), Redis p50 2.1 / p99
  64.9 ms (7,438 calls); on the idle host (15 s, nothing else running) p99 was 3.4 and 3.0 ms.
* Redis's own slow log, which times execution inside the server (no network, no client), shows the same: in run 1
  (started 19:24:53 UTC) an `INFO` took 4.25 s at 19:28:43; in run 2 (started 19:40:05) the snapshot `GET` and `SET`
  took 0.57 s and 0.60 s at 19:42, where the breaker opened. A single trivial command takes that long only when the
  server process itself is descheduled. Free memory was not recorded during these runs; checked later the same evening, the host had 0.5–1 GB of its
  12 GB free.
* Conclusion: the outliers are pauses of the local Docker Desktop VM (CPU and memory starvation) or its port
  forwarding, which both services share, not the Redis client. They hit whichever mode is running at the time. Local p99 values on this host are
  therefore not comparable between runs; medians and statement counts are.

**Redis unavailable (2026-12-23).** `BENCH_REDIS_FAULT=refused` (nothing listens on the Redis port) or `stalled`
(a local socket accepts the connection and never answers), L2 on (`REDIS_CACHE_ENABLED=true`,
`MENU_SNAPSHOT_REDIS=true`) with the production client settings (`REDIS_OPTIONAL=false`), 300 requests per mode:

| Redis | Snapshot copy in memory (the usual case during an outage) | Memory copy cleared before every request (worst case) | First 10 requests of the worst case (ms) |
|---|---|---|---|
| Healthy (run 3 above) | 9.93 / 13.76 / 65.43; 1.06 | 13.97 / 18.19 / 28.72; 0 database loads | — |
| Refusing connections | 10.54 / 26.45 / 91.22; 1.08 | 42.89 / 59.53 / 73.69; 3.12; 300 database loads | 55.5, 47.3, 47.7, 45.5, 45.0, 48.9, 44.6, 55.1, 59.5, 42.4 |
| Accepting and never answering | 10.31 / 14.37 / 31.81; 1.03 | 54.88 / 159.22 / 336.73; 3.18; 300 database loads | 632.6, 328.5, 89.8, 111.4, 115.5, 49.9, 48.1, 48.5, 47.7, 88.5 |

* Every request returned the full menu; none failed.
* With Redis refusing connections, a request costs the same as without Redis (the cold path, about 3.1 statements).
* With Redis silent, the first requests wait for the cache deadline (250 ms per Redis read) until five failures open
  the breaker (632.6 and 328.5 ms); after that requests go straight to the database, except one half-open probe
  every 5 s, which adds up to one deadline to the request that carries it (p95 159 ms, p99 337 ms). Snapshot
  writes to Redis run in the background and never delay a request.
* While the snapshot copy is in process memory, a Redis outage costs nothing measurable.

## 3c. Public configuration (Wave 5), local benchmark

`backend/test-support/public-config-bench.ts`: 3 synthetic customer plans (2 prices, 4 benefits each) and 10 category
tiles; local PostgreSQL 17; 300 sequential calls per mode, measured with nothing else running (a first run taken while
the backend test suite was running showed several times higher "off" latencies and was discarded).

| Call | Cache off p50 / p95 / p99 | Cache on p50 / p95 / p99 | Statements per call (off → on) |
|---|---|---|---|
| `listCustomerSubscriptionPlans(true)` | 26.85 / 32.53 / 39.49 ms | 0.01 / 0.02 / 0.11 ms | 9.94 → 0 (1 + 3 per plan) |
| `listUserAppCategories(FASHION)` | 7.28 / 9.01 / 10.21 ms | 0.01 / 0.03 / 0.07 ms | 1.86 → 0 |

"On" is an in-process hit (one load per 30 s / 60 s per instance). Production numbers depend on the real plan count
and the VPS → database round trip and must be measured after deployment.

## 3d. Customer menu prices in the version (W4-02), local benchmark, before and after

Same harness, same machine, same session (2026-12-21), run once on `b1d19aa8` (before) and once with W4-02 (after);
129 items, 300 sequential requests per mode, each = version check + menu. **The host disk was saturated during both
runs** (480–630 % disk time, queue length 9–13), so latencies are noisy and higher than in §3b; the statement counts
do not depend on the machine.

Correction to §3b: the harness read `pg_stat_database` 1.2 s after each mode, but since PostgreSQL 15 an idle
backend flushes its counters only every 10 s, so counts came out low (a path that runs at least one statement showed
0.77). It now waits 11 s. The §3b counts (5.12 / 2.89) are close to the corrected "before" counts below (5.06 / 3.05).

| Mode | Before p50 / p95 / p99 | Statements | After p50 / p95 / p99 | Statements |
|---|---|---|---|---|
| Cold — menu rows from the database every request | 61.07 / 113.85 / 203.28 ms | 5.06 | 48.58 / 80.29 / 168.28 ms | 3.13 |
| Snapshot in process memory | 24.43 / 41.49 / 82.59 ms | 3.05 | 10.76 / 29.95 / 68.31 ms | 1.05 |
| Signed-in customer, snapshot in memory | 27.28 / 45.64 / 76.16 ms | 3.04 | 16.51 / 27.85 / 56.85 ms | 2.07 |
| Price inputs reloaded on every request (the first request of each 2 s window per store per instance) | — | — | 25.61 / 57.52 / 183.45 ms | 4.04 |
| Snapshot from Redis L2 (memory copy cleared before each request) | 24.83 / 39.90 / 65.15 ms | — | 15.04 / 20.69 / 34.13 ms | — |

Where the statements went: before, every menu request read offers and flash sales (2) besides the version query
(1); commission came from the display cache. After, those reads are shared by the version check and the pricing and
memoised for 2 s per store, so a steady-state request runs only the version query; the first request of a window runs
4 (version, commission version check — menu prices now use the authoritative commission — offers, flash sales). A
signed-in customer adds one indexed read of their flash-sale redemptions at the store (2.07). No flash sales were
active in the benchmark store; with one active, a signed-in request also runs the existing "already used" lookup.

An earlier "after" run on the same day gave Redis L2 p50 44.01 ms and one Redis command timeout, the next 15.04 ms:
Redis L2 latency on this host is not stable enough to compare. No production improvement is claimed; production
must be measured after deployment.

## 3e. Customer geo lookup (Batch B ranks 1, 2 and 4), local benchmark

`backend/test-support/geo-bench.ts`, 2026-12-21, local PostgreSQL 17 and Redis 8 in Docker, one synthetic geo
hierarchy (state → region → district → division → post office → pincode, removed afterwards), 200 sequential calls
per mode. Statements are `xact_commit + xact_rollback` read 11 s after each mode. Latencies are local Docker on
Windows and are not production figures; the statement counts do not depend on the machine.

| Call | Cache off (every call before this change) p50 / p95 | Statements | Cache on (in-process) p50 / p95 | Statements |
|---|---|---|---|---|
| `resolveGeoLocation` (refs + 12 offer/coupon binding lookups) | 28.99 / 53.49 ms | 14.00 | 16.08 / 25.38 ms | 12.02 |
| `resolveGeoRefs` (refs only) | 12.86 / 18.35 ms | 2.00 | 0.035 / 0.076 ms | 0.01 |
| `resolveGeoServiceAvailability` (GET `/v1/geo/services`) | 20.61 / 32.12 ms | 5.00 | 8.28 / 11.50 ms | 3.02 |

* Before this change `/v1/geo/services` and the food and grocery layouts called `resolveGeoLocation`, so
  `/v1/geo/services` ran 14 + 3 = **17** statements per call (derived from the two measured parts; the old code
  was not run separately). Now 3 with the refs cached, 5 on a miss.
* Featured FOOD/GROCERY resolved geo twice per call (2 × 14 = 28); now once (12 on a refs hit, 14 on a miss).
* Geo work on one cold Home open (section 7.1 of HOME_DISCOVERY_TRACE.md: 8 resolves ≈ 112 statements when the
  chain is fully seeded) becomes 4 binding resolves + 2 refs-only resolves ≈ 4 × 12 + 2 = **50** per instance
  while the refs are cached (derived from the per-call counts above).
* The geo-bound offer and coupon ids are still read on every call (12 statements; admin edits, used at checkout).
* Redis: the refs are never stored in Redis (`redis: false`). With `REDIS_CACHE_ENABLED=true` and a local Redis
  the lookup sent no Redis command and wrote no key (cache results: 200 `l1_hit`, 200 `bypass` for the L1-cleared
  mode; the bench's own 200 L1-invalidation broadcasts are the only commands). An L1 miss costs the same 2
  statements (p50 10.74 ms). With Redis configured but unreachable: same statements, p50 13.01 ms on a miss and
  0.049 ms on a hit, no error.
* Found while measuring: cache keys may not contain whitespace, and the first version of the key
  (`geo:refs:700001|west bengal`) would have been skipped silently by the Redis layer. Keys are now
  percent-encoded per part (tested against `fullKey`). No other `getOrLoad` key in the backend takes free text.

## 3f. Food-home "items under ₹X" (Batch B rank 3), local benchmark, before and after

`backend/test-support/items-under-price-bench.ts`, 2026-12-21/22, local PostgreSQL 17 in Docker, 20 synthetic
stores × 3 items (10 with a merchant offer, 5 of those with an item list in `merchant_offer_applicability`), one live
flash sale on 7 stores, the signed-in customer has used it at one store; 30 calls per mode; no Mapbox (straight-line
km). "Before" is the same bench on the previous code (the three changed files swapped back in, then restored).
Latency is local Docker on Windows, not a production figure.

| Mode | Before p50 / p95 | Statements | After p50 / p95 | Statements |
|---|---|---|---|---|
| Grouped rails, signed out | 240.06 / 388.73 ms | 53.03 | 27.27 / 48.23 ms | 6.00 |
| Grouped rails, signed in | 260.38 / 737.55 ms | 78.20 | 36.55 / 78.78 ms | 13.03 |
| Flat list, signed out | 233.10 / 268.08 ms | 57.03 | 25.17 / 56.64 ms | 6.03 |
| Flat list, signed in | 277.05 / 440.43 ms | 78.10 | 36.19 / 78.51 ms | 13.03 |

* Where they went (signed out, 20 stores): before = nearby 1 + food filter 1 + items 1 + the same flash-sale query
  once per store (20) + merchant offers one store after another (20) + applicability per store with offers (10) = 53.
  After = 1 + 1 + 1 + flash 1 + offers 1 + applicability 1 = 6, whatever the number of stores.
* Signed in: before, +3 per store with a flash sale (two stale-reservation UPDATEs and one usage read: 7 × 3 = 21);
  after, +3 in all. The remaining ≈4–5 per call in the signed-in rows is the commission display cache reloading its
  20 stores once per 30 s (`merchant_store_commission_rules` and friends in the per-table statistics); it falls in
  whichever mode is running at the time and is the same in both versions.
* One earlier "after" run showed a 3.6 s slowest signed-in call and noisier counts; a rerun with per-table statistics
  (`BENCH_TABLE_STATS=1`) gave the stable figures above (slowest call 149 ms). Not explained beyond host noise.
* Prices unchanged: `foodHomeItemsUnderPrice.pg.test.ts` checks the batch loaders against the per-store loaders
  and every listed price against the store menu's price (signed out, and after using a flash sale at one store); three
  sabotages were caught.

## 3g. Customer location search (Batch B rank 9), local benchmark, before and after

`backend/test-support/search-bench.ts`, 2026-12-22, local PostgreSQL 17 in Docker (migration 0665 applied), 10
synthetic stores (5 FOOD, 5 GROCERY) × 3 dishes, a FOOD search for a word only they use, 30 calls. A local stub
stands in for Supabase REST and counts the RPC requests; it answers with an empty list, so the "before" run lists no
dishes (only the counts compare). "Before" is the same bench on the previous `merchant.service.ts` (swapped back
in, then restored).

| | Database statements per call | REST requests per call | Local p50 / p95 |
|---|---|---|---|
| Before | 4.20 on the pool, + 2 more through PostgREST | 2.00 | 30.59 / 60.83 ms |
| After | 5.00 | 0.00 | 31.42 / 37.39 ms |

* Before: name/cuisine/items query 1 + menu-category query 1 + serviceability gate 1 + store-type query 1 on the
  pool, and the two search functions over REST (each one statement in the database). After: the two functions on
  the pool, the same two queries and the gate; the store-type query is gone (the gate already keeps only the requested
  types). The 0.20 extra per call in the before run (6 transactions in 30 calls) is not attributed; autovacuum on the
  freshly inserted rows is a likely source.
* The REST hop is an HTTPS round trip from the server to Supabase in production; the local stub costs almost nothing,
  so the local latency says nothing about that saving. Not measured in production.
* Results are unchanged: `search.geo.pg.test.ts` checks that a FOOD search lists only food stores and their dishes
  (and GROCERY only grocery), prices read as before ("120.5"), and that with today's production function
  definitions the search still answers from its other queries and logs the failure once; 3 sabotages caught.

Search suggestions (rank 10): not benchmarked. Production holds 9 visible stores and 582 active menu items, so the
two suggest queries are small either way; the change is for correctness (C6) and keeps 2 statements per call.

## 3h. Customer store list card values (Batch B rank 15, part of rank 5), local benchmark

`backend/test-support/store-list-bench.ts`, 2026-12-23, local PostgreSQL 17 in Docker, 20 synthetic FOOD stores × 4
menu items (photos and prep times), a prep buffer and 2 ratings each; `GET /v1/merchants?distanceMode=air&limit=80`
through the real route (Fastify inject), 30 requests per mode, two runs (both shown).

| | Database statements per request | Local p50 / p95 |
|---|---|---|
| Cache off (`STORE_LIST_ENRICHMENT_CACHE=off`: the same queries as before the change) | 9.00, 9.00 | 38.24 / 70.82 ms, 36.30 / 87.68 ms |
| Cache on, warm | 4.07, 4.07 | 21.53 / 29.03 ms, 24.13 / 41.47 ms |

* Removed on a warm request: ratings, completed-order counts, menu prep averages, prep buffers and menu hero photos
  (each was one query for all listed stores). Remaining: the nearby-stores function, card media, offer headlines and
  schedule times. The 0.07 per request (2 transactions in 30 requests) is not attributed, as in §3g.
* A cold request costs the same 9 statements as before. With the production TTL (60 s) each backend instance reloads
  each listed store's values at most once a minute. Not measured in production, where every removed statement is
  also a round trip to the pooler.
* Output unchanged: real PostgreSQL 3/3 (cached = uncached loaders, cold and warm; route bodies identical with the
  cache off, cold and warm); a one-off comparison of the previous route against the new one over 40 varied synthetic
  stores (12 requests, 206 cards) found no differences; 3 sabotages caught.
* Staleness: a new rating, a completed order, or a menu photo, prep time or kitchen buffer change shows on list cards
  within 60 s per instance (display only). Offer headlines and open/closed are not cached.

## 4. To be measured after deployment (requires approval to deploy)

* `redis_commands_total` and `redis_cache_requests_total{result}` from `/metrics` for 24 h before/after.
* Provider console ops/s and connections for the same windows.
* Menu, store-list and checkout server time (`Server-Timing`) against baseline §3.
