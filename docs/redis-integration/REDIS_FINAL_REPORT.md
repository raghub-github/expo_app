# Release package — Redis, performance and financial correctness

Date: 2026-12-23, release status updated 2026-12-27 (§0). Branch `feat/redis-wave2` (PR #376) and the two
financial PRs #374 and #377. Details live in the linked documents; private security specifics stay in the private audit, outside
this repository.

**Status in one line (2026-12-27):** #377, #374, #373, #378, #376, #379, #381, #384, #382, #386, #383, #387, #385 and #380 are merged, and every
one that deploys is deployed (§0). Migrations 0664 and 0665 are applied (2026-12-22); 0661, 0662, 0663, 0666, 0667, 0670 and
0671 are **not** applied, and the deployed code keeps the previous behaviour without them. No production Redis data, Redis configuration, credentials or environment variables were
changed; production rows were touched only by read-only counts (no personal data). No staging environment exists, so
no staging results are claimed.

---

## 0. Release status (2026-12-27)

| PR | Merged (UTC) | Merge commit | Deployed by Actions | Result |
|---|---|---|---|---|
| #377 rider wallet postings | 2026-12-26 16:53 | `fa8e9218` | backend | success |
| #374 reconciler conditional writes, timed out-of-stock | 2026-12-27 04:18 | `601ea06f` | backend, dashboard | success |
| #373 documents | 2026-12-27 04:28 | `2d5ec9f8` | none (documents) | — |
| #378 verified TLS for every Redis client | 2026-12-27 04:28 | `a5686fb5` | backend, five workers, dashboard, partner site, website | success |
| #376 Redis waves 0–8 (contains #375) | 2026-12-27 06:51 | `a1f25777` | backend, five workers | success |
| #379 smaller mobile build uploads | 2026-12-27 07:39 | `4cceda10` | none (build configuration) | — |
| #381 release record | 2026-12-27 07:45 | `cee8890d` | none (documents) | — |
| #384 order channels limited to the caller's own orders | 2026-12-27 09:23 | `78e4198a` | backend | success |
| #382 discovery and catalogue (menu and offer config versions, fewer Matrix calls, batch routes) | 2026-12-27 09:42 | `0aa805a3` | backend | success |
| #386 ETA routes serve callers by the order access rules | 2026-12-27 10:13 | `c91cfd14` | backend, dashboard, partner site | success |
| #383 CI full backend suite, regression matrix, e2e and load tests; snapshot writes in order placement | 2026-12-27 10:58 | `d0b05d84` | backend | success on re-run (first attempt: runner could not reach the server over SSH; nothing was rolled) |
| #387 ETA order-ref lookup on the orders_core indexes | 2026-12-27 16:53 | `552bba83` | backend | success |
| #385 billing config snapshot, offer windows and daily caps in IST, one OTP send budget per phone | 2026-12-27 17:20 | `b9b41bd1` | backend, website, partner site, dashboard | success |
| #380 orders and realtime: order-state push with polling fallback, store fields from PostgreSQL, a late accept cannot revive a cancelled order | 2026-12-27 17:46 | `c482e3fc` | backend, five workers (including ws-gateway) | success |

#382 ships migrations 0666 and 0667 as files only; neither is applied, and without them the deployed code keeps
main's behaviour (§5). Its switches also default to main's behaviour: `MENU_FULL_CONFIG_COMMISSION=display`,
`GROCERY_CATEGORIES_NEAREST_FIRST` off, and offer config versioning off until 0667 exists and is enabled. The two new
batch routes (`/v1/merchants/:id/menu/full-configs` and `/v1/offers/featured/batch`) use the same access rule as the
single-item routes they batch.

#384 checks every order channel request against the caller's own orders (customer: own orders; rider: assigned or
currently offered; merchant: stores under the caller's parent merchant). Each rule has a switch that defaults on, and a
failed lookup refuses the request.

#386 applies the same rules to the ETA routes. Internal callers (the Control Dashboard proxies, which now require the
Orders permission, the partner site and eta-worker) send the backend secret. Signed-in callers are served for orders
they may follow. The history and drift routes serve internal callers only (`ETA_ANONYMOUS_AUDIT_READS`, default off).
Anonymous order reads and recalc stay on (`ETA_ANONYMOUS_READS`, `ETA_ANONYMOUS_RECALC`) for installed app builds that
send no token; turning them off is a later owner decision, after the merchant app build with this change is installed.

