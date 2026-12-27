# Redis — Existing Integration Audit (R0)

Date: 2026-12-20 · Branch base: `main` @ `1d2e14f7` · Method: source + lockfile inspection, masked env scan,
read-only Redis diagnostics, read-only Postgres counts, local failure-mode experiments.

Security-sensitive specifics (endpoint, transport, credential locations, client addresses) are kept in the private,
git-ignored audit and referenced here as **S-01 … S-05**. This document contains no credentials, hostnames or IPs.

**What was not done:** no writes, deletes, `FLUSH*`, `CONFIG SET`, `KEYS *`, `MONITOR`, scripts or benchmarks on Redis;
no job payloads or cached values were read (only key names reduced to patterns, types, TTLs, sizes, queue lengths and
BullMQ failure reasons); no access to the VPS (its env files were not inspected); no production load.

---

## 1. Status report (brief §7)

| Verification item | Status | Evidence |
|---|---|---|
| Redis dependency installed | **Yes** | `ioredis` 5.11.1 (declared `^5.10.0` in 9 manifests), `bullmq` 5.78.1, `@fastify/rate-limit` 10.3.0 (memory store, not Redis) |
| Redis environment configured | **Yes** | `REDIS_URL` set in local `backend/.env`, `backend/.env.local` and 5 worker `.env` files (all git-ignored); production supplies it through compose `env_file` |
| Endpoint matches supplied database | **Yes** | All 7 local `REDIS_URL`s point at the supplied endpoint with the same password (masked comparison) |
| Backend Redis client implemented | **Yes** | `packages/redis/src/client.ts` (`getRedis`, `getRedisSubscriber`), used by backend + 6 services; separate clients in dashboard, partnersite, cxsite |
| Runtime connection active | **Yes** | 12 clients connected; 11 from the production host, incl. 4 named BullMQ consumers, the ws-gateway pattern subscriber and the backend's `config:referral` subscriber; 8.07 M commands processed |
| Existing Redis keys | **Present** | 3,435 keys, all `bull:*` (BullMQ); 4 with a TTL |
| GatiMitra namespace detected | **Yes** | `bull:q.payment.reconcile:*`, `bull:q.push.send:*`, `bull:q.eta.recalc:*`, `bull:q.payment.webhook-retry:*` (queue names defined in `packages/queue/src/topics.ts`) |
| Customer app integration | **Indirect** | No Redis in the app; reaches Redis only through backend APIs + ws-gateway |
| Rider app integration | **Indirect** | Same (dispatch realtime via ws-gateway) |
| Merchant app integration | **Indirect** | Same |
| TLS enabled | **Not adequate** | Transport security finding S-01 (private audit) |
| Credential exposure detected | **Yes** | Not in git history (verified over all refs); exposed outside git — see S-02 |
| Database suitable for reuse | **No (for production growth)** | Plan limits (30 connections, no replica, no AOF), eviction policy incompatible with BullMQ, transport security (S-01), single privileged user, shared with local development (S-03). See §8 |

**Answer to "is this database already connected to GatiMitra?": yes — it is GatiMitra's live production Redis**
(backend, payment-worker, notification-worker, eta-worker, ws-gateway, outbox-relay).

---

## 2. Dependency and implementation inventory (brief §4)

