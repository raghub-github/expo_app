# Redis — Deployment Plan

**No step of this plan has been executed.** Every step marked **Approval** needs the owner's explicit approval at the
time it runs. Merging to `main` deploys automatically (see §1), so a merge counts as a deployment.

Production state on 2026-12-23 (read-only checks): migrations 0664 (outbox disposition) and 0665 (search functions)
were applied with approval on 2026-12-22, outside this plan; the 52-event suppression procedure that 0664 enables has
**not** been run. Migrations 0661–0663 are not applied. No PR of this program is merged.

## 1. What a merge to `main` deploys

| Paths changed | Workflow | Result |
|---|---|---|
| `backend/**`, `packages/redis/**`, `packages/queue/**`, `packages/logger/**`, … | `backend.yml` | new backend image; rolling replace (two containers overlap ~1 min) |
| `services/{notification,payment,eta}-worker/**`, `services/outbox-relay/**`, `services/ws-gateway/**`, `packages/redis/**`, `packages/queue/**`, … | `workers.yml` | rebuilds and recreates **all five** worker containers |
| `docs/**` only | none (CI checks only) | nothing deployed |

So every Redis code PR redeploys the backend **and** all five workers. Recreating ws-gateway drops open realtime
sockets; the apps reconnect with a new ticket. `financial-rule-worker` is not in either workflow and is not running in
production (U-08).

## 2. Order and gates

| Step | What | Deploys | Gate | Verify after |
|---|---|---|---|---|
| D1 | Merge PR #373 (documents) | nothing | **Approval** (merge) | — |
| D2 | Merge PR #374 (reconciler compare-and-set writes, menu timer expiry, modifier-group `updated_at`) | backend | **Approval** (deploy) | §3 checks; reconcile logs show no errors for 30 min |
| D2b | Merge PR #377 (rider wallet postings under the row lock, renewal once per period, saved charge never reported as failed), then optionally 0663 | backend | **Approval** (deploy, production migration) | `FINANCIAL_RELEASE_PROPOSAL.md` (read-only checks before and after, rollback) |
| D3 | Merge PR #375 (client hardening, lock policy, cache layer, OTP limiter) | backend + 5 workers | **Approval** (deploy) | §3; `GET /v1/internal/redis-health?ping=1` (internal token) shows breaker closed |
| D4 | Merge the `feat/redis-wave2` PR (Waves 0–4 code) | backend + 5 workers | **Approval** (deploy) | §3; worker containers report `healthy` within 3 min; the code works with or without D4a/D4b (missing tables are detected and the previous behaviour is used) |
| D4a | Apply migration `backend/drizzle/0661_cache_versions_commission.sql` in production | database (additive) | **Approval** (production migration) | `SELECT version FROM cache_versions WHERE scope = 'commission'` returns a row; 6 triggers present; `anon`/`authenticated` have no access |
| D4b | Apply migration `backend/drizzle/0662_store_menu_versions.sql` in production | database (additive) | **Approval** (production migration) | 9 `gm_*` triggers on the three menu tables; a test edit on a synthetic item is not possible in production, so check `updated_at` moves on the next real merchant edit |
| D4c | Apply migration `backend/drizzle/0663_rider_subscription_renewal_ref_unique.sql` in production | database (additive index) | **Approval** (production migration) | `wallet_ledger_rider_sub_renew_ref_uidx` present on `wallet_ledger` and its 4 partitions; build is instant (≈ 131 rows) |
| D4d | Run the exact-set suppression of the 52 old outbox events (owner decision A; needs 0664, already applied) | database rows (52, audited) | **Approval** (production data change) | `OUTBOX_REMEDIATION.md` (`backend/scripts/ops/outbox-suppress-legacy-cancel-notices.sql`); aborts unless the set matches exactly; events marked SUPPRESSED, never DELIVERED |
| D5 | Decide one reconcile owner (U-03): set `RECONCILER_LEGACY_TICK_ENABLED=false` **or** keep both (now lock-safe) | env change | **Approval** (env) | `tick_runs_total{tick="payment_reconciler"}` |
| D6 | Enable Redis L2 caching (`REDIS_CACHE_ENABLED=true`) | env change | **Approval**, and only after D7 or proof of headroom | console ops/s stays < 70 % of plan |
| D7 | New Redis databases + cut-over (§4) | infrastructure | **Approval** (paid plan, credentials) | §4 checklist |
| D8 | Customer app build with E-01/E-02 (`apps/customer_app`) | app store build | **Approval** (build and release) | run `npx expo export` first; then on a device: category tabs, merchant page, logout → sign in as another customer |

