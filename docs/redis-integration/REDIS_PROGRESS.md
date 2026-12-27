# Redis — Progress

Status values: **Done**, **Owner** (needs the owner), **Approval** (waiting for approval), **Planned**, **Deferred**
(starts on a measured trigger), **Decision** (no implementation; recorded choice).

## Current state (2026-12-20)

Audit and plan complete. **No source code, configuration, Redis data or credentials have been changed.** Waiting for
plan approval and decision D-1.

| Id | Task | Status | Notes |
|---|---|---|---|
| R0-01 | Inventory, ownership, env, credential exposure, key census, failure experiments, baseline | **Done** | `REDIS_EXISTING_AUDIT.md`; private audit |
| R0-02 | VPS → Redis round trip | **Owner** | command in the private audit |
| R0-03 | Reconcile concurrency (F-12) + production legacy-tick flag | **Owner** (flag) / Planned (code read) | |
| R0-04 | Web apps `REDIS_URL` presence (F-15) | **Owner** | |
| R0-05 | Paid plan price and TLS availability | **Owner** | |
| R0-06 | Authenticated endpoint baseline | Planned | needs staging |
| R1-01..08 | Secure infrastructure foundation | **Approval** | D-1 first; credential rotation in R1-03 |
| R2-01..05 | Generic cache infrastructure | **Approval** | |
| R3-01..05 | Stable public configuration | Planned | L1 first; Redis optional |
| R4-01, R4-02, R4-06 | Candidates, lists, search | **Deferred** | > 1 instance or > ~1,000 stores / measured search volume |
| R4-03..05 | Geo layouts, items under price, store availability | Planned | |
| R5-01..06 | Menus and offers | **Approval** (first wave) | R5-06 and R7-02 are prerequisites of R5-01 |
| R6-01..03 | Route cache hardening, batches, zone lookup | Planned | |
| R6-04, R6-05 | Geocoding de-dup, weather | **Deferred** | measure first |
| R7-01 | Ruleset snapshot | Planned | scope limited to tables whose dashboard writers bump the version (Q-8) |
| R7-02 | Commission version and invalidation (F-19) | **Approval** (first wave) | additive migration |
| R7-03 | Quotes | **Decision** | no shared quote cache |
| R8-01 | Atomic, HMAC-keyed OTP limiter in 4 apps | **Approval** (first wave) | |
| R8-02, R8-03 | Verify attempts, email limiter | **Deferred** | only if providers lack limits |
| R8-04, R8-05 | Session revocation, shared rate limit | **Deferred** | before a second backend instance |
| R9-01..04 | Orders and tracking | Planned | value grows with live orders |
| R10-01..04 | Ride/parcel operational state | **Deferred** | triggers in the roadmap |
| R11 | Remaining modules | **Decision** (mostly no Redis) + R11-03/04 Planned | |
| R12-01, R12-02 | Dormant workers, BullMQ retention | **Approval** (first wave) | 52 outbox events need an owner decision |
| R12-03 | Streams | **Decision** | not justified now |
| R13-01..04 | Reliability and scalability | Planned | staging only |
| R14 | Final verification | Planned | |

## Findings tracker

| Id | Severity | Status | Task |
|---|---|---|---|
| F-01 transport security | Critical | Open | R1-01..03 |
| F-02 credential exposure | Critical | Open — rotation needs the owner | R1-02, R1-03 |
| F-03 no timeouts / stall hangs | High | Open | R1-04 |
| F-04 ticks skipped on Redis error | High | Open | R1-05 |
| F-05 plan limits | High | Open | R1-01 |
| F-06 eviction policy vs queues/locks | High | Open | R1-01 |
| F-07 failed-job retention | Medium | Open | R12-02 |
| F-08 development uses production | High | Open | R1-08 |
| F-09 OTP limiter not atomic, phone digits in keys | Medium | Open | R8-01 |
| F-10 health-check connection churn | Medium | Open | R1-07 |
| F-11 dormant workers, unpublished outbox events | Medium | Open | R12-01 |
| F-12 two reconcile schedulers | Verify | Code read done; production flag value needed; related fix P-01 (private) | R0-03 |
| F-13 force-assignment write errors swallowed | Low | Open | R1-05 |
| F-14 no metrics / prefix / polling single-flight | Low | Open | R1-06, R2-01, R2-03 |
| F-15 web apps' Redis configuration unknown | Info | Open | R0-04 |
| F-16 network volume | Info | Open | R6-01 |
| F-17 `order_refunds` bloat | Info | Out of scope (Postgres) | — |
| F-18 timed out-of-stock expiry not visible to cached menus | Medium | Open (confirmed by code reading) | R5-06 |
| F-19 commission changes not invalidated | Medium | Open | R7-02 |

## Log

| Date | Event |
|---|---|
| 2026-12-20 | Audit, measurements and plan documents written on branch `docs/redis-architecture-plan` (uncommitted). Baseline tests: 13/13 and 88/88 pass. |
