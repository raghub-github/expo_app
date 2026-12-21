# Redis — Task Register

Statuses: Not started · Investigating · Implementing · Implemented · Tested · Verified · Blocked · Not applicable ·
Awaiting production approval · Deployed. "Tested" = automated tests pass locally; "Verified" = checked against an
independent source (CI, production read-only facts, review). **Nothing is Deployed yet.**

Commits: `815a9678` = PR #375 (client foundation); `e100b022` = deadlines, invalidation ordering, shared reconcile
lock, dev isolation, worker heartbeat; `ae12dd6e` = Wave 2 cache migrations; `9c13c409` = real-Redis integration
suites and CI; `974194f6` = Wave 3 commission versioning; `3d10b5bc` = Wave 4 menu versioning and snapshot; `66b7dcee` = financial-rule-worker safe start; `cefbfec0` = Wave 5 display caches; `1be8c930` = Wave 8 subscription charges.

| Id | Wave | Module · screen | Function / scope | Depends | Status | Evidence (implementation · tests · performance) | Commit / PR | Deploy | Risk | Rollback |
|---|---|---|---|---|---|---|---|---|---|---|
| W0-01 | 0 | all | PRs #373, #374 CI | — | Verified | #373, #374 all checks green; #375 runs GitGuardian only (stacked on #373) | #373 #374 #375 | Awaiting production approval | — | — |
| W0-02 | 0 | backend, workers | client roles, breaker, keepalive, health endpoint | — | Tested | `packages/redis` 31/31 unit; harness 4 scenarios pass | #375 | Awaiting production approval | client option change for every service | redeploy previous image |
| W0-03 | 0 | backend, workers | deadlines from measured RTT (cache 250 ms, command 500 ms) | baseline §1 | Tested | harness: stall cache 253 ms, lock 502 ms | e100b022 | Awaiting production approval | too-low deadline on a slow network | `REDIS_CACHE_TIMEOUT_MS`, `REDIS_COMMAND_TIMEOUT_MS` |
| W0-04 | 0 | backend ticks | lock outage policy (opt-in local fallback, money excluded) | — | Tested | unit + harness exclusivity checks | #375 | Awaiting production approval | duplicate housekeeping during deploy overlap | `REDIS_LOCK_FALLBACK=none` |
| W0-05 | 0 | cache layer | stale in-flight loads, L2 write vs DEL ordering, cross-instance repair | W0-02 | Tested | harness checks + 3 sabotage runs caught | e100b022 | Awaiting production approval | — | revert commit |
| W0-06 | 0 | cache layer | Redis L2 opt-in by default | capacity §1 | Tested | unit test pins L1-only default | e100b022 | Awaiting production approval | none (less Redis traffic) | `REDIS_CACHE_ENABLED=true` |
| W1-01 | 1 | backend, Redis client | development isolation (refuse remote DB/Redis outside production) | — | Tested | 6 + 4 unit tests; full suite 1833/1833 | e100b022 | Awaiting production approval | local workflow change (U-05) | `ALLOW_REMOTE_DB_IN_DEV`, `REDIS_ALLOW_REMOTE_IN_DEV` |
| W1-02 | 1 | infra | dev Redis (Redis 8, noeviction) | — | Implemented | compose diff | e100b022 | Not applicable (dev only) | — | revert |
| W1-03 | 1 | workers | health without connection churn (heartbeat file) | — | Tested | queue 5/5 unit; Dockerfile HEALTHCHECKs | e100b022 | Awaiting production approval | false "unhealthy" if /tmp not writable (it is on alpine) | revert Dockerfile |
| W1-04 | 1 | infra | TLS, ACL users, CIDR | U-01 | Blocked | runbook `REDIS_DEPLOYMENT_PLAN.md` §4 | — | — | — | — |
| W1-05 | 1 | infra | ops/cache database split | U-01 | Blocked | `REDIS_CAPACITY_PLAN.md` §6 | — | — | — | — |
| W1-06 | 1 | infra | operational-data migration (queue drain) | W1-05 | Implemented (runbook) | deployment plan §4 steps 6–9 | — | — | job loss if drained wrongly | old database kept 7 days |
| W1-07 | 1 | infra | credential rotation | U-02 | Blocked | — | — | — | — | — |
| W2-01 | 2 | backend | cache inventory | — | Verified | `REDIS_FUNCTION_COVERAGE.md` | docs | Not applicable | — | — |
| W2-02 | 2 | menus, billing, partner pricing | commission resolver on `getOrLoad` + validity cap | W0-05 | Tested | 11 resolver tests (priority chain, schema fallback, cache, `effective_to`, invalidation); sabotage caught | Wave 2 commit | Awaiting production approval | stale up to 30 s after dashboard edit (was 5 min) | revert commit |
| W2-03 | 2 | checkout / ETA | store load on `getOrLoad` | W0-05 | Tested | 4 tests | Wave 2 commit | Awaiting production approval | — | revert |
| W2-04 | 2 | store list, serviceability | prevent-services rules on `getOrLoad` | W0-05 | Tested | 3 tests; sabotage caught | Wave 2 commit | Awaiting production approval | — | revert |
| W2-05 | 2 | routing | route cache Redis tier follows `REDIS_CACHE_ENABLED` | W0-06 | Tested | 53/53 distance tests | Wave 2 commit | Awaiting production approval | more upstream calls across instances (single instance today) | `REDIS_CACHE_ENABLED=true` |
| W3-01 | 3 | commission | DB version counter + triggers (migration 0661), authoritative money-path check, 5 s poller (F-19) | — | Tested | resolver 19/19; real PostgreSQL 5/5 incl. 20 concurrent writers and two processes; 2 sabotages caught; F-28 found and fixed | 974194f6 | Awaiting production approval (U-22) | stale display ≤ ~5 s; money paths exact | 0661 rollback file; code falls back to database reads without the table |
| W3-02 | 3 | menu | `updated_at` triggers + per-store delete/move record (migration 0662) (F-20) | — | Tested | real PostgreSQL 7/7 (×3 stable); 2 trigger sabotages caught; idempotent + rollback verified | 3d10b5bc | Awaiting production approval (U-22) | trigger cost on menu writes (merchant actions only; none per order) | 0662 rollback file; code falls back to `updated_at` only |
| W4-01 | 4 | menu screen | shared customer-menu snapshot keyed by store + catalog version; commission, offers and flash sales applied per request; REST categories call removed | W3-02 | Tested | unit 8/8; real PostgreSQL 7/7; 4 code sabotages caught; local benchmark: p50 61 → 21 ms, 5.1 → 2.9 statements per request (129 items) | 3d10b5bc | Awaiting production approval | snapshot memory (bounded 32 MB / 500 stores); order-count order up to 60 s old | `MENU_SNAPSHOT_CACHE=off` |
| W4-02 | 4 | menu | ETag / version covering price inputs (F-29) | U-18 | Blocked | options in U-18 | — | — | display-only price staleness on 304 | — |
| W4-03 | 4 | item detail | full-config snapshot (variants, add-ons, customizations) | W3-02 | Not started | needs version coverage of ~13 config tables | — | — | — | — |
| W5-01 | 5 | home, membership | public config cache: category tiles (R3-03, 60 s, backend writer invalidates) and active customer plans (R3-04, 30 s, display only) | W0-06 | Tested | real PostgreSQL 3/3; 2 sabotages caught; local: plans 10 → 0 statements per request (3 plans), categories 2 → 0 | cefbfec0 | Awaiting production approval | dashboard edits visible after ≤ 60 s / 30 s | `PUBLIC_CONFIG_CACHE=off` |
| W5-02 | 5 | home banners | `/v1/offers/featured` shared cache | — | Not started | the pipeline filters platform offers per customer inside `fetchPlatformBannerOffers`; needs a split into a location-cell shared part + per-customer filter before any caching | — | — | customer eligibility leaking into a shared entry | — |
| W5-03 | 5 | grocery home | `/v1/merchants/grocery-home-categories` | — | Not started | depends on lat/lng and a store list → needs a location-cell key like nearby stores | — | — | — | — |
| W5-04 | 5 | help, fraud report | help sections, fraud-report options (R3-05) | — | Not applicable (decision) | rarely opened, one cheap query each, sign-in required — caching adds risk without a measurable gain | — | — | — | — |
| W6-01 | 6 | routing | route cache onto `getOrLoad`; batch/zone lookups (R6) | W2-05 | Not started | — | — | — | — | — |
| W7-01 | 7 | cart, offers, billing | ruleset snapshot (R7-01); quotes not shared-cached (decision) | U-14, U-15 | Not started | — | — | — | money correctness | — |
| W8-01 | 8 | payments | reconciler compare-and-set writes (P-01) | — | Tested | PR #374 tests | #374 | Awaiting production approval | — | redeploy previous image |
| W8-02 | 8 | payments | one lock for both reconcile schedulers | — | Tested | 5 tests (concurrency, production skip, no local fallback); sabotage caught | e100b022 | Awaiting production approval | — | revert |
| W8-03 | 8 | rider subscriptions | renewal charged once per due period (F-21): period reference, check under the wallet row lock, per-rider single-flight | — | Tested | real PostgreSQL 4/4 (retry after partial run, 6 simultaneous runs); sabotage caught (time-based reference; no index + no lock); amounts and timing unchanged | 1be8c930 | Awaiting production approval | renewal job has no due rows today (0 non-daily auto subscriptions) | redeploy previous image |
| W8-04 | 8 | rider wallet | subscription wallet postings under the wallet row lock (F-32): renewal, wallet purchase, first-accept daily fee, dues payment, Razorpay ledger-only record | — | Tested | real PostgreSQL 3/3; old code fails 3/3 (lost credits, duplicate reference); `FOR UPDATE` sabotage caught | 1be8c930 | Awaiting production approval | a posting now waits up to the 8 s lock timeout behind another posting for the same rider (then fails and is retried by its caller) | redeploy previous image |
| W8-05 | 8 | rider wallet | migration 0663 (unique index on renewal references) in production | W8-03 | Awaiting production approval | local apply ×2, rollback + re-apply; 4 partitions | 1be8c930 | **Approval** (production migration) | none expected (no rows match; ≈ 131-row table) | `0663_…_rollback.sql` |
| W9-01 | 9 | auth | atomic OTP limiter (backend) | — | Tested | Lua VM 6/6 incl. 2,000-sequence equivalence; OTP tests | #375 | Awaiting production approval | — | revert |
| W9-02 | 9 | website OTP | shared limiter for web apps | U-11 | Blocked | — | — | — | — | — |
| W9-03 | 9 | auth | HMAC-keyed limiter keys | D7 | Awaiting production approval | helper + tests in #375 | #375 | set secret at cut-over | key format switch must be simultaneous on 4 apps | unset secret |
| W10-01 | 10 | orders, tracking | order status/tracking via Pub/Sub (R9) | — | Not started | — | — | — | — | — |
| W11-01 | 11 | ride, parcel | operational state (R10, deferred by trigger) | — | Not started | — | — | — | — | — |
| W12-01 | 12 | every customer route | per-route classification | — | Investigating | `REDIS_API_COVERAGE.md` (165 paths, static) | docs | — | — | — |
| W13-01 | 13 | customer app | TanStack Query / MMKV / render work | U-13 | Not started | — | — | — | — | — |
| W14-01 | 14 | Postgres | query plans, indexes for cached loaders | — | Not started | — | — | — | — | — |
| W15-01 | 15 | capacity | capacity model with plan limits and connection budget | — | Implemented | `REDIS_CAPACITY_PLAN.md` §1, §6, §7 | docs | Not applicable | — | — |
| W15-02 | 15 | observability | Redis metrics on `/metrics` | W0-02 | Tested | #375 | #375 | Awaiting production approval | — | — |
| W16-01 | 16 | tests | unit + fake-server harness + Lua VM | — | Tested | see `REDIS_TEST_PLAN.md` §2 | all | — | — | — |
| W16-02 | 16 | tests | real-Redis integration + failure suites (Redis 8, disposable containers), CI workflow | — | Tested | 17 + 9 + 7 + 3 tests locally; CI workflow added (runs on pull requests touching Redis/queue/cache code) | 9c13c409 | Not applicable | — | — |
| W16-03 | 16 | tests | load, financial end-to-end, device | U-13, U-14 | Blocked | — | — | — | — | — |
| W17-01 | 17 | ws-gateway, outbox-relay | compatibility with hardened client | W0-02 | Verified | code review: same lazyConnect/offline-queue options as `main`; typechecks pass | e100b022 | redeployed by every Redis PR | ws sockets reconnect at deploy | redeploy previous image |
| W17-02 | 17 | financial-rule-worker | role, production impact, safe-start fixes | U-08 | Tested | code review + read-only production counts; real PostgreSQL 4/4; 2 sabotages caught | 66b7dcee | Awaiting decision (U-06, U-08) | stale notifications if started without the fix | do not start; previous image |
| W18-01 | 18 | release | release package (PRs, docs, deployment plan, rollback) | all above | Implementing | `REDIS_DEPLOYMENT_PLAN.md`, this register | — | Awaiting production approval | — | `ROLLBACK_PLAN` |
