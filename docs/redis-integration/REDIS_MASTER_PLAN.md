# GatiMitra — Redis Master Plan

Date: 2026-12-20 · Base: `main` @ `1d2e14f7` · Status: **plan approved 2026-12-20; Waves 0–2 implemented and tested locally, not deployed — see `REDIS_PROGRESS.md` and `REDIS_TASK_REGISTER.md`**

Security-sensitive specifics (endpoint, transport details, credential locations, client addresses) are kept in the
private, git-ignored audit and appear here only as S-01 … S-05. These documents contain no credentials.

---

## 1. Executive summary

* **The supplied Redis database is GatiMitra's live production Redis.** 11 of its 12 connections come from the
  production host: BullMQ consumers, the WebSocket gateway's pattern subscriber, and the backend's config subscriber.
  It holds 3,435 keys, all BullMQ, and processes about 8 commands per second.
* **Redis is already a hard dependency** of 19 background ticks plus 6 reconcilers/pollers (store schedules,
  acceptance timeouts, dispatch waves, payment reconciliation, subscription renewals, …), of the OTP send limiter in
  four apps, and of four backend caches, one of which (commission) sits on the menu, bill and order-placement paths.
* **The current setup is not production-grade.**
  * Transport security is not adequate (S-01) and the credential is exposed outside git (S-02); it must be rotated.
  * The Redis client has no command timeout, so a stalled connection hangs logins, menus, bills and every tick.
    This was reproduced locally (F-03).
  * Any Redis error silently skips every background tick (F-04).
  * The free plan caps connections at 30 and has no replica and no persistence (F-05). Its eviction policy can drop
    queue and lock data (F-06).
  * Local development shares the production database (F-08).
* **The audit found two caching correctness gaps** that any Redis cache must respect:
  * Commission changes are never invalidated, so they reach prices and order commission only after up to about 5.5 minutes (F-19).
  * The menu fingerprint misses timed stock expiry. Customers who already have a store's menu keep seeing an item as
    unavailable after its "out of stock until" time has passed (F-18, confirmed by code reading; a bug today, independent of Redis).
* **At today's scale, Redis's main value is reliability, security and correctness, not speed.** Today's scale is
  475 customers, 14 stores, 99 orders ever and 34 sign-ins a week. Public endpoints already answer in 1–112 ms of server
  time. Replacing a single Postgres query with a single Redis read saves almost nothing. Redis speeds things up only
  where it replaces several queries or an external call (menu: about 8 queries, 112 ms; home layouts: 68 ms; routes),
  or where several backend instances must coordinate.
* **Recommendation:** fix the foundation first (new database with TLS, ACL users, persistence and `noeviction`; client
  timeouts; tick outage policy; atomic and privacy-safe OTP limits; commission invalidation). Then add a small number
  of version-keyed caches (menu, item configuration, layouts), each behind a flag with equality tests. The first wave
  is about 26 engineer-days.

## 2. Document map (brief §54 report sections → files)

