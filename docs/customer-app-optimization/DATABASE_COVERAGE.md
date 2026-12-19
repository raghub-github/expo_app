# Database Coverage

No migrations and no production writes in Phases 00–01. Production was read only for
counts (no customer data), with read-only transactions.

| Table | Phase 01 use | Change | Status |
|---|---|---|---|
| `route_distance_cache` | Read by `getRoute` (existing) | None. Evidence query: provider mix over 14 days | Not applicable (no change) |
| `orders_core`, `orders_core_payments` | Written by placement (existing) | Ride/parcel `distance_km` now server-routed; no schema change. Evidence: unique index on `orders_core_payments.transaction_id` confirmed | Implemented |
| `pending_orders` | Checkout metadata now server-verified before insert | No schema change. Evidence: placement-path counts over 180 days | Implemented |
| Platform offer usage tables | Usage recorded for server-verified GatiCash unlocks (savepoint) | No schema change | Implemented |
| `orders_parcel` | `applied_offer_discount` = server bill discount | No schema change | Implemented |

Planned (Phase 12): `pg_stat_statements` review, indexes, cursor pagination — Not started.
