# Redis Program — Final Report (release preparation)

Date: 2026-12-21. Branch `feat/redis-wave2` (PR #376). This report answers the 22 final deliverables of the
implementation brief (§30). Details live in the linked documents; private security specifics stay in the private
audit, outside this repository.

**Status in one line:** everything below is implemented and tested on an isolated local stack (Docker Redis 8 +
Docker PostgreSQL 17 with a schema-only copy of production) and in CI. **Nothing is merged, deployed or applied in
production.** No production Redis data, Redis configuration, credentials, environment variables or database rows were
changed. Production was touched only by read-only counts (no personal data).

---

## 1. Implementation report

| Wave | What it delivers | State |
|---|---|---|
| 0–1 | Bounded Redis client (connection roles, 250 ms cache / 500 ms command deadlines from the measured 3.3 ms p95 round trip, breaker, keepalive), lock outage policy (money and dispatch ticks never run without the lock), development isolation (a laptop refuses production Redis/Postgres), worker heartbeat health checks | Tested (unit + real Redis + CI) |
| 2 | `getOrLoad` cache layer (L1 + opt-in Redis L2, single-flight, versioned schemas, invalidation bus); commission, store-load and prevent-services caches moved onto it; route cache Redis tier gated | Tested |
| 3 | Commission versioning: a database counter (migration 0661) bumped by every commission write from any app; money paths check it on every use; display caches poll it | Tested (real PostgreSQL) |
| 4 | Menu: reliable change tracking (migration 0662: `updated_at` triggers, delete/move record), shared customer-menu snapshot keyed by catalog version, per-request pricing, Supabase REST call replaced by SQL | Tested (real PostgreSQL), benchmarked |
| 5 | Short display caches for category tiles (60 s) and active customer plans (30 s), with writer invalidation | Tested, benchmarked |
| 6 | Route lookups: simultaneous identical lookups share one provider call; straight-line fallbacks reused 60 s in-process only (F-33) | Tested |
| 7 | Verified: booking never trusts client `tripKm` below the server route; no Redis request per cart change | Verified (code + 24 tests); ruleset snapshot not started |
| 8 | Payments reconciler compare-and-set writes and one shared reconcile lock; rider subscription renewal charged once per period (F-21); subscription wallet postings under the wallet row lock (F-32) | Tested (real PostgreSQL) |
| 9 | Atomic OTP limiter (backend) | Tested; web apps blocked on U-11 |
| 12, 15, 17 | `financial-rule-worker` made safe to start (age cutoff, retry cap, health check); capacity model; compatibility review of ws-gateway / outbox-relay | Tested / documented |
| 16 | Real-Redis integration and failure suites in CI | Green on GitHub |

## 2. Completed and remaining tasks

Authoritative list: `REDIS_TASK_REGISTER.md`. Summary:

* **Done (code, tested, awaiting production approval):** W0-01..06, W1-01..03, W1-06 (runbook), W2-01..05,
  W3-01/02, W4-01, W5-01, W6-01, W7-02/03 (verification), W8-01..05, W9-01, W9-03 (helper), W15-01/02, W16-01/02,
  W17-01..03, W18-01 (this report).
* **Not started / deferred with a reason:** W7-01 ruleset snapshot (needs a golden-bill harness and staging, U-14/U-15);
  W4-03 item full-config snapshot; W5-02 featured offers (needs a per-customer split), W5-03 grocery categories (needs
  a location-cell key); W10-01 order tracking over Pub/Sub, W11-01 ride/parcel operational state (deferred until load
  justifies them); W12-01 per-route classification (static review done); W13-01 customer app render work (needs
  devices, U-13); W14-01 query plans.
* **Blocked:** W1-04/05/07 (TLS, ACL, database split, rotation — plan and cut-over), W9-02 (U-11),
  W16-03 (load, financial end-to-end, device — U-13, U-14).
* **Blocked on a decision or infrastructure:** U-01 plan, U-02 credential rotation, U-06/U-08 outbox backlog and
  worker start, U-11 web OTP limiter design, U-13 devices, U-14 staging, U-15 product questions, U-23 offer time zone
  (`REDIS_UNRESOLVED_ISSUES.md`). U-18 (menu prices) and U-19 (PostgreSQL in CI) are resolved in code.

## 3. Every modified module (vs `main`)

| Area | Modules |
|---|---|
| `packages/redis` | client roles, deadlines, breaker, keepalive, `getOrLoad`, invalidation bus, locks + outage policy, key builder (prefix, HMAC), atomic limiter (Lua), metrics, development isolation; unit, harness and integration suites |
| `packages/queue` | connection options, failed-job retention, `keepRepeatingScheduled`, heartbeat; integration suites |
| `backend/src` | `db/client` (development isolation), commission cache + resolver (versioned, authoritative check), store load, prevent-services, payment reconciler (compare-and-set, shared lock), merchants menu (version, delta, snapshot, SQL categories), public config cache (category tiles, customer plans), distance service (shared lookups, fallback TTL), rider subscription renewal + wallet postings, Redis health endpoint, ticks in `index.ts` (lock policy) |
| `backend/drizzle` | 0661, 0662, 0663 (+ rollbacks) |
| `services` | financial-rule-worker (outbox batch, health check), payment-worker, notification-worker, eta-worker (heartbeat health checks, client options) |
| other | `infra/docker/docker-compose.dev.yml` (dev Redis 8 `noeviction`), `scripts/dev-db` (schema-only local copy + marker), `.github/workflows/integration.yml`, one dashboard writer (`updated_at` on modifier groups, PR #374), `backend/env.example` |
| apps | **none** — the customer, rider and merchant apps are unchanged |

## 4. Branches, commits and PRs

| PR | Branch → base | Content |
|---|---|---|
| #373 | `docs/redis-architecture-plan` → `main` | audit, matrices, roadmap |
| #374 | `fix/reconciler-cas-and-menu-stock-expiry` → `main` | reconciler conditional writes; timed out-of-stock reaches cached menus |
| #375 | `feat/redis-foundation` → `docs/redis-architecture-plan` | client foundation, lock policy, cache layer, OTP limiter (`815a9678`) |
| #376 | `feat/redis-wave2` → `feat/redis-foundation` | Waves 0–8 (includes #374 via merge `80b004fe`) |

Commits on `feat/redis-wave2` after the foundation: `e100b022`, `ae12dd6e`, `9fd5d06f`, `9c13c409`, `974194f6`,
`3d10b5bc`, `6e211464`, `fa1cdb76`, `66b7dcee`, `1db13a1f`, `cefbfec0`, `f472264a`, `1be8c930`, `a8e541aa`,
`273fcbec`, `961fcbd4` and this report. Merge order: #373 → #374 → #375 → #376 (stacked; none can deploy before
merging to `main`, because deploy workflows run only on pushes to `main` or manual dispatch).

## 5. Database migrations

| Migration | What | Local | Production | Without it |
|---|---|---|---|---|
| 0661 `cache_versions_commission` | `cache_versions` table + bump trigger on 6 commission tables | applied ×2, rollback + re-apply | **not applied** (approval) | money paths read the database every time (previous behaviour) |
| 0662 `store_menu_versions` | `updated_at` triggers + delete/move record on 3 menu tables | applied ×2, rollback + re-apply | **not applied** (approval) | menu version from `updated_at` only (previous behaviour) |
| 0663 `rider_subscription_renewal_ref_unique` | partial unique index on renewal references (`wallet_ledger`, 4 partitions) | applied ×2, rollback + re-apply | **not applied** (approval) | the wallet row lock still keeps one charge per period |

All three are additive, idempotent, set `lock_timeout 5s`, pass the repository's Data API guard (RLS on new tables,
`anon`/`authenticated` revoked), and have rollback scripts. The production tables are small (≈ 131 `wallet_ledger`
rows, 606 menu items), so each migration is expected to take well under a second; that is an expectation from the
local runs, not a production measurement.

