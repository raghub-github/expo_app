# Redis — Progress

Status values: **Done**, **Owner** (needs the owner), **Approval** (waiting for approval), **Planned**, **Deferred**
(starts on a measured trigger), **Decision** (no implementation; recorded choice).

## Current state (2026-12-20, end of Wave 2)

Plan approved by the owner on 2026-12-20. Code lives on `feat/redis-foundation` (PR #375) and on the local branch
`feat/redis-wave2` (PR #375 + PR #374 + this wave). **Nothing is deployed. No Redis data, Redis configuration,
credentials, production environment variables or production database rows have been changed.** The structured,
per-task view is `REDIS_TASK_REGISTER.md`; blockers are in `REDIS_UNRESOLVED_ISSUES.md`.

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
| R3-01..05 | Stable public configuration | Planned | L1 first; Redis optional |
| R4-01, R4-02, R4-06 | Candidates, lists, search | **Deferred** | > 1 instance or > ~1,000 stores / measured search volume |
| R4-03..05 | Geo layouts, items under price, store availability | Planned | |
| R5-01..06 | Menus and offers | **Approval** (first wave) | R5-06 and R7-02 are prerequisites of R5-01 |
| R6-01..03 | Route cache hardening, batches, zone lookup | Planned | |
| R6-04, R6-05 | Geocoding de-dup, weather | **Deferred** | measure first |
| R7-01 | Ruleset snapshot | Planned | scope limited to tables whose dashboard writers bump the version (Q-8) |
| R7-02 | Commission version and invalidation (F-19) | **Approval** (first wave) | additive migration |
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
| R13-01..04 | Reliability and scalability | Planned | staging only |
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
| F-19 commission changes not invalidated | Medium | Mitigated in code: bound 30 s (was 5 min) and exact expiry at `effective_to`; full fix needs a migration (U-09) | R7-02 |
| F-20 no `updated_at` triggers on menu tables | Info | Recorded; one writer gap fixed in PR #374 | R5-01 |
| F-21 rider subscription renewal debit is not idempotent across concurrent runs | Medium | Open; protected only by the tick lock, so it is NOT opted into the local fallback | R13-04 |
| F-22 invalidation could be overtaken by a write-behind SET (old value back in Redis until TTL) | Medium | Fixed in code before any caller used it: invalidation waits for this instance's pending write; other instances re-delete keys they wrote in the last 10 s | R2-04 |
| F-23 a load in flight during an invalidation could cache the old value / be joined by later callers | Medium | Fixed in code: stale loads answer their waiters only | R2-03 |
| F-24 free Redis plan at 43 of 100 ops/s (snapshot), 30 MB, no persistence | High | Mitigation in code: Redis L2 cache off by default; capacity decision U-01 | R1-01 |

## Log

| Date | Event |
|---|---|
| 2026-12-20 | Audit, measurements and plan documents written on branch `docs/redis-architecture-plan` (PR #373). Baseline tests: 13/13 and 88/88 pass. |
| 2026-12-20 | Owner approved the plan. PR #374: payment reconciler compare-and-set writes, F-18 menu version/delta fix, F-20 writer gap. |
| 2026-12-20 | `feat/redis-foundation`: R1-04, R1-05, R1-06 helpers, R1-07 endpoint, R2-01..04, R8-01 backend, R12-02. Verification below. |
| 2026-12-20 | Owner supplied production facts (round trip, plan limits, services with `REDIS_URL`, legacy tick flag). |
| 2026-12-20 | `feat/redis-wave2` `e100b022`: deadlines from the measured round trip, invalidation ordering, shared reconcile lock, development isolation, worker heartbeat, L2 opt-in. |
| 2026-12-20 | `feat/redis-wave2` Wave 2: commission, store load and prevent-services caches on `getOrLoad`; route cache Redis tier gated. |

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

## Deviations from the plan (and why)

* **Redis L2 caching is off by default** (not on). The production database is a free 30 MB / 100 ops/s plan already
  at 43 ops/s (snapshot) carrying queues and locks. In-process L1 gives the latency win without adding Redis traffic;
  L2 is one approved env change away once capacity exists.
* **Command deadline is now 500 ms (cache 250 ms)**, replacing the earlier 1 s placeholder, from the measured round
  trip.

* **Local lock fallback is opt-in per call, not global.** During a rolling deploy two backend containers run for about a
  minute; if Redis were down at that moment both would run local fallbacks. So only idempotent ticks opt in (store
  schedule, ranking metrics, prevent-services expiry, rider location housekeeping). Money and dispatch ticks keep
  today's behaviour (skip while Redis is down). F-21 shows why: the rider renewal debit would run twice.
* **Legacy `cache*` helpers ignore `REDIS_CACHE_ENABLED`.** Force assignment and dispatch re-alerts keep workflow state in
  them; the kill switch applies to `getOrLoad` caches only.
