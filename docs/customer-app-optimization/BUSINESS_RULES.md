# Business Rules (as implemented)

Rules the code enforces, with their source. "Approved" = an existing documented rule;
"New behaviour" = introduced by this programme and listed for owner review.

| Rule | Where | Status |
|---|---|---|
| Ride/parcel fare distance = shortest road route (pickup → stops → drop) | `distance/authoritative-trip-distance.ts`, `distance.service.ts` `pickBestRoute` | Approved (fare = shortest route), now enforced on the server |
| App-reported km may raise the fare by at most ×1.3 + 1 km over the server route; never lowers it | `chooseFareKm` | New behaviour (Phase 01) |
| No straight-line fares: routing outage → booking refused with "try again" (503) | `resolveAuthoritativeTripKm` | New behaviour (Phase 01) — matches the programme brief |
| Ride: booking refused if the server fare differs from the shown fare by more than ₹2 | `ride.placement.service.ts` `FARE_MISMATCH` | Approved (unchanged) |
| Parcel (new app builds): booking refused if the charge exceeds the shown fare by more than ₹2; lower is allowed (offers) | `parcelChargeExceedsShownFare` | New behaviour (Phase 01) |
| Parcel: recorded offer discount = the discount the server bill applied (₹0 if the bill pipeline failed) | `parcelPlacement.service.ts` | New behaviour (Phase 01) |
| GatiCash offer unlock: wallet top-up = shortfall rounded up, max ₹500 | `missed-offer-verification.ts` | Approved (same as the app's rule) |
| GatiCash offer unlock fairness: saving ≥ top-up, or top-up − saving ≤ ₹20 | same | Approved (same as the app) |
| GatiCash offer unlock tolerance: ₹1 between app and server values | same | New behaviour (Phase 01) |
| Merchant precision offers cannot be unlocked with GatiCash; delivery-only offers not for takeaway | same | Approved (same as the app) |
| GatiCash-unlocked platform offers count toward the offer's usage limits | `order.placement.service.ts` | New behaviour (Phase 01) — previously not counted |
| Rider payout uses the same stored trip km as the customer fare | `rider-order-distance-snapshot.ts` (reads `orders_core.distance_km`) | Approved (unchanged) |
| Food orders require payment through pending → finalize | `order.routes.ts`, checkout | Approved; older endpoint now refuses unpaid creation |
| Store list visibility = AIR distance ≤ min(15 km, store delivery radius); road distance is for display, ETA and fare only | `merchant.routes.ts` `listRowServiceabilityKm` | Approved (2026-09-05); restored in Phase 02 after the list had started gating on road km (COR-01) |
| Store list on a slow Mapbox call: all rows show air distance (never mixed); road distances appear on the next request | `listNearbyStoresByRoadDistance`, `enrichNearbyWithRoadDistance` | New behaviour (Phase 02) — display only |
