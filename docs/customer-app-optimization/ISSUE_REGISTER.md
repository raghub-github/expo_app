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
| NET-01 | Network | High | Response compression | 02 | Automated tests passed — production check passed (br/gzip live) | gzip/br in the backend (`plugins/responseCompression.ts`, 6 tests); menu 118,707 → 7,671 B |
| PERF-02a | Home feed | High | Store list waits on Mapbox when its cache is cold | 02 | Automated tests passed | 1.2 s budget, air distance for all rows on timeout, 6 h pair cache, parallel batches (12 tests) |
| PERF-02b | Home/menu | High | Sequential REST reads on the store, nearby and menu paths | 02 | Automated tests passed | One SQL read each with REST fallback; shared store lookup; responses verified identical on production data |
| COR-01 | Store list | High | Store list gated on road km instead of the agreed air-distance rule | 02 | Automated tests passed | Air gate restored per the 2026-09-05 rule; sabotage run fails 3 tests |
| PERF-CFG-01 | Store page | Medium | Item-options warm-up burst (8 parallel per device, re-queued on revisits) | 02 | Implemented — Device verification pending | 4 parallel, cached items skipped |
| PERF-POLL-01 | Orders tab | Medium | Orders tab polled the list every 4 s on top of the global order sync | 02 | Implemented — Device verification pending | Own poll pauses while the global sync runs; 8 s otherwise when the list has active orders |
| RND-VG-01 | Rendering | Low | One 400 ms timer per pending lazy section | 02 | Automated tests passed | One shared timer (3 tests, sabotage run fails 2) |
| PERF-SPL-01 | Startup | Low | Unused map-icon encoding at splash exit | 02 | Implemented | Its only reader has no callers |
| DB-01 | Database | High | Database client behaviour under heavy concurrency (pre-existing) | 02 | Automated tests passed — awaiting owner approval to merge and deploy | Query admission gate on branch `fix/db-query-admission-gate`: 16 tests, 8 sabotage runs, read-only production stress up to 200 concurrent queries with 0 errors (reports/DB-01.md) |
| PERF-ETAG-01 | Menu | Medium | Menu version changes on every store status refresh, so the 304 path rarely hits (pre-existing) | 02 | Confirmed | Needs a rule decision (UNRESOLVED_ISSUES) |
| NET-04 | Maps | Medium | Mapbox spend by endpoint | 02 | Not started | Needs Mapbox account statistics |
| RT-01 | Realtime | High | Unfiltered realtime subscriptions and no-op writes | 11 | Not started | |
| PERF-* / RND-* / IMG-* / DSA-* / DB-* | Various | — | Performance, rendering, images, algorithms, database items from the audit | 02–12 | Not started | Tracked per phase in the private register |

Counts at the end of Phase 02: 8 items worked — 5 automated tests passed (NET-01, PERF-02a,
PERF-02b, COR-01, RND-VG-01), 3 implemented without a dedicated test (PERF-CFG-01,
PERF-POLL-01, PERF-SPL-01); 2 pre-existing items confirmed and waiting on owner decisions
(DB-01, PERF-ETAG-01).

Counts at the end of Phase 01: 11 items worked — 7 automated tests passed, 3 implemented
without a dedicated test (SEC-07, PAR-03, OFF-01), 1 blocked on a decision (SEC-06); one
sub-item deferred with justification (store-list limits under SEC-05); 0 fully verified
(device and production evidence pending).