#383 adds the CI that now gates every backend change: the full backend suite on Node 22 and 24 plus every
PostgreSQL test file in both migration phases (a file in no phase fails the run), a regression matrix, mock-based
customer journeys on a disposable database and a mock-based load test. It also fixes order placement: a snapshot
write that "tolerated" a missing table used to leave the placement transaction aborted, so the order failed on its
next statement. Each snapshot write now checks a cached schema probe (one catalog read per process per minute): with
every table present it runs directly, with no extra statement; a missing table is skipped; only when the probe itself
fails does it run in a savepoint. The completion backfill, which runs outside a transaction, still logs a failed
follow-up write and goes on, as before. In production, every food order in December has its CTM, settlement and
commission snapshots; no food order had been placed after the deploy when this was written.

#387 makes the ETA order lookup (used by every ETA route and its access check) an exact, indexed query, with the
case-insensitive match as a fallback only when nothing matches exactly.

#385 (workstream C):
- **Billing configuration snapshot (W7-01):** one statement per bill in steady state, but only once migration 0670
  exists. Without it (production today) every bill loads its inputs exactly as before. A real-PostgreSQL test compares
  the loaded inputs field by field with a pinned copy of the previous loader for every service type, with and without
  a store; a sabotage run in the shared row mapper was caught only by that comparison. Kill switch
  `BILLING_CONFIG_SNAPSHOT=off`.
- **Offer windows (U-25) and daily caps (U-26), owner decisions of 2026-12-23, live with this deploy:** a merchant
  offer window that crosses midnight (for example 22:00–02:00) now stays open past midnight and belongs to the weekday
  it starts on; before, such a window never opened. Coupon and platform-offer daily caps reset at 00:00 Asia/Kolkata
  instead of 00:00 UTC (05:30 IST). Weekly, monthly, yearly, lifetime and campaign caps are unchanged. Tested in three
  server time zones.
- **One OTP send budget per phone (U-11):** off until configured. Without `OTP_GUARD_INTERNAL_SECRET` the internal
  endpoint answers 503 (checked after the deploy) and the website, partner site and dashboard keep their own limiters;
  with Redis down the backend uses its in-process limiter as before, never unlimited and never refuse-all. Migration
  0671 (database ledger) and the rollout steps wait for approval.

#380 (workstream D, `WAVE3_ORDERS_REALTIME.md`):
- **Store fields for open order screens (D-01):** order detail and the my-orders list read the store fields from
  PostgreSQL in one indexed statement instead of a Data API request on every poll; if that read fails, the Data API
  read runs as before. Kill switch `ORDER_STORE_LOOKUP_PG=off`.
- **Order-state push (W10-01):** each order state change sends a small hint (order id, status, version; no personal
  data) to the order owner's channel through Redis Pub/Sub and the ws-gateway. The database stays the only source of
  truth; the hint only triggers a refetch. A customer app build with this change polls every 30 s while push is
  healthy and keeps the previous 4–5 s cadence when it is not. Installed app builds ignore the hint and poll as
  before, so the saving reaches customers only with a new app build. Measured with synthetic orders on a local
  database (statement counts, not production): one open food order screen goes from 49 requests and 967 statements a
  minute to 8.5 and 153; ride −75 % requests, parcel −71 %. Kill switches `CUSTOMER_ORDER_STATE_PUSH`,
  `WS_TICKET_ORDER_OWNERSHIP`, `CUSTOMER_ORDER_OWNER_CACHE`.
- **Late accepts (W11-01):** a cancellation that committed between a rider's accept check and the claim was
  overwritten for food and parcel (the order came back as accepted with the rider attached). The claim statement now
  re-checks the same availability rule as the accept check, so the late accept gets the existing 409 "Order already
  assigned"; ride was already safe. No rule changed. Tested on real PostgreSQL in CI in both migration phases
  (10 tests each); a sabotage run without the cancellation check failed exactly the 3 tests aimed at it.
- **Off by default, waiting for owner answers:** `RIDE_SUPPLY_LOCATION_FRESHNESS` (ride and parcel booking screens
  count only riders whom dispatch would offer the order to, Q-W11-1) and `STORE_SCHEDULE_CONDITIONAL_WRITES` (the
  store schedule tick writes only values that change, Q-SS-2). Both modes of each are tested. No migration.

**Customer preview build (2026-12-27):** EAS build `d276a292` (Android APK, `preview` profile, internal
distribution, version 1.0.1 (18)) from main `45c3d2d3`, which carries every customer app change above, including the
#380 order-state push. Before it: customer app unit tests 492/492 and `expo export --platform android` exit 0 on main.
Checks on the finished APK: no secret patterns in the JavaScript bundle or the compiled code (only the public anon key;
the one name match is a Firebase SDK constant name, not a value). Nothing was published to a store or distributed.
Device verification has not been done; it is needed before any distribution (§14).

