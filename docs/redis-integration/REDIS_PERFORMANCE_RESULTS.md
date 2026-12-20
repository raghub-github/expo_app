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

## 4. To be measured after deployment (requires approval to deploy)

* `redis_commands_total` and `redis_cache_requests_total{result}` from `/metrics` for 24 h before/after.
* Provider console ops/s and connections for the same windows.
* Menu, store-list and checkout server time (`Server-Timing`) against baseline §3.