| Component | Path | Version / config | Initialisation | Callers | Runtime use in production | Active | Production-ready |
|---|---|---|---|---|---|---|---|
| Shared client | `packages/redis/src/client.ts` | ioredis 5.11.1; `REDIS_URL`, `REDIS_OPTIONAL` | Lazy singleton command client + subscriber; `lazyConnect`, `enableOfflineQueue:false`, no `commandTimeout`, keepAlive = OS default | backend, all services | Yes | Yes | **No** — F-03, F-04 |
| Cache helpers | `packages/redis/src/cache.ts` | `cache:` prefix, JSON | via `getRedis()` | 7 backend modules (below) | Yes | Yes | Partly — no timeout, no metrics, errors swallowed |
| Locks | `packages/redis/src/lock.ts` | `lock:` prefix, SET NX PX + Lua CAS release | via `getRedis()` | 19 ticks in `backend/src/index.ts`, 6 reconcilers/pollers (hot zones, postpaid settlement, 3 notification pollers, ride QR), force assignment | Yes (8.07 M cmds incl. 1.93 M `EVAL`) | Yes | **No** — F-04 |
| Pub/Sub | `packages/redis/src/pubsub.ts` | channels `order:{id}`, `rider:{id}`, `store:{id}`, `zone:{key}`, `config:referral` | separate subscriber connection | backend `modules/realtime/publish.ts`, `referral.config.service.ts`; dashboard publisher | Yes (769 publishes total ≈ 99 orders) | Yes | Yes for fan-out (clients also poll) |
| Queues | `packages/queue/src/*` | BullMQ 5.78.1; `removeOnComplete {age 24h,count 10k}`, `removeOnFail:false` | Shares `getRedis()` connection | payment-worker, notification-worker, eta-worker, financial-rule-worker; backend `deliverExpoPush`, `referral.queue` | Only `q.payment.reconcile` (every 60 s) has traffic | Partly | **No** — F-06, F-07 |
| OTP send guard | `backend/src/modules/auth/otpSendGuard.ts` | keys `otp:send:{cd,w15,w1h,day}:<10 digits>` | `getRedis()` | `auth.routes.ts` (2 paths), `merchant-action-otp.ts` | Yes (no keys at audit time: 2 sign-ins in 24 h) | Yes | Partly — F-09, F-03 |
| Commission cache | `backend/src/modules/commission/commission.cache.ts` | L1 30 s (5,000 entries) + Redis 5 min | — | `resolveStoreCommission` → menu pricing, billing, order snapshots | Yes | Yes | **No timeout** (F-03) |
| Route cache | `backend/src/modules/distance/distance.service.ts` | L1 10 min + Redis 10 min + Postgres 30 min | — | distance/quote/ETA | Yes | Yes | Yes (800 ms read race) |
| Restaurant load | `backend/src/modules/eta/restaurantLoad.ts` | L1 20 s + Redis 20 s | — | ETA placement + live engine | Yes | Yes | No timeout |
| Prevent-services rules | `backend/src/modules/prevent-services/preventServices.engine.ts` | `prevent-services:active-v1` 30 s | — | prevent-services check | Yes | Yes | No timeout |
| Dispatch state | `backend/src/lib/{order-dispatch.service,dispatch-offer-realert,force-assignment.service}.ts` | realert de-dup 300 s; retry flag; force-assignment state 1 h | — | dispatch, admin force assignment | Yes | Yes | Partly — F-13 |
| ws-gateway | `services/ws-gateway/src/index.ts` | single-use ticket burned in Redis; one pattern subscriber | — | customer `useOrderRealtime`, rider dispatch, merchant ETA | Yes | Yes | Yes (with app polling fallback) |
| outbox-relay | `services/outbox-relay/src/index.ts` | Kafka if configured, else Redis stream `gm.events` | — | `event_outbox` | Running, nothing to relay (0 domain events; skips 52 `financial_rule.*`) | Idle | n/a — F-11 |
| Dashboard client | `dashboard/src/lib/redis.ts` | `REDIS_URL` or `UPSTASH_REDIS_*`; `maxRetriesPerRequest:1`, no timeout | Lazy singleton | 10 call sites (bootstrap cache, customers/orders/rider-summary 30 s caches keyed by system user or rider, merchant action OTP, order-status realtime publish, rider document cache, prevent services) | **Unknown** — no dashboard connection observed | Unknown | Partly — F-15 |
| Partnersite / cxsite OTP guards | `partnersite/src/lib/auth/sms-send-guard.ts`, `cxsite/lib/server/otpSendGuard.ts` | `REDIS_URL`, own clients, shared `otp:send:` namespace | Lazy | phone OTP | Unknown (no keys) | Unknown | Partly |
| Rate limiting | `backend/src/index.ts:134` | `@fastify/rate-limit`, in-memory, 1,200/min per client IP | — | global | Yes (memory) | — | Fine for one instance; needs Redis store for >1 instance |
| Not present | — | `@fastify/redis`, `@fastify/caching`, `cache-manager`, `connect-redis`, `@redis/client`, `redis`, Upstash SDK, Redis GEO, Redis Streams consumers | — | — | — | — | — |

