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

Planned DSA work (Phase 12): listing/search ranking, cart diffing, polling consolidation — Not started.
