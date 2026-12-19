# Phase 01 Completion Report — Server authority and safety

## Summary
Money and distance for food checkout adjustments, rides and parcels are now decided on the
server; checkout has one placement path; writes are not auto-retried; public quotes are
rate limited; booking errors are readable and do not leak internals; OTP clipboard polling is
gone. One item (SEC-06, token storage) needs an owner decision.

## Technical comparison

| Area | Before | After | Measured? |
|---|---|---|---|
| Checkout offer-unlock adjustment | Taken from the app | Re-derived from the server bill; mismatch → refresh | Tests |
| Ride/parcel fare km and rider pay km | App-reported km (straight line when the app's route failed) | Server road route; app km can only add ≤ 30 % + 1 km | Tests |
| Routing outage | Straight-line fare | Booking refused with "try again" (503) | Tests |
| Shown vs charged fare | Ride ±₹2 check; parcel none | Ride unchanged; parcel guard for new builds | Tests |
| Order placement paths in the app | 2 (one unreachable) | 1 | Typecheck |
| Auto-retry of writes | Up to 2 retries on 503/network | None (idempotent writes retry themselves) | Test |
| Public quote endpoints | Global limit only (1,200/min/IP) | 240/min/IP per quote route | Test |
| Mapbox round-trips on a route-cache miss | 2 sequential | 2 parallel | Not measured |
| OTP clipboard reads per screen visit | ~110 (0.8 s × 90 s) | Event-driven (a few) | Not measured on device |
| Backend tests | 1,658 (inferred) | 1,757 | Measured |
| App tests | 410 (inferred) | 412 | Measured |

## Testing report
- New: 99 backend tests in 7 files, 2 app tests; three sabotage runs proved the key checks fail
  when the rule is removed.
- Full suites: backend 1,757/1,757, app 412/412; both typechecks clean; Android bundle export OK.
- Not done: device checks (runbook §10), integration against a real database, production
  verification after deploy.

## Re-check before merge (2026-12-19)

- **Every route file checked:** the import graph of all 100 route files (86 screens + 14
  layout/entry files) was walked; every screen that can reach code or endpoints changed in
  this phase was reviewed. Results per screen are in SCREEN_COVERAGE.md.
- **Found and fixed:**
  - Intercity fare list still used the older quote rule; it now sends `stops: []`.
  - Saved-addresses delete had no error handler; before this phase a network drop was
    retried, now it would have failed silently. It now shows an alert. The other 12 write
    actions in the app already surface errors.
- **Confirmed, no change needed:**
  - The remaining client-side retries of money writes (create pending order, finalize,
    wallet finalize) reuse one idempotency key / pending id, so they cannot double-charge.
  - Parcel placement retries only after a 409 id conflict, when nothing was created.
  - Ride and parcel error screens show the server's message and send the user back to
    booking for a fresh quote.
  - The server-only offer probe never appears in HTTP requests or responses.
  - No other client (rider, merchant, websites, dashboards) calls a changed endpoint.
- **Results after the fixes:** backend typecheck clean, 1,757/1,757 tests; app typecheck
  clean, 412/412 tests; Android bundle export OK (12.9 MB).

## Risk report

| Risk | Likelihood | Mitigation |
|---|---|---|
| Mapbox and OSRM both unavailable → ride/parcel bookings refused | Low (14-day cache: 100 % Mapbox) | "Try again" message; backend rollback if prolonged (ROLLBACK_PLAN) |
| App route and server route differ > 30 % + 1 km → ride FARE_MISMATCH | Low | Quotes use the same rule, so the shown fare already reflects the server route |
| Old parcel builds: charged total can differ from the shown fare | Medium (old builds only) | Real total shown after booking; new builds guarded |
| Extra Mapbox calls from server-routed quotes | Medium | Shared route cache; booking reuses the quote's route; per-IP limit |
| Rate limit throttling customers behind shared IPs | Low | 240/min/IP is far above one customer's quote rate |
| Older order endpoint used by an unknown client | Very low (0 unpaid orders in 180 days) | Refusal is readable; use is logged |

## Completion decision
**Automated tests passed — Device verification pending.** SEC-06 **Blocked** on an owner
decision. Not deployed. Next: PR review and merge approval, backend deploy, EAS build,
runbook §10, then Phase 02.
