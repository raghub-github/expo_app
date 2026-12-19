# Changelog

## DB-01 — database query admission gate (branch `fix/db-query-admission-gate`)

### Backend
- The shared database client admits at most pool size − 1 queries and transactions at once.
  The rest wait in arrival order for up to 20 s, then get the existing 503 "Database is
  busy". A queue timeout is not retried.
- A query sent on the shared client from inside a transaction goes ahead of the queue and
  may use one spare connection, so transactions always finish.
- New settings: `DATABASE_QUERY_GATE` (default on; `off` disables),
  `DATABASE_QUERY_QUEUE_TIMEOUT_MS` (default 20,000).
- No API, response, schema or app changes.

## Phase 02 — network latency and request cleanup (branch `perf/customer-phase02-latency`)

### Backend
- Response compression (br/gzip, ≥1 KB, JSON/text/SVG only) and a `Server-Timing` header.
- Store row, nearby box, nearby RPC, list media and FSSAI number read with one SQL query each;
  REST code kept as the fallback. Same response shapes (numbers, timestamps) as before.
- Store lookups shared for 2 s across concurrent requests for the same store (menu, menu
  version, live status, item options).
- Mapbox Matrix: parallel batches of 24, 6 h pair cache per ~110 m origin cell, optional time
  budget (store list: 1.2 s) that answers with air distance for every row and fills the cache
  in the background.
- Store list: visibility uses air distance within the delivery radius (agreed rule, COR-01);
  road distance is display/ETA only. Lists with any failed Mapbox row cache for 5 s, not 60 s.
- Menu: redundant commission lookup removed; reads stay sequential (see DB-01).

### Customer app
- Orders tab: own list poll pauses while the global active-order sync runs.
- Store page / checkout: item options warmed 4 at a time; cached items skipped.
- `ViewportGate`: one shared timer for all pending sections.
- Splash: removed an unused map-icon encoding.

## Phase 01 — server authority and safety (branch `fix/customer-phase01-server-authority`)

### Backend
- Checkout: strict validation of checkout financial metadata; the GatiCash offer-unlock
  adjustment is re-derived from the server bill and offer rules; mismatches return
  `CHECKOUT_OFFER_CHANGED`. Server-verified unlocks of platform offers are recorded against
  offer usage. GatiCash applied is capped at the payable amount.
- New `distance/authoritative-trip-distance.ts`: server-routed trip km for ride and parcel
  bookings and quotes; `ROUTE_UNAVAILABLE` (503) instead of straight-line fares.
- Ride booking: fare, bill and stored trip km (rider pay) use the server route; stops are
  validated before routing; `tripKm` no longer required.
- Ride quotes: optional `stops`, optional `tripKm`, 503 when unroutable without app km,
  240/min per client.
- Parcel booking: server-routed km; opt-in `strictFareCheck`; offer discount recorded from
  the server bill only.
- Parcel quotes: optional drop point → server-routed km; 240/min per client.
- Booking errors: readable `error` + `code` (schemas now keep `code`); unexpected failures
  return a generic message (details in server logs).
- Older `POST /v1/orders`: refuses unpaid creation; logs use.
- Distance service: Mapbox profiles requested in parallel (same route selection).

### Customer app
- Checkout: single placement path; the unreachable older branches now open the payment
  picker / show a "confirming payment" message instead of placing a separate order; flash-sale
  error message moved to the current flow; offer-unlock rejection refreshes the bill.
- React Query: writes are never auto-retried.
- Ride book: quotes send the trip's stops. Parcel book: quotes send the drop point; booking
  opts in to the shown-fare guard.
- Intercity fare list: quotes send `stops: []` so the listed fares follow the same route rule
  as the booking (re-check, 2026-12-19).
- Saved addresses: a failed delete now shows an alert (writes are no longer auto-retried, so a
  silent failure was possible) (re-check, 2026-12-19).
- OTP: clipboard checked on change / app foreground (and once on open on Android), not every 0.8 s.
- Removed the unused `orderService.createOrder`.

### Tests
- +99 backend tests across 7 new files (suite 1,658 inferred → 1,757), +2 app tests (see TEST_MATRIX).

### Not changed
- No database migrations; no production data writes; no deploys.
