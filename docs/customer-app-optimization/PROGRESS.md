# Progress Log

## Current position

- **Phase:** 02 merged (#369, `625dbe33`) and backend deployed 2026-12-19; production
  after-numbers recorded (PERFORMANCE_RESULTS); device verification pending (EAS build).
- **Phase 01:** merged (#368, `9794f90f`) and backend deployed 2026-12-19.
- **Next steps:**
  1. Owner: approve merge + deploy of the DB-01 fix (branch `fix/db-query-admission-gate`,
     reports/DB-01.md); decide PERF-ETAG-01 (menu caching rule).
  2. Owner: decide SEC-06 (token storage) — options in UNRESOLVED_ISSUES.
  3. Owner: EAS build of the customer app, then the device checks in
     `apps/customer_app/docs/PERF_VALIDATION_RUNBOOK.md`.
  4. Phase 03.

## Log

### 2026-12-19 — DB-01 fix built and tested

- Branch `fix/db-query-admission-gate` from `main` `48c8dfdf`.
- Query admission gate in the database client, with a priority lane for queries sent from
  inside transactions. Found while testing: the food order placement transaction queries
  the shared client inside its callback.
- 16 new tests (fake Postgres server reproduces the stall without the gate), 8 sabotage runs
  all caught; backend suite 1,798 / 1,798, typecheck clean. Read-only production stress: up to 200 concurrent queries, transactions,
  drizzle, item-options and menu bursts, 0 errors, 0 queue timeouts.
- Not merged, not deployed: waiting on owner approval.

### 2026-12-19 — Phase 00

- Verified repo: `origin/main` = `6abc4683` (audit commit), no newer commits; branch created
  from it. Worktrees: main + one detached follow-up worktree (untouched).
- Recorded versions, test commands and an updated inventory (MASTER_PLAN).
- Created the tracking docs in this folder; extended the device runbook with Phase 01 checks.
- Baseline capture: automated baselines recorded (test counts, bundle size, production
  routing-provider mix); device baselines need a release build on a low-end phone —
  `Device verification pending` (see PERFORMANCE_BASELINE).

### 2026-12-19 — Phase 01

- SEC-01: checkout GatiCash offer-unlock re-derived on the server from the server bill and
  offer rules (strict schema, paise arithmetic, ₹500 cap, fairness rule, ₹1 tolerance);
  mismatches return `CHECKOUT_OFFER_CHANGED` and the app refreshes the bill.
- SEC-02/03: ride and parcel bookings price on the server's own road route via the shared
  route cache; the app's km can only nudge it up within a cap; routing outage → 503
  `ROUTE_UNAVAILABLE` (never a straight-line fare). Quotes use the same rule so the shown
  fare matches the charged fare; installed app versions stay compatible.
- PAR-02: new app builds ask the server never to charge more than the shown parcel fare.
- SEC-04: checkout has a single placement path (pending → payment → finalize); the older
  single-call endpoint refuses unpaid creation and logs any use; writes are never
  auto-retried by React Query.
- SEC-05: per-client limits on public ride/parcel quote endpoints.
- SEC-07: OTP clipboard polling replaced with events.
- ERR-01: booking errors return readable messages with codes; unexpected failures no
  longer return internal details.
- Mapbox profiles fetched in parallel on a route-cache miss (same selection rule).
- Results: backend 1,757/1,757 tests, app 412/412, both typechecks clean, Android bundle
  export OK. See reports/PHASE_01.md.

### 2026-12-19 — Phase 01 re-check (owner asked: check every page, test again, merge)

- Per-screen impact check over all 100 route files (SCREEN_COVERAGE.md).
- Fixed: intercity fare list on the old quote rule; silent saved-address delete failure.
- Re-ran everything: backend 1,757/1,757, app 412/412, typechecks clean, export OK.

### 2026-12-19 — Phase 02

- Measured production before deploy (PERFORMANCE_BASELINE): nearby p95 6.5 s, road list
  p95 4.8 s, menu p95 6.5 s with a 118 KB uncompressed body.
- Backend: compression, SQL reads with REST fallback, shared store lookups, Matrix pair
  cache + time budget, air-distance store gate restored (COR-01).
- App: Orders tab double polling removed, item-options warm-up halved and de-duplicated,
  shared lazy-mount timer, unused splash work removed.
- Found DB-01 (pre-existing database-client issue under heavy concurrency) while
  burst-testing; the menu reads were kept sequential and a fix is proposed separately.
- Per-screen check repeated for all 100 route files (SCREEN_COVERAGE, Phase 02 column).
- Results in reports/PHASE_02.md.