## 6. Environment requirements

**Local development and tests:** Docker Redis 8 on `127.0.0.1:6380` (`noeviction`; database 9 for tests) and Docker
PostgreSQL 17 on `127.0.0.1:5433` loaded by `scripts/dev-db` (schema only, marker table). Test variables:
`REDIS_INTEGRATION_URL`, `DB_INTEGRATION_URL` (both refused unless local). Development refuses remote services unless
`ALLOW_REMOTE_DB_IN_DEV` / `REDIS_ALLOW_REMOTE_IN_DEV` are set deliberately (not used in this program).

**Production — nothing is required to deploy.** Every new behaviour has a safe default:

| Variable | Default | Purpose |
|---|---|---|
| `REDIS_CACHE_ENABLED` | `false` | Redis L2 for `getOrLoad` caches (keep off on the free plan) |
| `MENU_SNAPSHOT_CACHE` / `MENU_SNAPSHOT_REDIS` | on / `false` | menu snapshot kill switch / its Redis tier |
| `PUBLIC_CONFIG_CACHE` | on | category tiles + customer plans kill switch |
| `GEO_REFS_CACHE` | on | geo refs cache kill switch (in process, 10 min) |
| `STORE_LIST_ENRICHMENT_CACHE` / `STORE_LIST_ENRICHMENT_TTL_MS` | on / 60000 | store-list card values kill switch / their TTL (in process) |
| `REDIS_LOCK_FALLBACK` | per call | `none` disables every local lock fallback |
| `REDIS_CACHE_TIMEOUT_MS` / `REDIS_COMMAND_TIMEOUT_MS` | 250 / 500 | deadlines |
| `REDIS_BREAKER_*`, `REDIS_KEEPALIVE_MS`, `REDIS_CONNECT_TIMEOUT_MS`, `REDIS_L1_MAX_ENTRIES` | built-in | client tuning |
| `REDIS_KEY_PREFIX`, `REDIS_KEY_HMAC_SECRET` | unset | set only at the new-database cut-over (D7), on all four OTP apps together |
| `CACHE_VERSION_POLL_MS` | 5000 | commission display poll |
| `FIN_RULE_BATCH_SIZE`, `FIN_RULE_MAX_EVENT_AGE_HOURS`, `FIN_RULE_MAX_ATTEMPTS` | 25, 24, 10 | financial-rule-worker (if started) |
| `WORKER_HEALTH_FILE` | built-in path | worker heartbeat |

