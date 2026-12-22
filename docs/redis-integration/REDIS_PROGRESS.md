# Redis — Progress

Status values: **Done**, **Owner** (needs the owner), **Approval** (waiting for approval), **Planned**, **Deferred**
(starts on a measured trigger), **Decision** (no implementation; recorded choice).

## Current state (2026-12-21, Waves 0–2 tested on real Redis; Waves 3–6 and the Wave 8 subscription-charge fixes implemented and tested locally)

Code lives on `feat/redis-foundation` (PR #375) and on `feat/redis-wave2` (PR #375 + PR #374 + Waves 0–8). The release summary is `REDIS_FINAL_REPORT.md`.
**Nothing is deployed. No Redis data, Redis configuration, credentials, production environment variables or
production database rows have been changed. Migrations 0661, 0662 and 0663 have been applied only to the isolated local
development database.** The structured, per-task view is `REDIS_TASK_REGISTER.md`; blockers are in
`REDIS_UNRESOLVED_ISSUES.md`.

What changed since the end of Wave 2:

* **Isolated local stack.** Docker Redis 8.12.2 on `127.0.0.1:6380` (noeviction, AOF on) and Docker PostgreSQL 17 on
  `127.0.0.1:5433`, loaded with a schema-only copy of production (no rows), marked by `gm_local_dev_marker`
  (`scripts/dev-db/`). The backend and worker env files on the developer machine now point at these; the previous
  values are kept in git-ignored `.env.prod-access.local` files that no loader reads. SMS, push, storage and e-mail
  credentials are not present in the development env, so a development process cannot send messages or touch
  production storage.
* **Real-Redis integration suites** for Waves 0–2 (`packages/redis/integration`, `packages/queue/integration`) and a
  CI workflow (`.github/workflows/integration.yml`) that runs them against a digest-pinned Redis 8 service container.
  They found and fixed three defects (F-25, F-26, F-27 below).
* **Wave 3 (R7-02):** commission changes from any app now bump a database counter (migration 0661); money paths
  check it on every use, display caches poll it every 5 s.
* **Wave 4 (R5-01, R5-06):** reliable menu change tracking (migration 0662) and a shared customer-menu snapshot.
* **Wave 5 (R3-03, R3-04):** short display caches for category tiles and active customer plans; the featured-offers
  banner and grocery categories need a per-customer / per-location split first (W5-02, W5-03).
* **`financial-rule-worker`** investigated (§22) and made safe to start; starting it stays an owner decision (U-06, U-08).
* **Wave 6 (R6-01, F-33):** simultaneous identical route lookups share one provider call; a straight-line fallback
  is reused for 60 s in-process only (no longer cached for 10–30 min in Redis and the route database cache).
* **Wave 8 (F-21, F-32):** a rider subscription renewal is charged once per billing period (period reference,
  check under the wallet row lock, migration 0663 as a database backstop), and subscription wallet postings no longer
  overwrite wallet changes that land at the same moment. Amounts and renewal timing are unchanged.

| Id | Task | Status | Notes |
|---|---|---|---|
| R0-01 | Inventory, ownership, env, credential exposure, key census, failure experiments, baseline | **Done** | `REDIS_EXISTING_AUDIT.md`; private audit |
| R0-02 | VPS → Redis round trip | **Done** | owner measured p50 2.52 / p95 3.33 / max 3.87 ms (50 PINGs) |
| R0-03 | Reconcile concurrency (F-12) + production legacy-tick flag | **Done** (code) / **Owner** (flag) | flag is `true` in production; both schedulers now share one lock (`e100b022`); choosing one owner is U-03 |
| R0-04 | Web apps `REDIS_URL` presence (F-15) | **Done** | not set on dashboard, partnersite, cxsite, coredash, rider-web |
| R0-05 | Paid plan price and TLS availability | **Owner** | |
| R0-06 | Authenticated endpoint baseline | Planned | needs staging |
| R1-01..03 | Databases, ACL users, cut-over | **Owner** | runbook in `REDIS_DEPLOYMENT_PLAN.md` §4; needs U-01 (plan) and U-02 (rotation) |
| R1-08 | Development isolation | **Done** (code, not deployed) | outside production the backend refuses a non-local database and the Redis client a non-local Redis unless explicitly allowed; dev compose Redis 8 with `noeviction` |
| R1-04 | Client hardening: connection roles, deadline, keepalive, breaker, kill switches | **Done** (code, not deployed) | deadlines now from the measured round trip: cache 250 ms, every other command 500 ms |
| R1-05 | Lock outage policy | **Done** (code, not deployed) | per-call opt-in, see "Deviations" below; force assignment returns 503 instead of a misleading 409 |
| R1-06 | Key builder, environment prefix, HMAC identifiers | **Done** (helpers) | prefix and secret stay unset until the R1-03 cut-over (empty keyspace, no dual read) |
| R1-07 | Health without connection churn | **Done** (code, not deployed) | backend endpoint; workers write a heartbeat file every 30 s and their HEALTHCHECK reads its age (no Redis connection per probe) |
| R2-01..04 | Metrics, codec, `getOrLoad`, invalidation bus | **Done** (code, not deployed) | |
| R2-05 | Move existing caches onto `getOrLoad` | **Done** (code, not deployed) | commission (with validity cap), store load, prevent-services rules; route cache's Redis tier gated; 18 new tests |
| R3-03, R3-04 | Category tiles, active customer plans | **Done** (code, not deployed) | 60 s / 30 s display caches; `PUBLIC_CONFIG_CACHE=off` |
| R3-01, R3-02, R3-05 | App assets (already 60 s in-process), banners / featured (needs per-customer split), help (not worth caching) | Planned / **Decision** | see task register W5-02..04 |
| R4-01, R4-02, R4-06 | Candidates, lists, search | **Deferred** | > 1 instance or > ~1,000 stores / measured search volume |
| R4-03..05 | Geo layouts, items under price, store availability | Planned | |
| R5-01 | Menu snapshot (customer menu, shared, per-request pricing) | **Done** (code + local migration, not deployed) | keyed by store + catalog version; L2 off for this family unless `MENU_SNAPSHOT_REDIS=true`; kill switch `MENU_SNAPSHOT_CACHE=off` |
| R5-06 | Menu version completeness (updated_at triggers, deletes) | **Done** (code + local migration 0662, not deployed) | production migration needs approval |
| R5-02..05 | Item config, offers, availability windows | Planned | full-config endpoint not snapshot-cached yet |
| R6-01..03 | Route cache hardening, batches, zone lookup | Planned | |
| R6-04, R6-05 | Geocoding de-dup, weather | **Deferred** | measure first |
| R7-01 | Ruleset snapshot | Planned | scope limited to tables whose dashboard writers bump the version (Q-8) |
| R7-02 | Commission version and invalidation (F-19) | **Done** (code + local migration 0661, not deployed) | production migration needs approval |
| R7-03 | Quotes | **Decision** | no shared quote cache |
| R8-01 | Atomic, HMAC-keyed OTP limiter in 4 apps | **Backend done** (code, not deployed); dashboard, partnersite, cxsite next | one Lua round trip; legacy key names until `REDIS_KEY_HMAC_SECRET` is set on all four apps together |
| R8-02, R8-03 | Verify attempts, email limiter | **Deferred** | only if providers lack limits |
| R8-04, R8-05 | Session revocation, shared rate limit | **Deferred** | before a second backend instance |
| R9-01..04 | Orders and tracking | Planned | value grows with live orders |
| R10-01..04 | Ride/parcel operational state | **Deferred** | triggers in the roadmap |
| R11 | Remaining modules | **Decision** (mostly no Redis) + R11-03/04 Planned | |
| R12-01 | Dormant workers | Planned | 52 outbox events need an owner decision |
| R12-02 | BullMQ failed-job retention 7 d / 1,000 | **Done** (code, not deployed) | applies to jobs added after deploy; existing failed jobs are not deleted |
| R12-03 | Streams | **Decision** | not justified now |
| R13-01..04 | Reliability and scalability | Planned | staging only; real-Redis failure suite done locally (Wave 16) |
| R14 | Final verification | Planned | |

## Findings tracker

| Id | Severity | Status | Task |
|---|---|---|---|
| F-01 transport security | Critical | Open | R1-01..03 |
| F-02 credential exposure | Critical | Open — rotation needs the owner | R1-02, R1-03 |
| F-03 no timeouts / stall hangs | High | Fixed in code, not deployed (cache 250 ms, commands 500 ms) | R1-04 |
| F-04 ticks skipped on Redis error | High | Fixed in code for idempotent ticks; money/dispatch ticks still skip by design | R1-05 |
| F-05 plan limits | High | Open | R1-01 |
| F-06 eviction policy vs queues/locks | High | Open | R1-01 |
| F-07 failed-job retention | Medium | Fixed in code, not deployed | R12-02 |
| F-08 development uses production | High | Fixed in code, not deployed (isolation guards; opt-in flags) | R1-08 |
| F-09 OTP limiter not atomic, phone digits in keys | Medium | Backend fixed in code (atomic; hashing ready behind the secret); web copies open | R8-01 |
| F-10 health-check connection churn | Medium | Fixed in code, not deployed | R1-07 |
| F-11 dormant workers, unpublished outbox events | Medium | Open | R12-01 |
| F-12 two reconcile schedulers | High (confirmed: both active in production) | Fixed in code, not deployed: one shared function and lock; owner decision U-03 | R0-03 |
| F-13 force-assignment write errors swallowed | Low | Fixed in code: start fails with 503 when its state cannot be stored | R1-05 |
| F-14 no metrics / prefix / polling single-flight | Low | Fixed in code | R1-06, R2-01, R2-03 |
| F-15 web apps' Redis configuration unknown | Info | Resolved: no `REDIS_URL` on the web apps; their OTP limiters are per-process (U-11) | R0-04 |
| F-16 network volume | Info | Open | R6-01 |
| F-17 `order_refunds` bloat | Info | Out of scope (Postgres) | — |
| F-18 timed out-of-stock expiry not visible to cached menus | Medium | Fixed in PR #374 (open): menu version and delta include expired timers | R5-06 |
| F-19 commission changes not invalidated | Medium | Fixed in code + migration 0661 (local only): money paths verify the database counter on every use; display caches follow within ~5 s; scheduled rules start on time | R7-02 |
| F-20 no `updated_at` triggers on menu tables | Info | Fixed in code + migration 0662 (local only): `updated_at` maintained on items, categories, images; deletes and moves recorded per store | R5-06 |
| F-21 rider subscription renewal debit is not idempotent across concurrent runs; the wallet history screen runs it without the tick lock | Medium (dormant: no active non-daily auto-renew subscriptions in production on 2026-12-21; 0 duplicate renewal charges in history) | Fixed in code (`1be8c930`): reference per due period (`rider_sub_renew:<id>:due:<ms>`), checked under the wallet row lock; migration 0663 (unique index, local only) as backstop; per-rider runs single-flight in-process. Money ticks still skip without the Redis lock (policy) | W8-03 |
| F-22 invalidation could be overtaken by a write-behind SET (old value back in Redis until TTL) | Medium | Fixed in code before any caller used it: invalidation waits for this instance's pending write; other instances re-delete keys they wrote in the last 10 s | R2-04 |
| F-23 a load in flight during an invalidation could cache the old value / be joined by later callers | Medium | Fixed in code: stale loads answer their waiters only | R2-03 |
| F-24 free Redis plan at 43 of 100 ops/s (snapshot), 30 MB, no persistence | High | Mitigation in code: Redis L2 cache off by default; capacity decision U-01 | R1-01 |
| F-25 cold-start burst: every caller waiting for the first connection added its own `ready` listener (warning at 11, unbounded growth) | Low | Fixed in code: one shared wait per connection; found by the eviction test, sabotage caught | R1-04 |
| F-26 a Redis restart without persistence loses BullMQ delayed jobs and repeatable schedules (production Redis has no persistence) | High | Schedules: fixed in code (`keepRepeatingScheduled` re-registers them every 5 min and after errors; measured 28–91 ms after Redis returns). Delayed jobs: still lost; needs a persistent plan (U-01) | R12 |
| F-27 enqueue is rejected while the queue connection reconnects (offline queue off) | Low | Recorded; measured 313 ms window after a connection kill; callers already treat enqueue errors as retryable | R12 |
| F-28 drizzle switches the shared postgres.js client to string timestamps for raw queries; the commission resolver called `.toISOString()` on them | Medium (dormant: 0 affected production rows) | Fixed in code (`toIso`); found by the real-PostgreSQL test | R7-02 |
| F-29 menu ETag / version ignore commission, offer and flash-sale changes, so a 304 can keep showing old customer prices | Medium (display only; checkout re-prices on the server) | Fixed in code (W4-02): price-input fingerprint + per-customer flash part in the version and ETag; mutation tests check every offer field the pricer reads; real-PostgreSQL 10/10; sabotages caught | R5-03 |
| F-30 every uncached menu load also called the Supabase REST API for categories | Low | Fixed in code: same query in SQL inside the cached loader | R5-01 |
| F-31 `financial-rule-worker` would send every unpublished event however old (52 from 2026-08 … 2026-12 → stale refund notices); its `SKIP LOCKED` ran outside a transaction; failing rows could starve newer events | Medium (worker not running) | Fixed in code (`66b7dcee`): 24 h age cutoff, retry cap, health check; backlog decision U-06 | R12-01 |
| F-32 subscription wallet postings (renewal, wallet purchase, first-accept daily fee, dues payment, Razorpay ledger-only record) read the balance, posted, then overwrote `rider_wallet.total_balance` with a value computed from the earlier read — a credit or debit landing in between was lost, and the same reference could be posted twice | Medium (live path: the daily first-accept fee) | Fixed in code (`1be8c930`): one transaction with the wallet row locked (`FOR UPDATE`), reference check inside the lock — the settlement engine's pattern. Real-PostgreSQL test reproduced the loss on the old code (balance off by ₹23 and ₹57 in two runs; 5 rows for one reference) | W8-04 |
| F-33 a straight-line fallback route (provider timeout, e.g. the 3.5 s budget on billing) was cached like a provider route — 10 min in memory/Redis and 30 min in the route database cache — so a pair could be priced on straight-line distance for up to 30 min | Low (production: 11 of ≈ 2,537 cached pairs ever, 0 in the last 7 days) | Fixed in code (`273fcbec`): fallback reused 60 s in-process only; fallback rows in the database cache treated as a miss | W6-01 |
| F-34 customer app: the store-menu disk and memory cache was neither cleared on logout / account switch nor tied to the customer, so a menu fetched for one account (its flash-sale prices, its rating fields) could be shown to the next account or a signed-out session | Low (display; checkout re-prices) | Fixed in code: entries stamped with their owner and refused for anyone else, a response that lands after logout is not cached, `clearCustomerScopedState` clears the cache; 4 tests, sabotage caught | W4-02 |

## Log

| Date | Event |
|---|---|
| 2026-12-20 | Audit, measurements and plan documents written on branch `docs/redis-architecture-plan` (PR #373). Baseline tests: 13/13 and 88/88 pass. |
| 2026-12-20 | Owner approved the plan. PR #374: payment reconciler compare-and-set writes, F-18 menu version/delta fix, F-20 writer gap. |
| 2026-12-20 | `feat/redis-foundation`: R1-04, R1-05, R1-06 helpers, R1-07 endpoint, R2-01..04, R8-01 backend, R12-02. Verification below. |
| 2026-12-20 | Owner supplied production facts (round trip, plan limits, services with `REDIS_URL`, legacy tick flag). |
| 2026-12-20 | `feat/redis-wave2` `e100b022`: deadlines from the measured round trip, invalidation ordering, shared reconcile lock, development isolation, worker heartbeat, L2 opt-in. |
| 2026-12-20 | `feat/redis-wave2` Wave 2: commission, store load and prevent-services caches on `getOrLoad`; route cache Redis tier gated. |
| 2026-12-21 | Owner started the development Redis (Docker, Redis 8.12.2, 127.0.0.1:6380). Local PostgreSQL 17 loaded with a schema-only copy of production; development env files isolated. |
| 2026-12-21 | `9c13c409`: real-Redis integration suites (17 + 9 + 7 + 3 tests), CI workflow, fixes F-25, F-26 (schedules), strict lock skip for money/dispatch ticks. |
| 2026-12-21 | `974194f6`: Wave 3 — migration 0661, DB-versioned commission cache, authoritative money-path check, F-28 fix. |
| 2026-12-21 | `3d10b5bc`: Wave 4 — migration 0662, menu catalog version, shared menu snapshot, REST categories call removed (F-30). |
| 2026-12-21 | PR #376 opened (base `feat/redis-foundation`); `integration.yml` green on its first GitHub run: redis unit 31/31, queue unit 5/5, Redis integration + failure 26/26, queue integration + failure 10/10, backend reconcile 6/6, none skipped. |
| 2026-12-21 | `66b7dcee`: `financial-rule-worker` safe-start fixes (investigation §22). |
| 2026-12-21 | `cefbfec0`: Wave 5 — category tiles and active customer plans display caches. |
| 2026-12-21 | `1be8c930`: Wave 8 — rider subscription renewal charged once per period (F-21), subscription wallet postings under the wallet row lock (F-32), migration 0663. |
| 2026-12-21 | `273fcbec`: Wave 6 — shared route lookups, short-lived straight-line fallback (F-33). |
| 2026-12-21 | Final report for release preparation (`REDIS_FINAL_REPORT.md`): the 22 deliverables of the brief; customer app suite 435/435 on this branch; Wave 7 verification (client `tripKm`, no Redis per cart change). |
| 2026-12-21 | `85ee2338`: W4-02 — menu version and ETag follow price inputs (F-29, U-18 resolved in code), customer menu cache tied to its owner (F-34), CI fixture extended; U-23 (offer time zone) and U-24 (second unexplained wallet-test failure) recorded. |
| 2026-12-22 | Batch A: business time in Asia/Kolkata (`b8bb5725`), frozen CI schema baseline (`3ae14f6e`), outbox disposition and suppression procedure (migration 0664, `2318272f`), wallet test diagnostics (`a767df28`), saved subscription charge never reported as failed (`71fb97ff`, also on #377). |
| 2026-12-22 | Batch B: geo resolved once and cached (`dc4838d1`), Matrix failure fallback (`5d61d6e8`), items-under-price batch (`8aa6ad04`), search on the pool and migration 0665 (`001b1e6f`), location-aware suggestions (`b7b1c1a1`). Migrations 0664 and 0665 applied in production with approval; the 52-event suppression not run. |
| 2026-12-23 | `4a362e51`: store-list card values cached per store for 60 s (B-09); `2e479ddb`: Redis Cloud plan recommendation; `b9d32d78`: financial release proposal (#377, #374), U-29 not a defect; `fb3f4fa8`: golden-bill characterisation (C-01, 30 cases, three server time zones). |
| 2026-12-23 | Customer app pass cherry-picked (`85e2c8f2`..`2309c9ab`, E-01/E-02): app tests 453/453, typecheck clean. Menu benchmark with Redis refusing and silent; multi-second local p99 outliers traced to Docker VM pauses with a host probe (`REDIS_PERFORMANCE_RESULTS.md` §3b). |

## Verification of `feat/redis-foundation` (2026-12-20)

| Check | Result |
|---|---|
| Fake-RESP harness, production mode: healthy / refused / stall / recover | all pass. Stall: every call settles in about 1 s (the deadline), then fails fast (0 ms) while the breaker is open; before this change every call was still pending after 6 s. Recovery: breaker closes once the server answers again, a fresh socket is opened |
| Connection roles | command connection has the 1 s deadline and never re-sends in-flight commands; queue connection has no deadline (a blocking pop keeps waiting) and `maxRetriesPerRequest: null` |
| Limiter Lua script on a Lua VM (fengari) with a Redis command shim | first/cooldown, window order, self-heal of counters and cooldown keys without TTL, 100 back-to-back sends → exactly 1 allowed, identical results to the previous step-by-step algorithm on 2,000 random sequences; two deliberately broken scripts are both caught |
| `packages/redis` unit tests (no server) | 19/19: breaker, codec, L1, keys/HMAC, `getOrLoad` single-flight / errors / negative caching / clone, lock outcomes and local fallback; sabotage of single-flight and of the lock owner check is caught |
| Backend OTP tests | 23/23 (4 new: Redis error → in-memory limit, unchanged legacy keys, no phone digits with hashing, stuck counter heals) |
| Backend typecheck, 6 worker typechecks, package builds | pass |
| Full backend suite | 1804/1804 pass |

## Verification of `feat/redis-wave2` (2026-12-20)

| Check | Result |
|---|---|
| `packages/redis` unit tests | 31/31 (new: stale loads, prefix staleness, deadline defaults, silent-server deadline, L2 opt-in default, isolation guard ×4, validity cap ×3) |
| `packages/queue` unit tests | 5/5 (heartbeat file, transient states, terminal state stops the beat, unwritable path) |
| Fake-RESP harness v4, production mode | healthy / refused / stall / recover all pass; stall: cache read 253 ms, lock 502 ms; write-ordering 0/20 stale; cross-instance repair sends exactly 1 DEL |
| Sabotage runs (each guard removed, then restored byte-identical) | no settle before DEL → 20/20 stale (caught); joining stale loads (caught); no listener repair (caught); isolation guard off (caught ×2); reconcile without lock (caught ×3); commission without validity cap (caught); prevent cache bypassed (caught) |
| Backend new tests | reconcile lock 5/5, isolation 6/6, commission resolver 11/11, store load + prevent rules 7/7 |
| Full backend suite | 1833/1833 |
| Typechecks | backend, 6 services, both packages |

A first full run showed 9 failures: route tests mock the environment without `DATABASE_URL`, and the first version of
the isolation guard treated "no URL" as remote. postgres.js dials `PGHOST`/localhost in that case, so the guard now
checks that host. One timing test (`matrixDistances`) failed only under full-suite load and passes alone and in the
final runs.

## Verification of real-Redis integration, Waves 0–2 (2026-12-21)

Local Redis 8.12.2 in Docker (database 9 reserved for tests; destructive tests use a disposable container on a random
loopback port, no persistence). Every number below is local (Windows + Docker), not production.

| Suite | Result | Highlights |
|---|---|---|
| `packages/redis` integration (`redis.itest.ts`) | 17/17 | warm L1 p50 0.032 ms; warm L2 p50 1.92 ms / p95 2.74 ms; 200 cold callers on 4 processes → 4 database loads (1 with shared L2); cross-process invalidation p50 6 ms, max 21 ms; race test 0/10 stale; lock contention 17 ran / 83 held / 0 overlaps; limiter exactly 10 of 200 |
| `packages/redis` failure suite (`redis.failure.itest.ts`) | 9/9 | stall: cache 270 ms, lock 510 ms, late SET NX cleared; refusal: 100 callers → 1 load in 32 ms, open breaker < 5 ms, recovery 327 ms; eviction: 2,211 keys evicted, 2,984/3,000 reloaded correctly; OOM: cache degrades, limiter rejects, lock unavailable; Pub/Sub resubscribed 231 ms after a connection kill; outage storm: 1 load per process per wave |
| `packages/queue` integration | 7/7 | delay 600 ms → ran at 674 ms; retries, dead-letter, jobId de-duplication; heartbeat shows active jobs and oldest-active age |
| `packages/queue` failure suite | 3/3 | enqueue during reconnect rejected for 313 ms, job processed 11 ms after; restart without persistence loses delayed jobs and schedules; `keepRepeatingScheduled` restores schedules 28–91 ms after Redis returns |
| Backend reconcile lock on real Redis | pass | two processes never reconcile at once; without Redis the money sweep is skipped in development too |
| Sabotage (guard removed, restored byte-identical) | all caught | shared ready-wait, strict skip, late-SET release, reconcile without skip |

## Verification of Wave 3 — commission versioning (2026-12-21)

| Check | Result |
|---|---|
| Migration 0661 on the local schema copy | applied twice (idempotent), rollback then re-apply; RLS on; `anon`/`authenticated` cannot read the table or execute the function |
| Resolver unit tests | 19/19 (8 new: versioned entries, authoritative check, poller, missing table, scheduled rule, expiry margin, display refresh, string timestamps) |
| Real PostgreSQL tests (`commission.versioning.pg.test.ts`) | 5/5: one bump per statement on every commission table (unrelated columns do not bump); 20 concurrent writers; full priority chain; scheduled rule promoted on time (1.5 s); two backend processes — display change visible in 605–729 ms at a 1 s poll, money path immediate |
| Sabotage | authoritative path trusting the cache (caught by 2 tests); ignoring scheduled rules (caught) |
| Production read-only facts | 0 active store rules, 0 future-scheduled rules, 0 commission-benefit subscriptions with an expiry: F-28 was dormant |

## Verification of Wave 4 — menu versioning and snapshot (2026-12-21)

| Check | Result |
|---|---|
| Migration 0662 on the local schema copy | applied twice (idempotent), rollback then re-apply; 9 triggers; RLS on; `anon`/`authenticated` have no access to the table or the functions |
| Snapshot unit tests (`menu-snapshot.cache.test.ts`) | 8/8: per-version reload, per-request copies, single-flight (50 callers → 1 load), older load never replaces newer, TTL, memory bound by size and count, kill switch, errors not cached |
| Real PostgreSQL tests (`menu.versioning.pg.test.ts`) | 7/7, stable over 3 consecutive runs: `updated_at` only on real changes and writer-set values kept; deletes (multi-row, cascaded images, category) and moves recorded, strictly increasing; 20 concurrent deletes without errors; store-row edits change the ETag but not the snapshot key; stale delta clients told to resync; price change, timed out-of-stock expiry and search all correct through the snapshot; works without the table |
| Sabotage (restored byte-identical / migration re-applied) | no per-request copy (2 failures); delta ignoring deletes (1); store row in the snapshot key (2); snapshot ignoring the version (2); `updated_at` trigger dropped (3); delete trigger dropped (5) |
| Production read-only facts | 14 stores, 606 items, at most 129 items per store; all 14 store rows were updated in the last 24 h (4 in the last hour) — so the store row is kept out of the snapshot key |

One sabotage run (delete trigger dropped) first reported all 7 tests failing without a captured cause; the repeat
run showed 5 targeted assertion failures, and the clean suite then passed 3 times in a row.

The first full backend run after Wave 4 failed one test: the migration guard (`migration-data-api-guard.test.ts`)
requires a literal `REVOKE ... ON FUNCTION <name> ... FROM anon` for every SECURITY DEFINER function, and 0662 revoked
in a `format()` loop the guard cannot read. 0662 now uses explicit statements (same effect, verified with
`has_function_privilege`). One combined run of the commission and menu database tests also failed once: both files
created and deleted the same global default-commission row while Node ran them in parallel. They now hold a
PostgreSQL advisory lock, so only one database test file runs at a time; 4 combined runs passed 20/20 afterwards.

## Verification of Wave 5 — public configuration (2026-12-21)

| Check | Result |
|---|---|
| Real PostgreSQL tests (`public-config-cache.pg.test.ts`) | 3/3: category tiles cached and invalidated by the backend All-tab writer; active plans cached while the full list reads the database; kill switch |
| Sabotage | writer invalidation removed (1 failure); cache bypassed (2 failures); restored byte-identical |
| Full backend suite | 1849/1850 (1 skipped) |

## Verification of Wave 6 — route cache (2026-12-21)

| Check | Result |
|---|---|
| Production facts (read-only counts) | route database cache: 2,419 Mapbox, 107 OSRM, 11 straight-line rows ever; 69 Mapbox rows written in the last 7 days, 0 straight-line |
| `distance.route-cache.test.ts` (stubbed Mapbox, no network) | 2/2: 6 simultaneous identical lookups → 2 provider calls (both driving profiles of one lookup) instead of 12, each caller gets its own object; a fallback is reused within a minute, re-asked after it, while a provider route stays cached |
| Related suites | distance service 2/2, store quote 8/8, authoritative trip distance 24/24, ride quote route 21/21, parcel placement distance 7/7, ride placement distance 7/7; backend tsc clean |
| Sabotage | sharing disabled: 1 failure; fallback given the full TTL: 1 failure; restored byte-identical |
| Not done | moving the route cache onto `getOrLoad` (its database tier and `cached` flag do not fit the helper without changing results); batch / zone lookups (R6-02, R6-03) — no measured need yet |
| Full backend suite (after Wave 6) | 1878/1878, 0 skipped, 0 failed (real Redis + PostgreSQL) |

## Verification of Wave 8 — rider subscription charges (2026-12-21)

| Check | Result |
|---|---|
| Production facts (read-only counts) | `wallet_ledger` ≈ 131 rows / 1.2 MB (index build is instant); 36 historical renewal charges for 1 subscription (2026-06-21 … 07-27), none within a day of another; 0 references in the new format; active auto-renew subscriptions: 4 daily, 0 weekly/monthly/yearly (the renewal job has nothing to charge today) |
| Migration 0663 on the local database | applied twice (idempotent), attached to all 4 `wallet_ledger` partitions; rollback + re-apply verified |
| Renewal on real PostgreSQL (`rider-subscription.renewal.pg.test.ts`) | 4/4: one charge per period with the period reference and the schedule advanced; retry after a partial run (charged, schedule not saved) does not charge again; 6 runs at the same moment (3 per-rider, 1 global, 2 via the wallet history entry point) charge once; the index rejects a duplicate and leaves legacy references alone |
| Subscription wallet postings on real PostgreSQL (`rider-subscription-wallet.pg.test.ts`) | 3/3: 12 debits + 12 credits at the same moment all reflected; 8 ledger-only records + 8 credits leave the credits; one reference posted 5 times at once is charged once. Old code: 3/3 fail (2 runs). Fixed code: 20 of 21 standalone runs passed; the one failure (before error reporting was added to the test) took ≈ 9 s, consistent with the 8 s lock timeout during a local stall (old-code runs showed the same multi-second stalls with no locks involved); not reproduced since |
| Sabotage | time-based reference restored: 3 renewal tests fail; 0663 index dropped with the code before the wallet lock: 3/3 runs double-charged; 0663 dropped with the final code: 5/5 runs pass (the lock alone keeps one charge); `FOR UPDATE` removed: 2–3 wallet tests fail per run (3 runs); all files restored byte-identical |
| Unit | `rider-subscription-renewal-ref.test.ts` 4/4; related suites (accept fee, withdrawal reserve, payment recovery, subscription verify) pass |
| Merchant renewal | already idempotent per billing period (`merchant_wallet_ledger.idempotency_key` unique + `merchant_wallet_debit` row lock); unchanged |
| Full backend suite | 1876/1876, 0 skipped (both new real-PostgreSQL files included); backend tsc clean; migration guard 4/4 |

## Deviations from the plan (and why)

* **Redis L2 caching is off by default** (not on). The production database is a free 30 MB / 100 ops/s plan already
  at 43 ops/s (snapshot) carrying queues and locks. In-process L1 gives the latency win without adding Redis traffic;
  L2 is one approved env change away once capacity exists.
* **Command deadline is now 500 ms (cache 250 ms)**, replacing the earlier 1 s placeholder, from the measured round
  trip.

* **Local lock fallback is opt-in per call, not global.** During a rolling deploy two backend containers run for about a
  minute; if Redis were down at that moment both would run local fallbacks. So only idempotent ticks opt in (store
  schedule, ranking metrics, prevent-services expiry, rider location housekeeping). Money and dispatch ticks keep
  today's behaviour (skip while Redis is down). F-21 showed why (the rider renewal debit could run twice); it is fixed in code, and money ticks keep skipping as policy.
* **Legacy `cache*` helpers ignore `REDIS_CACHE_ENABLED`.** Force assignment and dispatch re-alerts keep workflow state in
  them; the kill switch applies to `getOrLoad` caches only.
