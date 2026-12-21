# Redis — Unresolved Issues and Decisions

Open items that block a task or need a decision. Security specifics stay in the private audit. "Owner" = the
product owner; "Eng" = can be done without approval.

| Id | Issue | Blocks | Needs | Owner | Notes |
|---|---|---|---|---|---|
| U-01 | Redis plan for production (free plan: 30 MB, 100 ops/s, no HA/persistence) | D6, D7, Redis L2 caching, Waves 4–10 Redis features | plan choice and price (250 MB / 1 GB candidates; Pro for HA) | Owner | pricing must come from the provider console; not estimated here |
| U-02 | Production Redis credential rotation (S-02) | D7 | rotation at cut-over | Owner | details in the private audit |
| U-03 | Two payment reconcile schedulers (backend tick + payment-worker job) | D5 | choose one owner, or keep both | Owner | both now share one lock (code, not deployed), so keeping both is safe; `RECONCILER_LEGACY_TICK_ENABLED=true` in production today |
| U-04 | Real-Redis integration tests | — | — | Resolved 2026-12-21 | owner started the development Redis; suites in `packages/redis/integration` and `packages/queue/integration`, CI in `.github/workflows/integration.yml` |
| U-05 | Local development refuses remote services; developer env files now point at local Docker services | developer workflow | awareness; for scripts that must reach production (approved migrations), load `backend/.env.prod-access.local` deliberately | Owner | the website `.env.local` files (dashboard, partner site, customer site, coredash, rider web) still point at the remote database — isolating them needs a local Supabase stack (auth + REST) or a decision to run them only against staging |
| U-06 | 52 outbox events never published (D-4) | R12-01 | decide: publish, archive or delete | Owner | |
| U-07 | Rider subscription renewal debit not idempotent across concurrent runs (F-21) | Wave 8 | approve the fix design: period-based reference + unique check | Owner (business rule: renewal timing) | protected today only by the tick lock; never opted into the local fallback |
| U-08 | `financial-rule-worker` not running and not in any deploy workflow | Wave 17 | decide whether it should run | Owner | its role (outbox post-actions, approval reminders) must be understood before starting it; it uses the committed `packages/queue/dist` |
| U-09 | Commission change notification (F-19) | production rollout | approval to apply migration 0661 in production | Owner (migration) | implemented and tested locally; without the migration the code keeps the previous behaviour (money paths read the database) |
| U-10 | Menu change tracking (F-20) | production rollout | approval to apply migration 0662 in production | Owner (migration) | implemented and tested locally; without the migration the menu version falls back to `updated_at` only |
| U-11 | Web OTP limiters (dashboard, partnersite, cxsite) have no shared state in production (no `REDIS_URL`) | Wave 9 | decide: central backend OTP limiter endpoint vs give the apps Redis | Owner | today each Next.js process limits on its own |
| U-12 | Network figures disagree (console 616.7 MB this period vs earlier ≈ 4.8 GB/month extrapolation) | capacity plan | console period start date | Owner | |
| U-13 | Device tests (cold start, render, memory) | Wave 13/16 | physical devices or a device farm | Owner | no device results are claimed anywhere |
| U-14 | Staging with Razorpay test keys | Waves 7–8, 16 (financial end-to-end) | staging environment | Owner | no real payments in production testing |
| U-15 | Customer-app product questions: maximum missed-offer discount; reject vs reprice on price change; minimum app version; gzip on the VPS | Waves 7, 13 | decisions | Owner | carried over from the customer-app audit |
| U-16 | BullMQ's own blocking connections are not covered by the worker heartbeat's terminal-state check | — | none (BullMQ reconnects them) | Eng | the heartbeat checks the connection each worker was given |
| U-17 | Route (distance) cache keeps its own memory + DB tiers | Wave 6 | — | Eng | its Redis tier now follows `REDIS_CACHE_ENABLED`; restructuring onto `getOrLoad` planned with Wave 6 tests |
| U-18 | Menu ETag / version do not cover price inputs (F-29): commission, store offers, flash sales (per customer, time-bounded) | correct 304s for prices | choose: (a) add the commission counter + store offer version to the ETag and skip the 304 while a flash sale is active for the store; (b) no 304 for signed-in customers; (c) keep as is (checkout re-prices) | Owner | display only; order placement already re-prices on the server |
| U-19 | Real-PostgreSQL tests cannot run in CI | CI coverage of 0661/0662 tests | a schema fixture for CI that does not publish the production schema in this public repository (e.g. generated per run from migrations, or a private artifact) | Owner | locally they run against the schema-only copy |
| U-20 | Parent-level commission rules (`store_id` NULL, `parent_id` set) are ignored by the resolver | — | confirm whether parent-level rules are meant to apply | Owner (business rule) | pre-existing behaviour, unchanged |
| U-21 | BullMQ delayed jobs are lost if production Redis restarts (no persistence) (F-26) | queue durability | a plan with persistence (part of U-01), or move delayed work to database-driven ticks | Owner | repeatable schedules now self-heal; one-off delayed jobs do not |
| U-22 | Production migrations 0661 and 0662 | Waves 3–4 in production | approval to apply (order: 0661, 0662; both additive, idempotent, with rollback files) | Owner | not applied; dry runs only on the local schema copy |