No Redis variable is ever exposed to a browser or mobile bundle (`EXPO_PUBLIC_*` / `NEXT_PUBLIC_*`).

## 7. Real Redis integration results

Local Redis 8.12.2 and GitHub Actions (`integration.yml`, digest-pinned Redis 8 service): redis unit 31/31, queue
unit 5/5, Redis integration + failure 26/26, queue integration + failure 10/10, backend reconcile lock 6/6, none
skipped. Highlights: warm L2 p50 1.92 ms; 200 cold callers on 4 processes → 4 database loads (1 with shared L2);
cross-process invalidation p50 6 ms / max 21 ms; lock contention 0 overlaps; breaker opens in < 5 ms and recovers in
327 ms; eviction, OOM, connection kill and restart-without-persistence behaviours measured
(`REDIS_PROGRESS.md`, `REDIS_PERFORMANCE_RESULTS.md` §3a).

## 8. PostgreSQL integration results (local database only)

| Suite | Result |
|---|---|
| Commission versioning (0661) | 5/5 incl. 20 concurrent writers and two backend processes |
| Menu versioning + snapshot (0662) | 7/7, stable ×3 |
| financial-rule-worker outbox | 4/4 |
| Public configuration caches | 3/3 |
| Rider subscription renewal (0663) | 4/4 incl. 6 simultaneous runs and a retry after a partial run |
| Subscription wallet postings | 3/3 incl. 24 concurrent wallet changes; 20 of 21 standalone runs (one early failure without a captured cause, see `REDIS_PROGRESS.md` Wave 8) |

Every database suite refuses a non-local URL, holds an advisory lock, and leaves no rows behind (checked). These
suites do not run in CI yet (U-19: a schema fixture that does not publish the production schema).

## 9. Full backend test results

