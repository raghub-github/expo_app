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

## 4. To be measured after deployment (requires approval to deploy)

* `redis_commands_total` and `redis_cache_requests_total{result}` from `/metrics` for 24 h before/after.
* Provider console ops/s and connections for the same windows.
* Menu, store-list and checkout server time (`Server-Timing`) against baseline §3.
