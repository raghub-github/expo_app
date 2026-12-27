# Redis — Function Coverage

Every server function that touches Redis today (branch `feat/redis-wave2`), what it does with it, and what happens
when Redis is slow or down. Apps (React Native, browser) never connect to Redis.

Outage column: **DB** = falls through to Postgres (correct, slower) · **Skip** = work skipped this interval ·
**Local** = runs under an in-process lock (opted-in idempotent ticks only) · **Mem** = in-memory fallback ·
**Fail** = request fails with a clear error.

## 1. Caches (`getOrLoad`: L1 in-process, Redis L2 only with `REDIS_CACHE_ENABLED=true`)

| Function | File | Key | TTL (L1 / L2) | Invalidation | Outage | Status |
|---|---|---|---|---|---|---|
| `resolveStoreCommission` | `backend/src/modules/commission/commission.resolver.ts` (+ `commission.cache.ts`) | `commission:store:{id}` | 30 s / 5 min, capped at the rule end and the next scheduled rule | `cache_versions(commission)` (0661 triggers, any app) polled every 5 s → `invalidateAll`; money paths (`authoritative: true`: order placement, commission snapshots, server pricing) compare the entry with the database counter on every use | DB | Versioned (Wave 3) |
| `getMenuByStoreId` (full menu, no search) | `backend/src/modules/merchants/merchant.service.ts` (+ `menu-snapshot.cache.ts`) | `menu:snap:{storePk}:{catalogVersion}` | 60 s per store (one version per store, ≤ 500 stores / 32 MB) / Redis only with `MENU_SNAPSHOT_REDIS=true` | new key on every catalog change (0662 triggers + `updated_at`); version read before the rows | DB | Implemented (Wave 4) |
| `getActiveOrdersForStore` | `backend/src/modules/eta/restaurantLoad.ts` | `store_load:{id}` | 20 s / 20 s | TTL only | DB; query failure → 0, not cached | Migrated (Wave 2) |
| `loadActivePreventRulesCached` | `backend/src/modules/prevent-services/preventServices.engine.ts` | `prevent-services:active-v1` | 30 s / 30 s | `invalidatePreventServicesCache` (all admin writes) | DB; missing tables → [], not cached | Migrated (Wave 2) |
| `getRoute` route cache | `backend/src/modules/distance/distance.service.ts` | `cache:distance:{profile}:{points}` | memory 10 min; Redis 10 min only with L2 on; DB table 30 min | TTL | memory → DB table → upstream | Redis tier gated (Wave 2); restructure in Wave 6 |

## 2. Workflow state (legacy `cache*` helpers — not caches; correctness depends on them being shared)

| Function | File | Key | Outage | Notes |
|---|---|---|---|---|
| Force assignment start/state/release | `backend/src/lib/force-assignment.service.ts` | `cache:force_assignment:order:{id}`, `cache:force_assignment:rider:{id}` | start → 503 "temporarily unavailable" (state write is strict); reads → treated as no active force | lock via `withLockOutcome` |
| Dispatch re-alert de-dup | `backend/src/lib/dispatch-offer-realert.ts` | `cache:dispatch:realert:{session}:{wave}:{rider}` (300 s) | re-alert may repeat once | |
| Dispatch retry re-execute flag | `backend/src/lib/order-dispatch.service.ts` | `cache:order_dispatch:retry_reexecute:{sessionId}` | flag lost → normal wave timing | |

## 3. Locks (`withLock` / `withLockOutcome`)