Installed but unused or dormant: `q.eta.recalc` (0 jobs), `q.payment.webhook-retry` (0 jobs), `q.push.send`
(`PUSH_USE_QUEUE=0`; last failures Aug 2026), referral queues (never created), `q.financial-rule.approval-notify`
(worker not deployed), outbox-relay Redis stream (never created), `cacheGetOrSet` (no callers), Kafka path.

---

## 3. Environment configuration (brief §5, masked)

| Question | Answer |
|---|---|
| Credentials exist? | Yes — `REDIS_URL` in 7 git-ignored local files and in production env files (per compose `env_file`) |
| Which environment? | Local development **and** production use the same database (S-03). No staging database exists |
| Matches supplied endpoint? | Yes (all 7) |
| Backend reads it? | Yes: `REDIS_URL` (`backend/src/config/env.ts:266`, `packages/redis`), `REDIS_OPTIONAL` (read directly from `process.env`) |
| Initialisation enabled? | Yes whenever `REDIS_URL` is set; production treats Redis as **required** (`REDIS_OPTIONAL` unset + `NODE_ENV=production`) |
| Deployed backend connected? | Yes (connection evidence above) |
| Frontend credentials? | None — no Redis in any app, `EXPO_PUBLIC_*` or `NEXT_PUBLIC_*` |
| Committed to git? | No (all 458 refs / 1,232 commits searched for the password and host; only doc placeholders found) |
| Differs by environment? | No — one database for everything |
| Rotation needed? | **Yes** (S-02) |
| CI/CD | No Redis secret in GitHub Actions; deploy workflows do not touch Redis config. `workers.yml` deploys 5 workers (financial-rule-worker is not in the matrix) |
| Other names found | `REDIS_OPTIONAL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_URL` (dashboard fallback; not set anywhere), `REDIS_HOST`/`REDIS_PORT` (dev compose only), `PUSH_USE_QUEUE`, `RECONCILER_LEGACY_TICK_ENABLED` |

---

## 4. Database facts (brief §6)

| Property | Value |
|---|---|
| Version / mode | Redis 8.8.0, standalone, ARM64, AWS **ap-south-1** (same region as Supabase) |
| Plan indicators | `maxclients` 30, no replica, AOF off — consistent with the free 30 MB Essentials tier |
| Memory | 11.45 MB used (peak 11.79 MB); `maxmemory` not exposed; fragmentation 1.0 |
| Eviction | `volatile-lru` (BullMQ requires `noeviction`) |
| Keys | 3,435 (`db0`), 4 with TTL; 0 evicted; 328,590 expired since start |
| Clients | 12 / 30 (4 blocked = BullMQ workers) |
| Throughput | ~8 ops/s now; 8.07 M commands, 224,863 connections since start (211 days) |
| Hit/miss | 6.49 M hits / 11.99 M misses — dominated by BullMQ polling, not a cache hit-rate |
| Modules | search, ReJSON, timeseries, bf, vectorset (not used by GatiMitra) |
| `CONFIG GET` | Not permitted on this plan (returned empty) |
| Slow log | 0 entries |
| Round trip from a developer PC in India | PING p50 108 ms / p95 241 ms (40 samples). **From the VPS: not measured** (no access) |

Key census (complete `SCAN`, 3,435 keys):

| Pattern | Keys | Type | TTL | Size (sample) |
|---|---:|---|---|---|
| `bull:q.payment.reconcile:repeat:{hash}:{ts}` (job hashes) | 3,413 | hash | none | ~1.3 KB each |
| `bull:q.payment.reconcile:failed` | 1 | zset (1,971) | none | 265 KB |
| `bull:q.payment.reconcile:completed` | 1 | zset (1,441) | none | 198 KB |
| `bull:q.payment.reconcile:events` | 1 | stream (10,016) | none | 1.09 MB |
| `bull:q.push.send:push:{uuid}:0` + `failed` | 5 | hash/zset | none | ~3.4 KB each |
| other BullMQ bookkeeping (`meta`, `id`, `repeat`, `delayed`, `stalled-check`) | 14 | mixed | stalled-check only | < 1 KB |