| # | Report section | File |
|---|---|---|
| 1 | Executive summary | this file §1 |
| 2–8 | Existing configuration, ownership evidence, masked env, dependency inventory, runtime status, capacity/suitability, credential findings | `REDIS_EXISTING_AUDIT.md` (+ private audit for S-01…S-05) |
| 9–11 | Existing and proposed architecture, responsibility matrix | `REDIS_ARCHITECTURE.md` §1–4 |
| 12–13 | Route inventory, screen-by-screen analysis (100 routes) | `REDIS_SCREEN_COVERAGE.md` |
| 14–15 | Function and endpoint suitability (165 endpoints) | `REDIS_API_COVERAGE.md` |
| 16 | Database query caching suitability | `REDIS_DATABASE_COVERAGE.md` |
| 17–18 | Key naming, data structures | `REDIS_KEY_REGISTRY.md`, `REDIS_ARCHITECTURE.md` §7 |
| 19–21 | TTL, invalidation, consistency | `REDIS_TTL_MATRIX.md`, `REDIS_INVALIDATION_MATRIX.md`, `REDIS_ARCHITECTURE.md` §12–13 |
| 22–28 | Auth/rate limits, home, menu, geo/Mapbox, billing, payment safety, orders/tracking | `REDIS_ARCHITECTURE.md` §9, §14.1–14.6 |
| 29–30 | Pub/Sub, Streams, queues | `REDIS_ARCHITECTURE.md` §15 |
| 31–32 | Failure recovery, memory and eviction | `REDIS_ARCHITECTURE.md` §16–17 |
| 33 | Capacity planning | `REDIS_CAPACITY_PLAN.md` |
| 34 | Security architecture | `REDIS_SECURITY.md` |
| 35–36 | Performance measurement and testing | `REDIS_TEST_PLAN.md` (§7 performance) |
| 37 | Implementation roadmap | `REDIS_IMPLEMENTATION_ROADMAP.md` |
| 38–39 | Rider/merchant compatibility, deployment | `REDIS_IMPLEMENTATION_ROADMAP.md` (last sections) |
| 40 | Rollback | `REDIS_ROLLBACK_PLAN.md` |
| 41 | Audit coverage | this file §5 |
| 42 | Unresolved questions | this file §6 |
| — | Status tracker | `REDIS_PROGRESS.md` |
| — | Per-task register (status, evidence, rollback) | `REDIS_TASK_REGISTER.md` |
| — | Function-level Redis usage and outage behaviour | `REDIS_FUNCTION_COVERAGE.md` |
| — | Measured baseline / results | `REDIS_PERFORMANCE_BASELINE.md`, `REDIS_PERFORMANCE_RESULTS.md` |
| — | Deployment order, gates and cut-over runbook | `REDIS_DEPLOYMENT_PLAN.md` |
| — | Blockers and owner decisions | `REDIS_UNRESOLVED_ISSUES.md` |

All 12 required Mermaid diagrams are in `REDIS_ARCHITECTURE.md` (current, proposed, multi-layer, hit/miss,
invalidation, home loading, menu retrieval, Mapbox route caching, pricing configuration, order status distribution,
outage fallback, multi-instance).

## 3. Final recommendation (brief §56)