D3 and D4 can ship as one deploy if preferred (D4 is stacked on D3). D2 is independent.

## 3. Post-deploy checks (every step)

1. GitHub Actions run green; containers `healthy` (`docker compose ps`).
2. Backend `/healthz` 200; `/v1/internal/redis-health` → `breaker: closed`, connections `ready`.
3. `/metrics`: `redis_commands_total{outcome="timeout"}` and `{outcome="breaker_open"}` flat; no new error spikes in
   backend logs (`internal_reconcile_failed`, `pending_payment_reconciler`).
4. Customer app smoke on a test account: open home, a menu, the cart. **No real orders or payments.**
5. Payment worker log shows `reconcile checked=… finalized=…` each interval (a "skipped" response while the
   backend tick holds the lock is normal).

Rollback: `ROLLBACK_PLAN` — redeploy the previous `:sha` image; the code paths added here have kill switches
(`REDIS_CACHE_ENABLED`, `REDIS_LOCK_FALLBACK=none`, `REDIS_COMMAND_TIMEOUT_MS`, `REDIS_CACHE_TIMEOUT_MS`).

## 4. Infrastructure cut-over (D7) — runbook, not yet approved

Pre-conditions: owner chooses the plan (U-01) and approves cost; the production credential is rotated as part of this (U-02).

1. **Create two databases** (Option B in `REDIS_CAPACITY_PLAN.md` §6): `ops` (noeviction, persistence on: BullMQ,
   locks, limiter, workflow state) and `cache` (allkeys-lru, no persistence). Same region as the VPS.
2. **TLS on** for both; clients use `rediss://` with certificate verification (never `rejectUnauthorized:false`).
3. **CIDR allow-list**: the VPS egress address only.
4. **ACL users** (`REDIS_SECURITY.md` §2): disable `default`; create `gm-backend`, `gm-queue`, `gm-ws` (and web users
   only if those apps get Redis). BullMQ needs its scripts, blocking pops, `CLIENT SETNAME`, `INFO`; verify with a
   staging worker before production.
5. **Env** (server-side only, never `EXPO_PUBLIC_*`/`NEXT_PUBLIC_*`): `REDIS_URL` → ops database per service user;
   `REDIS_KEY_PREFIX=gatimitra:prod:v1`; `REDIS_KEY_HMAC_SECRET` set on backend, dashboard, partnersite and cxsite
   **together** (OTP limiter keys switch format at the same time).
6. **Queue drain**: pause the repeatable reconcile job; wait for `active` = 0 on every queue; note `waiting`/`delayed`
   counts. Waiting jobs are re-created by the schedulers (reconcile is repeatable; push sends are best-effort); no job
   data is copied between databases.
7. **Switch**: deploy backend + workers with the new env in one window; old database left untouched for 7 days.
8. **Verify**: §3 plus BullMQ repeatable job present on the new database, OTP send/verify on a test number, lock
   acquire/release counters moving, ws ticket burn works.
9. **Retire**: after 7 days with no errors, rotate/delete the old credential and database (**Approval**, destructive).

## 5. Things this plan never does

No `FLUSHALL`/`FLUSHDB`, no bulk deletes, no `CONFIG SET`, no `KEYS *`/`MONITOR` on production, no production load
tests, no copying production customer data into other environments, no real orders/payments in verification.
