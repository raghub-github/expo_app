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

## Phase 02 — automated (2026-12-19, Windows, Node 24.5.0)

| Test file | Tests | What it proves | Result |
|---|---|---|---|
| `backend/src/plugins/responseCompression.test.ts` | 6 | br/gzip choice incl. q=0 and `*`; small, binary, HEAD and already-encoded bodies untouched; `Vary` + `Server-Timing` | Pass |
| `backend/src/modules/merchants/merchant-store-sql.test.ts` | 7 | SQL rows shaped like the REST JSON (numbers, timestamps); store lookups coalesced; failures not remembered; column list validated | Pass |
| `backend/src/modules/distance/matrixDistances.test.ts` | 7 | Parallel batches of 24 (counted in flight); pair cache per cell; only missing pairs fetched; no cache unless asked; budget + background fill; failures not cached; old contract | Pass |
| `backend/src/modules/merchants/merchant.listRoad.test.ts` | 5 | Road km when Mapbox answers in time; slow → air for every row, then road from cache; partial → air; air-distance gate | Pass |
| `apps/customer_app/components/ViewportGate.test.tsx` | 3 | One shared timer for many pending gates; mounts on scroll-in; timer released on mount/unmount; eager gates never subscribe | Pass |

Sabotage runs: air gate + uniform fallback removed (3 failures); Matrix batches run one at
a time (1 failure); one timer per gate (2 failures). Files restored from backup copies and
re-verified.

Parity on production data (read-only): store detail 14/14, nearby box 6/6, nearby RPC 9/9,
media and categories identical; route-level old vs new 34/36 identical (2 menus differ only
in `menuVersion`/`etag`, see PERF-ETAG-01).

## DB-01 — automated (2026-12-19, Windows, Node 24.5.0)

| Test file | Tests | What it proves | Result |
|---|---|---|---|
| `backend/src/lib/db/query-gate.test.ts` | 16 | Gate limit, arrival order, idempotent release, timeouts, priority lane + headroom; real postgres.js against a fake Postgres server: stall reproduced without the gate, none with it, nothing sent to a busy connection, fragments/helpers, error and rollback free the slot, queue timeout, drizzle, transactions querying the shared client | Pass |

Sabotage runs on the final code (8, all caught): not gated (4 failures), no release on error
(1), `begin` without slot (1), limit +1 (7), no transaction context (2), headroom ignored
(3), normal queries in headroom (1), async hand-off (1). Restored from backup copies, hash
checked.

Read-only production stress (gated client, local pool 16): reports/DB-01.md — 0 errors,
0 queue timeouts.

## Suites

| Suite | Before Phase 01 | After Phase 01 | After Phase 02 | DB-01 branch |
|---|---|---|---|---|
| Backend `npm test` | 1,658 (inferred: 1,696 measured after the first 38 new tests) | 1,757 pass / 0 fail | 1,782 pass / 0 fail (final run; see note) | 1,798 pass / 0 fail |
| App `npm test` | 410 pass (inferred) | 412 pass / 0 fail | 415 pass / 0 fail | not affected (no app change) |
| Backend typecheck | clean | clean | clean | clean |
| App typecheck | clean | clean | clean | not affected |
| Android bundle export | — | OK (12.9 MB) | OK (12.9 MB) | not affected |

Note (Phase 02 backend suite): the final run passed 1,782 / 1,782. One unrelated,
load-sensitive test (`rider-account-restrictions.wallet-floor.test.ts`, waits a fixed two
event-loop ticks for a background step) failed once under full-suite load and passed 3/3
when run alone; the Matrix batching test was changed from a wall-clock bound to an
in-flight count after a similar load flake.

## Not covered by automation (device checks — pending)

Checkout pay → order placed; offer-unlock rejection alert and refreshed bill; ride book with
and without stops (shown fare = charged fare); parcel book (shown fare guard); routing outage
message; OTP autofill/clipboard paste on Android and iOS. Steps: runbook §10.

No staging environment exists, so Phase 01 has no integration run against a real database;
placement tests stub the database (the PGlite prod-DDL harness is planned for the Phase 08
billing/placement work). No real payments or orders were created.
