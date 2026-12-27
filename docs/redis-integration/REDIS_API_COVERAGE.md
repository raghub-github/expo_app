# Redis — API Coverage (customer-app endpoints)

165 distinct endpoint paths referenced by `apps/customer_app` (static scan, 2026-12-20; path
parameters shown as `:p`; path-prefix constants resolved). The earlier audit's figure of ~233 counted call-site
references; this table counts distinct paths. "Refs" = number of source files referencing the path.

Classes: RQ required/strongly justified · RB beneficial · RO optional · RU unnecessary · RX inappropriate as the source of
truth (Postgres/gateway stay authoritative; Redis may only assist) · RM measure first.

## Production timing sample (public endpoints)

Sequential requests from a developer PC in India on one keep-alive connection; "server app" is the backend's own
`Server-Timing: app;dur` (time inside the API, network excluded). This is a small sample, not a load test.

_Sample taken 2026-12-20T04:43:38.429Z UTC_

| Endpoint | HTTP | client p50 / p95 ms | server app p50 / p95 ms | wire bytes | enc | cache-control | ETag header |
|---|---|---|---|---|---|---|---|
| Home - nearby stores | 200 | 126 / 653 | 1 / 1 | 453 | identity | - | no |
| Store list - road | 200 | 214 / 3215 | 71 / 81 | 1676 | gzip | - | no |
| Store list - air | 200 | 187 / 324 | 65 / 79 | 1675 | gzip | - | no |
| Food home layout | 200 | 189 / 4034 | 68 / 121 | 516 | gzip | private, max-age=0, must-revalidate | no |
| Geo services | 200 | 195 / 3148 | 69 / 94 | 373 | identity | - | no |
| App assets (customer) | 200 | 234 / 421 | 3 / 13 | 12784 | gzip | - | no |
| Subscription plans | 200 | 133 / 216 | 24 / 25 | 753 | gzip | - | no |
| Food items under price | 200 | 223 / 528 | 74 / 79 | 1029 | gzip | - | no |
| Weather | 200 | 143 / 222 | 29 / 30 | 971 | identity | - | no |
| Store menu (GMMC1030) | 200 | 241 / 329 | 112 / 138 | 7671 | gzip | - | no |

Not sampled: `/v1/featured` and `/v1/home-ads/customer` (need app-specific parameters; plain GET returned 404) and `/v1/prevent-services/check` (requires a customer session).

Reading: server time is small (≤ 112 ms p50) at today's scale; most of what a phone waits for is network. Redis can
only shorten the server part, so its value grows with load and with more backend instances, not today.

## Summary

| Class | Endpoints |
|---|---:|
| RQ — Required/strongly justified | 10 |
| RB — Beneficial | 44 |
| RO — Optional | 18 |
| RU — Unnecessary | 51 |
| RX — Inappropriate as authority | 39 |
| RM — Measure first | 3 |
| **Total** | **165** |

## Every endpoint

