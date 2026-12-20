# Redis — Implementation Roadmap (R0 – R14)

**Status: proposal. Nothing in this roadmap has been implemented, and no task starts before the owner approves the
plan.** Every task follows the engineering cycle in `REDIS_TEST_PLAN.md` §1 and ends as its own reviewable checkpoint.

## 0. How to read this

* Task ids (`R5-01`, …) are referenced from the coverage, key, TTL and invalidation documents.
* **Effort** is in engineer-days for one developer who knows the codebase, including tests. It does not include review
  or soak time.
* **Expected improvement** is an estimate unless it says *measured*. Every estimate is re-measured in R14.
* Paths are relative to the repository root. `backend/src/…` line numbers are from `1d2e14f7`.
* Shared applications: **R** rider app, **M** merchant app, **D** dashboard, **P** partnersite, **C** cxsite,
  **W** workers (payment, notification, eta, outbox-relay, ws-gateway).

### A latency fact that shapes the whole plan

Single-query public endpoints take 24–29 ms of server time in production (subscription plans 24 ms, weather 29 ms),
and the menu takes 112 ms for about 8 sequential database steps. That suggests a backend→Postgres round trip in the
order of 15–25 ms (an inference, not a measurement). Redis Cloud is in the same AWS region as Supabase, so
backend→Redis is probably of the same order; R0-02 measures it.

If that holds, **replacing one Postgres query with one Redis read saves almost nothing**. Redis pays off only where it:
1. replaces **several** sequential queries or an external API call (menu, item configuration, geo layouts, routes);
2. coordinates **several backend instances** (shared limits, leases, invalidation, session revocation);
3. holds **short-lived operational state** with many writers and readers (tracking, presence).

For single-query configuration, the in-process L1 cache is the real speed-up; Redis L2 only adds cross-instance
consistency. The stage order and priorities below follow from this.

### Stage order (adjusted for security urgency and dependencies)

| Order | Stage | Why here | Depends on |
|---|---|---|---|
| 1 | R0 Discovery and verification | done except 4 owner checks | — |
| 2 | R1 Secure infrastructure foundation | Critical findings F-01/F-02, hang risk F-03, silent tick skips F-04 | R0-02, D-1 |
| 3 | R2 Generic cache infrastructure | every later cache uses it | R1-04 |
| 4 | R8 Auth and abuse prevention (R8-01) | personal data in keys, non-atomic limiter in 4 apps | R1-06 |
| 5 | R7-02 Commission invalidation | correctness gap that affects money (F-19) | R2-04 |
| 6 | R5 Menus and offers | heaviest public read (112 ms, ~8 queries) | R2, R5-06 |
| 7 | R4 Home and discovery | layouts and lists; most value at more than 1 instance | R2 |
| 8 | R6 Geo and routing | already cached; harden and compact | R1-04 |
| 9 | R3 Stable public configuration | single-query endpoints: L1 first, Redis optional | R2 |
| 10 | R7-01 Billing rulesets | already L1-cached by version | R2 |
| 11 | R9 Orders and tracking | value grows with live order volume | R2-04 |
| 12 | R12 Background processing | queue hygiene items moved into R1 | R1 |
| 13 | R10 Ride/parcel operational state | only when volume justifies it | R9 |
| 14 | R11 Remaining customer modules | mostly "no Redis" decisions + privacy clean-up | R2 |
| 15 | R13 Reliability and scalability | staging failure and load tests | all |
| 16 | R14 Final verification | release gate | all |

---

## R0 — Discovery and verification

| Id | Task | Status | Evidence / owner action |
|---|---|---|---|
| R0-01 | Inventory, ownership, env, credential exposure, key census, failure experiments, baseline | **Done** 2026-12-20 | `REDIS_EXISTING_AUDIT.md`; private audit |
| R0-02 | Measure the backend→Redis round trip from the VPS (50 PINGs, p50/p95) | **Owner** | read-only command in the private audit; decides D-1 |
| R0-03 | Verify F-12: is `reconcilePendingPayments` safe to run twice at once? Read the production value of `RECONCILER_LEGACY_TICK_ENABLED` (value only, on the VPS) | Code read: agent; value: **owner** | decides whether R1-05 must serialise the reconcile job |
| R0-04 | Check whether production dashboard, partnersite and cxsite have `REDIS_URL` set (presence only) | **Owner** | F-15; affects R1-02 and R8-01 |
| R0-05 | Price a paid plan in ap-south-1 (≥ 250 MB, TLS, replication, AOF, `noeviction`), and check whether TLS is offered on the current plan | **Owner** (provider console) | D-1 cost line |
| R0-06 | Baseline for authenticated endpoints (bill, checkout offers, orders, tracking) using a staging test customer | Agent, after staging exists | `PERFORMANCE_BASELINE.md` has the public baseline |

---

## R1 — Secure infrastructure foundation

### R1-01 Provision production, staging and development databases
* **Module / screens:** infrastructure; every screen benefits indirectly (no plaintext transport, no outage from plan limits).
* **Now:** one free-tier database shared by production and every developer machine; TLS refused; 30-connection cap;
  `volatile-lru`; no AOF (F-01, F-05, F-06, F-08).
* **Justification:** security (S-01/S-02) and correctness of queues and locks under memory pressure (F-06).
* **Design:** decision D-1 (`REDIS_ARCHITECTURE.md` §10): Option B (paid, ap-south-1, TLS, replica, AOF,
  `noeviction`, ≥ 250 MB) if R0-02 p50 ≤ 5 ms, else Option A (Redis 7/8 container on the VPS private network,
  `appendonly yes`, `maxmemory` with `noeviction`, no published port). Staging and development each get a separate free database.
* **Source of truth:** unchanged (Postgres). **Miss / outage:** n/a.
* **Frontend:** none. **Backend:** none. **Database:** none. **Shared apps:** all server apps get new URLs in R1-02.
* **Effort:** 0.5 d (B) / 1.5 d (A, incl. backup and monitoring). **Risk:** low (nothing is switched yet).
* **Expected improvement:** encrypted transport; ≥ 10× connection headroom; queue and lock data never evicted.
* **Tests:** TLS handshake with certificate verification; `ACL WHOAMI` for each user; `CONFIG GET maxmemory-policy`
  equals `noeviction` (read on the new database only); AOF on.
