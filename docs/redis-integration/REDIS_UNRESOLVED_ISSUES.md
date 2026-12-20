# Redis — Unresolved Issues and Decisions

Open items that block a task or need a decision. Security specifics stay in the private audit. "Owner" = the
product owner; "Eng" = can be done without approval.

| Id | Issue | Blocks | Needs | Owner | Notes |
|---|---|---|---|---|---|
| U-01 | Redis plan for production (free plan: 30 MB, 100 ops/s, no HA/persistence) | D6, D7, Redis L2 caching, Waves 4–10 Redis features | plan choice and price (250 MB / 1 GB candidates; Pro for HA) | Owner | pricing must come from the provider console; not estimated here |
| U-02 | Production Redis credential rotation (S-02) | D7 | rotation at cut-over | Owner | details in the private audit |
| U-03 | Two payment reconcile schedulers (backend tick + payment-worker job) | D5 | choose one owner, or keep both | Owner | both now share one lock (code, not deployed), so keeping both is safe; `RECONCILER_LEGACY_TICK_ENABLED=true` in production today |
| U-04 | Real-Redis integration tests | Wave 16 integration suite | a local Redis | Owner | starting a local `redis-server` from this session was refused by the tool's safety check; run `docker compose -f infra/docker/docker-compose.dev.yml up -d redis` (127.0.0.1:6380) or approve starting one |
| U-05 | Local development now refuses remote services | developer workflow | awareness | Owner | outside `NODE_ENV=production` the backend refuses a non-local `DATABASE_URL` and the Redis client a non-local `REDIS_URL`; opt in with `ALLOW_REMOTE_DB_IN_DEV=true` / `REDIS_ALLOW_REMOTE_IN_DEV=true` (also needed by local scripts that use the backend DB pool) |
| U-06 | 52 outbox events never published (D-4) | R12-01 | decide: publish, archive or delete | Owner | |
| U-07 | Rider subscription renewal debit not idempotent across concurrent runs (F-21) | Wave 8 | approve the fix design: period-based reference + unique check | Owner (business rule: renewal timing) | protected today only by the tick lock; never opted into the local fallback |
| U-08 | `financial-rule-worker` not running and not in any deploy workflow | Wave 17 | decide whether it should run | Owner | its role (outbox post-actions, approval reminders) must be understood before starting it; it uses the committed `packages/queue/dist` |
| U-09 | Commission changes made in the dashboard cannot notify the backend (F-19) | full fix | additive migration (version column + trigger) | Owner (migration) | after D4 the staleness bound is 30 s (was up to 5 min) |
| U-10 | Menu tables have no `updated_at` triggers (F-20) | menu version keys (Wave 4) | migration | Owner (migration) | PGlite test prepared before any production run |
| U-11 | Web OTP limiters (dashboard, partnersite, cxsite) have no shared state in production (no `REDIS_URL`) | Wave 9 | decide: central backend OTP limiter endpoint vs give the apps Redis | Owner | today each Next.js process limits on its own |
| U-12 | Network figures disagree (console 616.7 MB this period vs earlier ≈ 4.8 GB/month extrapolation) | capacity plan | console period start date | Owner | |
| U-13 | Device tests (cold start, render, memory) | Wave 13/16 | physical devices or a device farm | Owner | no device results are claimed anywhere |
| U-14 | Staging with Razorpay test keys | Waves 7–8, 16 (financial end-to-end) | staging environment | Owner | no real payments in production testing |
| U-15 | Customer-app product questions: maximum missed-offer discount; reject vs reprice on price change; minimum app version; gzip on the VPS | Waves 7, 13 | decisions | Owner | carried over from the customer-app audit |
| U-16 | BullMQ's own blocking connections are not covered by the worker heartbeat's terminal-state check | — | none (BullMQ reconnects them) | Eng | the heartbeat checks the connection each worker was given |
| U-17 | Route (distance) cache keeps its own memory + DB tiers | Wave 6 | — | Eng | its Redis tier now follows `REDIS_CACHE_ENABLED`; restructuring onto `getOrLoad` planned with Wave 6 tests |
