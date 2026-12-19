# Performance Baseline

Only measured values are recorded. Anything not measured says so.

## Measured (2026-12-19)

| Metric | Value | How | Commit |
|---|---|---|---|
| Backend automated tests | 1,696 pass / 0 fail | `npm test` (backend) | `6abc4683` + SEC-01 work |
| Customer app automated tests | 410 pass / 0 fail (52 files) | `npm test` (app) | `6abc4683` |
| Android JS bundle (Hermes bytecode) | 12.9 MB | `npx expo export --platform android` | Phase 01 working tree¹ |
| Production route cache provider mix, 14 days | 114 Mapbox / 0 OSRM / 0 straight-line | read-only count on `route_distance_cache` | production |
| Food orders by placement path, 180 days | 65 pending-flow / 3 without a pending record / 0 unpaid | read-only count | production |

¹ Phase 01 changes add a few small functions; the audit-commit bundle was not exported separately.

The 410 app-test figure is the audit-commit count inferred from the Phase 01 run
(412 = 410 + 2 new tests); it was not run separately at `6abc4683`.

## Not measured yet (needs a release build on a low-end Android phone)

| Metric | Status |
|---|---|
| Cold start to first interactive home (TTI) | Not measured |
| JS thread % during home / listing scroll | Not measured |
| Frames under 16.6 ms (home, listing, checkout) | Not measured |
| Heap growth over the 20-loop navigation | Not measured |
| Requests/min with an active order (foreground, screen off) | Not measured |
| Ride/parcel quote latency (p50/p95) | Not measured |
| Checkout tap → payment sheet time | Not measured |
| 30-minute battery drain and skin temperature | Not measured |

Procedure: `apps/customer_app/docs/PERF_VALIDATION_RUNBOOK.md` §0–§8 (baseline on the old
build first, then the new build) and §10 for Phase 01 functional checks.

## Production API timings before Phase 02 (2026-12-19, commit `9794f90f`)

curl from a PC in India, 10 runs per endpoint, new TLS connection per run ("steady" =
four minutes after deploy). `bench.sh` method; store menu = GMMC1030 (largest menu).

| Endpoint | p50 | p95 | Reused-connection p50 / p95 | Bytes (encoding) |
|---|---|---|---|---|
| Home — nearby stores | 0.36 s | 6.54 s | 0.10 / 0.20 s | 1,307 (identity) |
| Store list — road | 0.46 s | 4.79 s | 0.22 / 2.98 s | 10,158 (identity) |
| Store list — air | 0.43 s | 0.63 s | 0.21 / 0.55 s | 10,158 (identity) |
| Store menu | 1.26 s | 6.49 s | 0.78 / 3.00 s | 118,707 (identity) |
| Food home layout | 0.39 s | 2.57 s | 0.15 / 0.31 s | 1,349 (identity) |
| Geo services | 0.42 s | 0.64 s | 0.16 / 0.29 s | 373 (identity) |

Right after a deploy (cold caches) nearby p95 was 11.94 s and road list p95 8.33 s.