* **Acceptance:** owner confirms the plan and region; connection tests pass from the VPS.
* **Rollback:** delete the unused new database; nothing depends on it yet.

### R1-02 Per-service credentials (ACL users) in server env files
* **Module:** `infra/docker/docker-compose.prod.yml` `env_file` targets; dashboard, partnersite and cxsite env.
* **Now:** a single `default` user, the same password in 7 local env files and the VPS files (S-02, S-04).
* **Design:** ACL users from `REDIS_SECURITY.md` §2 (`gm-backend`, `gm-queue`, `gm-ws`, `gm-dashboard`, `gm-web-otp`),
  `rediss://` URLs, and `REDIS_KEY_PREFIX` per environment. Previous values are kept in a private, out-of-repo note for rollback.
* **Frontend:** none; `EXPO_PUBLIC_*` and `NEXT_PUBLIC_*` must not contain Redis values (a CI grep check is added in R1-06).
* **Effort:** 0.5 d. **Risk:** medium (a typo stops a service). **Tests:** each service connects as its own user;
  denied commands (`FLUSHALL`, `KEYS`, `CONFIG`) are refused for every user.
* **Acceptance:** `CLIENT LIST` on the new database shows each service under its own user name.
* **Rollback:** restore the previous `REDIS_URL` lines and restart the service.

### R1-03 Cut over and retire the old database
* **Order:** payment-worker and other workers → ws-gateway → backend → dashboard / partnersite / cxsite, one restart at
  a time, watching `/v1/health`, tick logs and the reconcile job.
* **BullMQ state:** not copied. The repeatable reconcile job re-registers when the worker starts; completed and failed
  history stays on the old database for 7 days, then goes with it. No keys are deleted from the old database.
* **Credential rotation:** after 7 days with zero connections on the old database, the owner rotates its password,
  then deletes the database. **Effort:** 0.5 d plus 7-day observation. **Risk:** medium.
* **Tests:** OTP send on all four apps; one tick of each lock name runs; payment reconcile completes; ws-gateway
  delivers an order event; dashboard caches work.
* **Acceptance:** zero connections on the old database for 7 days; no errors in the logs.
* **Rollback:** switch `REDIS_URL` back per service (the old database is untouched until it is retired).

### R1-04 Client hardening: connection roles, timeouts, keepalive, circuit breaker
* **Module:** `packages/redis/src/client.ts` (`getRedis`, `getRedisSubscriber`, `ensureRedisConnected`),
  `packages/queue/src/producer.ts`, `packages/queue/src/worker.ts`; new `packages/redis/src/{config,connections,breaker}.ts`.
* **Screens:** login/OTP (all apps), menu, cart bill, checkout, order placement (via `resolveStoreCommission`), ETA, and
  every background tick.
* **Now:** no `commandTimeout`, OS-default keepalive. A stalled connection hangs `withLock`, `cacheGet`, `cacheSet` and
  `checkAndRecordOtpSend` indefinitely (reproduced locally, F-03). BullMQ shares the command connection.
* **Design:** three roles (`cmd` 250 ms, locks 1 s, `connectTimeout` 2 s, `keepAlive` 30 s, `maxRetriesPerRequest` 1;
  `sub`; `queue` without `commandTimeout` and with `maxRetriesPerRequest: null`). Breaker: opens after 5 failures in
  10 s, half-open probe every 5 s. `REDIS_CACHE_ENABLED` and `REDIS_REALTIME_ENABLED` kill switches.
* **Miss / outage:** reads fall back to Postgres within 250 ms; the OTP guard falls back to in-process limits (as
  today); locks follow R1-05.
* **Frontend:** none. **Backend:** the package and the backend bootstrap that calls `ensureRedisConnected`.
  **Database:** none. **Shared apps:** W (BullMQ connection split), D/P/C keep their own clients until R8-01/R11-04.
* **Effort:** 2 d. **Risk:** medium (blocking BullMQ commands must never get the 250 ms timeout; covered by tests).
* **Expected improvement:** a Redis stall costs at most 250 ms per call instead of an indefinite hang.
* **Tests:** the existing fake-RESP failure harness (healthy / refused / stall) must show every call settling within its
  budget; BullMQ worker keeps consuming with blocking pops longer than 250 ms; 13 existing Redis-related tests still pass.
* **Acceptance:** stall scenario: OTP request answers within 1 s; menu and bill answer within their normal time + 250 ms.
* **Rollback:** revert the package version (no data format change).

### R1-05 Lock outage policy, leases and force-assignment state
* **Module:** `packages/redis/src/lock.ts` (`tryAcquireLock`, `withLock`); 19 `withLock("tick:…")` call sites in
  `backend/src/index.ts` (lines ~1425–1930) and 6 reconcilers/pollers; `backend/src/lib/force-assignment.service.ts`.
* **Now:** on any Redis error `withLock` returns `null` and the tick is silently skipped (F-04): store open/close,
  acceptance timeouts, dispatch waves, payment reconcile, subscription renewals and more stop while Redis is down.
  Force-assignment writes swallow errors (F-13).
* **Design:** see `REDIS_ARCHITECTURE.md` §9. Acquire returns `acquired | held-elsewhere | redis-unavailable`;
  `REDIS_LOCK_FALLBACK=local` runs the tick under an in-process mutex while exactly one backend instance runs ticks
  (true today); counter `tick_runs_total{outcome}`. Force assignment returns an error to the admin when its state
  cannot be stored. Before a second instance: Postgres `job_leases` table as fallback (R13-04).
* **Source of truth:** money paths keep Postgres idempotency; the lock only prevents duplicate work. R0-03 decides whether the
  reconcile job needs serialising.
* **Frontend:** dashboard shows the force-assignment error (it already renders API errors). **Database:** none now;
  `job_leases` (additive migration) in R13-04. **Shared apps:** R and M are unaffected (server ticks only).
