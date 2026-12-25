# Redis — Capacity Plan

**Redis alone does not make GatiMitra ready for millions of users.** Capacity at that scale also depends on Postgres
sizing and query plans, the connection pooler, the number of backend instances, the network path, the apps' polling
and rendering, and external APIs. This plan covers the Redis part only.

## 1. Measured today (2026-12-20)

| Metric | Value |
|---|---|
| Registered customers / stores / riders | 475 / 14 (606 menu items) / 24 |
| Orders | 99 ever; 6 in 7 days; 16 in 30 days |
| Sign-ins | 34 in 7 days |
| Redis memory | 11.45 MB (all BullMQ) |
| Redis traffic | ~8 ops/s; 12 connections (11 production) of 30 |
| Redis network out | ≈ 4.8 GB/month |
| Public API server time | 1–112 ms p50 (`REDIS_API_COVERAGE.md`) |

### 1a. Production Redis plan and usage (provider console, owner, 2026-12-20)

| Item | Value |
|---|---|
| Plan | Essentials free tier: **30 MB**, **100 ops/s** throughput limit, 5 GB network per period, $0/month |
| Used | 11.8 MB (39.3 %), ≈ 3,400 keys, 616.7 MB network this period, **43 ops/s** at the snapshot |
| Features | Redis 8; no high availability; no persistence; transport and access settings: see the private audit (S-01) |
| Round trip from the backend container | p50 2.52 ms, p95 3.33 ms, max 3.87 ms (50 PINGs) |
| Services with `REDIS_URL` | backend, payment-worker, eta-worker, notification-worker, outbox-relay, ws-gateway |
| Services without it | dashboard, partnersite, cxsite, coredash, rider-web |

**Consequence:** this database already carries BullMQ, locks, the OTP limiter, workflow state and pub/sub. At 43 of
100 ops/s (snapshot) there is no room for cache traffic, and without persistence a provider restart loses queued jobs
and lock state. Therefore Redis L2 caching is **off by default in code** (`REDIS_CACHE_ENABLED` must be set to `true`
explicitly), the migrated caches run in-process (L1), and the route cache's Redis tier follows the same switch.

## 2. Assumptions (labelled; replace with measurements as traffic grows)

| Assumption | Value | Basis |
|---|---|---|
| Daily active / registered | 10 % | common for delivery apps; to be measured |
| Peak concurrent sessions / DAU | 10 % | lunch/dinner peaks |
| API requests per active session | 0.3 /s | browsing + order polling (8 s list, 4 s status while an order is live) |
| Orders per DAU per day | 0.25 | food + parcel + ride combined |
| Peak active orders | 10 % of daily orders | 40-minute average order life in the peak hour |
| Riders online at peak | 1.2 × peak active orders | |
| Rider location updates | every 5 s | to be checked against the rider app setting |
| Stores | max(14, registered / 400) | marketplace ratio |
| L1 (in-process) hit rate on cacheable reads | 50 % | conservative |

## 3. Workload by scale

| Registered | DAU | Peak sessions | Peak API req/s | Orders/day | Peak active orders | Riders online | Location updates/s | Stores |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 100 | 10 | 3 | 25 | 3 | 4 | 1 | 14 |
| 10,000 | 1,000 | 100 | 30 | 250 | 25 | 30 | 6 | 25 |
| 100,000 | 10,000 | 1,000 | 300 | 2,500 | 250 | 300 | 60 | 250 |
| 1,000,000 | 100,000 | 10,000 | 3,000 | 25,000 | 2,500 | 3,000 | 600 | 2,500 |
| 5,000,000 | 500,000 | 50,000 | 15,000 | 125,000 | 12,500 | 15,000 | 3,000 | 12,500 |

## 4. Redis sizing

Per-item sizes (estimates unless stated): menu snapshot (brotli) ≈ 6 KB average (a sampled production menu response: 118.7 KB raw → 7.7 KB with brotli, measured in optimisation Phase 02);
availability hash ≈ 200 B; candidate list ≈ 2 KB; compact route result ≈ 300 B (3–8 KB if geometry is cached);
counter ≈ 100 B; BullMQ job ≈ 1.3 KB. Overhead/fragmentation factor 1.3; stale menu versions ×1.5.

| Dataset | 10 k | 100 k | 1 M | 5 M |
|---|---:|---:|---:|---:|
| Menu snapshots | 0.2 MB | 2.3 MB | 23 MB | 113 MB |
| Item full-config (10 % of items accessed per 15 min) | 0.2 MB | 2.4 MB | 24 MB | 120 MB |
| Store availability + metadata | < 0.1 MB | 0.3 MB | 3 MB | 15 MB |
| Store candidates (geo buckets × type) | 0.2 MB | 2 MB | 20 MB | 60 MB |
| Geo layouts, zones, config, plans, banners | 1 MB | 2 MB | 4 MB | 8 MB |
| Offers + pricing rulesets + commission | 0.1 MB | 0.5 MB | 4 MB | 15 MB |
| Search (capped at 5,000 keys) | 1 MB | 5 MB | 15 MB | 15 MB |
| Routes (compact, 10 min window) | < 0.1 MB | 0.1 MB | 0.6 MB | 3 MB |
| Active orders + tracking | < 0.1 MB | 0.1 MB | 1.3 MB | 6 MB |
| Rider presence + GEO (R10) | < 0.1 MB | 0.1 MB | 0.9 MB | 4.5 MB |
| Rate limits + OTP counters | 0.1 MB | 0.4 MB | 4 MB | 20 MB |
| BullMQ (reconcile; push queue if enabled, 1 h retention) | 4 MB | 5 MB | 14 MB | 50 MB |
| **Total × 1.3 overhead** | **≈ 9 MB** | **≈ 26 MB** | **≈ 150 MB** | **≈ 560 MB** |
| Suggested plan (dataset size, with headroom ≥ 40 %) | 100 MB | 250 MB | 250–500 MB | 1 GB (split cache/ops) |