BullMQ queue state: `q.payment.reconcile` — 1 delayed (next minute), 1,441 completed (last 24 h), **1,971 failed**
(all `fetch failed`, 22 Jun → 8 Nov 2026, i.e. the worker could not reach the backend during outages; none since);
latest success 2026-12-20 04:33 UTC. `q.push.send` — 4 failed (Aug 2026), 0 completed. `q.eta.recalc`,
`q.payment.webhook-retry` — empty.

Production scale at audit time (read-only counts): 475 customers, 14 stores (606 menu items, max 129 per store),
24 riders, 99 orders ever (6 in the last 7 days), 34 sign-ins in 7 days, 185 saved addresses.

---

## 5. Behaviour under Redis failure (local experiments, no production)

`failure-modes` experiment: the real built `@gatimitra/redis` package and the backend OTP guard against a fake Redis
on 127.0.0.1. "Stall" = server answers the ready check, then stops answering (a half-open or black-holed connection).

| Call | Healthy | Redis down, `NODE_ENV=production` | Stalled connection |
|---|---|---|---|
| `withLock("tick:x", …)` (every background tick) | runs | **returns `null` — tick body never runs** | **pending forever** |
| `cacheGet` / `cacheSet` | ok | returns `null` / no-op | **pending forever** |
| OTP send guard | Redis counters (`INCR`, `EXPIRE`, `TTL`) | falls back to in-process limits (safe) | **pending forever** |
| Distance cache read | ok | upstream lookup | bounded at 800 ms (only path with a timeout) |

Baseline unit tests touching Redis: 13/13 pass (`otpSendGuard*.test.ts`, `otpRequestAutomatedClient.route.test.ts`);
none covers an outage or stall.

---

## 6. Existing caching layers (brief §8)

| # | Layer | Where | Purpose / keys | TTL / size | Invalidation | Keep? |
|---|---|---|---|---|---|---|
| 1 | React memoisation | components | render work | — | props | Keep |
| 2 | Zustand | `store/*` (cart, location, …) | client state | session; cart persisted | user actions | Keep — cart stays local |
| 3 | TanStack Query | per query (`staleTime` 0–5 min) | server state | gc per query | invalidate on mutation / polling | Keep |
| 4 | MMKV | `lib/fastKv.ts` | cold-start caches (profile, addresses, …) | app-managed | app writes | Keep |
| 5 | Image cache | expo-image `cachePolicy="memory-disk"` (36 sites) | images | OS-managed | URL change | Keep |
| 6 | Backend in-process | ~35 caches, e.g. nearby results 60 s/1,000; bill results 20 s/2,000; rule cache 60 s/200; customer session 45 s; device session 45 s; geo reverse 24 h/5,000; ride quote config 90 s/400; delivery rate card 5 min; store memo 2 s | hot reads | bounded maps | TTL; some explicit | Keep (L1). Becomes a consistency risk only with >1 backend instance |
| 7 | Postgres-backed | `route_distance_cache` (2,533 rows, 4.6 MB, 30 min), `weather_cache` (8 min), menu version/ETag (304) | durable/shared caches | TTL columns | TTL | Keep |
| 8 | CDN / HTTP | gzip/br responses; no `Cache-Control` on public reads | — | — | — | Separate track (not Redis) |
| 9 | Redis (distributed) | §2 above | L2 for 4 caches, locks, OTP limits, queues, Pub/Sub | 20 s – 1 h | TTL; explicit delete; Pub/Sub for referral config | Keep and harden (R1/R2) |

---

## 7. Findings