#375 was closed: every commit of it shipped in #376. `financial-rule-worker` is not started by any deploy and stays
stopped (U-08, U-34).

**Gates on the final #376 head (`013d40bc`):** `ci`, `integration` (real Redis 8 and BullMQ), `pg-integration`
(disposable PostgreSQL 17.6, before and after the pending migrations) and `image-build-check` (all seven images,
including the postgres.js patch step) green; the full backend suite (`backend-full-suite.yml`, run 52070446016)
1937 of 1937 on Node 22 and 1937 of 1937 on Node 24, plus the real-PostgreSQL job. The earlier Node 22 run had one
failure: a test-isolation leak in `rider-account-restrictions.wallet-floor.test.ts`, where a fire-and-forget wallet
resync from one test landed in the next test's module mock. That was fixed in `013d40bc` and proven with three
sabotage runs; production schedules at most one resync per rider per minute. GitGuardian still flags the historical
commit `ed718ab6` for a synthetic test literal that was removed in `40d4f3fa`.

**Checks after each deploy** (public endpoints, read-only database aggregates, Redis `INFO` counters only):
`/v1/health` ok, and the website, rider, partner, control and treasury sites answer as before. Redis was unchanged
across the #378, #376, #382, #386, #383, #385 and #380 deploys (11 clients, about 11.7–11.8 MB, 3434–3435 keys, 0 rejected connections,
about 3.3 commands per second). After #384, a request for an order channel without a login is refused (401). After
#382, both batch routes answer and an unknown route still returns 404. After #386, an anonymous order view is served as
before, an invalid token is treated as anonymous, and anonymous or wrong-secret calls to history and drift get 401. After #380, the ws-gateway health check reports
Redis connected, a ws ticket request without a login gets 401, and the workers deploy recreated exactly the five
workers (`financial-rule-worker` not among them). No renewal charge was due after the #377 and #376 deploys; duplicate renewal-reference groups,
all time: 0. Pending customer payments past their confirmation window: 0. Reconciliation has one scheduler: the
backend tick stays on, and payment-worker's own schedule is off unless `PAYMENT_RECONCILE_SCHEDULE_ENABLED=true` (U-03).

**Database statistics:** `pg_stat_statements` deltas over two one-hour windows after #376 (07:47–08:47 and
10:30–11:30 UTC on 2026-12-27; counters only, query text masked). In the quiet first hour the geo offer lookups ran 96
times at a mean of about 20 ms, against about 5 ms before #376; in the second hour, with three times the traffic (291
calls), the mean was 7.7 ms. The connection type-fetch query ran 223 and 354 times. This fits the cold-connection
explanation (at low traffic the pool's 20-second idle timeout makes most requests open a new connection and pay cold
plans) and shows no regression at normal traffic; it is two hours of production data, not a load test. In both hours
86–89 % of all statement time was Supabase Realtime's change polling (about 10 ms per poll, 3,100–4,700 polls per
hour), which the backend does not issue; reducing it means changing which tables the realtime publication carries, a
project setting outside this release.

**Rollback:** redeploy the previous images. For #380: backend at `b9b41bd1`, workers at `a1f25777` (or the kill
switches above; the app keeps polling when push is off). For #385: backend at `552bba83`, website at `a5686fb5`, partner site
and dashboard at `c91cfd14` (or `BILLING_CONFIG_SNAPSHOT=off`; reverting U-25/U-26 needs a code rollback). For #387: backend at `d0b05d84`. For #383: backend at `c91cfd14`.
For #386: backend at `0aa805a3`, dashboard and partner site at `a5686fb5`
(or set `ETA_ANONYMOUS_AUDIT_READS=on` to reopen only the audit routes). For #382: backend at `78e4198a`. For #384: backend at `cee8890d`. For #376: backend and workers at `a5686fb5`. For #378: backend and dashboard
at `601ea06f`, partner site and website at `1d2e14f7`, workers at `b0fe84f6`. For #374: backend at `fa8e9218`,
dashboard at `1d2e14f7`. For #377: backend at `1d2e14f7`. No migration was applied with these releases, so no database rollback
is involved.

## 1. What is ready, by group

