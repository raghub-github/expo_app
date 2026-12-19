# Performance Results

## Phase 02

Production after-deploy numbers: recorded after the merge (same `bench.sh` method as the
baseline). Local A/B and burst tests: reports/PHASE_02.md.

| Change | Expected effect | Measured? |
|---|---|---|
| Compression | Menu 118,707 → 7,671 B; list 10,158 → ~1,650 B | Measured locally; production after deploy |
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