| Id | Severity | Finding | Evidence |
|---|---|---|---|
| F-01 | Critical | Transport security not adequate for production | S-01 (private) |
| F-02 | Critical | Credential exposed outside git; one privileged user for everything | S-02, S-04 (private) |
| F-03 | High | No command timeout and OS-default keepalive: a stalled connection hangs OTP send (all three apps' logins), and — after the 30 s local copy expires — menu, bill calculation and order placement via `resolveStoreCommission`, plus ETA at placement and prevent-services checks | §5; `packages/redis/src/client.ts`; `commission.cache.ts:65` |
| F-04 | High | Redis is a hard dependency of all background ticks in production: on any Redis error `withLock` returns `null` and the tick is skipped silently (store open/close, acceptance timeout, auto-accept, ride/parcel search timeouts, dispatch waves, payment reconciler, subscription renewals, tracking watchdog, notification pollers, QR reconciler, postpaid settlement, hot zones, referral) | §5; `lock.ts` `tryAcquireLock` catch |
| F-05 | High | Plan limits block growth: 30 connections (11 used by one VPS), no replica, no AOF, ~30 MB | §4 |
| F-06 | High | `volatile-lru` on a database that holds BullMQ queues, locks, OTP counters and workflow state; BullMQ requires `noeviction` (+ persistence). Under memory pressure TTL'd locks/limits are evicted first | §4; BullMQ "Going to production" |
| F-07 | Medium | `removeOnFail:false` keeps failed jobs forever: 1,971 + 4 failed jobs ≈ 2.9 MB (~25 % of used memory). A week-long backend outage adds ~13 MB at one failure per minute | §4 |
| F-08 | High | Local development shares the production database | S-03 (private) |
| F-09 | Medium | OTP limiter is not atomic (SET NX, then INCR and EXPIRE as separate round trips, up to 7 per send); a crash between INCR and EXPIRE leaves a counter with no TTL (that number stays blocked). Keys contain phone digits (S-05). Same logic is duplicated in dashboard, partnersite, cxsite | `otpSendGuard.ts:137-178` |
| F-10 | Medium | Worker health checks open a new authenticated connection every 120 s and exit without QUIT (~2,160 connections/day) | worker Dockerfiles |
| F-11 | Medium | Dormant infrastructure holds 8 of 11 production connections: notification-worker (push queue off), eta-worker (0 jobs), outbox-relay (no domain events). 52 `financial_rule.*` outbox events are unpublished because financial-rule-worker is not deployed | §2, `event_outbox` counts |
| F-12 | Verify | Customer payment reconciliation has two schedulers when `RECONCILER_LEGACY_TICK_ENABLED=true` (it is in the local env): the backend tick (Redis-locked) and the payment-worker job calling `/v1/internal/payments/reconcile` (no lock). Code read (2026-12-20): finalisation is idempotent and row-locked, so concurrent runs do not create duplicate orders; a related payment-path issue found during the read is recorded in the private audit (P-01) and should be fixed before choosing one scheduler. Independent of Redis | `index.ts:1728`, `payment.internal.routes.ts:63` |
| F-13 | Low | `cacheSet`/`cacheDel` swallow errors: during an outage an admin force-assignment appears to succeed but its pending state is not stored (safe failure: order stays with the current rider) | `force-assignment.service.ts:232` |
| F-14 | Low | No Redis metrics (hits, misses, latency, errors); no environment prefix on keys; `cacheGetOrSet` single-flight polls every 50 ms | `cache.ts` |
| F-15 | Info | Dashboard/partnersite/cxsite each build their own client with different options; whether production dashboard has `REDIS_URL` is unknown (no dashboard connection seen). If not, admin status changes reach customers by polling only | `dashboard/src/lib/redis.ts` |
| F-16 | Info | Network output ≈ 4.8 GB/month (~4.2 KB per command); route results may be cached with `geometry`+`polyline` | §4; `distance.types.ts` |
| F-17 | Info (out of scope) | `order_refunds` occupies 257 MB for 35 rows (table bloat) — Postgres follow-up, not Redis | `pg_total_relation_size` |
| F-18 | Medium (confirmed by code reading) | Timed "out of stock until" never reaches customers who already have the store's menu. The menu fingerprint `getMenuVersion` covers items, categories, images and the store row, but it does not change when `out_of_stock_until` passes (effective stock is computed with `NOW()`, and the response carries only a boolean `inStock`). The customer app keeps menus indefinitely (`MERCHANT_DETAIL_STALE_MS = Infinity`, disk cache) and refreshes only when the version changes, so the item stays "unavailable" until some other edit touches that store. Marking an item out of stock does update the row, so only the expiry direction is affected. Variant/add-on/modifier tables are also outside the fingerprint (no impact on the menu list, which has no such data). Fix: R5-06 (needed before any menu cache) | `merchant.service.ts:1499`, `lib/menu-item-effective-stock.ts`, `merchant.routes.ts:192-196`; customer `lib/merchantMenuSync.ts:57-60`, `lib/merchantMenuCache.ts:12` |
| F-19 | Medium | Commission changes are not invalidated. `commission.cache.ts` says every mutator (admin override, subscription activation, default change) must call `invalidateStore`; neither it, the `invalidateStoreCommission` wrapper nor `invalidateAll` has a caller, and the dashboard writes commission tables directly. A change reaches menu prices, bills and order commission snapshots only after up to ~5.5 min (L1 30 s + Redis 5 min). Fixing it is part of R7-02 | `commission.cache.ts:13-16,88,107`; `commission.resolver.ts:252` (no callers) |
| F-20 | Info | The menu tables have **no** `updated_at` triggers in production (only the `…_refresh_customer_visible` triggers exist). The menu fingerprint therefore depends on every writer setting `updated_at` itself. A scan of 82 writers in backend, dashboard and partnersite found one gap — the dashboard modifier-groups route changed `has_addons` without `updated_at` — fixed in PR #374. Any new writer must set `updated_at` (or a trigger must be added) before menus are cached in Redis | production catalog (read-only); `dashboard/…/modifier-groups/route.ts` |
| F-21 | Medium | The rider subscription renewal tick builds its wallet-debit reference from the current time, so two concurrent runs could debit the same renewal twice. Only the tick lock prevents that. The tick is therefore **not** opted into the local lock fallback (R1-05) and keeps skipping while Redis is unavailable. A durable fix (period-based idempotency key or a Postgres lease, R13-04) is pending. **Correction (2026-12-21):** the tick lock never covered every run — the rider wallet history screen (`getRiderLedgerForApp` → `ensureRiderSubscriptionRenewalDebited`) runs the same renewal for one rider without it. Fixed in code on `feat/redis-wave2` (1be8c930); see `REDIS_PROGRESS.md` F-21, F-32 | `rider-subscription.service.ts` (`processRiderSubscriptionRenewalsOnce`) |

---

## 8. Recommendation on the existing database (brief §7)

**Do not build new Redis work on the current database.** Keep it running untouched until a replacement is live, then
retire it. Recommended path (details and alternatives in `REDIS_ARCHITECTURE.md` §10 and roadmap stage R1):

1. **Measure first (R0):** VPS → Redis round trip (command in the private audit), so the hosting choice is evidence-based.
2. **Production:** a new database with TLS, ACL users, replication + AOF, `noeviction`, ≥ 250 MB, in ap-south-1 —
   or Redis on the VPS if R0 shows the VPS is far from Mumbai (decision D-1).
3. **Development/staging:** separate databases (the free tier is adequate for development).
4. **Cut over** by changing `REDIS_URL` per service. BullMQ state does not need copying: the repeatable reconcile job
   re-registers on worker start, completed/failed records are history. Then rotate/retire the old credential.
5. A separate cache-only database is **not** needed yet; split when cache memory > 50 MB or cache traffic would
   compete with queue/lock traffic (threshold in `REDIS_CAPACITY_PLAN.md`).

## 9. Production facts supplied by the owner (2026-12-20, after the audit)

Read-only output the owner ran on the VPS and the provider console. No values of secrets are recorded.

| Fact | Value |
|---|---|
| Backend container → Redis round trip (50 PINGs) | p50 2.52 ms, p95 3.33 ms, max 3.87 ms |
| Plan | free Essentials: 30 MB, 100 ops/s, 5 GB network per period; Redis 8; no HA, no persistence |
| Usage at the time | 11.8 MB (39.3 %), ≈ 3,400 keys, 43 ops/s snapshot, 616.7 MB network this period |
| Transport / access | recorded in the private audit (S-01); target controls in `REDIS_SECURITY.md` |
| Running services | backend, payment-worker, ws-gateway (healthy, up 2 weeks), eta-worker, notification-worker, outbox-relay, autoheal, nginx, coredash, dashboard, cxsite, partnersite, rider-web |
| Not running | `financial-rule-worker` — not present at all (U-08) |
| `REDIS_URL` set | backend, payment-worker, eta-worker, notification-worker, outbox-relay, ws-gateway |
| `REDIS_URL` not set | coredash, dashboard, cxsite, partnersite, rider-web (resolves F-15) |
| `RECONCILER_LEGACY_TICK_ENABLED` | `true` — the backend tick and the payment-worker job both reconcile (F-12 confirmed; both now share one lock in code) |
