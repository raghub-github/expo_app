# Redis — Test Plan

No production load tests, no writes to production Redis, no `KEYS`, `MONITOR`, `FLUSH*` or `CONFIG SET` anywhere.
Failure, load and multi-instance tests run on local Redis, a fake RESP server or the staging database.

## 1. Engineering cycle for every task

Reproduce → capture current behaviour → root cause → expected behaviour → failing test → smallest change → targeted
test → module tests → integration tests → typecheck (backend `tsc`; Next apps through their own `next build`) →
lint → build (`npm run build` per package; customer app `expo export` when app code changes) → re-measure → diff review
→ update `REDIS_PROGRESS.md` → checkpoint commit.

## 2. Tests already run during the audit (2026-12-20)

| Test | Where | Result |
|---|---|---|
| Redis-related backend unit tests: `otpRequestAutomatedClient.route.test.ts`, `otpSendGuard.concurrent.test.ts`, `otpSendGuard.test.ts` | local, Redis not configured | **13 / 13 pass** (re-run at the end of the audit) |
| Cache-adjacent suites: distance service, matrix distances, best route, authoritative trip distance, merchant road list, merchant service, parcel/ride placement distance, ride quote route, force-assignment radius | local, Redis not configured (the test imports do not load `backend/.env`) | **88 / 88 pass** |
| Failure modes of the real `@gatimitra/redis` build (`dist`) with `NODE_ENV=production` against a local fake RESP server: healthy, connection refused, stall | local only | healthy: all work; refused: `withLock` → `null` (tick skipped), cache → miss, OTP guard → in-process; **stall: `withLock`, `cacheGet`, `cacheSet` and the OTP guard still pending after 6 s** |
| Same harness after R1-04/R1-05 (`feat/redis-foundation`), plus a "recover" scenario | local only | healthy / refused / stall / recover all pass: stalled calls settle at the 1 s deadline, then fail fast while the breaker is open; idempotent ticks run locally, others skip; OTP guard limits in-process; recovery closes the breaker and opens a fresh socket. Lua limiter verified on a Lua VM against the previous algorithm (2,000 random sequences) |
| `feat/redis-wave2`: package units (redis 31, queue 5), harness v4 (+ write ordering, stale loads, cross-instance repair, per-workload deadlines), 8 sabotage runs, new backend suites (reconcile lock, isolation, commission resolver, store load + prevent rules), full backend suite | local only | all pass; full suite 1833/1833; details in `REDIS_PROGRESS.md` |
| Real Redis integration suite | needs a local Redis (U-04) | **not run** — starting a local server from the agent session was refused; run the dev compose Redis to unblock |
| Production Redis inspection with a hard allowlist of read-only commands (`INFO`, `CLIENT LIST`, `DBSIZE`, `SCAN`, `TYPE`, `TTL`, `MEMORY USAGE`, `CONFIG GET`, `ACL WHOAMI`, …; anything else refused before sending); BullMQ job inspection limited to `failedReason` and timestamps | production, read-only | see `REDIS_EXISTING_AUDIT.md` §4 |
| TCP connect and `PING` round trips from a developer machine | production, read-only | Redis PING p50 108 ms / p95 241 ms (developer network; not representative of the VPS) |
| Server timing (`Server-Timing: app;dur=`) of 10 public endpoints, sequential low-rate sampling | production public endpoints, read-only GETs | `REDIS_API_COVERAGE.md` timing table |
| Read-only Postgres counts and catalog queries (no personal data) | production | `REDIS_EXISTING_AUDIT.md` §4, `REDIS_DATABASE_COVERAGE.md` |

## 3. Unit tests (per task)

| Area | Cases |
|---|---|
| Key builder (R1-06) | prefix per environment; HMAC for phone/email/IP; rejects spaces, control characters, > 512 bytes; snapshot of every key family; no raw 10-digit sequence or `@` in any key |
| Codec (R2-02) | round trip; brotli above 2 KB; corrupted value → miss; unknown schema version → miss |
| `getOrLoad` (R2-03) | 100 concurrent misses → 1 loader call; loader error not cached; negative cache 30 s; TTL jitter within ±10 %; breaker open → loader directly; `REDIS_CACHE_ENABLED=false` → loader directly |
| Breaker (R1-04) | opens after 5 failures in 10 s; half-open probe; closes on success; metrics |
| Lock / lease (R1-05) | `acquired`, `held-elsewhere`, `redis-unavailable`; release only by owner token; `local` fallback runs once per interval; `none` skips and alerts |
| OTP limiter (R8-01) | cooldown 60 s; 3 / 15 min, 5 / h, 15 / day; one round trip; every counter has a TTL even if the process dies mid-script; in-process fallback still enforces limits |
| Menu snapshot (R5-01) | effective stock from raw fields at different "now" values; flash overlay per customer; commission and offer versions in the key |
| Version sources | menu fingerprint changes on item, category, image, store edits; item fingerprint changes on variant/add-on/modifier edits and deletes; commission version trigger (R7-02) |