Final full run on the last code commit (`273fcbec`, with real Redis and PostgreSQL): **1878/1878 pass, 0 skipped,
0 failed**; backend `tsc` clean; migration guard 4/4.

## 10. Customer frontend test results

The customer app is not modified by this program. Its suite passes **435/435** against this branch. Compatibility:
the menu `version` response keeps `{ menuVersion, etag }`; the new `requiresFullSync` flag on `menu/delta` is already
handled by installed builds (`lib/merchantMenuSync.ts` does a full refresh). No device testing was done (U-13).

## 11. Financial correctness evidence

* **Commission:** money paths (bill, order commission snapshot) compare the cached rule with the database version on
  every use — a superseded rule cannot charge (sabotage of that check caught by 2 tests).
* **Checkout** re-prices on the server; the menu snapshot carries no per-customer prices (pricing applied per request).
* **Payments:** reconciler writes apply only to unchanged checkouts (PR #374); one lock for both reconcile schedulers;
  money and dispatch ticks never run on a local lock fallback.
* **Rider subscription renewal (F-21):** one charge per due period — reference from the due time, checked under the
  wallet row lock, 0663 backstop. The old code double-charged in 3/3 simultaneous-run tests; the fixed code passed
  5/5 even without the index. Production exposure today: none (0 active weekly/monthly auto-renew subscriptions; 0
  duplicate renewal charges in history).
* **Wallet postings (F-32):** subscription debits and ledger-only records no longer overwrite concurrent wallet
  changes. The old code was off by ₹23 and ₹57 in two runs of the concurrency test; the live path affected was the
  daily first-accept fee.
* **Distance:** booking prices on the server road route; the client's km can only raise the fare within a cap.
* No real payment, wallet deduction or production write was made in testing. Staging with Razorpay test keys does not
  exist yet (U-14), so no end-to-end payment test was run.

## 12. Before-and-after performance (local measurements; no production numbers are claimed)

| Path | Before | After | Source |
|---|---|---|---|
| Customer menu, largest production-size menu (129 items, 300 requests) | p50 61.44 / p95 98.46 / p99 199.29 ms, 5.12 SQL statements per request | memory: p50 20.71 / p95 26.34 / p99 54.27 ms, 2.89 statements; Redis L2 only: p50 23.81 ms, 0 loads | `REDIS_PERFORMANCE_RESULTS.md` §3b |
| Active customer plans | p50 26.85 / p95 32.53 ms, 9.94 statements | 0.01 ms, 0 statements (30 s) | §3c |
| Category tiles | p50 7.28 / p95 9.01 ms, 1.86 statements | 0.01 ms, 0 statements (60 s) | §3c |
| 6 simultaneous identical route lookups | 12 provider calls | 2 provider calls | Wave 6 test |
| Menu load, Supabase REST categories call | one extra HTTPS round trip per uncached load | same query in SQL | F-30 |

No percentages are extrapolated to production; production effects need measuring after deploy.

## 13. Multi-instance consistency evidence

Real Redis, separate processes: cross-process invalidation p50 6 ms / max 21 ms and 0/10 stale reads in the race
test; 4 processes × 50 cold callers → 1 load per process (1 total with shared L2); lock contention 17 ran / 83 held /
0 overlaps; two processes never reconcile payments at once. Commission: two backend processes see a commission change
on the money path immediately (database check) and on display within 605–729 ms. Menu snapshots are keyed by the
catalog version, so instances cannot serve each other's stale snapshot. The rider renewal and wallet guarantees come
from PostgreSQL (row lock, unique index), not from Redis.

## 14. Capacity recommendation

Keep the current free database as the **ops** database only (queues, locks, limiter) and add no cache traffic to it
(it is at 43 of 100 ops/s, 30 MB, no persistence — F-24). When Redis L2 caching is wanted, use option B in
`REDIS_CAPACITY_PLAN.md` §6: a separate **cache** database (`allkeys-lru`, no persistence, 250 MB is enough to ≈ 1 M
registered users by the model) and a persistent **ops** database (`noeviction`). Persistence or HA for the ops
database is what protects delayed jobs on a Redis restart (F-26). Million-user readiness is **not** claimed: it
needs a load test on staging.

## 15. Estimated Redis Cloud cost

Public list prices, to confirm in the Redis Cloud console for the Mumbai region before any purchase (none was made):
Essentials 250 MB — $5/month (redis.io pricing page); 1 GB — about $18–20/month (third-party 2026 summaries, not
verified against the official table). The free 30 MB database stays $0. HA/Pro tiers are not estimated here.

## 16. Security migration procedure

`REDIS_DEPLOYMENT_PLAN.md` §4 (new databases, ACL users per role, TLS with certificate verification, environment
prefix and HMAC-keyed limiter keys, cut-over and retirement of the old credential). Security specifics of the
current setup are kept in the private audit, not in this repository. Nothing in this program changes production
credentials; rotation happens at the approved cut-over (U-02).

## 17. Staging verification

**Not done — no staging environment exists** (U-14). Required before enabling Redis L2 or claiming end-to-end payment
correctness: staging with Razorpay test keys, its own Redis and database.

## 18. Physical-device verification

**Not done — blocker U-13** (devices or a device farm). The apps are unchanged by this program, so the risk is limited
to server responses, which are compatibility-checked above.

## 19. Production deployment sequence

`REDIS_DEPLOYMENT_PLAN.md` §2: D1 merge #373 → D2 merge #374 (backend) → D3 merge #375 (backend + workers) → D4 merge
#376 (backend + workers) → D4a/D4b/D4c migrations 0661/0662/0663 (each independent; code works with or without them) →
D5 reconcile owner (U-03) → D6/D7 only after a plan decision. Verify after each step with the checks listed there.

## 20. Rollback procedure

`REDIS_ROLLBACK_PLAN.md`: every code step rolls back by redeploying the previous image; every cache has a kill switch
(`REDIS_CACHE_ENABLED`, `MENU_SNAPSHOT_CACHE=off`, `PUBLIC_CONFIG_CACHE=off`, `REDIS_LOCK_FALLBACK=none`); every
migration has a rollback script and the code falls back to the previous behaviour without it.

## 21. Remaining risks

| Risk | Mitigation / status |
|---|---|
| Production Redis is a free plan without persistence; a restart loses delayed BullMQ jobs (F-26) | schedules re-register automatically; delayed jobs need a persistent plan (U-01) |
| Real-PostgreSQL tests in CI depend on a schema subset that must be regenerated when production changes (U-19) | `pending-migrations.txt` lists what CI applies on top; regenerate `schema.sql` after each production migration |
| No staging, no device tests (U-13, U-14) | apps unchanged; staging needed before L2 / load claims |
| Menu price version adds price-input reads to the version check (W4-02) | memoised 2 s per store per instance; `MENU_PRICE_VERSION=off` restores the previous version |
| Subscription postings now wait for the wallet row lock (8 s lock timeout) | postings are millisecond-scale; a timeout fails the posting and its caller retries |
| One unexplained wallet-test failure in 21 runs (no error captured) | test now reports the underlying error; not reproduced |
| 52 old outbox events would send stale refund notices if handled carelessly (U-06) | worker ignores events older than 24 h; decision pending |
| Two reconcile schedulers in production (U-03) | both share one lock after deploy |

## 22. Actions that require your approval

1. Merge PRs #373, #374, #375 and #376 into `main` (in that order) — this deploys the backend and workers.
2. Apply migrations 0661, 0662 and 0663 in the production database (each independently).
3. Decide the outbox backlog (U-06) and whether `financial-rule-worker` should run in production (U-08).
4. Choose one payment reconcile owner or keep both (U-03).
5. Choose the Redis plan and database layout (U-01), then approve the credential cut-over (U-02, D7) — includes any
   purchase.
6. Enable Redis L2 caching (`REDIS_CACHE_ENABLED=true`, D6) — only after step 5 or proven headroom.
7. Product decisions: U-11 (web OTP limiter), U-15 (customer-app questions), U-23 (offer time zone), the published CI
   schema subset (U-19), staging (U-14), devices (U-13).
