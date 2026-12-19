# DSA Analysis

| Area | Structure / algorithm | Complexity | Phase | Notes |
|---|---|---|---|---|
| Route cache (`getRoute`) | Two-layer cache: bounded in-process map (2,000 entries) + Redis, then DB cache for 2-point routes; key = profile + points rounded to 4 dp (~11 m) | O(1) lookup | existing | Quote warms the cache; booking for the same trip is a hit |
| Fare km choice (`chooseFareKm`) | Pure clamp `max(s, min(c, s·1.3+1, 1000))` | O(1) | 01 | Deterministic: identical inputs → identical km (concurrency-safe) |
| Mapbox profile selection | Fetch k profiles in parallel, linear scan in fixed order | O(k), k ≤ 2 | 01 | Same result as the sequential loop; latency max instead of sum |
| Quote routing budget | `Promise.race` with a 3 s timer | O(1) | 01 | Background completion still fills the cache |
| Offer-unlock verification | Single probe of one offer in the server offer list; paise integer arithmetic | O(n) over checkout offers (n small) | 01 | No floating-point money comparisons |
| Missed-offer menu tokens | Item id repeated by quantity, capped at 200 per line | O(Σ min(qty, 200)) | 01 | Bounds work for absurd quantities |
| Per-IP rate limit | Fixed window counter (`@fastify/rate-limit`) | O(1) | 01 | 240/min on quote routes |
| Matrix pair cache | LRU `Map` (insertion order, 20,000 entries, 6 h TTL); key = profile + origin rounded to 3 dp (~110 m) + destination 5 dp | O(1) get/set | 02 | Store list hits the cache for nearby customers; only missing pairs go to Mapbox |
| Matrix batching | Destinations split into batches of 24, run with `Promise.all`; optional `Promise.race` budget | O(n) work, latency ≈ one batch | 02 | Late batches still fill the cache |
| Store lookup memo | `Map<id, {at, promise}>`, 2 s TTL, coalesces in-flight lookups, prunes past 500 | O(1) | 02 | One database read per store per burst |
| Lazy-mount gates | `Set` of pending checks + one interval; interval stops when the set is empty | O(k) per tick, one timer | 02 | Replaces k timers |
| Item-options warm-up | Filter cached ids first, then a 4-worker queue | O(n) | 02 | No requests for items already in memory |

Planned DSA work (Phase 12): listing/search ranking, cart diffing, polling consolidation — Not started.
