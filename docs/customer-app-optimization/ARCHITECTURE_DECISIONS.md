# Architecture Decisions

## ADR-001 — Trip distance for ride and parcel fares is decided by the server (Phase 01)

**Decision.** Bookings route pickup → stops → drop on the server (`getRoute`, profile
`driving`, shortest alternative across Mapbox `driving-traffic`/`driving`, then OSRM) through
the existing two-layer route cache. Fare km = `max(serverKm, min(appKm, serverKm × 1.3 + 1, 1000))`.

- The app's km can never lower a fare; it is honoured only when slightly longer (rounding,
  route-alternative drift) so honest quotes and bookings agree.
- A cached straight-line estimate is retried once without the cache; if only a straight line
  is available the booking fails with 503 `ROUTE_UNAVAILABLE`.
- Quotes use the same rule. Builds that send stops get the booking cap (shown = charged);
  installed builds that do not send stops see their own longer km (display only — the
  booking, which carries the stops, is verified).
- A quote waits at most 3 s for routing; on timeout it shows the app's km (display only)
  while the route finishes in the background and warms the cache for the booking.
- Rider payout reads the same stored trip km, so customer fare and rider pay stay aligned.

**Alternatives considered.** Signed quote tokens (quote id + HMAC, expiry): stronger binding
between a quote and a booking, but needs storage/expiry handling and an app release before it
helps. Deferred as an optional Phase 09 item — server recomputation plus the existing ±₹2
ride fare check already rejects modified vehicle, coordinates, rules or expiry.

**Evidence.** Production route cache, last 14 days: 114 entries, all Mapbox, none
straight-line (read-only count, 2026-12-19).

## ADR-002 — Checkout offer-unlock adjustments are re-derived, not trusted (Phase 01)

The server recomputes the unlock from its own bill and offer rules and **rejects** a
mismatch (400 `CHECKOUT_OFFER_CHANGED`) instead of silently repricing, so the customer sees
the corrected bill before paying. The stored adjustment carries `serverVerified: true`.

## ADR-003 — One order-placement path (Phase 01)

Food orders are placed only through `POST /v1/orders/pending` (Idempotency-Key) → payment →
finalize. The app's older single-call branches were unreachable and are removed. The older
endpoint stays for already-paid legacy calls only (payment ids are unique in the database),
refuses unpaid creation and logs every use; full retirement (410) follows once the logs show
no use after the next app release (ROLLBACK_PLAN).

Production evidence (read-only counts, last 180 days): 65 food orders via the pending flow,
3 without a pending record, 0 unpaid.

## ADR-004 — Writes are never auto-retried by React Query (Phase 01)

`mutations.retry = false`. A dropped write may already have succeeded, so a blind retry can
duplicate an order, payment, chat message, ticket or email. Writes that are safe to repeat
retry themselves with an idempotency key (create-pending, finalize).

## ADR-005 — Booking error shape (Phase 01)

Intentional rejections: `{ error: <readable message>, message, code }` (the 400/403 schemas
now declare `code`, which the serializer used to strip). Unexpected failures: generic message,
details only in server logs.

## ADR-006 — Public quote limits (Phase 01)

240 requests/min per client IP on ride and parcel quote endpoints (route config on the
existing `@fastify/rate-limit`; internal callers stay allow-listed). The store list is not
limited yet: it is the main home feed, already has a ~550 m / 60 s cell cache, and a limit
needs real traffic numbers to avoid throttling customers behind carrier-grade NAT.

## ADR-007 — Mapbox profiles in parallel (Phase 01)

On a route-cache miss the two Mapbox profiles are requested in parallel and compared in the
same order as before, so the chosen route is identical and latency is one round-trip.

## ADR-008 — Session token storage (Phase 01) — **Pending owner decision**

See UNRESOLVED_ISSUES → SEC-06.
