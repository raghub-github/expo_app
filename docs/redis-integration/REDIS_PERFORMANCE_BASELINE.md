# Redis — Performance Baseline

Only measured values are recorded here. Every row names its source. Anything not measured is listed in §5 as
"not measured" rather than estimated. Improvement claims belong in `REDIS_PERFORMANCE_RESULTS.md` and must compare
against a row of this file.

## 1. Network: backend container → production Redis

Source: owner ran 50 sequential `PING`s from inside the production backend container (2026-12-20).

| Metric | Value |
|---|---|
| p50 round trip | 2.52 ms |
| p95 round trip | 3.33 ms |
| max | 3.87 ms |
| samples | 50 |

Consequence used in code: cache calls give up after 250 ms (`REDIS_CACHE_TIMEOUT_MS`), every other command after
500 ms (`REDIS_COMMAND_TIMEOUT_MS`). Both are about 75× / 150× the measured p95, so they only fire on a real stall.

## 2. Production Redis database (provider console, owner, 2026-12-20)

| Metric | Value |
|---|---|
| Plan | Essentials, free, 30 MB, $0/month |
| Memory used | 11.8 MB (39.3 %) |
| Keys | ≈ 3,400 |
| Network (current period) | 616.7 MB of 5 GB |
| Throughput (snapshot) | 43 of 100 ops/s |
| Engine | Redis 8 |
| High availability / persistence | none / none |

Earlier audit reading (2026-12-20, `REDIS_CAPACITY_PLAN.md` §1): ~8 ops/s average, 12 connections, network out
≈ 4.8 GB/month extrapolated. The console's 43 ops/s is a point-in-time snapshot; the two readings are not
contradictory (average vs instant) but the network figures differ (extrapolation vs current-period counter) and must
be reconciled from the console's period start date (open item U-12).

## 3. Public API server time (production, before any Redis caching)

Source: `REDIS_API_COVERAGE.md` "Production timing sample" — backend `Server-Timing: app;dur`, sequential requests,
2026-12-20 04:43 UTC. Server p50 / p95 in ms:

| Endpoint | p50 | p95 |
|---|---:|---:|
| Home – nearby stores | 1 | 1 |
| Store list – road | 71 | 81 |
| Store list – air | 65 | 79 |
| Food home layout | 68 | 121 |
| Geo services | 69 | 94 |
| App assets (customer) | 3 | 13 |
| Subscription plans | 24 | 25 |
| Food items under price | 74 | 79 |
| Weather | 29 | 30 |
| Store menu (one store) | 112 | 138 |

Client-side p95 values in the same sample (324 ms – 4,034 ms) are dominated by the network path from the test PC,
not by server time.

## 4. Failure behaviour before the client hardening (local fake server)

Source: fake-RESP harness, production mode, 2026-12-20 (`REDIS_EXISTING_AUDIT.md` §5).

| Scenario | Before (`main`) |
|---|---|
| Redis accepts TCP but never replies | every cache/lock call still pending after 6 s (no deadline) |
| Connection refused | calls fail, no circuit breaker (each call retried the connection) |

## 5. Not measured yet (needs staging or production approval)

| Item | Why not measured | Needed for |
|---|---|---|
| Authenticated endpoint timings (cart, checkout, order status, profile) | needs a test account on staging; no real orders/payments allowed in production | Waves 7–10 |
| Cache hit ratios in production | caches not deployed | Wave 2 results |
| Postgres query counts per request | needs pg_stat_statements on staging / approved read-only sampling | Wave 14 |
| Mobile cold start, screen render, memory, FPS | no physical devices here | Wave 13 |
| Load test throughput / saturation | only on staging, never production | Wave 16 |
| Redis memory per key family | `MEMORY USAGE` sampling on production needs approval | Capacity |
