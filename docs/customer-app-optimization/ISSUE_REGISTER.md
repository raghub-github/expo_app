# Issue Register

IDs match the private audit. Security items are described neutrally until their fixes
are deployed; the private audit holds the detail.

| ID | Area | Severity | Title (neutral) | Phase | Status | Evidence / notes |
|---|---|---|---|---|---|---|
| SEC-01 | Checkout | Critical | Server-side verification of the "unlock an offer with GatiCash" checkout adjustment | 01 | Automated tests passed — Device verification pending | 38 unit tests + sabotage run; placement now re-derives the adjustment from the server bill |
| SEC-02 | Ride | Critical | Ride fare and rider pay computed from the server's own road route | 01 | Automated tests passed — Device verification pending | `authoritative-trip-distance.test.ts` (24), `ride.placement.distance.test.ts` (7), route tests |
| SEC-03 | Parcel | Critical | Parcel fare and rider pay computed from the server's own road route | 01 | Automated tests passed — Device verification pending | `parcelPlacement.distance.test.ts` (7), route tests |
| SEC-04 | Checkout | High | One order-placement path; no automatic retries of writes | 01 | Automated tests passed — Device verification pending | App path removed; older endpoint refuses unpaid creation and logs use; retirement plan in ROLLBACK_PLAN |
| SEC-05 | Quotes | Medium | Per-client limits on public fare-quote endpoints | 01 | Automated tests passed (quotes) · Deferred with justification (store list) | 240/min/IP on ride + parcel quotes; store list needs traffic data first |
| SEC-06 | Auth | Medium | Session token storage location on the device | 01 | Blocked | Needs an owner decision (startup speed vs at-rest exposure) — see UNRESOLVED_ISSUES |
| SEC-07 | Auth | Low | OTP screen clipboard polling | 01 | Implemented — Device verification pending | Replaced 0.8 s polling with change/foreground events |
| PAR-02 | Parcel | High | Shown parcel fare vs charged fare | 01 | Automated tests passed — Device verification pending | New app builds opt in to a server-side "never charge more than shown" guard |
| PAR-03 | Parcel | Medium | Recorded offer discount when the bill pipeline fails | 01 | Implemented | Records ₹0 (the discount actually applied); no dedicated test — covered by review and the full suite |
| ERR-01 | Ride/Parcel | Medium | Booking error responses (readable message, code kept, no internal details) | 01 | Automated tests passed | `ride.quote.route.test.ts` booking section |
| OFF-01 | Offers | Medium | GatiCash-unlocked platform offers count toward usage limits | 01 | Implemented | Recorded at placement (savepoint, failure logged) for server-verified unlocks; needs a PGlite placement test (Phase 08) |
| OFF-02 | Offers | Low | Concurrent pending checkouts can both pass an offer usage gate | 05/08 | Confirmed | Same semantics as existing offers; residual |
| OFF-03 | Offers | Low | Display-only waiver flag accepted by the bill preview endpoint | 08 | Confirmed | Not used by placement (display only) |
| NET-01 | Network | High | Response compression at the edge | 02 | Not started | |
| NET-04 | Maps | Medium | Mapbox spend by endpoint | 02 | Not started | Needs Mapbox account statistics |
| RT-01 | Realtime | High | Unfiltered realtime subscriptions and no-op writes | 11 | Not started | |
| PERF-* / RND-* / IMG-* / DSA-* / DB-* | Various | — | Performance, rendering, images, algorithms, database items from the audit | 02–12 | Not started | Tracked per phase in the private register |

Counts at the end of Phase 01: 11 items worked — 7 automated tests passed, 3 implemented
without a dedicated test (SEC-07, PAR-03, OFF-01), 1 blocked on a decision (SEC-06); one
sub-item deferred with justification (store-list limits under SEC-05); 0 fully verified
(device and production evidence pending).
