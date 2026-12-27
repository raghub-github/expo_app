# Redis — Screen Coverage (customer app)

Generated 2026-12-20 from `apps/customer_app/app/**` (100 route files, 1012 source files,
165 distinct backend endpoint paths after resolving path-prefix constants).

- **Lines** = lines in the route file.
- **Reachable endpoints** = endpoint paths found anywhere in the route's static import graph (imports, `require()`,
  dynamic `import()`). It is an over-approximation: shared components pull in shared services, so this counts what a
  screen *can* reach, not what it calls on every visit. The "Primary data" column is the reviewed list.
- **Class** follows the brief: RQ required/strongly justified · RB beneficial · RO optional · RU unnecessary ·
  RX inappropriate as the source of truth (Redis may only assist, e.g. realtime fan-out) · RM measure first · NA no data.
- **Task** ids refer to [REDIS_IMPLEMENTATION_ROADMAP.md](REDIS_IMPLEMENTATION_ROADMAP.md).
- No screen talks to Redis directly; every Redis-backed function is reached through the backend API.

## Summary

| Class | Meaning | Screens |
|---|---|---:|
| RQ | Required / strongly justified | 3 |
| RB | Beneficial | 19 |
| RO | Optional | 8 |
| RU | Unnecessary | 43 |
| RX | Inappropriate as authority | 9 |
| RM | Measure first | 5 |
| NA | Not applicable | 13 |
| | **Total** | **100** |

## Every route

