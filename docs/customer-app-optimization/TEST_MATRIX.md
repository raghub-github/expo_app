# Test Matrix

## Phase 01 — automated (all run 2026-12-19 on Windows, Node 24.5.0)

| Test file | Tests | What it proves | Result |
|---|---|---|---|
| `backend/src/lib/missed-offer-verification.test.ts` | 24 | Strict metadata parsing (old-app payloads, malformed, client "verified" flag dropped); unlock accepted / rejected (unauthorised, excessive, low top-up, ₹1 tolerance, ₹500 cap, unknown/mismatched offer, not locked, no saving, takeaway, unfair, free delivery); GatiCash cap; zero-payable; duplicate determinism | Pass |
| `backend/src/modules/billing/missedOfferLock.test.ts` | 14 | Platform/merchant "locked only by minimum" checks (expiry, usage caps, budget, geo, segment, audience, coupon, item scope, time window); context not mutated | Pass |
| `backend/src/modules/distance/authoritative-trip-distance.test.ts` | 24 | Lower app km ignored; inflated km capped; invalid coordinates; routing throw / straight-line / zero → refuse; cached straight-line retried uncached; stops order + cap; quote = booking; legacy quote; timeout fallback; 503 with no km | Pass |
| `backend/src/modules/rides/ride.placement.distance.test.ts` | 7 | Booking prices the server km; cap; no-km old apps; stops order; outage → 503 and nothing priced; stop without coordinates rejected | Pass |
| `backend/src/modules/parcel/parcelPlacement.distance.test.ts` | 7 | Slab + bill use server km; outage → 503; strict guard refuses over-charge, allows ≤ shown; old apps unaffected; bill failure still guarded | Pass |
| `backend/src/modules/rides/ride.quote.route.test.ts` | 21 | Ride/parcel quote routes price server km, stops order, schema limits, 503, display-only fallback, per-client 429 after 240/min; booking error bodies (readable message, code kept, no internal details, 409 retryable) | Pass |
| `backend/src/modules/orders/order.legacyPost.route.test.ts` | 2 | Older endpoint refuses unpaid creation before any order work; unauthenticated → 401 | Pass |
| `apps/customer_app/lib/queryClient.test.ts` | 2 | Writes never auto-retried; query retry policy unchanged | Pass |

Sabotage runs (rule disabled on a copy, tests must fail, file restored and re-verified):
offer-unlock checks (4 failures), distance cap + straight-line refusal (5 failures), unpaid
refusal (1 failure).

## Suites

| Suite | Before Phase 01 | After Phase 01 |
|---|---|---|
| Backend `npm test` | 1,658 (inferred: 1,696 measured after the first 38 new tests) | 1,757 pass / 0 fail |
| App `npm test` | 410 pass (inferred) | 412 pass / 0 fail |
| Backend typecheck | clean | clean |
| App typecheck | clean | clean |
| Android bundle export | — | OK (12.9 MB) |

## Not covered by automation (device checks — pending)

Checkout pay → order placed; offer-unlock rejection alert and refreshed bill; ride book with
and without stops (shown fare = charged fare); parcel book (shown fare guard); routing outage
message; OTP autofill/clipboard paste on Android and iOS. Steps: runbook §10.

No staging environment exists, so Phase 01 has no integration run against a real database;
placement tests stub the database (the PGlite prod-DDL harness is planned for the Phase 08
billing/placement work). No real payments or orders were created.
