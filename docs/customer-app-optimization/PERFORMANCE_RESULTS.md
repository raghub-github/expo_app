# Performance Results

## DB-01 — query admission gate (branch, not deployed)

Read-only bursts against the production database from a local machine (pool 16):
- Before: 40 concurrent queries → 24 still waiting after 20 s; item-options × 20 → 15 done.
- After: 40 → 0.95 s; 200 → 4.2–4.3 s; item-options × 20 → 1.8–2.3 s; 0 errors.

Full table: reports/DB-01.md. Production request latency after deploy: not measured yet.

## Phase 02

Production after deploy (merge `625dbe33`, 2026-12-19 14:53Z, ~5 min after deploy; same
`bench.sh` method and machine as the baseline: 10 runs, new TLS connection per run; with 10
runs p95 is effectively the slowest run, so tails are indicative):

| Endpoint | Before p50 / p95 | After p50 / p95 | Reused conn. before → after (p50 / p95) | Wire bytes before → after |
|---|---|---|---|---|
| Home — nearby stores | 0.36 / 6.54 s | 0.36 / 0.50 s | 0.10 / 0.20 → 0.10 / 0.12 s | 1,307 → 617 (gzip) |
| Store list — road | 0.46 / 4.79 s | 0.40 / 2.54 s | 0.22 / 2.98 → 0.16 / 0.20 s | 10,158 → 1,619 |
| Store list — air | 0.43 / 0.63 s | 0.41 / 0.64 s | 0.21 / 0.55 → 0.21 / 0.40 s | 10,158 → 1,614 |
| Store menu (GMMC1030) | 1.26 / 6.49 s | 0.50 / 0.94 s | 0.78 / 3.00 → 0.24 / 0.28 s | 118,707 → 7,674 |
| Food home layout (code unchanged) | 0.39 / 2.57 s | 0.40 / 0.46 s | 0.15 / 0.31 → 0.15 / 0.17 s | 1,349 → 516 |
| Geo services (code unchanged) | 0.42 / 0.64 s | 0.38 / 1.83 s¹ | 0.16 / 0.29 → 0.16 / 0.17 s | 373 → 373 (below 1 KB) |

¹ One slow run out of 10 (new-connection setup); the reused-connection numbers are unchanged.

Right after the deploy (cold caches): nearby p95 11.94 → 2.95 s, road list p95 8.33 → 4.66 s.
Live check: responses carry `content-encoding: br`/`gzip` when asked, `Vary: Accept-Encoding`
and `server-timing: app;dur=…`; requests without `Accept-Encoding` get the plain body.
The nearby response is 7 stores now vs. the morning baseline; the store list (air) also has 7
stores within 10 km, and old vs new code returned identical lists at the same moment.

Local A/B and burst tests: reports/PHASE_02.md.

| Change | Expected effect | Measured? |
|---|---|---|
| Compression | Menu 118,707 → 7,671 B; list 10,158 → ~1,650 B | Measured in production (table above) |
| SQL reads + shared store lookup | Fewer round trips on nearby/list/menu | Measured locally (A/B in the report) |
| Matrix budget + pair cache | Road list no longer waits on a cold Mapbox call | Measured locally (4.03 → 1.52 s cold p50) |
| Orders tab polling | One list request every 8 s instead of 4 s + 8 s while an order is active | Not measured on device (derived from the poll intervals) |
| Item-options warm-up | ≤4 parallel requests per store open, none for cached items | Not measured on device |

## Phase 01

Phase 01 is a correctness and safety phase. Expected performance effects and their
measurement status:

| Change | Expected effect | Measured? |
|---|---|---|
| Mapbox profiles fetched in parallel on a route-cache miss | One Mapbox round-trip instead of two for uncached routes | Not measured (needs production timing logs: `routeMs` in `[ride-quote-batch] route` is logged outside production only) |
| Ride/parcel quotes route on the server | +1 route lookup per new trip (cache hit afterwards; booking reuses it) | Not measured |
| OTP clipboard polling removed | ~110 fewer clipboard reads per OTP screen visit; no repeated system paste notices | Not measured on device (count derived from the 0.8 s × 90 s loop that was removed) |
| Writes no longer auto-retried | Fewer duplicate requests on flaky networks | Not measured |
| Android bundle size | 12.9 MB after Phase 01 | Measured (no separate before value) |

Device measurements: `Device verification pending`.
