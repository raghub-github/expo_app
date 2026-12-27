# Release package — Redis, performance and financial correctness

Date: 2026-12-23 (replaces the 2026-12-21 report). Branch `feat/redis-wave2` (PR #376) and the two financial PRs
#374 and #377. Details live in the linked documents; private security specifics stay in the private audit, outside
this repository.

**Status in one line:** implemented and tested on an isolated local stack (Docker PostgreSQL 17 with a schema-only
copy of production, Docker Redis 8) and in CI. **No PR of this program is merged and nothing is deployed.** The only
production changes are migrations 0664 and 0665, applied with approval on 2026-12-22. No production Redis data,
Redis configuration, credentials, environment variables or rows were changed; production was otherwise touched only
by read-only counts (no personal data). No staging environment exists, so no staging results are claimed.

---

## 1. What is ready, by group

| Group | Delivered (commit) | State |
|---|---|---|
| A — financial, security, database | rider renewal charged once per period and subscription postings under the wallet row lock (F-21, F-32, `1be8c930`); deadlock retry (`0cbb9080`); a saved charge is never reported as failed (`71fb97ff`); these four are also on #377 for `main`. Reconciler compare-and-set writes and the timed out-of-stock fix (#374). Commission versioning: money paths never use a superseded rule (0661, `974194f6`). Outbox disposition and an exact-set suppression procedure for the 52 old notices (0664, `2318272f`; procedure not run). Recurring windows in Asia/Kolkata (`b8bb5725`). Verified TLS for every Redis client (#378, merged into this branch). Frozen CI schema baseline (`3ae14f6e`). Wallet test diagnostics (`a767df28`). U-29 investigated: not a defect. | tested; awaiting approval |
| B — home, discovery, search, caching | menu snapshot keyed by catalog version with per-request pricing (0662, `3d10b5bc`); menu version and ETag follow price inputs (`85ee2338`); category tiles and customer plans display caches (`cefbfec0`); shared route lookups (`273fcbec`); geo resolved once and cached (`dc4838d1`); Matrix failure fallback (`5d61d6e8`); items-under-price in one batch (`8aa6ad04`); search on the pool and migration 0665 (`001b1e6f`); suggestions only from stores that deliver to the place (`b7b1c1a1`); store-list card values cached 60 s (`4a362e51`) | tested; 0665 in production |
| C — billing, checkout, payment, auth | golden-bill characterisation, 30 synthetic carts (`fb3f4fa8`); booking never trusts a lower client distance (W7-02, verified); no Redis call per cart change (W7-03, verified); atomic OTP limiter (#375); reconciler (group A) | tested / verified |
| D — orders, realtime, ride, parcel | live-order polling cost on the client written up (D-01: about 29 requests per minute per open food order screen) | investigated; server cost not measured |
| E — customer frontend | one merchants list across category tabs; similar stores from the cached list; item-options warm-up limited to tappable rows; location keys that ignore GPS jitter; profile query shared; account-switch leak closed (`85e2c8f2`..`2309c9ab`); menu cache tied to its owner (F-34) | tested; needs an app build |
| F — infrastructure, capacity, staging | client deadlines, breaker, keepalive, health; development isolation; worker heartbeats; capacity model; Redis Cloud plan recommendation; deployment, rollback and security cut-over runbooks | tested / documented; staging blocked |
| G — full matrix, rider and merchant apps | API compatibility review only (W17-03) | 10 % |

Not started or deferred, each with a recorded reason (`REDIS_TASK_REGISTER.md`): ruleset snapshot W7-01 (U-14,
U-15), item full-config snapshot W4-03, featured offers W5-02 (needs a per-customer split), grocery categories W5-03,
order tracking over Pub/Sub W10-01, ride/parcel operational state W11-01, query plans W14-01, Matrix only for gated
rows B-04, discovery ranks 7 and 11–14 and the result cache of rank 5 (`HOME_DISCOVERY_TRACE.md`).

## 2. Counts and progress

71 tasks in the register: 38 Tested, 8 Verified, 4 Implemented, 1 Deployed (0665), 2 Awaiting production approval,
2 Investigating, 9 Not started, 5 Blocked, 2 Not applicable. Percentages are estimates, not measurements:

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
| #373 | `docs/redis-architecture-plan` → `main` | audit, matrices, roadmap | open |
| #374 | `fix/reconciler-cas-and-menu-stock-expiry` → `main` | reconciler conditional writes; timed out-of-stock reaches cached menus | open, checks green |
| #375 | `feat/redis-foundation` → #373 | client foundation, lock policy, cache layer, OTP limiter | open |
| #376 | `feat/redis-wave2` → #375 | everything else above (contains #374 and #378) | open |
| #377 | `fix/rider-wallet-locked-postings` → `main` | rider wallet fixes for `main` (same wallet code as #376) | draft, checks green |
| #378 | `fix/redis-tls-verified` → `main` | verified Redis TLS (contained in #376) | draft |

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
| 0661 `cache_versions_commission` | version counter bumped by every commission write | applied, rolled back, re-applied; in CI | **not applied** (approval) |
| 0662 `store_menu_versions` | `updated_at` triggers, delete/move record, price fingerprints | same | **not applied** (approval) |
| 0663 `rider_subscription_renewal_ref_unique` | unique index on renewal references (backstop; the code is safe without it) | same | **not applied** (approval) |
| 0664 `event_outbox_disposition` | delivered / suppressed with reason, time and actor; guard trigger | same | applied 2026-12-22; suppression of the 52 events **not run** |
| 0665 `search_functions_missing_columns` | both location-search functions recreated without removed columns | same | applied 2026-12-22 |

All are additive and idempotent, set lock and statement timeouts, ship RLS and revokes where they add tables or
functions, and have rollback files. The code detects missing tables and keeps the previous behaviour, so it can be
deployed before or after 0661–0663.

## 6. Test results

| Suite | Result |
|---|---|
| Backend, full (local, real Redis and PostgreSQL, `de610bb9`) | 1987 tests: 1984 pass, 0 skipped, 3 failed safe on a starved host (0.5–1 GB of 12 GB free; Redis's own slow log showed single trivial commands taking up to 5.9 s). The reconcile lock test: the first trigger's lock command missed its deadline, so it ran no sweep (zero runs, never two). Two wallet contention tests: operations refused after lock timeouts, ledger and balance consistent after each. Evidence in U-24 and W8-02; all three files pass in CI (`integration.yml`, `pg-integration.yml`). The reconcile test also used to hang the whole run when it failed; fixed (`finally`), proven by a forced failure |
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
| End-to-end payments with Razorpay test keys | no staging (U-14) |
| Load test, million-user readiness | no staging; never against production |
| Device tests (cold start, render, memory, the frontend savings) | no devices or device farm (U-13) |
| Production performance before/after | needs deployment |
| `financial-rule-worker` in production | decision U-08 |
| Web OTP limiter (dashboard, partner site, website) | design decision U-11 |
| Server cost of live-order polling (D-01) | needs a synthetic order builder |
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

## 11. Deployment (every step needs separate approval)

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
| Display staleness from new caches | bounded: store-list card values 60 s, plans 30 s, tiles 60 s, geo refs 10 min, commission display about 5 s; money paths always check the database |
| Two unexplained early wallet-test failures (U-24) | not reproduced in 30 CI repeats; the harness now keeps every failure; treated as open |
| Recurring windows past midnight and usage-cap day boundaries (U-25, U-26) | business rules, flagged, unchanged in code |
| 52 old outbox events would send stale notices if handled carelessly (U-06) | worker ignores events older than 24 h; suppression procedure ready, not run |
| Stacked PRs: #376 contains #374 and #378 | merge in the order in §11; identical wallet code in #377 and #376 |
| Unhandled postgres.js rejection in two workers during a database stall (U-28) | recorded; not changed in this program |
| Local benchmarks on a host with Docker pauses | statement counts are the firm figures; production must be measured after deployment |

## 14. Approvals needed

1. Merge #377 and deploy the backend; optionally apply 0663 (financial proposal).
2. Merge #374 and deploy the backend and dashboard.
3. Merge #373, #375 and #376 in that order (backend and all five workers).
4. Apply 0661 and 0662 in production.
5. Run the suppression of the 52 old outbox events (0664 is already applied).
6. Decide whether `financial-rule-worker` runs in production (U-08) and the reconcile owner (U-03).
7. Buy the Redis operational database (about $8–9 a month) and approve the credential cut-over.
8. Enable Redis L2 caching (only after 7).
9. Business rules U-25 and U-26; customer app decisions U-30; the CI schema baseline option.
10. A customer app build with the frontend changes.