| Question | Answer |
|---|---|
| Is the existing database used by GatiMitra? | **Yes.** It is the live production Redis (connection evidence in `REDIS_EXISTING_AUDIT.md` §1). |
| Is it suitable for reuse? | **No, not for production growth.** Plan limits, eviction policy, no persistence or replica, inadequate transport security, a single privileged user, and sharing with development. Keep it running untouched until a replacement is live, then retire it. |
| Do credentials need rotation? | **Yes.** The credential is exposed outside git (S-02). Rotate it during the cut-over (R1-03), after new per-service credentials are live, so production is not broken mid-way. |
| Are TLS and ACL appropriate? | **No.** Target: TLS on every connection (or a private network only), one ACL user per service, dangerous commands denied (`REDIS_SECURITY.md`). |
| Does the customer app need Redis directly? | **No, never.** Apps reach Redis only through backend APIs and single-use WebSocket tickets. No Redis values in `EXPO_PUBLIC_*` or `NEXT_PUBLIC_*`. |
| Which backend modules should use Redis? | Foundation: `packages/redis` (client, locks, limits), BullMQ, ws-gateway (existing). Caches: menu snapshot and item configuration (`merchant.routes.ts` / `merchant.service.ts`), commission (`commission.cache.ts`), route cache (`distance.service.ts`), geo layouts (`geo.routes.ts`), store availability, offers definitions, billing rulesets, tracking snapshots. Limits: OTP limiter (4 apps); shared API rate limits and session revocation before a second instance. |
| Which existing caches remain? | React memoisation, Zustand (cart stays local), TanStack Query, MMKV, image cache, backend in-process L1 caches, Postgres `route_distance_cache` and `weather_cache`, menu ETag/304. |
| Which migrate to Redis (or onto the shared library)? | Commission, route, restaurant-load and prevent-services caches move onto the hardened `getOrLoad` (R2-05). The nearby result cache stays in-process until there is more than one instance. |
| Which functions must not use Redis as authority? | Payments, refunds, wallet balances and transactions, settlements and payouts, order state, offer usage limits, eligibility, authorisation, final bill totals, rider wallet floor and duty eligibility. Redis may only add short de-duplication markers, never the only guard. |
| Which screens benefit indirectly? | Store menu (`home/merchant/[id].tsx`), home and food/grocery homes (layouts), items-under-price, store pickers, ride/parcel booking (routes), order tracking (when the socket drops), OTP login (reliability). Full list in `REDIS_SCREEN_COVERAGE.md`. |
| Which data structures? | Strings (JSON, brotli above 2 KB) for snapshots and config; hashes for availability and tracking; counters through one Lua script for limits; Pub/Sub for realtime and L1 invalidation; BullMQ for the reconcile job; GEO sets later for rider presence. No Streams for now. |
| Which workloads need separate instances? | Now: separate **production, staging and development** databases. Later: split a cache-only database (LRU, no persistence) from the ops database (queues, locks, limits; `noeviction`, AOF) once cache memory exceeds 50 MB or cache traffic competes with queues. |
| Expected performance improvements | Measured today: menu 112 ms, layouts 68–69 ms, items-under-price 74 ms server p50. Estimated on cache hits: menu about 40–55 ms with 2–3 queries instead of about 8; layouts about 25–35 ms. Config endpoints: about 20 ms saved only on in-process L1 hits. Reliability: a Redis stall costs at most 250 ms per call instead of hanging. Every estimate is re-measured in R14. |
| Estimated effort | First wave about 26 engineer-days. Full roadmap about 70 engineer-days, including the deferred R4/R8 items but not R10 (`REDIS_IMPLEMENTATION_ROADMAP.md`). |
| Required infrastructure | Decision D-1 after measuring the round trip from the VPS (R0-02). **B**: paid Redis Cloud in ap-south-1 with TLS, replica, AOF, `noeviction`, at least 250 MB. **A**: Redis on the VPS's private Docker network, if the VPS is far from Mumbai. Plus separate free staging and development databases. |
| Operating cost | B: the provider's price for the chosen plan (quote in R0-05; not verified here). A: no extra fee, but the VPS's RAM headroom is unverified, and backups and monitoring fall to the team. |
| Risks and limitations | Caching prices or stock wrongly (mitigated by Postgres-sourced versions, raw stock fields, equality tests and per-store flags). Writers that bypass the backend (partnersite, dashboard) and so skip explicit invalidation (mitigated by Postgres versions, internal invalidate routes and short TTLs). Lock semantics during outages (mitigated by an explicit outage policy). An extra network hop that may cost as much as the query it replaces (mitigated by L1 first and caching only multi-query work). Redis does not by itself make the platform ready for millions of users (`REDIS_CAPACITY_PLAN.md`). |

### Prioritised first wave

1. **R1** Secure foundation:
   * new databases (D-1);
   * per-service ACL users;
   * cut-over and credential rotation;
   * client timeouts and breaker;
   * tick outage policy;
   * key prefix and HMAC;
   * health checks;
   * development isolation.
2. **R12-01/02** Dormant workers and failed-job retention, done together with R1.
3. **R2** Cache library: metrics, codec, `getOrLoad`, invalidation bus, migration of the existing caches.
4. **R8-01** Atomic, HMAC-keyed OTP limiter in backend, dashboard, partnersite and cxsite.
5. **R7-02** Commission version and invalidation (F-19).
6. **R5-06 → R5-01 → R5-02** Menu fingerprint gaps, then menu snapshot, then item configuration.

## 4. Decisions needed from the owner

| Id | Decision | Recommendation |
|---|---|---|
| D-1 | Hosting for the production Redis | Run the round-trip measurement (R0-02). Choose B if p50 ≤ 5 ms, otherwise A. |
| D-2 | Approve the plan and the first wave | **Approved by the owner, 2026-12-20** |
| D-3 | Credential rotation timing | During the R1-03 cut-over |
| D-4 | 52 unpublished `financial_rule.*` outbox events | Decide whether to publish, archive or ignore them before R12-01 |
| D-5 | Commit these plan documents and open a docs-only pull request | **Done: PR #373** (no credentials; the private audit stays out of git) |
| D-6 | Fix the two non-Redis bugs found during the audit: F-18 (timed out-of-stock expiry) and a payment-path issue (P-01, private) | Yes, as separate small changes with their own tests, ahead of the Redis work |

