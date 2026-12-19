# Phase 02 — Network latency and request cleanup

Branch `perf/customer-phase02-latency` (from `9794f90f`). Date 2026-12-19.

## Summary

The slowest customer requests were the home feed (nearby stores, store list with road
distance) and the store menu. Their time went to sequential REST round trips, a Mapbox
Matrix call that blocked the response on a cold cache, and uncompressed JSON (the 118 KB
menu went over the wire as-is). This phase:

- compresses API responses (gzip/br) in the backend and adds a `Server-Timing` header;
- reads the store row, the nearby-store box, the nearby RPC, list media and the FSSAI number
  with one SQL query each instead of one or two REST calls, with the REST code kept as a
  fallback (responses verified identical against production data);
- shares one store lookup across a burst of requests for the same store (2 s memo that
  coalesces concurrent lookups);
- gives the road-distance list a time budget: when Mapbox is slow the list is answered with
  air distance for every store (never a mix) and the road result fills the cache for the
  next request; Matrix pairs are cached for 6 h per ~110 m origin cell and batches run in
  parallel;
- restores the agreed store-list rule (COR-01): a store is listed when its **air** distance
  is within its delivery radius; road distance is for display, ETA and fare only;
- app: the Orders tab stops its own 4 s list poll when the global active-order sync is
  running (that sync already refreshes the same list every 8 s and each order's status
  every 4 s); the store page warms item options 4 at a time instead of 8 and skips items
  already cached; pending `ViewportGate`s share one timer; an unused map-icon encoding at
  splash was removed.

## Before / after

Production, measured from a PC in India with curl (method: `bench.sh`, 10 runs, new TLS
connection per run; 10 runs, so p95 ≈ slowest run). After = merge `625dbe33`, ~5 minutes
after deploy. Reused-connection numbers: PERFORMANCE_RESULTS.

| Endpoint | Before p50 / p95 (steady) | After p50 / p95 (steady) | Bytes before → after |
|---|---|---|---|
| Home — nearby stores | 0.36 s / 6.54 s | 0.36 s / 0.50 s | 1,307 → 617 |
| Store list — road | 0.46 s / 4.79 s | 0.40 s / 2.54 s | 10,158 → 1,619 |
| Store list — air | 0.43 s / 0.63 s | 0.41 s / 0.64 s | 10,158 → 1,614 |
| Store menu (118 KB store) | 1.26 s / 6.49 s | 0.50 s / 0.94 s | 118,707 → 7,674 |
| Food home layout (unchanged code) | 0.39 s / 2.57 s | 0.40 s / 0.46 s | 1,349 → 516 |
| Geo services (unchanged code) | 0.42 s / 0.64 s | 0.38 s / 1.83 s (one slow run) | 373 → 373 |

Local A/B (same machine, same production data, old code vs new code, in-process requests;
network to the database is slower than from the server, so only the direction is
meaningful):

| Endpoint | Old cold p50 | New cold p50 | Wire size old → new (gzip) |
|---|---|---|---|
| Nearby stores | 0.69 s | 0.39 s | 1,303 → 560 B |
| Store list — road | 4.03 s | 1.52 s | 10,157 → 1,646 B |
| Store list — air | 1.41 s | 0.96 s | 10,158 → 1,631 B |
| Store menu (118 KB) | 8.24 s | 1.99 s | 118,707 → 7,671 B |
| Store menu (41 KB) | 3.76 s | 1.37 s | 41,270 → 4,679 B |

The menu timings above were taken before the menu's database reads were made sequential
again (see "Changed during testing"); the burst test below is the current code.

Burst test (10 concurrent requests, same process, old vs current code):

| Burst | Old | New |
|---|---|---|
| Store menu ×10, 3 rounds | 6.8 s, 4.6 s (round 3 not reached¹) | 6.6 s, 3.9 s, 5.5 s |
| Nearby stores ×10, 3 rounds | 4.6 s, 1.0 s, 1.1 s | 4.0 s, 1.6 s, 1.0 s |
| Store list road ×6 | 3.3 s | 2.6 s, 1.7 s |
| Item options ×10 | 2.5 s, then did not finish | 3.5 s, 1.8 s, then did not finish |

¹ The old run stopped at the unfinished item-options burst (DB-01, pre-existing).

Device metrics (TTI, frames, battery): Not measured — need an EAS build (owner).

## Changed during testing

- Running the menu's pricing reads (commission, offers, flash sales) and the route's six
  store reads in parallel made burst tests slower and less reliable than the old code. The
  cause is a pre-existing database-client issue under heavy concurrency (DB-01; the old
  item-options endpoint shows it too). These reads are sequential again, as in the old
  code; the item-options flash-sale read stays after the parallel group.
- The menu categories read stays on the REST API (as before) so the categories + items pair
  holds one pool connection, not two.

## Testing

| Check | Result |
|---|---|
| Backend `npm test` | 1,782 / 1,782 pass (final run; one unrelated load-sensitive test failed once in an earlier run and passes alone — TEST_MATRIX) |
| Backend typecheck | Clean |
| App `npm test` | 415 / 415 pass |
| App typecheck | Clean |
| Android bundle export | OK (12.9 MB Hermes bytecode) |
| New tests | compression (6), store SQL helpers (7), Matrix batching/cache/budget (7), road-list fallback + air gate (5), ViewportGate shared timer (3) |
| Sabotage runs | Air gate + uniform fallback removed → 3 failures; sequential Matrix batches → 1 failure; one timer per gate → 2 failures |
| Response parity (production data) | Store detail 14/14, nearby box 6/6, nearby RPC 9/9, media, categories identical; route-level old vs new: 34/36 identical, the 2 menus differ only in `menuVersion`/`etag` (a status refresh between the two calls bumps the store row — see PERF-ETAG-01) |
| Production (read-only) | 10 parallel item-options requests: all 200 in ~1.2 s cold, ~0.5 s warm |

Testing note: the menu route refreshes the store's live status (the same refresh the
server runs every 30 s), so local runs of that route against production also refresh the
tested stores' live-status columns. No order, payment or menu data is written. Future local
runs must not mount that route against production.

## Risk

- Compression: clients that do not send `Accept-Encoding` get identity responses; no app
  sets the header by hand (OkHttp/NSURLSession add and decode it transparently). Bodies
  under 1 KB, binary types, HEAD, 204/304 are not compressed. Failure → original body.
- SQL reads: REST fallback on any error; timestamp/number shapes normalised and verified.
- Road list: a cold first request can show air distance; the next one shows road.
- App changes need an EAS build; older builds keep working with the new backend.

## Completion decision

Merged (#369, `625dbe33`) and deployed 2026-12-19; production check passed (compression,
Server-Timing, numbers above). Device verification pending (EAS build). DB-01 and PERF-ETAG-01 are open and need owner approval
for their fixes (they change shared database behaviour and menu caching).
