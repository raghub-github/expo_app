# Performance Results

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