| Endpoint | Backend owner | Data class | Current caching | Class | Proposal / task | Refs |
|---|---|---|---|---|---|---:|
| `/v1/app-assets` | modules/app-assets | Public config | In-process list 60 s | RO — Optional | R3-01 `config:app-assets:{app}` 5–30 min, TTL only (uploads happen in the dashboard; the backend only reads) | 1 |
| `/v1/app-assets/customer` | modules/app-assets | Public config | In-process list 60 s | RO — Optional | R3-01 `config:app-assets:{app}` 5–30 min, TTL only (uploads happen in the dashboard; the backend only reads) | 1 |
| `/v1/attachments` | routes/attachments.routes.ts | Media proxy | Signed URLs 1 h | RU — Unnecessary | Images belong in CDN/HTTP cache, not Redis | 1 |
| `/v1/attachments/proxy` | routes/attachments.routes.ts | Media proxy | Signed URLs 1 h | RU — Unnecessary | Images belong in CDN/HTTP cache, not Redis | 4 |
| `/v1/auth` | modules/auth | Auth | Per-phone OTP send limits in Redis (exists) | RQ — Required/strongly justified | R8-01 atomic limiter, HMAC-hashed phone keys | 1 |
| `/v1/auth/otp` | modules/auth | Auth | Per-phone OTP send limits in Redis (exists) | RQ — Required/strongly justified | R8-01 atomic limiter, HMAC-hashed phone keys | 1 |
| `/v1/auth/otp/request` | modules/auth | Auth | Redis per-phone limiter (exists) | RQ — Required/strongly justified | R8-01 | 1 |
| `/v1/auth/otp/verify` | modules/auth | Auth | Provider | RM — Measure first | R8-02 only if provider has no attempt cap | 1 |
| `/v1/auth/supabase/exchange-customer` | modules/auth | Auth | Per-phone OTP send limits in Redis (exists) | RQ — Required/strongly justified | R8-01 atomic limiter, HMAC-hashed phone keys | 2 |
| `/v1/auth/ws-ticket` | modules/auth | Auth | Ticket JWT 60 s; burned in Redis by ws-gateway | RQ — Required/strongly justified | Keep | 2 |
| `/v1/billing` | modules/billing | Financial (computed) | In-process bill result 20 s (full-input key), rule cache 60 s | RB — Beneficial | R7-01 rulesets by version; never share a final payable across customers | 1 |
| `/v1/billing/calculate` | modules/billing | Financial (computed) | In-process 20 s keyed by full input | RB — Beneficial | R7-01 config by version; the bill itself stays per request | 2 |
| `/v1/billing/checkout-offers` | modules/billing | Financial (computed) | Postgres | RB — Beneficial | R5-03 definitions; customer eligibility per request | 1 |
| `/v1/billing/ruleset-version` | modules/billing | Financial (computed) | Postgres | RB — Beneficial | R7-01 version marker | 1 |
| `/v1/bookmarks` | modules/bookmarks | Customer | None | RU — Unnecessary | Per-customer indexed reads/writes | 1 |
| `/v1/bookmarks/check` | modules/bookmarks | Customer | None | RU — Unnecessary | Per-customer indexed reads/writes | 1 |
| `/v1/bookmarks/menu-items` | modules/bookmarks | Customer | None | RU — Unnecessary | Per-customer indexed reads/writes | 1 |
| `/v1/customer-support` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/fraud-report-options` | modules/customer-support | Customer | None | RO — Optional | R3-05 | 1 |
| `/v1/customer-support/fraud-reports` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/help-sections` | modules/customer-support | Customer | None | RO — Optional | R3-05 | 1 |
| `/v1/customer-support/orders/resolve` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/recent-orders` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/support-chat/sessions` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/support-chat/sessions/:p` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/support-chat/sessions/:p/messages` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/tickets` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/tickets/:p/messages` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/tickets/:p/rating` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer-support/tickets/:p/reopen` | modules/customer-support | Customer | None | RU — Unnecessary | Tickets/chat are per-customer; help sections optional (R3-05) | 1 |
| `/v1/customer/geo` | modules (customer geo/service blocks) | Customer + location | None | RO — Optional | Location-derived parts can reuse R6-03 | 1 |
| `/v1/customer/service-blocks` | modules (customer geo/service blocks) | Customer + location | None | RO — Optional | Location-derived parts can reuse R6-03 | 1 |
| `/v1/distance` | modules/distance | Routing | L1 10 min + Redis 10 min + Postgres `route_distance_cache` 30 min (exists) | RQ — Required/strongly justified | R1-04 bounded read timeout everywhere; R6-01 compact values (no geometry unless needed) | 1 |
| `/v1/distance/route` | modules/distance | Routing | L1 10 min + Redis 10 min + Postgres `route_distance_cache` 30 min (exists) | RQ — Required/strongly justified | R1-04 bounded read timeout everywhere; R6-01 compact values (no geometry unless needed) | 1 |
| `/v1/distance/store-quote` | modules/distance | Routing | L1 10 min + Redis 10 min + Postgres `route_distance_cache` 30 min (exists) | RQ — Required/strongly justified | R1-04 bounded read timeout everywhere; R6-01 compact values (no geometry unless needed) | 1 |
| `/v1/eta/orders/${encodeURIComponent` | modules/eta | Order (non-financial) | Restaurant load L1 20 s + Redis 20 s (exists) | RB — Beneficial | Keep; add timeout (R1-04) | 1 |
| `/v1/featured` | modules/offers (featured) | Public, geo | None found | RB — Beneficial | R3-02 `banners:zone:{zone}:v{n}` | 1 |
| `/v1/food-home/items-under-price` | modules/merchants | Public, geo | None (74 ms server p50) | RB — Beneficial | R4-04 geo-bucket cache | 1 |
| `/v1/food-home/items-under-price/grouped` | modules/merchants | Public, geo | None (74 ms server p50) | RB — Beneficial | R4-04 geo-bucket cache | 1 |
| `/v1/geo` | modules/geo | Public, geo | None (68–69 ms server p50) | RB — Beneficial | R4-03 layout by pincode/zone; R6-03 serviceability config | 1 |
| `/v1/geo/dispatch-serviceability` | modules/geo | Public, geo | None (68–69 ms server p50) | RB — Beneficial | R4-03 layout by pincode/zone; R6-03 serviceability config | 1 |
| `/v1/geo/food-home-layout` | modules/geo | Public, geo | None (68–69 ms server p50) | RB — Beneficial | R4-03 layout by pincode/zone; R6-03 serviceability config | 1 |
| `/v1/geo/grocery-home-layout` | modules/geo | Public, geo | None (68–69 ms server p50) | RB — Beneficial | R4-03 layout by pincode/zone; R6-03 serviceability config | 1 |
| `/v1/geo/services` | modules/geo | Public, geo | None (68–69 ms server p50) | RB — Beneficial | R4-03 layout by pincode/zone; R6-03 serviceability config | 1 |
| `/v1/grocery` | modules/merchants | Public, geo | None | RB — Beneficial | R4-02 | 1 |
| `/v1/hidden-stores` | modules/hidden-stores | Customer | None | RU — Unnecessary | Per-customer | 1 |
| `/v1/home` | modules (home) | Public, geo | None | RB — Beneficial | R3-02 / R4-03 | 1 |
| `/v1/home-ads/customer` | modules/home-ads | Public, geo | Signed URLs 6 d | RB — Beneficial | R3-02 | 1 |
| `/v1/me` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 3 |
| `/v1/me/abandoned-cart/cancel` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/abandoned-cart/schedule` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/account/deletion-request` | modules/me, wallet, addresses, saved places, location search | Customer | — | RU — Unnecessary | R11-03 purge customer keys | 1 |
| `/v1/me/active-location` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 2 |
| `/v1/me/active-location/reconcile` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/address-share/claim` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/addresses` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 2 |
| `/v1/me/addresses/:p` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/addresses/:p/default` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/addresses/:p/door-image` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/addresses/:p/share-link` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/app-health/reports` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/device-sessions` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/email-availability` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/email-verification/confirm` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/email-verification/send` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/legal-consent` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 2 |
| `/v1/me/location-record` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/location-search` | modules/me, wallet, addresses, saved places, location search | Customer | None | RM — Measure first | R6-04 de-dup only (provider storage terms) | 1 |
| `/v1/me/location-suggestions/city` | modules/me, wallet, addresses, saved places, location search | Customer | None | RO — Optional | Public city list | 1 |
| `/v1/me/logout-all` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/profile` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 3 |
| `/v1/me/saved-places` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/saved-places/journeys` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/saved-places/locations` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/saved-places/sync` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/service-blocks` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 2 |
| `/v1/me/wallet` | modules/me, wallet, addresses, saved places, location search | Customer | Ledger | RX — Inappropriate as authority | Never cache balance as authority | 2 |
| `/v1/me/wallet/claim-missed-offer-compensation` | modules/me, wallet, addresses, saved places, location search | Customer | — | RX — Inappropriate as authority | — | 1 |
| `/v1/me/wallet/phone-change-request` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/wallet/settings` | modules/me, wallet, addresses, saved places, location search | Customer | Per-request; customer session cache 45 s (in-process) | RU — Unnecessary | Per-customer data; no shared cache | 1 |
| `/v1/me/wallet/topup/confirm` | modules/me, wallet, addresses, saved places, location search | Customer | — | RX — Inappropriate as authority | — | 1 |
| `/v1/me/wallet/topup/intent` | modules/me, wallet, addresses, saved places, location search | Customer | — | RX — Inappropriate as authority | — | 1 |
| `/v1/me/wallet/transactions` | modules/me, wallet, addresses, saved places, location search | Customer | Ledger | RX — Inappropriate as authority | — | 1 |
| `/v1/merchants` | modules/merchants | Public store/menu | In-process list cache | RB — Beneficial | R4-02 geo-bucket × filter list (exact radius re-check per request) | 2 |
| `/v1/merchants/:p/about` | modules/merchants | Public store/menu | Postgres | RB — Beneficial | R5-04 store metadata | 1 |
| `/v1/merchants/:p/live-status` | modules/merchants | Public store/menu | Postgres | RB — Beneficial | R4-05 `store:{id}:avail` hash, 15 s, deleted on status change | 1 |
| `/v1/merchants/:p/menu` | modules/merchants | Public store/menu | Version + ETag (304) in Postgres; no response cache | RQ — Required/strongly justified | R5-01 menu snapshot `menu:{store}:v{menuVersion}:c{commissionVer}:o{offersVer}` (compressed); flash-sale overlay + live status per request | 1 |
| `/v1/merchants/:p/menu/delta` | modules/merchants | Public store/menu | Postgres | RB — Beneficial | R5-01 | 1 |
| `/v1/merchants/:p/menu/items/:p/full-config` | modules/merchants | Public store/menu | Postgres | RB — Beneficial | R5-02 `menu:{store}:item:{item}:f{itemFingerprint}` (variants/add-ons are outside `getMenuVersion`) | 1 |
| `/v1/merchants/:p/menu/ordered-together/recommendations` | modules/merchants | Public store/menu | None | RB — Beneficial | R5-05 per store, 10–30 min | 1 |
| `/v1/merchants/:p/menu/version` | modules/merchants | Public store/menu | Postgres query per call | RB — Beneficial | Keep the Postgres fingerprint (one indexed query; partnersite writes directly); L1 ≤ 5 s only | 1 |
| `/v1/merchants/:p/report` | modules/merchants | Public store/menu | — | RU — Unnecessary | Customer write | 1 |
| `/v1/merchants/by-dish-category` | modules/merchants | Public store/menu | None | RB — Beneficial | R4-02 | 1 |
| `/v1/merchants/grocery-home-categories` | modules/merchants | Public store/menu | None | RB — Beneficial | R3-03 | 1 |
| `/v1/merchants/nearby` | modules/merchants | Public store/menu | In-process 60 s | RB — Beneficial | R4-01 | 1 |
| `/v1/notifications/:p/resolve-campaign` | modules/notifications | Customer | None | RU — Unnecessary | — | 1 |
| `/v1/offers` | modules/offers | Public offer definitions | None found | RB — Beneficial | R5-03 versioned definitions; usage limits in Postgres | 2 |
| `/v1/offers/featured` | modules/offers | Public offer definitions | None found | RB — Beneficial | R5-03 versioned definitions; usage limits in Postgres | 1 |
| `/v1/offers/store/:p` | modules/offers | Public offer definitions | None found | RB — Beneficial | R5-03 versioned definitions; usage limits in Postgres | 1 |
| `/v1/onboarding/category-service-assignments` | modules/onboarding | Public config | None | RO — Optional | R3-03 | 1 |
| `/v1/orders` | modules/orders | Order + financial | Postgres | RX — Inappropriate as authority | R9-01 active-order summary (read assist only) | 3 |
| `/v1/orders/${encodeURIComponent` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 2 |
| `/v1/orders/:p` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/alternate-contact` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/cancel` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/delivery-instructions` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/invoice` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/merchant-instructions` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/parcel-fare-bill` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/parcel-fare-payment` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/post-delivery-feedback` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/receipt` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/ride-fare-bill` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/ride-fare-payment` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/ride-invoice-email` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/rider-tip` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/share-link` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/store-rating` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/:p/tracking` | modules/orders | Order + financial | Postgres | RB — Beneficial | R9-02 tracking snapshot, 5–15 s, versioned | 1 |
| `/v1/orders/finalize` | modules/orders | Order + financial | Postgres idempotency | RX — Inappropriate as authority | — | 1 |
| `/v1/orders/finalize-wallet` | modules/orders | Order + financial | Postgres | RX — Inappropriate as authority | — | 1 |
| `/v1/orders/pending` | modules/orders | Order + financial | Postgres | RX — Inappropriate as authority | — | 1 |
| `/v1/orders/pending/:p` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/orders/pending/abandon` | modules/orders | Order + financial | Pending-order TTL 30 min (DB); realtime publish via Redis (exists) | RX — Inappropriate as authority | Postgres is the record; R9-01/R9-02 read snapshots only | 1 |
| `/v1/parcel` | modules/parcel | Quote + booking | Route cache (distance module) | RB — Beneficial | Quotes reuse R6-01; booking RX | 2 |
| `/v1/parcel/:p/cancel` | modules/parcel | Quote + booking | Route cache (distance module) | RB — Beneficial | Quotes reuse R6-01; booking RX | 1 |
| `/v1/parcel/quote-batch` | modules/parcel | Quote + booking | Route cache | RB — Beneficial | R6-01 | 3 |
| `/v1/payment` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/checkout-qr` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/checkout/fail` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/create-order` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/dummy/fail` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/methods` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/payment/upi-intent` | modules/payment | Financial | None | RX — Inappropriate as authority | Gateway truth + Postgres idempotency; no Redis authority | 1 |
| `/v1/prevent-services/check` | modules/prevent-services | Public rules | Redis 30 s `prevent-services:active-v1` (exists) | RB — Beneficial | Keep; add timeout | 1 |
| `/v1/public/address-share/${encodeURIComponent` | address/trip share | Token lookup | None | RU — Unnecessary | — | 1 |
| `/v1/razorpay-checkout` | modules/payment | Financial | None | RX — Inappropriate as authority | — | 1 |
| `/v1/referral` | modules/referral | Config + customer | Config 1 s L1 + Redis Pub/Sub invalidation (exists) | RO — Optional | Keep | 1 |
| `/v1/referral/apply` | modules/referral | Config + customer | Config 1 s L1 + Redis Pub/Sub invalidation (exists) | RO — Optional | Keep | 1 |
| `/v1/referral/config` | modules/referral | Config + customer | L1 + Pub/Sub (exists) | RO — Optional | Keep | 1 |
| `/v1/referral/me` | modules/referral | Config + customer | Config 1 s L1 + Redis Pub/Sub invalidation (exists) | RO — Optional | Keep | 1 |
| `/v1/referral/preview` | modules/referral | Config + customer | Config 1 s L1 + Redis Pub/Sub invalidation (exists) | RO — Optional | Keep | 1 |
| `/v1/rides` | modules/rides | Quote + booking + state | Ride quote config cache 90 s | RB — Beneficial | Quotes reuse R6-01; state machine RX | 3 |
| `/v1/rides/:p` | modules/rides | Quote + booking + state | Ride quote config cache 90 s | RB — Beneficial | Quotes reuse R6-01; state machine RX | 1 |
| `/v1/rides/:p/cancel` | modules/rides | Quote + booking + state | Ride quote config cache 90 s | RB — Beneficial | Quotes reuse R6-01; state machine RX | 1 |
| `/v1/rides/:p/extend-search` | modules/rides | Quote + booking + state | Ride quote config cache 90 s | RB — Beneficial | Quotes reuse R6-01; state machine RX | 1 |
| `/v1/rides/:p/search-window-ended` | modules/rides | Quote + booking + state | Ride quote config cache 90 s | RB — Beneficial | Quotes reuse R6-01; state machine RX | 1 |
| `/v1/rides/availability` | modules/rides | Quote + booking + state | Postgres | RM — Measure first | R10-02 rider presence GEO (later; freshness-checked) | 1 |
| `/v1/rides/quote` | modules/rides | Quote + booking + state | Route cache | RB — Beneficial | R6-01 | 2 |
| `/v1/rides/quote-batch` | modules/rides | Quote + booking + state | Route cache | RB — Beneficial | R6-01 | 3 |
| `/v1/search` | modules/merchants (search) | Public, query | None | RB — Beneficial | R4-06 bounded popular-query cache | 1 |
| `/v1/search/suggest` | modules/merchants (search) | Public, query | None | RB — Beneficial | R4-06 | 1 |
| `/v1/stores/nearby` | modules/merchants | Public, geo | Nearby result cache 60 s (1 ms server on hit) | RB — Beneficial | R4-01 shared geo-bucket candidates when >1 instance | 2 |
| `/v1/subscription-plans/active` | modules/subscription | Public config | None (24 ms server p50) | RO — Optional | R3-04 | 1 |
| `/v1/subscription/current` | modules/subscription | Financial | None | RX — Inappropriate as authority | — | 1 |
| `/v1/subscription/subscribe` | modules/subscription | Financial | None | RX — Inappropriate as authority | — | 1 |
| `/v1/subscription/verify-payment` | modules/subscription | Financial | None | RX — Inappropriate as authority | — | 1 |
| `/v1/support/tickets` | modules/support | Customer | None | RU — Unnecessary | — | 1 |
| `/v1/support/tickets/:p` | modules/support | Customer | None | RU — Unnecessary | — | 1 |
| `/v1/user-app/categories` | modules/merchants | Public config | None | RO — Optional | R3-03 categories by store type | 1 |
| `/v1/veg-mode` | modules/veg-mode | Customer preference | None | RU — Unnecessary | — | 2 |
| `/v1/weather` | modules/weather | Public, geo | Postgres `weather_cache` 8 min (exists) | RO — Optional | R6-05 only if the DB cache shows load | 2 |
| `/v1/weather/eta-adjustment` | modules/weather | Public, geo | Postgres `weather_cache` 8 min (exists) | RO — Optional | R6-05 only if the DB cache shows load | 1 |
| `/v1/weather/location` | modules/weather | Public, geo | Postgres `weather_cache` 8 min (exists) | RO — Optional | R6-05 only if the DB cache shows load | 1 |
| `/v1/ws` | services/ws-gateway | Realtime | Redis Pub/Sub fan-out (exists) | RQ — Required/strongly justified | R9-03 event versions; keep polling fallback | 2 |