## 4. Integration tests (local Redis + PGlite production-DDL harness, or staging)

* Cached response equals uncached response (byte-for-byte JSON) for: every production store's menu (13), item
  configurations, geo layouts for every pincode with stores, items-under-price for sample coordinates, offers, plans.
* Invalidation: partnersite-style direct Postgres writes (menu, variants, store status, offers through
  `/v1/internal/offers/invalidate`), dashboard-style commission and ruleset writes → next request reflects the change
  within the documented bound.
* Money paths on the PGlite harness with production constraints and triggers: bill totals, commission on order snapshots,
  checkout re-pricing, offer usage limits — identical with caches on and off.
* Two backend processes: L1 drop through the `inv` bus; shared rate limits (R8-05); session revocation (R8-04); one tick
  runner per lease.
* BullMQ on a separate `queue` connection: blocking pops longer than the command timeout keep working; reconcile job
  re-registers on a fresh database.

### 4a. Implemented integration suites (2026-12-21)

| Suite | Command | Needs | Runs in CI |
|---|---|---|---|
| Redis client, cache, invalidation, locks, limiter (`packages/redis/integration/redis.itest.ts`) | `npm run test:integration -w @gatimitra/redis` | `REDIS_INTEGRATION_URL` (local only, database 9) | yes (`integration.yml`) |
| Redis failure modes on a disposable container (`redis.failure.itest.ts`) | same | Docker (`REDIS_IT_DOCKER`) | yes |
| BullMQ queues, retries, schedules, heartbeat (`packages/queue/integration/*.itest.ts`) | `npm run test:integration -w @gatimitra/queue` | as above | yes |
| Payment reconcile lock across processes (`backend/src/lib/payment/reconcile-all.test.ts`) | backend test command | `REDIS_INTEGRATION_URL` | yes |
| Commission versioning on PostgreSQL (`commission.versioning.pg.test.ts`) | backend test command | `DB_INTEGRATION_URL` (local database with `gm_local_dev_marker`, migration 0661) | no (U-19) |
| Menu versioning + snapshot on PostgreSQL (`menu.versioning.pg.test.ts`) | backend test command | `DB_INTEGRATION_URL`, migration 0662 | no (U-19) |
| Rider subscription renewal on PostgreSQL (`rider-subscription.renewal.pg.test.ts`) | backend test command | `DB_INTEGRATION_URL`, migration 0663 | no (U-19) |
| Subscription wallet postings on PostgreSQL (`rider-subscription-wallet.pg.test.ts`) | backend test command | `DB_INTEGRATION_URL` | no (U-19) |

Every suite refuses a non-local URL. Database test files hold a PostgreSQL advisory lock so that only one runs at a
time, and each creates and deletes its own synthetic rows.

## 5. Failure tests (local / staging only)

| Scenario | Expected |
|---|---|
| Redis refuses connections | all customer endpoints answer from Postgres; OTP limits in-process; ticks run under the `local` policy; publish skipped (clients poll) |
| Redis stalls (accepts, never answers) | every call settles within its timeout (250 ms / 1 s); breaker opens; no request hangs |
| Slow Redis (200 ms per command) | breaker opens; latency bounded |
| Auth / ACL error | logged once per interval, treated as unavailable; no credential in the log |
| TLS failure | treated as unavailable; startup logs which host failed without the URL |
| Failover / restart | reconnect and resubscribe; cold caches rebuild; at most one duplicate tick run; money paths idempotent |
| Memory full (`noeviction`) | cache writes fail softly; enqueue failure alerts |
| Pub/Sub message lost | L1 stale for at most its TTL |
| Out-of-order realtime events (R9-03) | client ignores older `seq`, refetches on gap |

## 6. Security tests

Cross-customer access to customer-scoped keys (must be impossible: keys are built from the authenticated id); unauthorised
WebSocket channel subscription; cache poisoning through query strings (keys built from validated, normalised values only);
OTP limit bypass with `+91`, leading `0`, spaces; ACL denial of `FLUSHALL`, `KEYS`, `CONFIG`, `MONITOR` for every service
user; credential leakage in logs and CI output (CI logs never print env — the repository is public); every non-queue key has a TTL.

## 7. Performance tests

| Measure | How | Where |
|---|---|---|
| Server time per endpoint before/after | `Server-Timing` header, 50 sequential requests | staging (production public GETs only at the existing low rate) |
| Queries per menu/home open | `pg_stat_statements` delta | staging |
| Hit rate per key family | R2-01 metrics | staging, then production dashboards |
| Load (10 k and 100 k profiles from `REDIS_CAPACITY_PLAN.md`) | k6 | staging only |
| Device timing (menu open, home open) | existing customer app performance marks | staging build on a test device |

## 8. End-to-end journeys (after R5, before R14)

Login (OTP) → location → home → restaurant → menu → customised item → cart → checkout → offer → payment (test keys) →
tracking → history; grocery; ride; parcel; account (profile, address, wallet, subscription, support, logout); recovery
(payment interrupted, app killed, restart, reconciled). Each journey runs with Redis healthy, refused and stalled.