| Lock key | Where | Outage | Why |
|---|---|---|---|
| `tick:store-schedule`, `tick:ranking-metrics`, `tick:prevent-services-expiry`, `tick:rider-location-maintenance` | `backend/src/index.ts` | Local | idempotent housekeeping |
| `tick:payment-reconciler` | `backend/src/lib/payment/reconcile-all.ts` — shared by the backend tick and `POST /v1/internal/payments/reconcile` | Skip | money path; writes are compare-and-set; webhooks keep finalising |
| `tick:rider-subscription-renewal` | `backend/src/index.ts` | Skip | money path (policy). The charge is idempotent per period since F-21 was fixed (wallet row lock + period reference + 0663) |
| `tick:merchant-subscription-renewal` | `backend/src/index.ts` | Skip | money path (policy); the charge is idempotent per billing period (unique `idempotency_key`) |
| `tick:order-dispatch-waves`, `tick:acceptance-timeout`, `tick:order-auto-accept`, `tick:ride-search-timeout`, `tick:parcel-search-timeout` | `backend/src/index.ts` | Skip | not proven concurrency-safe |
| `tick:order-side-effects-reconcile`, `tick:cancellation-auto-block-reconcile`, `tick:rider-tracking-watchdog`, `tick:competitor-snapshots`, `tick:eta-live`, `tick:referral-reward-queue`, `tick:referral-reconcile` | `backend/src/index.ts` | Skip | unchanged behaviour |
| `tick:hot-zone-reconciler` | `backend/src/lib/hot-zones/hot-zone-reconciler.ts` | Skip | |
| `tick:parcel-settlement-reconciler` | `backend/src/lib/postpaid-settlement-reconciler.ts` | Skip | money path |
| `tick:notification-retry`, `tick:notification-reminders`, `tick:notification-scheduler` | `backend/src/modules/notifications/*Poller.ts` | Skip | |
| `tick:ride-online-qr-reconciler` | `backend/src/modules/rides/ride-online-qr-reconciler.ts` | Skip | money path |
| force assignment per order | `backend/src/lib/force-assignment.service.ts` | Fail (503) | |

## 4. Rate limiting

| Function | File | Keys | Outage |
|---|---|---|---|
| `checkAndRecordOtpSend` | `backend/src/modules/auth/otpSendGuard.ts` | legacy `otp:send:*` until `REDIS_KEY_HMAC_SECRET` is set, then `rl:otp:{hmac}:*` (one Lua call) | Mem (per-process limits keep working) |
| OTP guards in dashboard / partnersite / cxsite | each app's own module | `otp:send:*` | Mem — production has no `REDIS_URL` on these apps (U-11) |

## 5. Pub/Sub and realtime

| Function | File | Channel | Outage |
|---|---|---|---|
| `publish*` realtime events | `backend/src/modules/realtime/publish.ts` | `order:*`, `rider:*`, `store:*`, `zone:*`, `config:*` | event dropped; apps' polling covers it |
| Referral config change fan-out | `backend/src/modules/referral/referral.config.service.ts` | `config:referral` | each instance reloads on its TTL |
| Cache invalidation bus | `packages/redis/src/invalidate.ts` | `{prefix}inv` | L1 copies on other instances expire within their TTL (≤ 30 s) |
| ws-gateway fan-out + ticket burn | `services/ws-gateway/src/index.ts` | `PSUBSCRIBE order:* rider:* store:* zone:* config:*`; `ws:ticket-burn:{jti}` | sockets get no events; ticket burn fails closed (connection refused, app retries) |

## 6. Queues (BullMQ on the queue connection, no command deadline)

| Producer / consumer | File | Queue | Outage |
|---|---|---|---|
| Push send enqueue (only when `PUSH_USE_QUEUE=1`) | `backend/src/modules/push/deliverExpoPush.ts` | push send | inline delivery path when the queue is off |
| Payment reconcile (repeatable) + webhook retry | `services/payment-worker/src/index.ts` | payment reconcile / webhook retry | jobs wait; backend tick still reconciles |
| ETA recalculation | `services/eta-worker/src/index.ts` | ETA recalc | |
| Push delivery | `services/notification-worker/src/index.ts` | push send | |
| Outbox events → Redis stream (when Kafka is not configured) | `services/outbox-relay/src/index.ts` | stream `gm.events` | rows stay unpublished and are retried |
| financial-rule-worker | `services/financial-rule-worker/src/index.ts` | (not running — U-08) | — |

## 7. Health and operations

| Function | File | Redis use |
|---|---|---|
| `GET /v1/internal/redis-health` | `backend/src/index.ts` | existing connections' state; `?ping=1` adds one PING (internal token) |
| Worker heartbeat | `packages/queue/src/worker.ts` | none (file); stops when a worker's connection is terminally closed |
| `/metrics` | backend | `redis_commands_total`, `redis_cache_requests_total`, `redis_lock_acquire_total`, `redis_breaker_transitions_total`, `redis_pubsub_published_total` |