| Throughput / connections | 10 k | 100 k | 1 M | 5 M |
|---|---:|---:|---:|---:|
| Redis ops/s at peak (≈ 2 per L1 miss + limiter + location) | ~100 | ~1,000 | ~10,000 | ~50,000 |
| Read/write ratio | 10 : 1 | 10 : 1 | 8 : 1 | 6 : 1 |
| Network out at peak (≈ 1.5 KB/op) | 0.15 MB/s | 1.5 MB/s | 15 MB/s | 75 MB/s |
| Connections (3 per backend instance + workers + gateway + web) | 12 | 15 | 25–40 | 60–120 |
| Pub/Sub messages/s (status + throttled location) | < 1 | 10 | 150 | 750 |

A single Redis primary handles these rates; at 5 M the cache and ops databases should be separate and the backend
horizontally scaled. **The current free plan already caps connections at 30** (11 in use by production), and secondary sources report a
~5 GB/month network cap for free databases (to verify in the console). Measured output is already ≈ 4.8 GB/month,
so adding caches to this database would hit its limits long before 10 k users.

Postgres relief (estimate, to be measured): menu opens skip ~6 of ~8 queries on a hit; with a 90 % hit rate that is
roughly 70 % fewer menu-path queries; list/layout endpoints save 1–2 queries per hit. External API relief: Mapbox calls
are already reduced by the 3-tier route cache — its hit rate is not measured today (R2-05 adds the metric).

## 5. Upgrade thresholds (alerts)

| Signal | Threshold | Action |
|---|---|---|
| Memory used / plan | > 60 % for 3 days | upgrade plan |
| Evictions on the ops database | any | incident: queues/locks at risk |
| Connections | > 70 % of plan | upgrade plan; check for leaks |
| Ops/s | > 70 % of plan cap | upgrade plan |
| Round trip from backend | p99 > 5 ms (same region) | investigate network/region |
| Cache memory | > 50 MB, or cache ops > 50 % of total | split cache database (LRU, no persistence) |
| BullMQ failed jobs | > 100 in 24 h | alert payment/notification owners |
| Breaker open | any | page on-call; Redis degraded |

## 6. Database layout options (decision U-01)

| Option | Layout | Pros | Cons |
|---|---|---|---|
| A — one paid database | everything in one database, `noeviction`, persistence on | simplest; one credential set | cache growth can push queues/locks toward the memory limit; one policy for two workloads |
| **B — two databases (recommended once caching is enabled)** | `ops`: BullMQ, locks, limiter, workflow state, pub/sub — `noeviction`, persistence on; `cache`: getOrLoad L2, route cache — `allkeys-lru`, no persistence | eviction can never touch jobs or locks; cache can be flushed or resized alone | two databases to provision and monitor |

Until U-01 is decided the free database stays as the ops database only and no cache traffic is added to it.
Candidate sizes from §4: 250 MB is enough for the cache role up to ~1 M registered users; the ops role stays small
(BullMQ + counters, < 20 MB at 1 M). High availability requires a Pro/HA tier.

Indicative public prices (2026-12-21, to confirm in the console for the Mumbai region before any purchase): Essentials
250 MB $5/month (redis.io pricing page); 1 GB about $18–20/month (third-party 2026 summaries, not verified against
the official table); free 30 MB $0. HA/Pro tiers are not estimated.

Measured since the estimate above: the largest production menu (129 items) is a 2,632-byte snapshot entry in Redis
(compressed), below the 6 KB average assumed in §4, so the menu rows of the sizing table are conservative.

## 7. Connection budget (per service, from the code)

| Service | Connections | Notes |
|---|---:|---|
| backend (per container) | up to 3 | command, subscriber (invalidation bus + referral config), queue (only when a job is enqueued) |
| backend during a rolling deploy | up to 6 | two containers for ~1 min |
| payment-worker | ≈ 4 | shared queue connection + one blocking duplicate per worker (2) + scheduler |
| notification-worker, eta-worker | ≈ 2 each | queue connection + one blocking duplicate |
| outbox-relay | 1 | command connection (Redis stream fallback) |
| ws-gateway | 2 | subscriber (pattern subscribe) + command (ticket burn) |
| health checks | 0 | worker probes no longer open connections (was +1 per probe) |
| **Total steady / during deploy** | **≈ 14 / ≈ 17** | the earlier audit observed 12 (11 production) |

Alert at 70 % of the plan's connection limit (§5).