## 5. Audit coverage (brief §41)

| Area | Coverage | Evidence |
|---|---|---|
| Customer app routes | 100 / 100 route files classified | `REDIS_SCREEN_COVERAGE.md` |
| Customer-reachable endpoints | 165 / 165 distinct paths classified | `REDIS_API_COVERAGE.md` |
| Database tables | 291 tables matched against the catalog; caching suitability for every customer-path group | `REDIS_DATABASE_COVERAGE.md` |
| Existing Redis users | every import of `ioredis`, `@gatimitra/redis`, `@gatimitra/queue` in backend, services, dashboard, partnersite, cxsite | `REDIS_EXISTING_AUDIT.md` §2 |
| Existing caching layers | 9 layers, about 35 in-process caches | `REDIS_EXISTING_AUDIT.md` §6 |
| Redis database | info, clients, key patterns, TTLs, memory, queues: read-only | `REDIS_EXISTING_AUDIT.md` §4 |
| Failure behaviour | healthy, refused, stall, run locally against the real client build | `REDIS_EXISTING_AUDIT.md` §5 |
| Rider and merchant apps | invalidation events and shared backend paths | roadmap, compatibility section |
| **Not covered** | VPS-side checks (no access): round trip, production env values, VPS RAM headroom. Authenticated endpoint timings (needs staging). Rider/merchant screen-by-screen analysis (outside the customer-first scope). Mapbox Directions/Matrix storage terms (Q-6). | §6 |

## 6. Unresolved questions and missing evidence

| Id | Question | Who | Blocks |
|---|---|---|---|
| Q-1 | Backend→Redis round trip from the VPS (p50/p95) | owner (command in the private audit) | D-1 |
| Q-2 | Production value of `RECONCILER_LEGACY_TICK_ENABLED` (owner). Concurrency, by code read: no duplicate orders (finalisation is idempotent and row-locked); a payment-path issue found during the read is recorded privately (P-01) and needs a small fix, independent of Redis | owner | R1-05, P-01 fix |
| Q-3 | Do production dashboard, partnersite and cxsite have `REDIS_URL` set (F-15)? | owner | R1-02, R8-01 |
| Q-4 | Paid plan price and TLS availability in ap-south-1 | owner (provider console) | D-1 cost |
| Q-5 | VPS RAM headroom (for option A) | owner | D-1 |
| Q-6 | Mapbox terms for storing Directions/Matrix results beyond today's 10–30 min | owner / Mapbox | R6-01 retention |
| Q-7 | ~~Does the customer app re-evaluate `out_of_stock_until` locally?~~ **Answered: no** (it never receives the field and keeps menus indefinitely), so F-18 is confirmed | — | R5-06 |
| Q-8 | ~~Does every pricing writer bump `billing_ruleset_version`?~~ **Answered: no.** Dashboard writers in `billing-admin`, `billing-advanced`, `billing-reference`, `geo-admin` and `ride-catalog-fare-discounts` bump it; `delivery-rate-card-admin`, `dynamic-pricing-admin`, `fallback-pricing-slabs-admin`, `pricing-rules-admin`, `rider-leg-pricing-admin` and `rider-surge-admin` do not. R7-01 snapshots only the first group; the others keep their own TTL caches or get a bump added first | — | R7-01 scope |
| Q-9 | What to do with the 52 unpublished outbox events | owner | R12-01 |
| Q-10 | Do the OTP providers cap verify attempts and email sends? | owner / agent | R8-02, R8-03 |
| Q-11..15 | Open questions carried over from the earlier customer-app audit: maximum missed-offer discount; reject vs reprice; minimum app version; gzip on the VPS; staging with Razorpay test keys | owner | staging (R0-06, R13), R5-03 |

## 7. Approval checkpoint

Nothing has been implemented. No application or backend source code, configuration, credentials or Redis data were
changed during this audit. Implementation starts only after the owner approves this plan and decision D-1.