| Route file | Lines | Reachable endpoints | Primary data | Class | Redis task | Notes |
|---|---:|---:|---|---|---|---|
| `(auth)/_layout.tsx` | 15 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `(auth)/login.tsx` | 924 | 76 | OTP send `/v1/auth/otp/request` | RQ — Required / strongly justified | R8-01 OTP send limiter (exists; make atomic, hashed keys, bounded timeout) | Per-phone limits already live in Redis; in-memory fallback on Redis error |
| `(auth)/otp.tsx` | 721 | 76 | OTP verify, resend, session exchange `/v1/auth/otp/*`, `/v1/auth/supabase/exchange-customer` | RQ — Required / strongly justified | R8-01 resend limiter; R8-02 verify-attempt counter only if the provider does not already cap attempts | Verification stays with MSG91/Supabase — no OTP values in Redis |
| `(onboarding)/_layout.tsx` | 16 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `(onboarding)/consent.tsx` | 283 | 76 | Legal consent write `/v1/me/legal-consent` | RU — Unnecessary | — | Customer write; Postgres is the record |
| `(onboarding)/index.tsx` | 1106 | 82 | Category/service assignments `/v1/onboarding/category-service-assignments`, profile | RO — Optional | R3-03 public config (L1 in-process is enough today) | Public, rarely changes |
| `(onboarding)/permissions.tsx` | 605 | 76 | Device permission prompts only | RU — Unnecessary | — | No backend data |
| `(tabs)/_layout.tsx` | 199 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `(tabs)/food.tsx` | 14 | 108 | Food home: geo layout, nearby stores, items-under-price, featured, banners | RB — Beneficial | R4-01 geo-bucket store candidates; R4-03 food-home layout; R3-02 banners | Server time today 1–74 ms p50 (in-process caches); Redis matters once >1 backend instance |
| `(tabs)/index.tsx` | 680 | 109 | Home: service tiles, location, weather, ads, active-order dock | RB — Beneficial | R3-01 app config; R3-02 regional banners; R6-05 weather (optional) | Do not cache the whole personalised home under one key |
| `(tabs)/offers.tsx` | 150 | 76 | Offers `/v1/offers`, `/v1/offers/featured` | RB — Beneficial | R5-03 versioned offer definitions per zone/store | Redemption limits stay transactional in Postgres |
| `(tabs)/orders.tsx` | 1704 | 99 | Order list + status polling `/v1/orders` | RX — Inappropriate as authority | R9-01 active-order summary (later, for poll cost at scale) | History is per-customer and authoritative in Postgres |
| `(tabs)/profile.tsx` | 1078 | 85 | Profile, wallet summary, subscription status | RU — Unnecessary | — | Per-customer indexed reads; wallet = ledger |
| `+native-intent.ts` | 80 | 0 | Deep-link rewriting (no network) | NA — Not applicable | — | — |
| `_layout.tsx` | 1809 | 135 | Startup: app assets, auth exchange, push registration, pending-payment recovery, active-order sync, WS ticket | RO — Optional | R3-01 public config; WS ticket burn already in Redis (ws-gateway) | Payment recovery and auth stay DB/provider-authoritative (RX) |
| `address/save.tsx` | 199 | 79 | Save address `/v1/me/addresses` | RU — Unnecessary | R11-03 delete customer-scoped keys on change (if any are added) | Customer write |
| `checkout/_layout.tsx` | 121 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `checkout/index.tsx` | 12516 | 122 | Bill `/v1/billing/calculate`, checkout offers, ruleset version, pending order, finalize, payment order, store quote | RB — Beneficial | R7-01 pricing rulesets by version; R7-02 commission/offer config; R6-01 store route quote | Final payable is computed per request on the server (RX); idempotency stays in Postgres |
| `checkout/parcel-fare.tsx` | 82 | 106 | Parcel fare bill + payment | RX — Inappropriate as authority | — | Financial; Postgres + gateway truth |
| `checkout/ride-fare-success.tsx` | 2 | 98 | Confirmation view | RU — Unnecessary | — | — |
| `checkout/ride-fare.tsx` | 51 | 109 | Ride fare bill + payment | RX — Inappropriate as authority | — | Financial; Postgres + gateway truth |
| `checkout/shop-cart.tsx` | 208 | 77 | Cart view (Zustand/local) | RU — Unnecessary | — | Cart interactions stay local; server validates at checkout |
| `checkout/success.tsx` | 1024 | 99 | Order confirmation, pending/finalize status | RX — Inappropriate as authority | Realtime push via Redis Pub/Sub (exists) + polling | Status authority = Postgres |
| `group/[groupOrderId].tsx` | 301 | 76 | Group order view | RM — Measure first | — | Low traffic; measure before any cache |
| `group/_layout.tsx` | 14 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `home/_layout.tsx` | 159 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `home/category/[slug].tsx` | 1919 | 108 | Category store list `/v1/merchants?category`, by-dish-category | RB — Beneficial | R4-02 geo-bucket × category list cache | Exact radius/serviceability re-checked per request |
| `home/crazy-deals.tsx` | 202 | 108 | Deal items (offers) | RB — Beneficial | R5-03 offer definitions | — |
| `home/free-packaging.tsx` | 496 | 108 | Filtered store list | RB — Beneficial | R4-02 | — |
| `home/grocery.tsx` | 2 | 109 | Grocery home layout + categories | RB — Beneficial | R3-03 categories; R4-03 grocery layout | — |
| `home/index.tsx` | 4332 | 108 | Home hub (same data as tabs/index) | RB — Beneficial | R3-01, R3-02, R4-01 | — |
| `home/meals-under-price.tsx` | 1027 | 108 | `/v1/food-home/items-under-price(/grouped)` | RB — Beneficial | R4-04 geo-bucket items-under-price | Server 74 ms p50 today |
| `home/merchant/[id].tsx` | 4171 | 124 | Menu, menu version/delta, live status, item full-config, ordered-together, store offers, bookmarks | RQ — Required / strongly justified | R5-01 menu snapshot by menuVersion; R4-05 store availability; R5-02 item full-config | Heaviest public read: 112 ms server p50, ~8 sequential DB steps; per-customer flash overlay stays per request |
| `home/merchant/about/[id].tsx` | 604 | 89 | Store about `/v1/merchants/:id/about` | RB — Beneficial | R5-04 store metadata | — |
| `home/service/[slug].tsx` | 198 | 0 | Redirect only | NA — Not applicable | — | — |
| `home/service/near-me.tsx` | 767 | 108 | Nearby stores `/v1/stores/nearby`, geo services | RB — Beneficial | R4-01 | In-process 60 s cache today (1 ms server time on hit) |
| `home/service/parcel-book.tsx` | 10 | 81 | Parcel quote batch, route | RB — Beneficial | R6-01 shared route cache (exists: L1 + Redis + DB) | Booking itself = Postgres (RX) |
| `home/service/parcel-location.tsx` | 10 | 76 | Location search / geocoding | RM — Measure first | R6-04 request de-dup only | Mapbox temporary geocoding results must not be stored |
| `home/service/parcel-searching.tsx` | 841 | 102 | Parcel search/assignment status | RX — Inappropriate as authority | Realtime via Pub/Sub (exists) + polling | Dispatch state = Postgres |
| `home/service/parcels.tsx` | 10 | 109 | Parcel home | RO — Optional | R3-01 | — |
| `home/service/ride-book.tsx` | 1894 | 101 | Ride quote batch, availability | RB — Beneficial | R6-01 route cache; R10-02 rider presence (later) | Server computes fare from its own route (never client distance) |
| `home/service/ride-confirm-pickup.tsx` | 642 | 77 | Pickup confirm, route re-quote | RB — Beneficial | R6-01 | — |
| `home/service/ride-confirm-pickup.web.tsx` | 47 | 0 | Web build stub | NA — Not applicable | — | Not shipped in the Android/iOS app |
| `home/service/ride-map.tsx` | 396 | 77 | Map view (client Mapbox) | RU — Unnecessary | — | Client-side rendering |
| `home/service/ride-map.web.tsx` | 45 | 0 | Web build stub | NA — Not applicable | — | Not shipped in the Android/iOS app |
| `home/service/ride-pickup.tsx` | 2082 | 98 | Pickup search / reverse geocode | RM — Measure first | R6-04 | Client LRU stays; provider terms limit server storage |
| `home/service/ride-searching.tsx` | 1541 | 105 | Ride search status, extend/end search | RX — Inappropriate as authority | Realtime via Pub/Sub (exists); R10-02 presence later | Assignment is transactional in Postgres |
| `home/service/ride-searching.web.tsx` | 47 | 0 | Web build stub | NA — Not applicable | — | Not shipped in the Android/iOS app |
| `home/service/ride.tsx` | 11 | 99 | Ride home | RO — Optional | R3-01 | — |
| `home/shop.tsx` | 10 | 77 | Shop home redirect | RB — Beneficial | R4-02 | — |
| `index.tsx` | 252 | 76 | Splash redirect | RU — Unnecessary | — | — |
| `legal/[docId].tsx` | 12 | 0 | Static/bundled content (no API call) | NA — Not applicable | — | Content ships in the app bundle |
| `legal/_layout.tsx` | 22 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `location-address.tsx` | 2658 | 77 | Address form, reverse geocode, serviceability | RB — Beneficial | R6-03 pincode/serviceability config; R6-04 geocode de-dup only | Mapbox terms: no persistent storage of temporary geocoding |
| `location-map.tsx` | 410 | 108 | Pin map + reverse geocode | RM — Measure first | R6-04 | Client-side map |
| `location-map.web.tsx` | 73 | 0 | Web build stub | NA — Not applicable | — | Not shipped in the Android/iOS app |
| `location.tsx` | 1800 | 111 | Saved addresses + search | RU — Unnecessary | — | Per-customer data |
| `notifications/[id].tsx` | 557 | 108 | Campaign resolve | RU — Unnecessary | — | — |
| `notifications/index.tsx` | 947 | 108 | Notification inbox | RU — Unnecessary | — | — |
| `orders/[id].tsx` | 1995 | 139 | Order detail, tracking, ETA timeline, WS | RB — Beneficial | R9-02 tracking snapshot; ETA load cache (exists) | Financial fields read from Postgres (RX) |
| `orders/_layout.tsx` | 27 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `orders/partner-chat.tsx` | 624 | 109 | Partner chat messages | RU — Unnecessary | — | Postgres + Supabase Realtime |
| `orders/payment-confirming.tsx` | 166 | 98 | Payment status poll | RX — Inappropriate as authority | — | Gateway truth + Postgres; never cache payment state as authority |
| `orders/payment-failure.tsx` | 48 | 76 | Failure view | RU — Unnecessary | — | — |
| `orders/payment-success.tsx` | 5 | 99 | Success view | RU — Unnecessary | — | — |
| `orders/raise-ticket.tsx` | 1344 | 122 | Support ticket create | RU — Unnecessary | — | — |
| `orders/support-ticket-submit.tsx` | 230 | 121 | Support ticket submit | RU — Unnecessary | — | — |
| `profile/_layout.tsx` | 44 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `profile/about.tsx` | 179 | 0 | Static/bundled content (no API call) | NA — Not applicable | — | Content ships in the app bundle |
| `profile/accessibility.tsx` | 350 | 76 | Local settings | RU — Unnecessary | — | — |
| `profile/addresses.tsx` | 350 | 79 | Address list | RU — Unnecessary | — | Per-customer |
| `profile/collections.tsx` | 357 | 77 | Bookmarks | RU — Unnecessary | — | Per-customer |
| `profile/delete-account.tsx` | 486 | 77 | Account deletion request | RU — Unnecessary | R11-03 purge customer-scoped keys on deletion | — |
| `profile/devices.tsx` | 232 | 77 | Device sessions, logout-all | RU — Unnecessary | R8-04 cross-instance session-cache invalidation (only when >1 backend instance) | Revocation record = Postgres |
| `profile/edit.tsx` | 359 | 81 | Profile edit | RU — Unnecessary | — | — |
| `profile/help.tsx` | 300 | 78 | Help sections `/v1/customer-support/help-sections` | RO — Optional | R3-05 | Public, rarely changes |
| `profile/index.tsx` | 5 | 85 | Profile hub | RU — Unnecessary | — | — |
| `profile/language.tsx` | 106 | 0 | Local setting | NA — Not applicable | — | — |
| `profile/legal/[docId].tsx` | 12 | 0 | Static/bundled content (no API call) | NA — Not applicable | — | Content ships in the app bundle |
| `profile/legal/_layout.tsx` | 26 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `profile/legal/index.tsx` | 223 | 0 | Static/bundled content (no API call) | NA — Not applicable | — | Content ships in the app bundle |
| `profile/notifications.tsx` | 36 | 0 | Local notification preferences | NA — Not applicable | — | — |
| `profile/referral-details/[filter].tsx` | 191 | 81 | Referral details `/v1/referral/me` | RU — Unnecessary | — | Per-customer |
| `profile/referrals.tsx` | 595 | 81 | Referral config + my referrals | RO — Optional | Config pub/sub invalidation (exists) | Reward is applied in Postgres |
| `profile/settings.tsx` | 579 | 76 | Settings | RU — Unnecessary | — | — |
| `profile/subscription.tsx` | 495 | 108 | Plans `/v1/subscription-plans/active`, current, subscribe, verify-payment | RO — Optional | R3-04 plan definitions | Subscribe/verify are financial (RX) |
| `profile/ticket-create.tsx` | 141 | 78 | Ticket create | RU — Unnecessary | — | — |
| `profile/ticket/[id].tsx` | 138 | 78 | Ticket view | RU — Unnecessary | — | — |
| `profile/verify-email.tsx` | 554 | 76 | Email verification send/confirm | RM — Measure first | R8-03 send limiter if the provider has none | Check existing limits first |
| `search.tsx` | 1694 | 108 | `/v1/search`, `/v1/search/suggest` | RB — Beneficial | R4-06 bounded popular-query cache | Normalise queries, cap cardinality, short TTL |
| `support/[ticketId].tsx` | 1587 | 121 | Ticket thread | RU — Unnecessary | — | — |
| `support/_layout.tsx` | 31 | 108 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `support/index.tsx` | 438 | 89 | Ticket list | RU — Unnecessary | — | — |
| `support/new.tsx` | 16 | 0 | Ticket form (no API call in this file's graph) | NA — Not applicable | — | — |
| `support/raise.tsx` | 19 | 89 | Ticket raise | RU — Unnecessary | — | — |
| `wallet/_layout.tsx` | 47 | 76 | Navigation shell — no data of its own | RU — Unnecessary | — | — |
| `wallet/add-money.tsx` | 531 | 108 | Wallet top-up intent/confirm | RX — Inappropriate as authority | — | Financial; ledger + gateway truth |
| `wallet/faq.tsx` | 46 | 108 | Wallet FAQ | RO — Optional | R3-05 | — |
| `wallet/index.tsx` | 582 | 108 | Balance + transactions | RX — Inappropriate as authority | — | Balance must come from the Postgres ledger |
| `wallet/settings.tsx` | 412 | 108 | Wallet settings | RU — Unnecessary | — | — |