* **Effort:** 2 d. **Risk:** medium. **Tests:** refused/stall scenarios: every tick still runs once per interval with
  `local`; with `none` it skips and alerts; two concurrent acquirers never both run on healthy Redis.
* **Acceptance:** a 5-minute Redis outage in staging does not stop store schedules, dispatch waves or payment reconcile.
* **Rollback:** set `REDIS_LOCK_FALLBACK=none` (today's behaviour) or revert the package.

### R1-06 Key builder and environment prefix
* **Module:** new `packages/redis/src/keys.ts`; existing key producers (`otpSendGuard.ts` `phoneKey`, `commission.cache.ts`
  `redisKey`, `distance.service.ts`, `restaurantLoad.ts`, `preventServices.engine.ts`, dispatch realert keys,
  `force-assignment.service.ts`, `packages/redis/src/lock.ts`).
* **Design:** `gatimitra:{env}:v1:{domain}:…`, HMAC-SHA256 (server key `REDIS_KEY_HMAC_SECRET`) for phone, email and
  IP. Length and character checks. BullMQ keeps its own `bull:` prefix on the queue connection.
* **Migration:** done together with R1-03 (new database, empty keyspace), so no dual-read is needed.
* **Effort:** 1 d. **Risk:** low. **Tests:** key snapshot tests; no raw 10-digit sequence or `@` in any built key.
* **Rollback:** revert the package version (old database still has old key names until it is retired).

### R1-07 Health checks without connection churn
* **Module:** worker Dockerfiles `HEALTHCHECK`; new `/v1/internal/redis-health` (internal secret).
* **Now:** every worker health check opens a new authenticated connection every 120 s and exits without `QUIT`
  (~2,160 connections/day, F-10).
* **Design:** health checks call a tiny HTTP endpoint inside the worker that reports the existing connection's state.
  The API health check keeps reporting healthy when Redis is down (degraded, not fatal).
* **Effort:** 1 d. **Risk:** low. **Rollback:** restore the previous `HEALTHCHECK` lines.

### R1-08 Development isolation
* Point every local `.env` (backend, `.env.local`, 5 worker `.env`) at the development database; remove production
  credentials from developer machines; document it in `CONTRIBUTING.md`. **Effort:** 0.25 d. **Risk:** low.
* **Acceptance:** `CLIENT LIST` on production shows only VPS addresses.

---

## R2 — Generic cache infrastructure

### R2-01 Metrics
* `packages/redis/src/metrics.ts` observer hook → backend Prometheus counters: `redis_cache_requests_total{key_family,
  result=hit|miss|error|timeout|bypass}`, `redis_command_seconds` histogram, `redis_breaker_state`,
  `redis_pubsub_published_total`, `tick_runs_total`. Key family only (never full keys) as a label.
* **Effort:** 1 d. **Risk:** low. **Acceptance:** dashboards show hit rate per family; cardinality < 100 series.

### R2-02 Codec
* `codec.ts`: JSON with schema tag `{_v, d}`; brotli when > 2 KB (a sampled production menu: 118.7 KB → 7.7 KB, Phase 02 measurement). Unknown schema
  version = miss. **Effort:** 0.5 d. **Tests:** round trip, corrupted payload = miss (never throw to the caller).

### R2-03 Cache-aside `getOrLoad`
* `cache.ts`: L1 bounded LRU + Redis L2; in-process single-flight per key (replaces the 50 ms polling in
  `cacheGetOrSet`); TTL jitter ±10 %; negative caching (30 s) for unknown ids; optional stale-while-revalidate;
  `REDIS_CACHE_ENABLED=false` bypasses Redis.
* **Rules:** cache only successful, authorised, server-built values; personal values only under keys that contain the
  owner id and only after authorising that owner.
* **Effort:** 2 d. **Risk:** low. **Tests:** 100 concurrent misses → 1 loader call; loader error not cached; jitter
  bounds; breaker open → straight to loader.

### R2-04 Invalidation bus
* `invalidate.ts`: delete-after-commit plus `PUBLISH inv {domain,id,version}`; every instance drops its L1 entry.
  Generalises the existing referral config subscription (`config:referral`).
* **Limit:** writers that bypass the backend (partnersite, dashboard) do not publish; their changes reach caches through Postgres
  versions or TTL (see `REDIS_KEY_REGISTRY.md` "Where each version number comes from"), or through internal
  invalidate routes like the existing `/v1/internal/offers/invalidate`.
* **Effort:** 1.5 d. **Risk:** low. **Tests:** two backend processes in a test: a write on A drops L1 on B within 1 s;
  a lost message is bounded by the L1 TTL.

### R2-05 Instrument and migrate existing caches
* Move `commission.cache.ts`, `distance.service.ts` (memory → Redis → `route_distance_cache`), `restaurantLoad.ts` and
  `preventServices.engine.ts` onto `getOrLoad` with timeouts; add the route-cache hit-rate metric (unknown today).
* **Effort:** 1.5 d. **Risk:** low–medium (behaviour must stay identical; tests pin TTLs and fall-through order).

---

## R3 — Stable public configuration

Single-query endpoints: **L1 is the speed-up**; Redis L2 is added only for cross-instance consistency and cold starts.
All are public data (no personal values), served after the normal request checks.

| Id | Endpoint → function | Now (server p50) | Key / TTL | Version source | Effort |
|---|---|---|---|---|---|
| R3-01 | `GET /v1/app-assets/:app` → `app-assets.service.ts` | in-process 60 s; 3 ms | `config:app-assets:{app}` 15 min | TTL only (uploads happen in the dashboard) | 0.5 d |
| R3-02 | `GET /v1/featured` (`offers.routes.ts:1612`), `GET /v1/home-ads/customer` (`home-ads.routes.ts`) | none | `config:banners:zone:{zoneId}:v{n}` 5 min | `MAX(updated_at)`; signed media URLs must outlive the TTL (home-ads signs for 6 d) | 1 d |
| R3-03 | `GET /v1/user-app/categories` → `listUserAppCategories`; `/v1/merchants/grocery-home-categories`; `/v1/onboarding/category-service-assignments` | none | `config:categories:{storeType}:v{n}` 30 min | `MAX(updated_at)` | 0.5 d |
| R3-04 | `GET /v1/subscription-plans/active` → `listCustomerSubscriptionPlans` | none; 24 ms | `config:subscription-plans:v{n}` 15 min | `MAX(updated_at)` of plans, prices, benefits | 0.5 d |
| R3-05 | `GET /v1/customer-support/help-sections`, `/fraud-report-options` | none | `config:help:{section}:v{n}` 60 min | TTL | 0.5 d |

* **Miss / outage:** Postgres. **Frontend / database:** none. **Shared apps:** rider help sections use a separate route
  (`rider-support.routes.ts`); can reuse the same helper later.
* **Risk:** low. Purchases and offers never trust cached display data: subscription purchase is verified against the
  Razorpay order terms server-side (existing), so a stale plan card cannot change what is charged.
* **Expected improvement:** ~20 ms server time per request on an L1 hit; negligible at today's traffic.
* **Tests:** cache hit/miss; admin edit visible within TTL or version change; outage → Postgres.
* **Acceptance:** no change in response bodies (snapshot tests). **Rollback:** `REDIS_CACHE_ENABLED=false` or revert.

---

## R4 — Home and merchant discovery

### R4-01 Store candidate sets by geo bucket
* **Module:** `backend/src/modules/merchants/merchant.routes.ts:271` `GET /v1/stores/nearby` →
  `listNearbyStoresByRoadDistance`, `listStores`; existing in-process nearby result cache (60 s, 1,000 entries).
* **Screens:** home store rails, food/grocery lists, ride/parcel store pickers (C, and R through `rider-nearby-stores`).
* **Now:** 1 ms server time on an L1 hit (measured); 14 stores in production.
* **Justification:** none at one instance and 14 stores. Becomes useful with more than one backend instance (shared
  warm set) or more than ~1,000 stores (candidate filtering instead of scanning all stores).
* **Design:** `stores:cand:{h3r7}:{storeType}` = ids + coordinates + `delivery_radius_km` for stores whose radius can reach the
  bucket; 60 s ± 10 s. Per request: exact air distance on the customer's coordinates with the approved rule
  `distance ≤ min(MAX_RADIUS_KM, delivery_radius_km)`; road distance only for display/ETA (existing rule).
* **Source of truth:** Postgres `merchant_stores`. **Miss / outage:** today's query.
* **Effort:** 2 d. **Risk:** medium (serviceability must not change). **Tests:** property test: candidate-based result
  equals full-scan result for random coordinates across bucket edges. **Status:** **deferred until measured need**.
* **Rollback:** feature flag off → today's path.

### R4-02 Merchant lists
* `GET /v1/merchants` (`merchant.routes.ts:311` → `listStores`, `selectStoreListMediaSql`), `/v1/merchants/by-dish-category`,
  `/v1/grocery`. Compose R4-01 candidates + R4-05 availability + per-request filters and sort. Same deferral rule as
  R4-01. **Effort:** 1.5 d. **Risk:** medium.

### R4-03 Geo home layouts
* **Module:** `backend/src/modules/geo/geo.routes.ts:80,112,144,186` (`/geo/food-home-layout`, `/geo/grocery-home-layout`,
  `/geo/services`, `/geo/dispatch-serviceability`) → `checkDispatchServiceability` + several SQL reads.
* **Now:** 68–69 ms server p50 (measured) on every home open.
* **Design:** resolve coordinates → zone/pincode via R6-03, then `geo:layout:{food|grocery}:{zoneId}:v{n}` (5 min,
  version = `MAX(updated_at)` of the layout/service tables). Serviceability stays exact per request when it depends on exact coordinates.
* **Expected improvement:** ~68 → ~25–35 ms server time on a hit (estimate: one version query + one Redis read).
* **Frontend:** none. **Shared apps:** D edits layouts (direct Postgres writes → version moves).
* **Effort:** 2 d. **Risk:** medium (zone resolution must match today's). **Tests:** layout equality against the
  uncached path for every production pincode with stores (read-only staging copy).
* **Rollback:** flag off.

### R4-04 Items under price
* `GET /v1/food-home/items-under-price(/grouped)` (`merchant.routes.ts:1588`) → `listFoodItemsUnderPrice`
  (`foodHomeItemsUnderPrice.service.ts`), which applies per-customer flash sales (`loadActiveFoodFlashSalesForStore(storePk, customerId)`).
* **Now:** 74 ms server p50 (measured).
* **Design:** cache the public candidate list by geo bucket + price band (`home:under-price:{h3r7}:{band}:v{n}`, 2 min);
  flash-sale overlay and exact distance per request. **Effort:** 1.5 d. **Risk:** medium (price shown must equal
  menu/checkout price; checkout re-prices on the server). **Tests:** overlay correctness for a customer with and
  without a flash sale.

### R4-05 Store availability hash
* **Module:** `getStoreSurfaceLiveStatus` (`GET /v1/merchants/:id/live-status`, `merchant.routes.ts:1020`); list and menu
  headers; writers: backend store status routes, the store schedule tick, partnersite `api/store-operations` and
  `api/merchant/schedule-off` (direct Postgres), dashboard.
* **Design:** `store:{id}:avail` hash, 15 s TTL. Backend writers delete it after commit and publish the existing
  `store:{id}` channel. **New internal route** `POST /v1/internal/stores/:id/availability/invalidate` (same secret
  pattern as `/v1/internal/offers/invalidate`), called by partnersite and the dashboard after their writes.
* **Source of truth:** Postgres. **Order placement always re-checks Postgres** (unchanged).
* **Frontend:** none in the customer app. **Shared apps:** P and D add one fire-and-forget call after a status write;
  M uses backend routes (covered). **Effort:** 1.5 d. **Risk:** medium. **Tests:** partnersite toggle → customer sees
  the change in ≤ 1 s with the call and ≤ 15 s without it; placement on a just-closed store is rejected.
* **Rollback:** flag off; the extra internal call is harmless.

### R4-06 Search
* `GET /v1/search` (`merchant.routes.ts:1403` → `search`), `/v1/search/suggest` (`:1515` → `suggestCatalogSearch`).
  Cache only normalised queries seen ≥ 2 times per minute; cap 2,000 keys per zone; TTL ≤ 120 s. **Status: measure
  first** (search volume unknown). **Effort:** 1.5 d. **Risk:** low.

### R4-07 Mapbox Matrix for list ETAs
* Covered by R6-02 (bounded parallel batches + route cache + in-flight de-duplication).

---

## R5 — Merchant menus and offers

### R5-01 Menu snapshot
* **Module:** `GET /v1/merchants/:id/menu` (`merchant.routes.ts:1206`), `getMenuVersion` (`merchant.service.ts:1499`),
  the menu loaders, `applyCommissionToMenu`, `applyCanonicalCustomerMenuPrices` (commission + store offers + per-customer
  flash overlay). `/menu/version` and `/menu/delta` stay as they are.
* **Screens:** `home/merchant/[id].tsx` (heaviest public read), grocery store screens, cart revalidation.
* **Now:** 112 ms server p50 (measured), about 8 sequential database steps (sequential on purpose since DB-01); ETag/304 when the
  client's version matches.
* **Design:** key `menu:{storeId}:v{menuVer}:c{commVer}:o{offerVer}`, brotli, 15 min. `menuVer` from `getMenuVersion`
  (Postgres; partnersite writes directly), `offerVer` from `merchant_stores.offer_pricing_cache_version`, `commVer` from
  R7-02. The snapshot holds the public menu with commission and store offers applied and the **raw** stock fields.
  Per request: effective stock (`out_of_stock_until` vs now), per-customer flash overlay, live status (R4-05).
* **Prerequisites:** R5-06 (F-18), R7-02 (commission version).
* **Miss / outage:** today's loaders. **Source of truth:** Postgres; checkout re-prices on the server (unchanged).
* **Frontend:** none. **Backend:** handler and a new `menu.snapshot.ts`. **Database:** none.
  **Shared apps:** M and P edit menus (Postgres triggers move the fingerprint); D edits commission (R7-02).
* **Effort:** 3 d. **Risk:** medium–high (prices and stock shown to customers). Mitigations: response equality tests,
  canary flag per store.
* **Expected improvement:** ~112 → ~40–55 ms server time on a hit (estimate: version query + Redis read + overlay);
  database queries per menu open: ~8 → 2–3 (version, flash sales, live status if not cached).
* **Tests:** byte-for-byte equality of cached vs uncached responses for every production store (13) in staging; price
  change, item hide, image approval, offer publish, commission change, timed out-of-stock expiry, flash sale start/end,
  customer with/without flash sale; Redis outage.
* **Acceptance:** equality suite green; hit rate > 80 % in staging replay; no increase in checkout re-price mismatches.
* **Rollback:** per-store flag `MENU_SNAPSHOT_ENABLED` off; keys age out.

### R5-02 Item configuration
* **Module:** `GET /v1/merchants/:id/menu/items/:itemId/full-config` (`merchant.routes.ts:847`) → `getMenuItemFullConfig`
  (`merchant.service.ts:2369`), `lib/menu-full-config-sql.ts` (`fetchVariantsForFullConfig`, add-on loaders); per-customer
  flash sales applied.
* **Now:** opening a store warms options for every customisable item (N requests in a burst, existing comment); public
  data except the flash overlay.
* **Design:** `menu:{storeId}:item:{itemId}:f{itemFingerprint}` 10 min; fingerprint = count + `MAX(updated_at)` over
  the item's variant/add-on/modifier rows (deletes change the count). If those tables lack reliable `updated_at`, use
  TTL 60 s instead. **Optional frontend change:** a batch endpoint (one request per store open), behind an app-version check.
* **Effort:** 2 d (+1.5 d batch endpoint). **Risk:** medium. **Tests:** variant price edit, add-on delete, modifier
  group link/unlink via partnersite routes → new fingerprint.
* **Rollback:** flag off.

### R5-03 Offer definitions
* `/v1/offers`, `/v1/offers/featured`, `/v1/offers/store/:id`, `/v1/billing/checkout-offers`. Key
  `offers:store:{id}:v{offer_pricing_cache_version}` (5 min); zone/platform offers TTL-only (5 min) until a zone
  version exists. **Never cached:** redemption counts, per-user usage limits and eligibility (Postgres per request).
* **Effort:** 1.5 d. **Risk:** medium. **Tests:** partnersite publish → `/v1/internal/offers/invalidate` → new version
  → new key; a customer at their usage limit is still rejected at checkout.

### R5-04 Store metadata
* `GET /v1/merchants/:id/about` (`:1056`) → `getMerchantAboutPayload`. Key `store:{id}:meta:v{updated_at epoch}`, 30 min.
  **Effort:** 0.5 d. **Risk:** low.

### R5-05 Ordered-together recommendations
* `GET /v1/merchants/:id/menu/ordered-together/recommendations` (`:961`) → `getOrderedTogetherRecommendations`. Key
  `reco:{storeId}:ordered-together` 20 min (source table refreshed daily). Live status overlay per request.
  **Effort:** 0.5 d. **Risk:** low.

### R5-06 Menu fingerprint gaps (prerequisite, not Redis)
* **F-18 (confirmed by code reading):** timed out-of-stock expiry never reaches customers with a cached menu.
* **Backend fix (no app change needed):** add to the `getMenuVersion` `GREATEST(…)` the latest item/category
  `out_of_stock_until` that is already in the past (epoch ms). When an expiry passes, the version moves forward. Make
  `getMenuDelta` also return items whose `out_of_stock_until` falls in `(sinceVersion, now]`. The existing client path
  already does a full fetch when the version moved but the delta is empty, so older app builds benefit too.
* **Tests:** an item out of stock until T: version before T = v1, after T = v2 > v1; delta since v1 contains the item with
  `inStock: true`; the same for category-level expiry; no version change while nothing expires.
* **Effort:** 1 d. **Risk:** low (one SQL expression; indexes: `merchant_menu_items(store_id)` already used).

---

## R6 — Geo and routing

### R6-01 Route cache hardening
* **Module:** `backend/src/modules/distance/distance.service.ts` (memory 10 min → Redis 10 min with an 800 ms read
  race → `route_distance_cache` 30 min); used by `/v1/distance*`, ride and parcel quotes, store quotes, ETA.
* **Design:** command timeout from R1-04 replaces the 800 ms race; values compact (distance, duration, provider,
  profile, config version; geometry only under a separate key when a screen needs it, F-16); key includes provider,
  profile, vehicle, rounded origin/destination (≈ 11 m), route-policy version and optional time bucket.
* **Rules kept:** the backend's own shortest route is the fare authority (`route-policy.ts` in lockstep); never a client distance.
* **Effort:** 1.5 d. **Risk:** medium (fares). **Tests:** fare equality before/after for a fixed set of origin/destination
  pairs; key collision tests at rounding edges.

### R6-02 Matrix and batch requests
* Ride/parcel `quote-batch` and list ETAs: bounded parallel batches (concurrency 4), in-flight de-duplication of equal
  route keys, then R6-01 cache. **Effort:** 1.5 d. **Risk:** low–medium.

### R6-03 Location → zone/pincode
* `/v1/geo/resolve` and the in-process reverse cache (24 h, 5,000 entries); `pincodes` (165,621) and `post_offices`
  (163,811). Key `geo:bucket:{h3r7}` → zone, pincode, city, 24 h. Nearest post office still needs the state vote rule
  (cxsite lesson). **Effort:** 1 d. **Risk:** medium (wrong zone = wrong pricing/serviceability); equality tests on
  production pincode centroids.

### R6-04 Geocoding de-duplication only
* Location search and reverse geocoding: in-flight de-duplication per normalised query (seconds), **no storage** of
  Mapbox temporary geocoding results (provider terms). **Status:** measure first. **Effort:** 0.5 d.

### R6-05 Weather (optional)
* `weather_cache` in Postgres (8 min) already works; move to Redis only if it shows database load. **Effort:** 0.5 d.

---

## R7 — Billing configuration

### R7-01 Ruleset snapshot by version
* **Module:** `backend/src/modules/billing/billing.repository.ts` (`getRulesetVersion`, `bumpRulesetVersion`),
  `ruleCache.ts` (in-process 60 s, keyed by ruleset version), bill engine; writer: dashboard `billing-admin.ts`.
* **Design:** `pricing:ruleset:v{n}` immutable (24 h), `n` read from Postgres (L1 ≤ 5 s). The bill itself stays per
  request (in-process 20 s full-input cache unchanged); the final payable is never shared across customers.
* **Scope (checked by code reading):** the dashboard bumps the version from `billing-admin.ts`, `billing-advanced.ts`,
  `billing-reference.ts`, `geo-admin.ts` and `ride-catalog-fare-discounts.ts`. It does **not** bump from
  `delivery-rate-card-admin.ts`, `dynamic-pricing-admin.ts`, `fallback-pricing-slabs-admin.ts`, `pricing-rules-admin.ts`,
  `rider-leg-pricing-admin.ts` or `rider-surge-admin.ts`. Tables written by the second group stay outside the snapshot
  (they keep today's TTL caches) unless a version bump is added to those writers first.
* **Effort:** 2 d. **Risk:** high (money). **Tests:** PGlite harness with production constraints; bill equality for the
  existing billing test corpus; version bump → next bill uses new rules.
* **Expected improvement:** small at one instance (already L1-cached); consistency across instances.

### R7-02 Commission versioning and invalidation (F-19)
* **Module:** `backend/src/modules/commission/commission.cache.ts`, `commission.resolver.ts` (`resolveStoreCommission`,
  `invalidateStoreCommission` — no callers today), `applyCommissionToMenu.ts`, order placement snapshot
  (`order.placement.service.ts`); writers in the dashboard commission pages and subscription activation.
* **Design:** additive migration: `commission_version` (per store) + a global generation row, bumped by a trigger on the
  commission tables (so dashboard direct writes are covered). Cache key includes both. Menu snapshot key carries `c{n}`.
* **Database:** additive migration, tested on PGlite and staging; rollback migration provided.
* **Effort:** 2 d. **Risk:** medium (money: merchant commission on orders). **Tests:** override write → next menu/bill/order uses the new commission
  immediately; default change affects all stores; outage → Postgres.
* **Acceptance:** commission change visible in the next request (today: up to ~5.5 min).
* **Rollback:** revert code; the column and trigger are harmless if unused (contract step only after a soak).

### R7-03 Quotes (decision)
* No shared quote cache. Quote binding stays server-side (customer + cart hash + address + ruleset version + expiry)
  in the existing flow; Redis may later hold a short quote context **only** if it is re-validated at placement.

---

## R8 — Authentication and abuse prevention

### R8-01 Atomic, privacy-safe OTP send limiter (all four apps)
* **Module:** `backend/src/modules/auth/otpSendGuard.ts` (`checkAndRecordOtpSend`, `phoneKey`, lines 137–178);
  `dashboard/src/lib/merchant-action-otp.ts`; `partnersite/src/lib/auth/sms-send-guard.ts`; `cxsite/lib/server/otpSendGuard.ts`.
* **Now:** up to 7 round trips per send, not atomic (a crash between `INCR` and `EXPIRE` leaves a counter without TTL);
  keys contain phone digits; four copies of the logic (F-09, S-05).
* **Design:** one shared module (new `packages/redis/src/ratelimit.ts`, imported by the backend; the Next apps receive a
  source copy generated from it, because Next apps must not import backend sources); one Lua script per check (cooldown
  `SET NX EX` + three window counters with `INCR` and `EXPIRE … NX`) → one round trip; keys `rl:otp:{hmac(phone)}:{window}`.
  Limits unchanged (60 s / 3 per 15 min / 5 per hour / 15 per day).
* **Outage:** in-process limits (as today) — never unlimited SMS.
* **Frontend:** none. **Shared apps:** D, P, C (same behaviour, new keys). **Effort:** 2 d. **Risk:** medium (login).
* **Tests:** existing 13 tests + concurrency test (100 parallel sends → exactly the cap); no counter without TTL after
  a simulated crash; no phone digits in keys.
* **Rollback:** revert per app (old keys expire within 24 h).

### R8-02 OTP verify attempts (conditional)
* Only if the OTP provider does not cap verify attempts (check MSG91/Supabase settings first). **Effort:** 0.5 d.

### R8-03 Email verification send limiter (conditional)
* `profile/verify-email.tsx` flow; only if the provider has no limit. **Effort:** 0.5 d.

### R8-04 Session revocation signal (before a second instance)
* `backend/src/plugins/auth.ts` customer and device session caches (in-process 45 s). `sess:revoked:{sub}` written on
  logout-all/device revoke, read on L1 hit. Needed only with more than one instance. **Effort:** 1 d. **Risk:** medium.

### R8-05 Shared API rate-limit store (before a second instance)
* `backend/src/index.ts:134` `@fastify/rate-limit` (memory store, 1,200/min per IP). Redis store with `skipOnError`,
  bounded timeout, keys `rl:ip:{hmac(ip)}:{group}`. Note: the platform outage lesson — trust-proxy must stay correct
  or all clients share one bucket. **Effort:** 1 d. **Risk:** medium.

---

## R9 — Orders and tracking

Postgres stays the order record. Redis holds only read-assist snapshots and the realtime fan-out (which already exists).
Today the order screen (`apps/customer_app/app/orders/[id].tsx`) polls order details with a variable interval, tracking
every 5 s **only while the WebSocket is disconnected** (`:433`), and ETA every 30 s.

### R9-01 Active-order summary
* `GET /v1/orders` (active filter) and the home active-order dock. Key `cust:{customerId}:active-orders` (ids, status,
  `seq`), 30 s, rewritten by the backend after each status commit; read only after authorising that customer.
* **Value:** small today (16 orders in 30 days). **Status:** after R9-03. **Effort:** 1 d. **Risk:** medium (a stale
  "active" order confuses customers; the snapshot carries `seq` and is dropped on any terminal status).

### R9-02 Tracking snapshot
* `GET /v1/orders/:id/tracking` (`backend/src/modules/orders/order.routes.ts:3191`). Hash `order:{id}:track`
  `{status, seq, eta, riderLat, riderLng, at}`, written by the rider location ingest (throttled to ≤ 1 per 3–5 s per
  order) and status commits; expires 15 min after the last write. Authorisation: the existing order ownership check before the read.
* **Shared apps:** R (location ingest path writes the hash). **Effort:** 1.5 d. **Risk:** medium.
* **Expected improvement:** tracking polls stop hitting Postgres when the WebSocket is down; matters at > 100 live orders.

### R9-03 Event versions and reconciliation
* `backend/src/modules/realtime/publish.ts` (`publishOrderEvent`, `publishRiderEvent`, `publishStoreEvent`) and
  `services/ws-gateway/src/index.ts`. Add `seq` (from the order row's status version or `updated_at`) and a payload
  schema version; clients ignore older `seq` and refetch on a gap.
* **Frontend:** customer app order screen and tracking hooks (ignore out-of-order events; refetch on gap). Older app
  versions ignore the new fields (additive). **Effort:** 2 d. **Risk:** medium.

### R9-04 Multiple WebSocket gateways
* ws-gateway already uses `psubscribe` and burns single-use tickets in Redis (`ws:ticket-burn:{jti}`), so several
  instances work behind nginx. Verify with two instances in staging. **Effort:** 0.5 d. **Risk:** low.

---

## R10 — Ride and parcel operational state (later)

| Id | Task | Trigger to start | Design |
|---|---|---|---|
| R10-01 | Latest rider location | rider location writes > ~50/s or tracking reads hurt Postgres | hash `rider:{id}:loc` 30 s; Postgres keeps periodic history |
| R10-02 | Rider presence + GEO candidates | dispatch candidate queries > ~20 ms p95 or > 1,000 online riders | `riders:geo:{cityId}` GEO set + presence TTL; **eligibility, wallet floor and active vehicle are re-checked in Postgres** before an offer |
| R10-03 | Temporary quote context | never as authority | only if re-validated at booking |
| R10-04 | Dispatch coordination | already: realert de-dup and retry flags; force-assign state moved in R1-05 | keep |

Shared apps: **R** (rider app location and duty flows) — no rider app change is needed for R10-01/02; the backend ingest path changes.

---

## R11 — Remaining customer modules

| Module | Decision | Reason |
|---|---|---|
| Profile, profile edit, saved addresses, favourites/bookmarks, collections | **No Redis** | per-customer indexed reads; in-process session caches already exist |
| Wallet, GatiCash, top-up, transaction history | **No Redis** (RX) | financial; Postgres is the only authority |
| Subscription purchase / membership benefits | plans via R3-04; purchase and benefits **no Redis** | money |
| Referrals | keep existing config L1 + Pub/Sub | already correct |
| Notifications inbox / preferences | **No Redis** | per-customer |
| Group orders | **No Redis** now; revisit if live group carts need fan-out (Pub/Sub channel per group) | low volume |
| Support tickets, partner chat | **No Redis**; help sections via R3-05 | per-customer |
| Ratings and reviews | **No Redis** | writes; aggregates computed in Postgres |
| FAQs, legal, privacy, terms | R3-05 or static bundle | static |
| Settings, app updates, error/empty/offline states, sheets, dialogs, modals, deep links | **No Redis** | client-only |

### R11-03 Account deletion purge
* Deletion workflow (`POST /v1/me/account/deletion-request`, `me.routes.ts:1092` and the processing job) deletes
  `cust:{id}:*` keys by exact name (no `SCAN` in the request path) and session signals; limiter keys expire on their own.
  **Effort:** 0.5 d. **Risk:** low.

### R11-04 Dashboard keys
* `dashboard/src/lib/redis.ts` users: `bootstrap_{authUserId}`, `customers:{systemUserId}:{filters}`,
  `orders_core:{systemUserId}:{params}`, `rider_summary_v7:{riderId}:{query}`, rider document keys. Move to
  `gatimitra:{env}:v1:dash:*`, its own ACL user, bounded timeouts; confirm every read happens **after** the route's
  authorisation check (the rider summary does today) and that keys bind to the credential, never to a client-supplied id.
  **Effort:** 1 d. **Risk:** medium (admin data).

---

## R12 — Background processing

### R12-01 Dormant workers
* notification-worker (`PUSH_USE_QUEUE=0`), eta-worker (0 jobs), outbox-relay (no domain events), webhook-retry
  (empty), financial-rule-worker (not deployed; 52 `financial_rule.*` outbox events unpublished). Decision per worker:
  stop deploying it (frees connections) or wire it up. The 52 events need an owner decision (publish, archive or
  ignore). **Effort:** 1 d. **Risk:** low.

### R12-02 BullMQ retention (scheduled with R1)
* `packages/queue/src/producer.ts` defaults: `removeOnFail: { age: 7 d, count: 1000 }` (today: kept forever, F-07).
  Jobs on the old database are not deleted; they leave with it. **Effort:** 0.25 d. **Risk:** low.

### R12-03 Streams and new queues (decision)
* Postgres `event_outbox` stays the durable event log; Redis Streams are not justified at today's volume. New queue
  workloads only with a measured need (push sending when inline sends delay requests; ETA recalculation when wired).

---

## R13 — Reliability and scalability

| Id | Task | Effort |
|---|---|---|
| R13-01 | Staging failure-injection suite: refused, stall, failover, memory full, eviction, auth error (`REDIS_TEST_PLAN.md` §5) | 2 d |
| R13-02 | Alerts from `REDIS_CAPACITY_PLAN.md` §5 (memory, evictions, connections, ops/s, latency, failed jobs, breaker) | 1 d |
| R13-03 | Staging load test (k6) at the 10 k and 100 k profiles; **never production** | 2 d |
| R13-04 | Second-instance readiness: Postgres `job_leases` fallback, R2-04, R8-04, R8-05, two-instance test | 2 d |

---

## R14 — Final customer application verification

* All 100 routes re-checked against `REDIS_SCREEN_COVERAGE.md`; functional regression (backend tests, customer app
  tests, `expo export` bundle check); financial correctness on the PGlite production-DDL harness; device performance spot
  checks; backend benchmarks (server timing before/after for every cached endpoint); database load comparison (queries
  per menu open, per home open); Redis dashboards; a deployment and rollback rehearsal in staging. **Effort:** 3 d.

---

## Rider and merchant compatibility (brief §53)

| Event from another app | Origin | Effect on customer caches | Covered by |
|---|---|---|---|
| Merchant edits menu, price, image | M (backend), P (direct Postgres) | fingerprint moves → new snapshot key | R5-01 |
| Merchant edits variants/add-ons/modifiers | P | item fingerprint moves | R5-02 |
| Merchant marks item out of stock (timed) | M, P | stock evaluated per request | R5-01 |
| Merchant opens/closes store | M (backend), P, schedule tick, D | `store:{id}:avail` deleted; internal invalidate from P/D; 15 s TTL bound | R4-05 |
| Merchant publishes offer | P → `/v1/internal/offers/invalidate` | `offer_pricing_cache_version` moves | R5-03 |
| Admin changes commission | D (direct Postgres) | trigger moves commission version | R7-02 |
| Admin changes pricing ruleset | D (`billing-admin.ts`) | `billing_ruleset_version` moves | R7-01 |
| Admin edits banners, layouts, categories, plans | D | `MAX(updated_at)` version or TTL | R3, R4-03 |
| Rider accepts / status change | R (backend) | `publishOrderEvent` with `seq`; active-order snapshot rewritten | R9 |
| Rider location | R (backend) | tracking hash (throttled) | R9-02 |
| Rider payouts, merchant settlements | backend jobs | **no Redis caching**; ticks protected by R1-05 | R1-05 |
| Dispatch | backend | locks/leases (R1-05); later presence (R10) | R1-05, R10 |

No rider or merchant app change is required for R1–R9. Rider and merchant app integrations later reuse the same
package (`@gatimitra/redis`) through the backend only; apps never connect to Redis.

## Deployment strategy (brief §39)

1. Each task merges behind a flag (default off) with its tests; CI typecheck is the gate (Next apps must not import
   backend sources).
2. Backend deploy through the existing pipeline; flags enabled one at a time in production after a staging soak, starting with
   one store or one zone where the flag supports it.
3. Watch: hit rate, Redis latency, breaker state, error rate, server timing for the endpoint, Postgres query count.
4. Package changes that affect workers are deployed workers-first (BullMQ connection split in R1-04).
5. Migrations (R7-02 commission version, R13-04 `job_leases`) are additive, tested on PGlite and staging, and applied
   only with owner approval.
6. Rollback per `REDIS_ROLLBACK_PLAN.md`.

## Effort summary

| Stage | Effort (d) |
|---|---|
| R0 remaining | 1 (agent) + owner checks |
| R1 | 7.75 |
| R2 | 6.5 |
| R3 | 3 |
| R4 | 10 (R4-01/02/06 deferred: 5) |
| R5 | 8.5 (+1.5 batch endpoint) |
| R6 | 5 |
| R7 | 4 |
| R8 | 2 now (R8-01) + 3 conditional/multi-instance |
| R9 | 5 |
| R10 | later |
| R11 | 1.5 |
| R12 | 1.25 |
| R13 | 7 |
| R14 | 3 |
| **Recommended first wave (R1, R2, R8-01, R7-02, R5-01/02/06, R12-01/02)** | **≈ 26 d** (25.5) |