| Group | Delivered (commit) | State |
|---|---|---|
| A — financial, security, database | rider renewal charged once per period and subscription postings under the wallet row lock (F-21, F-32, `1be8c930`); deadlock retry (`0cbb9080`); a saved charge is never reported as failed (`71fb97ff`); these four are also on #377 for `main`. Reconciler compare-and-set writes and the timed out-of-stock fix (#374). Commission versioning: money paths never use a superseded rule (0661, `974194f6`). Outbox disposition and an exact-set suppression procedure for the 52 old notices (0664, `2318272f`; procedure not run). Recurring windows in Asia/Kolkata (`b8bb5725`). Verified TLS for every Redis client (#378, merged into this branch). Frozen CI schema baseline (`3ae14f6e`). Wallet test diagnostics (`a767df28`). U-29 investigated: not a defect. | tested; awaiting approval |
| B — home, discovery, search, caching | menu snapshot keyed by catalog version with per-request pricing (0662, `3d10b5bc`); menu version and ETag follow price inputs (`85ee2338`); category tiles and customer plans display caches (`cefbfec0`); shared route lookups (`273fcbec`); geo resolved once and cached (`dc4838d1`); Matrix failure fallback (`5d61d6e8`); items-under-price in one batch (`8aa6ad04`); search on the pool and migration 0665 (`001b1e6f`); suggestions only from stores that deliver to the place (`b7b1c1a1`); store-list card values cached 60 s (`4a362e51`) | tested; 0665 in production |
| C — billing, checkout, payment, auth | golden-bill characterisation, 30 synthetic carts (`fb3f4fa8`); booking never trusts a lower client distance (W7-02, verified); no Redis call per cart change (W7-03, verified); atomic OTP limiter (#375); reconciler (group A) | tested / verified |
| D — orders, realtime, ride, parcel | server cost of an open order screen measured with synthetic orders (D-01) and store fields read from PostgreSQL; order-state push with polling fallback (W10-01); a late accept cannot revive a cancelled order (W11-01); ride supply freshness and conditional store schedule writes behind default-off switches (#380) | deployed; app side needs a customer app build; two switches wait for owner answers |
| E — customer frontend | one merchants list across category tabs; similar stores from the cached list; item-options warm-up limited to tappable rows; location keys that ignore GPS jitter; profile query shared; account-switch leak closed (`85e2c8f2`..`2309c9ab`); menu cache tied to its owner (F-34) | tested; needs an app build |
| F — infrastructure, capacity, staging | client deadlines, breaker, keepalive, health; development isolation; worker heartbeats; capacity model; Redis Cloud plan recommendation; deployment, rollback and security cut-over runbooks | tested / documented; staging blocked |
| G — full matrix, rider and merchant apps | API compatibility review only (W17-03) | 10 % |

Not started or deferred, each with a recorded reason (`REDIS_TASK_REGISTER.md`): discovery ranks 11–14 and the result cache of
rank 5 (`HOME_DISCOVERY_TRACE.md`), and a Redis index of rider locations (`WAVE3_ORDERS_REALTIME.md` §4.3: not justified by the evidence;
revisit when riders number in the thousands).
W7-01, W4-03, W5-02, W5-03, B-04, W10-01 and W11-01 shipped later in #382, #385 and #380 (§0).

## 2. Counts and progress

71 tasks in the register (recounted 2026-12-27, after #380): 47 Tested, 8 Verified, 4 Implemented, 1 Deployed (0665),
2 Awaiting production approval, 1 Investigating, 1 Not started, 5 Blocked, 2 Not applicable. "Tested" rows carry their
deployment state in the register's Deploy column. The percentages below are the estimates of 2026-12-23, kept for
comparison and not re-estimated; what shipped since is in §0:

| Group | Implementation | Integration testing | Performance verification | Security | Release readiness |
|---|---|---|---|---|---|
| A | 85 % | 75 % | n/a | 40 % | 35 % |
| B | 55 % | 45 % | 30 % | 50 % | 10 % |
| C | 35 % | 30 % | 0 % | 30 % | 10 % |
| D | 15 % | 10 % | 0 % | 20 % | 5 % |
| E | 45 % | 30 % | 0 % | 60 % | 10 % |
| F | 35 % | 0 % | 0 % | 20 % | 0 % |
| G | 10 % | 10 % | 0 % | 10 % | 0 % |

## 3. PRs and commits

| PR | Branch → base | Content | State |
|---|---|---|---|
| #373 | `docs/redis-architecture-plan` → `main` | audit, matrices, roadmap | merged 2026-12-27 |
| #374 | `fix/reconciler-cas-and-menu-stock-expiry` → `main` | reconciler conditional writes; timed out-of-stock reaches cached menus | merged and deployed 2026-12-27 |
| #375 | `feat/redis-foundation` → #373 | client foundation, lock policy, cache layer, OTP limiter | closed; shipped in #376 |
| #376 | `feat/redis-wave2` → `main` | everything else above (contains #374 and #378) | merged and deployed 2026-12-27 |
| #377 | `fix/rider-wallet-locked-postings` → `main` | rider wallet fixes for `main` (same wallet code as #376) | merged and deployed 2026-12-26 |
| #378 | `fix/redis-tls-verified` → `main` | verified Redis TLS (contained in #376) | merged and deployed 2026-12-27 |
| #379 | `build/eas-upload-scope` → `main` | smaller mobile build uploads; local signing keys never uploaded | merged 2026-12-27 |
| #381 | `docs/release-record-2026-12-27` → `main` | release record | merged 2026-12-27 |
| #384 | `fix/order-channel-access` → `main` | order channels limited to the caller's own orders | merged and deployed 2026-12-27 |
| #385 | `wave3/c-billing-otp` → `main` | billing config snapshot (inert until 0670); U-25/U-26; OTP send budget (off until configured) | merged and deployed 2026-12-27 |
| #383 | `ci/wave3-test-infra` → `main` | full backend suite, regression matrix, e2e and load tests in CI; snapshot writes never abort order placement | merged and deployed 2026-12-27 |
| #387 | `perf/eta-order-ref-lookup` → `main` | indexed ETA order lookup | merged and deployed 2026-12-27 |
| #386 | `fix/eta-access` → `main` | ETA routes serve callers by the order access rules; audit routes internal only | merged and deployed 2026-12-27 |
| #380 | `wave3/d-orders-realtime` → `main` | order-state push with polling fallback; store fields from PostgreSQL; late accepts cannot revive cancelled orders; ride supply and schedule writes behind default-off switches | merged and deployed 2026-12-27 |
| #382 | `wave3/b-discovery` → `main` | item options, featured offers and grocery categories behind version checks (0666, 0667 not applied); Matrix only for gated rows; batch routes | merged and deployed 2026-12-27 |

`feat/redis-wave2` has 63 commits after #375 with this report (`git log origin/feat/redis-foundation..origin/feat/redis-wave2`),
including the two #374 commits and two merges.

## 4. Files

Against `main`: 299 files, of which `backend/src` 96, `packages/redis` 74, `docs` 29, `apps/customer_app` 29,
`packages/queue` 20, `backend/test-support` 14 (mostly the frozen CI schema), `backend/drizzle` 10 (0661–0665 and
rollbacks), `backend/scripts` 5, workers 8, web apps 7 (Redis TLS helper and one dashboard writer), CI 2, other 5.
The rider and merchant apps are unchanged.

## 5. Database migrations

| Migration | What | Local | Production |
|---|---|---|---|
| 0661 `cache_versions_commission` | version counter bumped by every commission write | applied, rolled back, re-applied; in CI | **not applied** (approval); deployed code runs without it |
| 0662 `store_menu_versions` | `updated_at` triggers, delete/move record, price fingerprints | same | **not applied** (approval) |
| 0663 `rider_subscription_renewal_ref_unique` | unique index on renewal references (backstop; the code is safe without it) | same | **not applied** (approval) |
| 0664 `event_outbox_disposition` | delivered / suppressed with reason, time and actor; guard trigger | same | applied 2026-12-22; suppression of the 52 events **not run** |
| 0665 `search_functions_missing_columns` | both location-search functions recreated without removed columns | same | applied 2026-12-22 |
| 0666 `store_menu_config_versions` | version counter for each store's item-options configuration (#382) | in CI | **not applied** (approval); deployed code runs without it |
| 0667 `offer_config_versions` | version counter for offer configuration, with an `enabled` flag that ships false (#382) | in CI | **not applied** (approval) |
| 0670 `billing_config_cache_versions` | version counters for the billing configuration snapshot (#385) | in CI | **not applied** (approval); bills load as before without it |
| 0671 `otp_send_ledger` | database ledger for OTP send caps across replicas (#385) | in CI | **not applied** (approval); unused unless `OTP_GUARD_DB_LEDGER=on` |

All are additive and idempotent, set lock and statement timeouts, ship RLS and revokes where they add tables or
functions, and have rollback files. The code detects missing tables and keeps the previous behaviour, so it can be
deployed before or after 0661–0663, 0666, 0667, 0670 and 0671.

## 6. Test results

| Suite | Result |
|---|---|
| Backend, full (local, real Redis and PostgreSQL, `de610bb9`) | 1987 tests: 1984 pass, 0 skipped, 3 failed safe on a starved host (0.5–1 GB of 12 GB free; Redis's own slow log showed single trivial commands taking up to 5.9 s). The reconcile lock test: the first trigger's lock command missed its deadline, so it ran no sweep (zero runs, never two). Two wallet contention tests: operations refused after lock timeouts, ledger and balance consistent after each. Evidence in U-24 and W8-02; all three files pass in CI (`integration.yml`, `pg-integration.yml`). The reconcile test also used to hang the whole run when it failed; fixed (`finally`), proven by a forced failure |
| Backend, full, on the release candidate (CI, `backend-full-suite.yml`, run 52070446016, 2026-12-27) | every non-PostgreSQL backend test file in one run with real Redis 8: 1937/1937 on Node 22 and 1937/1937 on Node 24; every `*.pg.test.ts` in phases on PostgreSQL 17.6: green. Replaces the local 1984/1987 run above as the release figure |
| Gates on every later release (CI, 2026-12-27) | each of #383, #387, #385 and #380 merged only with every workflow green on its final head: the full backend suite on Node 22 and 24 (1993/1993 on #383's head; 2000/2000 on #387's; 2061/2061 on #380's), every `*.pg.test.ts` in both migration phases (a file in no phase fails the run), `pg-integration`, `integration`, and the dispatched customer journeys (`e2e-isolated`: 32 pass, 0 fail, 11 known gaps that name a table missing from the CI schema; a cancelled paid order refunds 24706 of 24706 paise), `regression-matrix` (11 targets, including the customer app typecheck, unit tests and `expo export`) and `load-test` (mock-based, four modes, zero errors; a comparison of modes on one CI runner, not production performance) |
| Backend typecheck | clean (`tsc --noEmit`, `de610bb9`); the changed test files typecheck clean |
| Customer app (`apps/customer_app`) | 453/453, typecheck clean (on this branch); Android bundle `expo export` exit 0 on the identical tree |
| `pg-integration.yml` (CI, disposable PostgreSQL 17.6) | real-PostgreSQL suites before and after the pending migrations, cache unit step. Run on `de610bb9`: production schema 22 pass + 1 skipped by design, after the migrations 50/50, outbox 4/4 on each, price and business-time units 200/200 in each of three server zones, cache units 51/51 |
| `integration.yml` (CI, Redis 8 service) | Redis and queue unit, integration and failure suites. Run on `de610bb9`: real Redis 26/26, BullMQ 10/10, Redis-backed money paths 6/6 |
| Golden bills | 30 cases, identical under UTC, Asia/Kolkata and America/Los_Angeles (CI runs all three) |
| Wallet concurrency | 30/30 repeated CI runs (192 test executions), invariants checked after each |
| Sabotage runs | each new safeguard removed on purpose, tests run, source restored byte-identical (`cmp`); every one was caught |

**Blocked or not run** (none of these is claimed anywhere):

| Test | Why |
|---|---|
| End-to-end payments with Razorpay test keys | no staging (U-14); the CI customer journeys use a mock gateway with signed webhooks |
| Load test, million-user readiness | no staging; never against production. The CI load test compares modes on mocks only; no capacity figure is claimed |
| Device tests (cold start, render, memory, the frontend savings) | no devices or device farm (U-13) |
| Production performance before/after | needs deployment |
| `financial-rule-worker` in production | decision U-08 |
| Web OTP limiter (dashboard, partner site, website) across processes | built in #385 and off until configured (U-11) |
| Rider and merchant app regression | outside this pass (group G) |

## 7. Performance (local Docker on Windows; not production)

Statement counts do not depend on the machine; latencies are local and noisy (`REDIS_PERFORMANCE_RESULTS.md` §3b
traces the occasional multi-second p99 values to host pauses).

**Customer menu, 129 items (the largest production menu), 300 requests per mode, three runs:**

| Original (every request from the database) | Optimised, no L2 (snapshot in memory) | With Redis L2 (memory copy cleared every request) | Redis refusing / silent (worst case: memory cleared) |
|---|---|---|---|
| 5.06–5.12 statements, p50 61 ms | 1.03–1.06 statements, p50 9.9–11.4 ms | 0–1 snapshot database loads, p50 14.0 and 16.6 ms (38.5 ms in a run where a host pause opened the breaker and 131 requests used the database) | 3.12 / 3.18 statements, p50 42.9 / 54.9 ms; every request served |

With Redis down and the snapshot in memory (the usual case), p50 10.3–10.5 ms. A signed-in customer adds one indexed
read (2.05–2.26 statements); the first request of each 2 s price window per store runs 4.

**Other paths** (in process only by design, so "with L2" and "Redis failure" do not apply):

| Path | Before | After |
|---|---|---|
| Store list `/v1/merchants` (20 stores, warm) | 9.00 statements, p50 36–38 ms | 4.07 statements, p50 22–24 ms |
| `/v1/geo/services` | 17 statements (derived) | 3 statements |
| Food home items-under-price (20 stores, signed out / in) | 53.03 / 78.20 statements, p50 240 / 260 ms | 6.00 / 13.03 statements, p50 27 / 37 ms |
| Location search | 4.20 statements + 2 REST requests | 5.00 statements, 0 REST requests |
| Active customer plans / category tiles | 9.94 / 1.86 statements | 0 / 0 while cached (30 s / 60 s) |
| 6 simultaneous identical route lookups | 12 provider calls | 2 provider calls |

**Customer app** (counted from the code, not measured on a device): category tab switches reuse one list; one fewer
store-list call per merchant open; a cold menu open warms about 8 item configurations instead of one per
customizable item; a pin refine inside one 110 m cell no longer refetches the layout, up to 3 rails or an identical
search; one fewer profile call on parcel and raise-ticket.

No improvement percentage is extrapolated to production; `REDIS_PERFORMANCE_RESULTS.md` §4 lists what to measure
after deployment.

## 8. Screen coverage

All 100 customer app routes are classified for Redis suitability (`REDIS_SCREEN_COVERAGE.md`: 3 required, 19
beneficial, 8 optional, 43 unnecessary, 9 inappropriate as the source of truth, 5 measure first, 13 not applicable). No
screen talks to Redis; every Redis-backed function sits behind the backend API. The 2026-12-22 screen-by-screen audit
(`apps/customer_app/docs/PERF_AUDIT_2026-12-22.md` §2) produced the six frontend changes in §1 and a list of deferred
items that need decisions (U-30). The rider and merchant apps were reviewed for API compatibility only.

## 9. Redis recommendation

`REDIS_CLOUD_PLAN_RECOMMENDATION.md`. Keep the current free database for operational data only (queues, locks,
limiter) and keep Redis L2 caching off on it. Next step, when approved: a paid Essentials 250 MB database in AWS
ap-south-1 for operational data (about $8–9 a month at the list prices read; regional prices to be confirmed in the
console), then a separate cache database when L2 is wanted (around 10k users), 1 GB + 1 GB around 100k, Pro around
1M. Nothing was purchased. The cut-over (new credentials, verified TLS, key prefix, HMAC limiter keys) is in
`REDIS_SECURITY_RELEASE.md` §4.

## 10. Staging

Not done: no staging environment exists (U-14). Isolation used instead: local Docker services that refuse any
non-local URL, a schema-only local database with a marker table, disposable CI containers, synthetic rows only.
Before Redis L2 is enabled or end-to-end payment correctness is claimed, a staging environment with Razorpay test
keys, its own database and its own Redis is needed.

## 11. Deployment

Steps 1, 3 and 4 below are done (§0). Steps 2 and 5 (migrations 0663, 0661, 0662) are not done and need approval.

Financial release first (`FINANCIAL_RELEASE_PROPOSAL.md`), then the Redis chain (`REDIS_DEPLOYMENT_PLAN.md`). A merge
into `main` deploys automatically. `gh` commands run from the repository root, `node scripts/db/…` from `backend/`:

```sh
# 1. Rider wallet fixes (backend deploy)
gh pr ready 377 && gh pr merge 377 --merge
# 2. Optional backstop index, after step 1
node scripts/db/check-0661-0663.mjs --env-file .env.prod-access.local
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0663_rider_subscription_renewal_ref_unique.sql
# 3. Reconciler and menu stock fix (backend + dashboard deploy)
gh pr merge 374 --merge
# 4. Redis chain (documents, then backend + all five workers, twice)
gh pr merge 373 --merge
gh pr edit 375 --base main && gh pr merge 375 --merge
gh pr edit 376 --base main && gh pr merge 376 --merge
# 5. Commission and menu versioning (the code works before and after)
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0661_cache_versions_commission.sql
node scripts/db/apply-sql-file.mjs --env-file .env.prod-access.local --yes --file drizzle/0662_store_menu_versions.sql
node scripts/db/check-0661-0663.mjs --env-file .env.prod-access.local
```

Separate decisions, not part of the sequence above: the outbox suppression (`OUTBOX_REMEDIATION.md`, procedure and
checks), the reconcile owner (D5), Redis L2 (D6, only after a plan with headroom), the Redis cut-over (D7) and a
customer app build (D8). Checks after every step: `REDIS_DEPLOYMENT_PLAN.md` §3.

## 12. Rollback

`REDIS_ROLLBACK_PLAN.md`. Every code step rolls back by redeploying the previous image. Every new cache has a kill
switch (`MENU_SNAPSHOT_CACHE=off`, `MENU_PRICE_VERSION=off`, `PUBLIC_CONFIG_CACHE=off`, `GEO_REFS_CACHE=off`,
`STORE_LIST_ENRICHMENT_CACHE=off`, `REDIS_CACHE_ENABLED=false`, `REDIS_LOCK_FALLBACK=none`). Every migration has a
rollback file, and the code falls back to the previous behaviour without it. Financial steps: §4 of the financial
proposal.

## 13. Risks

| Risk | Mitigation / status |
|---|---|
| Production Redis is a free plan without persistence; a restart loses delayed BullMQ jobs (F-26) | schedules re-register automatically; delayed jobs need a persistent plan (U-01, U-21) |
| No staging, device or load tests | listed in §6; staging needed before L2 or load claims |
| Hard menu deletes before 0662 | until 0662 is applied, a hard-deleted menu item can stay in the customer menu for up to the 60 s snapshot TTL (`MENU_SNAPSHOT_TTL_MS`); checkout reads the database. Applying 0662 removes it; `MENU_SNAPSHOT_CACHE=off` is the kill switch |
| Display staleness from new caches | bounded: store-list card values 60 s, plans 30 s, tiles 60 s, geo refs 10 min, commission display about 5 s; money paths always check the database |
| Two unexplained early wallet-test failures (U-24) | not reproduced in 30 CI repeats; the harness now keeps every failure; treated as open |
| Recurring windows past midnight and usage-cap day boundaries (U-25, U-26) | resolved by owner decision; live since #385 (2026-12-27). Customers may now get an overnight merchant offer after midnight, and a once-per-day coupon resets at IST midnight instead of 05:30 IST |
| 52 old outbox events would send stale notices if handled carelessly (U-06) | worker ignores events older than 24 h; suppression procedure ready, not run |
| Stacked PRs: #376 contains #374 and #378 | resolved: merged in the order of §11 (§0) |
| Unhandled postgres.js rejection in two workers during a database stall (U-28) | fixed in #376: patched postgres.js 3.4.9 (U-31, U-33, revision 2) and worker process safety, with real-PostgreSQL fault tests; deployed 2026-12-27 |
| Order-state hint versions come from each backend process's clock (Q-W10-5) | with several backend replicas a skewed clock can make a newer hint look stale; the app drops it and its 30 s fallback poll catches up |
| The order-state push saving needs a new customer app build | installed builds keep polling as before; no server-side risk |
| Local benchmarks on a host with Docker pauses | statement counts are the firm figures; production must be measured after deployment |

## 14. Approvals needed

Done on 2026-12-26/27 (§0): merging and deploying #377, #374, #373, #378, #376, #384, #382, #386, #383, #387,
#385 and #380 under the release authorisation, each after its gates passed. Still needed:

1. Migrations in production: 0661 and 0662 (commission and menu versioning), optionally 0663 (renewal backstop
   index), 0666 and 0667 (#382 item options and offer configuration versions), 0670 (#385 billing snapshot) and 0671
   (#385 OTP ledger). The deployed code keeps the previous behaviour without each of them.
2. Run the suppression of the 52 old outbox events (0664 is already applied).
3. Decide whether `financial-rule-worker` runs in production (U-08, after U-34). The reconcile owner (U-03) is
   settled in code: one scheduler, the backend tick.
4. Buy the Redis operational database (about $8–9 a month) and approve the credential cut-over.
5. Enable Redis L2 caching (only after 4).
6. OTP send budget rollout (U-11): set the backend and web-app secrets in the order of the #385 release notes.
7. ETA anonymous access cutoff: turn off `ETA_ANONYMOUS_READS`/`ETA_ANONYMOUS_RECALC` after the merchant app build
   that sends its token is installed.
8. Customer app decisions U-30; CI schema questions (coupon tables, 0466) in WAVE3_BILLING_OTP.md.
9. Device verification of the customer preview build, then separate approval to distribute it.
10. #380 questions (current behaviour kept until answered): should ride and parcel booking screens count only riders
    whom dispatch would offer the order to (Q-W11-1, `RIDE_SUPPLY_LOCATION_FRESHNESS`); is the "Last: Auto closed"
    time during a vacation acceptable with conditional schedule writes (Q-SS-2, `STORE_SCHEDULE_CONDITIONAL_WRITES`);
    stores closed by schedule but still marked active (Q-SS-1); the message a rider sees when their accept loses to a
    cancellation (Q-W11-2).
