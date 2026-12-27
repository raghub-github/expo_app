# Customer app — route-by-route verification

Written 2026-12-25 on a worktree branch from `feat/redis-wave2` at `c720af45` (PR #376), after the commits listed
in section 7. Scope: `apps/customer_app` only. Companion to
[CUSTOMER_ROUTE_INVENTORY.md](CUSTOMER_ROUTE_INVENTORY.md) (static inventory, 2026-12-21) and
[REDIS_SCREEN_COVERAGE.md](REDIS_SCREEN_COVERAGE.md) (Redis class per route).

**What "verified" means here.** No device, emulator or live backend was used. Every statement below comes from
reading source, running scripts over the source, running the TypeScript compiler, and running the app's unit tests.
"Not measured" means exactly that. Request savings are counted from code and are unmeasured.

## 1. Route count and how it was computed

`find apps/customer_app/app -type f | wc -l` = **100 route files** (unchanged since the 2026-12-21 inventory; the
customer-app commits since then — `85e2c8f2`..`aed14a5e` and this pass — added or removed no route file).

| Kind | Count | How identified |
|---|---:|---|
| Layouts (`_layout.tsx`) | 13 | file name |
| Web-only stubs (`*.web.tsx`) | 4 | file suffix; not native routes |
| Deep-link rewriter (`+native-intent.ts`) | 1 | file name |
| Navigable native route files | **82** | 100 − 13 − 4 − 1: 71 screens, 6 modal-presented checkout screens, 2 redirects, 3 aliases (same split as the inventory) |
| of which dynamic (`[param]`) | 12 | file name contains `[` |
| Route groups | 3 | `(auth)`, `(onboarding)`, `(tabs)` |
| Tabs | 5 (1 hidden: `offers`, `href:null`) | `app/(tabs)/_layout.tsx` `Tabs.Screen` ×5 |
| Root stack screens | 16 | `app/_layout.tsx` `Stack.Screen` ×16 |
| Sheet / modal component files (non-route) | 117 | files under `components/`, `features/` with `<Modal`, a sheet shell, or `*Sheet*` / `*Modal*` in the name (same count as the inventory; breakdown there, §3) |

Every one of the 100 files has a record in section 4, including layouts and stubs.

## 2. Verification levels

| Level | Meaning | Routes |
|---|---|---:|
| V1 | Static extraction (endpoint list re-checked against current source, backend handler resolved, tables extracted, loading/error/offline patterns located) **and** whole-project typecheck | 33 |
| V2 | V1 **and** the route's import graph (2 hops) contains modules covered by the app's unit tests (listed per route; the tests cover those modules' logic, not the screen) | 37 |
| V3 | V2 (or V1) **and** a code-path review in this pass of the lines cited in the record | 21 |
| V4 | V3 **and** a change made in this pass, with new unit tests that fail when the safeguard is removed (sabotage run) | 9 |
| | **Total** | **100** |

Tools (kept in the session scratchpad, not committed): an extractor that parses the reviewed per-route API lists
from the inventory, confirms each path still occurs in the app source (262/262 references, 120 distinct endpoints; path-prefix constants
expanded), and resolves it against the 758 route declarations in `backend/src` (registration prefixes from
`backend/src/index.ts` and in-file `{ prefix }` registrations; 255 exact, 4 suffix, 3 with a trailing `:id`;
0 unresolved). Tables are those named in raw SQL (`FROM/JOIN/UPDATE/INSERT INTO/DELETE FROM`) or drizzle calls
(`.from(table)`, `db.query.table`) in the handler block and in functions it calls, two levels deep, filtered to
names created by a backend or dashboard migration or declared in `backend/src/db/schema.ts`. That list can be
incomplete where the handler delegates deeper (e.g. weather, about, home-ads) and says so.

Whole-project typecheck: `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` from
`apps/customer_app` → exit 0 after each change of this pass (`454b4ad4` and `971f8389` were checked together on one tree; the check covers every file under `app/`).
Unit tests: `npm test` in `apps/customer_app` — results in section 7.

## 3. Summary

| # | Route file | URL / type | Redis class | Level | API paths | Changed in this pass |
|---:|---|---|---|---|---:|---|
| 1 | `app/(auth)/_layout.tsx` | — · layout | RU | V1 | 0 | — |
| 2 | `app/(auth)/login.tsx` | `/(auth)/login` · screen | RQ | V2 | 1 | — |
| 3 | `app/(auth)/otp.tsx` | `/(auth)/otp` · screen | RQ | V2 | 6 | — |
| 4 | `app/(onboarding)/_layout.tsx` | — · layout | RU | V1 | 0 | — |
| 5 | `app/(onboarding)/consent.tsx` | `/(onboarding)/consent` · screen | RU | V2 | 3 | — |
| 6 | `app/(onboarding)/index.tsx` | `/(onboarding)` · screen | RO | V2 | 6 | — |
| 7 | `app/(onboarding)/permissions.tsx` | `/(onboarding)/permissions` · screen | RU | V2 | 2 | — |
| 8 | `app/(tabs)/_layout.tsx` | tabs · layout | RU | V3 | 4 | — |
| 9 | `app/(tabs)/food.tsx` | `/food` · alias | RB | V4 | 0 | `c51b2c5f` |
| 10 | `app/(tabs)/index.tsx` | `/(tabs)` · screen | RB | V3 | 7 | — |
| 11 | `app/(tabs)/offers.tsx` | `/offers` · screen (hidden tab) | RB | V3 | 1 | — |
| 12 | `app/(tabs)/orders.tsx` | `/orders` (tab) · screen | RX | V3 | 6 | — |
| 13 | `app/(tabs)/profile.tsx` | `/profile` (tab) · screen | RU | V2 | 7 | — |
| 14 | `app/+native-intent.ts` | — · deep-link rewriter | NA | V2 | 0 | — |
| 15 | `app/_layout.tsx` | root · layout | RO | V4 | 4 | `454b4ad4`, `c9b42bc0`, `971f8389` |
| 16 | `app/address/save.tsx` | `/address/save?id=` · screen (deep-link target) | RU | V2 | 3 | — |
| 17 | `app/checkout/_layout.tsx` | checkout · layout | RU | V2 | 0 | — |
| 18 | `app/checkout/index.tsx` | `/checkout` · modal | RB | V3 | 32 | — |
| 19 | `app/checkout/parcel-fare.tsx` | `/checkout/parcel-fare` · modal | RX | V2 | 5 | — |
| 20 | `app/checkout/ride-fare-success.tsx` | `/checkout/ride-fare-success` · modal (re-export of RideFarePaymentSuccessScreen) | RU | V1 | 0 | — |
| 21 | `app/checkout/ride-fare.tsx` | `/checkout/ride-fare` · modal | RX | V2 | 6 | — |
| 22 | `app/checkout/shop-cart.tsx` | `/checkout/shop-cart` · modal | RU | V1 | 0 | — |
| 23 | `app/checkout/success.tsx` | `/checkout/success` · modal | RX | V3 | 1 | — |
| 24 | `app/group/[groupOrderId].tsx` | `/group/[groupOrderId]` · screen (dynamic) | RM | V3 | 2 | — |
| 25 | `app/group/_layout.tsx` | group · layout | RU | V1 | 0 | — |
| 26 | `app/home/_layout.tsx` | home · layout | RU | V2 | 0 | — |
| 27 | `app/home/category/[slug].tsx` | `/home/category/[slug]` · screen (dynamic) | RB | V3 | 2 | — |
| 28 | `app/home/crazy-deals.tsx` | `/home/crazy-deals` · screen | RB | V3 | 1 | — |
| 29 | `app/home/free-packaging.tsx` | `/home/free-packaging` · screen | RB | V3 | 2 | — |
| 30 | `app/home/grocery.tsx` | `/home/grocery` · screen (re-export of `features/grocery-home/GroceryGridFirstHomeScreen`) | RB | V3 | 3 | — |
| 31 | `app/home/index.tsx` | `/home` · screen | RB | V4 | 13 | `c51b2c5f` |
| 32 | `app/home/meals-under-price.tsx` | `/home/meals-under-price` · screen | RB | V4 | 4 | `c51b2c5f` |
| 33 | `app/home/merchant/[id].tsx` | `/home/merchant/[id]` (4,170 lines) · screen (dynamic) | RQ | V4 | 16 | `c9b42bc0` |
| 34 | `app/home/merchant/about/[id].tsx` | `/home/merchant/about/[id]` · screen (dynamic) | RB | V2 | 4 | — |
| 35 | `app/home/service/[slug].tsx` | `/home/service/[slug]` · screen / redirect | NA | V1 | 0 | — |
| 36 | `app/home/service/near-me.tsx` | `/home/service/near-me` · screen | RB | V3 | 1 | — |
| 37 | `app/home/service/parcel-book.tsx` | `/home/service/parcel-book` · screen (wraps ParcelBookScreen) | RB | V1 | 4 | — |
| 38 | `app/home/service/parcel-location.tsx` | `/home/service/parcel-location` · screen (wraps ParcelLocationSearchScreen) | RM | V4 | 1 | `971f8389` |
| 39 | `app/home/service/parcel-searching.tsx` | `/home/service/parcel-searching` · screen | RX | V2 | 4 | — |
| 40 | `app/home/service/parcels.tsx` | `/home/service/parcels` · screen (wraps ParcelBookingScreen) | RO | V2 | 2 | — |
| 41 | `app/home/service/ride-book.tsx` | `/home/service/ride-book` · screen | RB | V2 | 5 | — |
| 42 | `app/home/service/ride-confirm-pickup.tsx` | `/home/service/ride-confirm-pickup` · screen | RB | V2 | 1 | — |
| 43 | `app/home/service/ride-confirm-pickup.web.tsx` | — · web-only stub (not in the Android/iOS bundle's native routes) | NA | V1 | 0 | — |
| 44 | `app/home/service/ride-map.tsx` | `/home/service/ride-map` · screen | RU | V2 | 0 | — |
| 45 | `app/home/service/ride-map.web.tsx` | — · web-only stub (not in the Android/iOS bundle's native routes) | NA | V1 | 0 | — |
| 46 | `app/home/service/ride-pickup.tsx` | `/home/service/ride-pickup` · screen | RM | V4 | 2 | `971f8389` |
| 47 | `app/home/service/ride-searching.tsx` | `/home/service/ride-searching` · screen | RX | V2 | 6 | — |
| 48 | `app/home/service/ride-searching.web.tsx` | — · web-only stub (not in the Android/iOS bundle's native routes) | NA | V1 | 0 | — |
| 49 | `app/home/service/ride.tsx` | `/home/service/ride` · screen (wraps RideBookingScreen) | RO | V2 | 5 | — |
| 50 | `app/home/shop.tsx` | `/home/shop` · screen | RB | V1 | 0 | — |
| 51 | `app/index.tsx` | `/` · redirect | RU | V2 | 1 | — |
| 52 | `app/legal/[docId].tsx` | `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · screen (dynamic) ×2 + layout | NA | V1 | 0 | — |
| 53 | `app/legal/_layout.tsx` | `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · layout | RU | V1 | 0 | — |
| 54 | `app/location-address.tsx` | `/location-address` (2,657 lines) · screen | RB | V4 | 11 | `971f8389` |
| 55 | `app/location-map.tsx` | `/location-map` · screen | RM | V2 | 0 | — |
| 56 | `app/location-map.web.tsx` | — · web-only stub (not in the Android/iOS bundle's native routes) | NA | V1 | 0 | — |
| 57 | `app/location.tsx` | `/location` · screen | RU | V4 | 6 | `971f8389` |
| 58 | `app/notifications/[id].tsx` | `/notifications/[id]` · screen (dynamic) | RU | V3 | 0 | — |
| 59 | `app/notifications/index.tsx` | `/notifications` · screen | RU | V3 | 2 | — |
| 60 | `app/orders/[id].tsx` | `/orders/[id]` · screen (dynamic) | RB | V2 | 10 | — |
| 61 | `app/orders/_layout.tsx` | orders · layout | RU | V1 | 0 | — |
| 62 | `app/orders/partner-chat.tsx` | `/orders/partner-chat` · screen | RU | V2 | 1 | — |
| 63 | `app/orders/payment-confirming.tsx` | `/orders/payment-confirming` · screen | RX | V3 | 1 | — |
| 64 | `app/orders/payment-failure.tsx` | `/orders/payment-failure` · screen | RU | V1 | 0 | — |
| 65 | `app/orders/payment-success.tsx` | — · screen | RU | V1 | 0 | — |
| 66 | `app/orders/raise-ticket.tsx` | `/orders/raise-ticket` · screen | RU | V2 | 4 | — |
| 67 | `app/orders/support-ticket-submit.tsx` | `/orders/support-ticket-submit` · screen | RU | V2 | 0 | — |
| 68 | `app/profile/_layout.tsx` | profile · layout | RU | V1 | 0 | — |
| 69 | `app/profile/about.tsx` | `/profile/language`, `/profile/about` · screen | NA | V1 | 0 | — |
| 70 | `app/profile/accessibility.tsx` | `/profile/accessibility` · screen | RU | V2 | 1 | — |
| 71 | `app/profile/addresses.tsx` | `/profile/addresses` · screen | RU | V2 | 4 | — |
| 72 | `app/profile/collections.tsx` | `/profile/collections` · screen | RU | V2 | 9 | — |
| 73 | `app/profile/delete-account.tsx` | `/profile/delete-account` · screen | RU | V2 | 1 | — |
| 74 | `app/profile/devices.tsx` | `/profile/devices` · screen | RU | V2 | 1 | — |
| 75 | `app/profile/edit.tsx` | `/profile/edit` · screen | RU | V2 | 4 | — |
| 76 | `app/profile/help.tsx` | `/profile/help` · screen | RO | V3 | 1 | — |
| 77 | `app/profile/index.tsx` | `/profile` (tab) · screen | RU | V2 | 7 | — |
| 78 | `app/profile/language.tsx` | `/profile/language`, `/profile/about` · screen | NA | V1 | 0 | — |
| 79 | `app/profile/legal/[docId].tsx` | `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · screen (dynamic) ×2 + layout | NA | V1 | 0 | — |
| 80 | `app/profile/legal/_layout.tsx` | `/profile/legal` (index) · layout | RU | V1 | 0 | — |
| 81 | `app/profile/legal/index.tsx` | `/profile/legal` (index) · layout + screen | NA | V1 | 0 | — |
| 82 | `app/profile/notifications.tsx` | `/profile/notifications` · screen | NA | V1 | 1 | — |
| 83 | `app/profile/referral-details/[filter].tsx` | `/profile/referral-details/[filter]` · screen (dynamic) | RU | V1 | 1 | — |
| 84 | `app/profile/referrals.tsx` | `/profile/referrals` · screen | RO | V3 | 3 | — |
| 85 | `app/profile/settings.tsx` | `/profile/settings` · screen | RU | V2 | 2 | — |
| 86 | `app/profile/subscription.tsx` | `/profile/subscription` · screen | RO | V2 | 2 | — |
| 87 | `app/profile/ticket-create.tsx` | `/profile/ticket-create` · screen | RU | V1 | 1 | — |
| 88 | `app/profile/ticket/[id].tsx` | `/profile/ticket/[id]` · screen (dynamic) | RU | V1 | 1 | — |
| 89 | `app/profile/verify-email.tsx` | `/profile/verify-email` · screen | RM | V2 | 5 | — |
| 90 | `app/search.tsx` | `/search` · screen (card, slides up) | RB | V3 | 4 | — |
| 91 | `app/support/[ticketId].tsx` | `/support/[ticketId]` · screen (dynamic) | RU | V3 | 0 | — |
| 92 | `app/support/_layout.tsx` | support · layout | RU | V1 | 0 | — |
| 93 | `app/support/index.tsx` | `/support` · screen | RU | V3 | 1 | — |
| 94 | `app/support/new.tsx` | `/support/new` · redirect (transparentModal) | NA | V1 | 0 | — |
| 95 | `app/support/raise.tsx` | `/support/raise` · screen (wraps RaiseTicketWizard) | RU | V1 | 0 | — |
| 96 | `app/wallet/_layout.tsx` | wallet · layout | RU | V1 | 0 | — |
| 97 | `app/wallet/add-money.tsx` | `/wallet/add-money` · screen | RX | V2 | 2 | — |
| 98 | `app/wallet/faq.tsx` | `/wallet/faq` · screen | RO | V1 | 0 | — |
| 99 | `app/wallet/index.tsx` | `/wallet` · screen | RX | V3 | 2 | — |
| 100 | `app/wallet/settings.tsx` | `/wallet/settings` · screen | RU | V1 | 1 | — |

## 4. Route records

Order follows the file list. "Inventory" fields are the reviewed 2026-12-21 rows, re-checked against current source by the extractor.

### 1. `apps/customer_app/app/(auth)/_layout.tsx`

- **Route / type:** — · layout · 15 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(auth)/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 2. `apps/customer_app/app/(auth)/login.tsx`

- **Route / type:** `/(auth)/login` · screen · 924 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText, 2 inline Modals
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useKeyboardBottomInset. React Query keys: none. Disk/MMKV: AsyncStorage
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/auth/otp/request` → `backend/src/modules/auth/auth.routes.ts:976` → merchant_parents, store_staff
- **Redis suitability:** RQ — R8-01 OTP send limiter (exists; make atomic, hashed keys, bounded timeout); Per-phone limits already live in Redis; in-memory fallback on Redis error (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, networkQuality.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(auth)/login.tsx`: loading 4, error 7, retry 0, offline 4, empty 0 (first: loading app/(auth)/login.tsx:12, app/(auth)/login.tsx:420; error app/(auth)/login.tsx:134, app/(auth)/login.tsx:148; offline app/(auth)/login.tsx:266, app/(auth)/login.tsx:275).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 3. `apps/customer_app/app/(auth)/otp.tsx`

- **Route / type:** `/(auth)/otp` · screen · 721 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** OtpCodeInputs
- **State:** Zustand in this file: useAuthStore. Hooks/stores via children: authStore. React Query keys: `PROFILE`. Disk/MMKV: 1 s resend timer (`:107`); writes profileCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/auth/otp/verify` → `backend/src/modules/auth/auth.routes.ts:1276` → customers, merchant_store_registration_progress, merchant_stores, merchant_subscriptions, merchant_parents, rider_device_change_events, riders, store_staff, +1 more
  - `POST /v1/auth/supabase/exchange-customer` → `backend/src/modules/auth/auth.routes.ts:2311` → customers
  - `POST /v1/auth/otp/request` → `backend/src/modules/auth/auth.routes.ts:976` → merchant_parents, store_staff
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/me/legal-consent` → `backend/src/modules/me/me.legal-consent.routes.ts:92` → no table found at this depth
  - `POST /v1/me/legal-consent` → `backend/src/modules/me/me.legal-consent.routes.ts:122` → customers
- **Redis suitability:** RQ — R8-01 resend limiter; R8-02 verify-attempt counter only if the provider does not already cap attempts; Verification stays with MSG91/Supabase — no OTP values in Redis (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, networkQuality.test.ts, otpDigitEdit.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(auth)/otp.tsx`: loading 4, error 12, retry 1, offline 0, empty 0 (first: loading app/(auth)/otp.tsx:11, app/(auth)/otp.tsx:482; error app/(auth)/otp.tsx:173, app/(auth)/otp.tsx:224; retry app/(auth)/otp.tsx:285).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 4. `apps/customer_app/app/(onboarding)/_layout.tsx`

- **Route / type:** — · layout · 16 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(onboarding)/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 5. `apps/customer_app/app/(onboarding)/consent.tsx`

- **Route / type:** `/(onboarding)/consent` · screen · 283 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: useScreenChromeStore. Hooks/stores via children: screenChromeStore. React Query keys: `PROFILE`. Disk/MMKV: none
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/legal-consent` → `backend/src/modules/me/me.legal-consent.routes.ts:92` → no table found at this depth
  - `POST /v1/me/legal-consent` → `backend/src/modules/me/me.legal-consent.routes.ts:122` → customers
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
- **Redis suitability:** RU — —; Customer write; Postgres is the record (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 3/3; handlers resolved: 3/3); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(onboarding)/consent.tsx`: loading 0, error 4, retry 0, offline 0, empty 0 (first: error app/(onboarding)/consent.tsx:63, app/(onboarding)/consent.tsx:67).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 6. `apps/customer_app/app/(onboarding)/index.tsx`

- **Route / type:** `/(onboarding)` · screen · 1106 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** HomeTabSkeletons
- **State:** Zustand in this file: useScreenChromeStore. Hooks/stores via children: screenChromeStore. React Query keys: `PROFILE`, `["referral","config","customer"]` (literal keys in this file: `referral`). Disk/MMKV: 60 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/me/email-availability` → `backend/src/modules/me/me.routes.ts:368` → customers
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `GET /v1/referral/preview` → `backend/src/modules/referral/referral.routes.ts:204` → customers, merchant_parents, riders
  - `POST /v1/referral/apply` → `backend/src/modules/referral/referral.routes.ts:381` → referral_install_clicks, customer_referrals, customers, merchant_parents, referral_campaigns, referral_codes, referral_device_attributions, referral_relationships, +4 more
- **Redis suitability:** RO — R3-03 public config (L1 in-process is enough today); Public, rarely changes (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(onboarding)/index.tsx`: loading 6, error 11, retry 4, offline 15, empty 0 (first: loading app/(onboarding)/index.tsx:13, app/(onboarding)/index.tsx:39; error app/(onboarding)/index.tsx:243, app/(onboarding)/index.tsx:333; retry app/(onboarding)/index.tsx:304, app/(onboarding)/index.tsx:311; offline app/(onboarding)/index.tsx:463, app/(onboarding)/index.tsx:465).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 7. `apps/customer_app/app/(onboarding)/permissions.tsx`

- **Route / type:** `/(onboarding)/permissions` · screen · 605 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** SmsPermissionBottomSheet, PermissionPromptBottomSheet
- **State:** Zustand in this file: useAuthStore, useNotificationPushPromptStore, useSmsPermissionStore. Hooks/stores via children: authStore, smsPermissionStore, notificationPushPromptStore. React Query keys: `PROFILE`. Disk/MMKV: none
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
  - `POST /v1/push/register` → `backend/src/modules/push/push.routes.ts:199` → expo_push_tokens, native_device_push_tokens
- **Redis suitability:** RU — —; No backend data (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(onboarding)/permissions.tsx`: loading 2, error 12, retry 4, offline 2, empty 0 (first: loading app/(onboarding)/permissions.tsx:4, app/(onboarding)/permissions.tsx:544; error app/(onboarding)/permissions.tsx:143, app/(onboarding)/permissions.tsx:160; retry app/(onboarding)/permissions.tsx:140, app/(onboarding)/permissions.tsx:161; offline app/(onboarding)/permissions.tsx:22, app/(onboarding)/permissions.tsx:446).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 8. `apps/customer_app/app/(tabs)/_layout.tsx`

- **Route / type:** tabs · layout · 199 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** CustomerTabBar, AndroidBackHandler
- **State:** Zustand in this file: useAuthStore. Hooks/stores via children: authStore, useCustomerServiceBlocks, useGeoServiceAvailability, useAddresses. React Query keys: `BLOCKS`, `ADDR`, `ACTLOC`, `geoServicesQueryKey`. Disk/MMKV: Service blocks polled every 180 s; geo services every 180 s with backoff
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/service-blocks` → `backend/src/modules/me/me.routes.ts:1096` → customers
  - `GET /v1/geo/services` → `backend/src/modules/geo/geo.routes.ts:144` → no table found at this depth
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `GET /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:397` → customer_active_location
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** freezeOnBlur:false on Home/Food/Orders and detachInactiveScreens={false}: hidden tabs keep rendering store/realtime updates.
- **Improvements:** None. Deliberate: Home unfrozen since 9d6deeb3/fa03f168 (frozen Home left cards untappable after resume and bounced Home->Food tab switches back within ~1 s); Food since c44fcfb7 (same bounce); Orders since 3c5ff840 (frozen Orders stuck on 'Loading orders...' after a blurred fetch).
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); code-path review: Tabs options (lines 120-197) and git history of freezeOnBlur.; unit-tested modules within 2 import hops: customerPrimaryTabNav.test.ts, floatingDockUiStore.test.ts, lastKnownLocationCache.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/_layout.tsx`: loading 0, error 1, retry 0, offline 0, empty 0 (first: error app/(tabs)/_layout.tsx:88).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Changing it needs a device A/B of the three bugs above; not done.

### 9. `apps/customer_app/app/(tabs)/food.tsx`

- **Route / type:** `/food` · alias · 14 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** renders `home/index`
- **State:** Zustand in this file: useCartStore, useClassicFoodChromeStore, useDietaryPreferenceStore, useDiscoveryFloatingChromeStore, useFloatingDockUiStore, useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: —. React Query keys: same (literal keys in this file: `active-location`, `classic-meals-under-price`, `classic-store-rails-grouped`, `flash-deals-presence`). Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RB — R4-01 geo-bucket store candidates; R4-03 food-home layout; R3-02 banners; Server time today 1–74 ms p50 (in-process caches); Redis matters once >1 backend instance (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** Same as home/index. `c51b2c5f` fix(customer): meals-under-price keeps its list while a new cell loads
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); code-path review: Alias of home/index (re-export).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, classicCategoryFromPrice.test.ts, floatingDockUiStore.test.ts, geoQueryKeys.test.ts, isRawCoordinateText.test.ts, mealsUnderPriceGroupedQuery.test.ts, +5 more; new test lib/mealsUnderPriceGroupedQuery.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/food.tsx` + `app/home/index.tsx`: loading 23, error 9, retry 7, offline 0, empty 9 (first: loading app/home/index.tsx:106, app/home/index.tsx:107; error app/home/index.tsx:552, app/home/index.tsx:736; retry app/home/index.tsx:1700, app/home/index.tsx:1704; empty app/home/index.tsx:3, app/home/index.tsx:155).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Same as home/index.

### 10. `apps/customer_app/app/(tabs)/index.tsx`

- **Route / type:** `/(tabs)` · screen · 680 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** HomeScreenHeader, HomeServicesRow, HomeTopStoresNearYou, HomePromoCarousel, HomeBrandBanner, HomeAdsStrip, weather
- **State:** Zustand in this file: useAppAssetsStore, useCustomerServiceBlockSheetStore, useLocationStore. Hooks/stores via children: useHomeScreenLayout, useFeaturedOffersHome, useCustomerGeoServiceAvailability, useCustomerServiceBlocks, useLocationWeather, useAddresses, useNearbyGroceryAvailability, useHomeSkeletonFlags; locationStore, appAssetsStore. React Query keys: `["featured-offers-home"…]`, `["weather"…]`, `["geo","services"…]`, `["merchants"…]`, `BLOCKS`, `WALLET`, `PREVENT`, service-offer-pill keys, `featuredOffersRideQueryKey` (literal keys in this file: `active-location`, `addresses`, `featured-offers-home`, `geo`, `merchants`, `wallet`, `weather`). Disk/MMKV: featuredOffersHomeCache, weatherCacheStorage, walletBalanceCache; promo carousel `setInterval` (`components/home/HomePromoCarousel.tsx:418`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/home-ads/customer` → `backend/src/modules/home-ads/home-ads.routes.ts:27` → home_ads
  - `GET /v1/offers/featured` → `backend/src/modules/offers/offers.routes.ts:1621` → customers
  - `GET /v1/geo/services` → `backend/src/modules/geo/geo.routes.ts:144` → no table found at this depth
  - `GET /v1/me/service-blocks` → `backend/src/modules/me/me.routes.ts:1096` → customers
  - `GET /v1/weather/location` → `backend/src/modules/weather/weather.routes.ts:96` → no table found at this depth
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
  - `POST /v1/prevent-services/check` → `backend/src/modules/prevent-services/preventServices.routes.ts:101` (suffix match) → no table found at this depth
- **Redis suitability:** RB — R3-01 app config; R3-02 regional banners; R6-05 weather (optional); Do not cache the whole personalised home under one key (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Grocery tile downloads the 50-row nearby list to test non-emptiness (shared with prefetch, no extra call). Home ads URL has a cache-buster but a 45 s module cache.
- **Improvements:** Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 7/7; handlers resolved: 7/7); code-path review: Error/empty handling lines located by search and read.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customerPrimaryTabNav.test.ts, geoHintsForCurrentPin.test.ts, geoQueryKeys.test.ts, isRawCoordinateText.test.ts, lastKnownLocationCache.test.ts, +8 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/index.tsx`: loading 29, error 1, retry 2, offline 0, empty 0 (first: loading app/(tabs)/index.tsx:35, app/(tabs)/index.tsx:36; error app/(tabs)/index.tsx:214; retry app/(tabs)/index.tsx:160, app/(tabs)/index.tsx:571).
- **Performance evidence:** Not measured.
- **Remaining limitations:** No offline banner on Home; relies on cached lists (merchantsListCache, foodHomeLayoutCache) as initialData.

### 11. `apps/customer_app/app/(tabs)/offers.tsx`

- **Route / type:** `/offers` · screen (hidden tab) · 150 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** HomeFeaturedOfferCard
- **State:** Zustand in this file: useLocationStore. Hooks/stores via children: useDebouncedCoords, locationStore. React Query keys: `["featured-offers-tab",lat,lng,pincode]` (literal keys in this file: `featured-offers-tab`). Disk/MMKV: 2 min
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/offers/featured` → `backend/src/modules/offers/offers.routes.ts:1621` → customers
- **Redis suitability:** RB — R5-03 versioned offer definitions per zone/store; Redemption limits stay transactional in Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Query and render branches 36-80.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customerPrimaryTabNav.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, +3 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/offers.tsx`: loading 4, error 0, retry 0, offline 0, empty 2 (first: loading app/(tabs)/offers.tsx:8, app/(tabs)/offers.tsx:36; empty app/(tabs)/offers.tsx:75, app/(tabs)/offers.tsx:137). Read: Spinner while loading without data. Gap: a failed fetch renders 'No offers right now' (empty state), not an error with retry (copy/UI change, not made).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 12. `apps/customer_app/app/(tabs)/orders.tsx`

- **Route / type:** `/orders` (tab) · screen · 1704 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideHistoryRow, RideActiveHistoryRow, ReorderUnavailableBottomSheet, HomeAdsStrip; GH ScrollView with `.map` (not virtualised)
- **State:** Zustand in this file: useLocationStore, useOrderStore, useScreenChromeStore. Hooks/stores via children: useReorderStoreEligibility, useAddresses; orderStore, locationStore. React Query keys: `["my-orders"]` (staleTime 0, `refetchOnMount`/`refetchOnWindowFocus` `"always"`, 8 s poll while active orders exist — `:749`), `["order",id]`, `["store-live-status",id]` (literal keys in this file: `my-orders`, `order`). Disk/MMKV: myOrdersCache (initialData), orderDetailCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders` → `backend/src/modules/orders/order.routes.ts:713` → merchant_store_ratings, orders_core, orders_core_items, orders_parcel, orders_ride, customers, merchant_menu_items, order_cancellation_reasons, +5 more
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/merchants/:id/live-status` → `backend/src/modules/merchants/merchant.routes.ts:954` → merchant_store_operating_hours, merchant_store_rush_windows
  - `POST /v1/distance/store-quote` → `backend/src/modules/distance/distance.routes.ts:175` → customers
  - `GET /v1/home-ads/customer` → `backend/src/modules/home-ads/home-ads.routes.ts:27` → home_ads
- **Redis suitability:** RX — R9-01 active-order summary (later, for poll cost at scale); History is per-customer and authoritative in Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Up to 50 orders rendered with .map in a ScrollView (not virtualised). 8 s poll while active orders exist (owned by Workstream D).
- **Improvements:** c8895a7b removed the tab's duplicate poll (root hydration owns it).
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); code-path review: Query at line 734 and error UI 1125-1145 read.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, customerPrimaryTabNav.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, locationSearchResultCache.test.ts, +9 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/orders.tsx`: loading 5, error 8, retry 2, offline 1, empty 4 (first: loading app/(tabs)/orders.tsx:13, app/(tabs)/orders.tsx:734; error app/(tabs)/orders.tsx:152, app/(tabs)/orders.tsx:734; retry app/(tabs)/orders.tsx:1138, app/(tabs)/orders.tsx:1143; offline app/(tabs)/orders.tsx:1129; empty app/(tabs)/orders.tsx:1130, app/(tabs)/orders.tsx:1153). Read: 'Couldn't load orders' with cloud-offline icon and Try again (refetch) at 1129-1143; initialData from myOrdersCache keeps the list visible offline.
- **Performance evidence:** Not measured.
- **Remaining limitations:** Virtualisation deferred (scroll/layout change needs a device test). Poll cadence owned by Workstream D.

### 13. `apps/customer_app/app/(tabs)/profile.tsx`

- **Route / type:** `/profile` (tab) · screen · 1078 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GmitraPlusMembershipSheet, MembershipActiveSheet, ProfilePhoto sheets, RazorpayCheckoutModal
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile, useCustomerSubscription; walletChromeStore. React Query keys: `PROFILE`, `SUB`, `PLANS`, `["referral","config","customer"]` (literal keys in this file: `referral`). Disk/MMKV: 30 s expiry ticker (`:240`), animation interval (`:76`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/subscription/subscribe` → `backend/src/modules/subscription/customer-subscription.routes.ts:71` → customer_subscriptions, customers, subscription_plan_prices, subscription_plans
  - `POST /v1/subscription/verify-payment` → `backend/src/modules/subscription/customer-subscription.routes.ts:97` → customer_subscriptions, customers, payment_events, subscription_plan_prices, subscription_plans
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/subscription/current` → `backend/src/modules/subscription/customer-subscription.routes.ts:49` → customer_subscriptions, customers, order_cancellation_reasons, order_refunds, orders_core, subscription_plan_benefits, subscription_plans
  - `GET /v1/subscription-plans/active` → `backend/src/modules/subscription/customer-subscription.routes.ts:39` → subscription_plans
  - `POST /v1/me/profile-image` → `backend/src/modules/me/me.routes.ts:1161` → customers
- **Redis suitability:** RU — —; Per-customer indexed reads; wallet = ledger (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 7/7; handlers resolved: 7/7); unit-tested modules within 2 import hops: customerPrimaryTabNav.test.ts, lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, razorpayNativeOutcome.test.ts, systemChromeInsets.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/(tabs)/profile.tsx`: loading 2, error 14, retry 1, offline 0, empty 0 (first: loading app/(tabs)/profile.tsx:8, app/(tabs)/profile.tsx:586; error app/(tabs)/profile.tsx:271, app/(tabs)/profile.tsx:311; retry app/(tabs)/profile.tsx:314).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 14. `apps/customer_app/app/+native-intent.ts`

- **Route / type:** — · deep-link rewriter · 80 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: addressShareLink.test.ts, geoOpenLink.test.ts, restaurantShareLink.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/+native-intent.ts`: loading 0, error 2, retry 0, offline 0, empty 0 (first: error app/+native-intent.ts:36, app/+native-intent.ts:75).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 15. `apps/customer_app/app/_layout.tsx`

- **Route / type:** root · layout · 1809 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ~40 root mounts: GlobalFloatingCart, CheckoutBottomSheetHost, CheckoutPaymentFailedSheet, CartCheckoutGateHost, CartUpdatedModal, FlashSaleQtyLimitSheetHost, ServiceBlocked/AccountBlocked/ServiceBlock hosts, CustomerPermissionSheetsHost, PushNotificationBootstrap, LiveOrderProgressNotification, LegalConsentGate, 9 `*Prefetch` components, WeatherRealtimeSync, LocationWatchSync, CustomerResumeReconcile, AppErrorBoundary
- **State:** Zustand in this file: useAppAssetsStore, useAuthStore, useCartStore, useFavoriteLocationsStore, useLanguageStore, useLocationStore, useRecentLocationStore, useRecentlyRemovedStore, useScreenChromeStore, useSmsPermissionStore, useStoreStatusStore. Hooks/stores via children: useActiveOrdersHydration, useOrderRealtime, usePreventServicesRealtime, useRiderOnlineCheckRealtime, useStoreStatusRealtime, useDiscoveryLayout; 11 stores. React Query keys: `["referral","config","customer"]`, `["my-orders"]` and all prefetch keys (literal keys in this file: `referral`). Disk/MMKV: See section 5
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/pending/:id` → `backend/src/modules/orders/order.routes.ts:1408` → customers, pending_orders
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `POST /v1/referral/apply` → `backend/src/modules/referral/referral.routes.ts:381` → referral_install_clicks, customer_referrals, customers, merchant_parents, referral_campaigns, referral_codes, referral_device_attributions, referral_relationships, +4 more
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
- **Redis suitability:** RO — R3-01 public config; WS ticket burn already in Redis (ws-gateway); Payment recovery and auth stay DB/provider-authoritative (RX) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Unfiltered merchant_stores realtime subscription on every device (hooks/useStoreStatusRealtime.ts). Each event with a non-empty menu invalidated every ["merchants"]/["search"]/["food-home"] query and, for stores opened this session, re-serialised the persisted menu blob. RootStack re-renders on chrome-value changes: these coincide with navigations that re-render the navigator anyway (zustand selectors skip equal values), so no separate cost was shown.
- **Improvements:** 454b4ad4 (list refetch only on visibility change), c9b42bc0 (no-op live-status patch dropped), 971f8389 (teardown clears location suggestions). `454b4ad4` perf(customer): refetch store lists only when a store's visibility changes `c9b42bc0` perf(customer): drop live-status patches that change nothing `971f8389` fix(customer): keep location suggestions out of the next account
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); code-path review: RootStack (lines 1573-1808): subscriptions = insets, segments, discovery layout flag, 3 screen-chrome values; StoreStatusRealtimeSync (1035-1096); ReactQueryFocusSync (focusManager wired to AppState); QueryClient defaults (lib/queryClient.ts).; unit-tested modules within 2 import hops: addressShareLink.test.ts, appHealthPayload.test.ts, applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, customer-push-tray-match.test.ts, customerPrimaryTabNav.test.ts, +28 more; new test lib/storeListVisibilityTracker.test.ts (green, sabotage-checked); new test lib/patchMerchantLiveStatus.test.ts (green, sabotage-checked); new test lib/locationSearchResultCache.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/_layout.tsx`: loading 2, error 23, retry 2, offline 0, empty 0 (first: loading app/_layout.tsx:77, app/_layout.tsx:981; error app/_layout.tsx:260, app/_layout.tsx:274; retry app/_layout.tsx:517, app/_layout.tsx:554). Read: AppErrorBoundary around the navigator (NavigatorWithRecovery, resetKey = segments) and exported ErrorBoundary (line 998). Offline: lib/networkQuality.ts feeds adaptive timeouts/retries; no global offline banner; RQ onlineManager not wired.
- **Performance evidence:** Request counts from code (unmeasured): before, every merchant_stores UPDATE event for a store with a visible menu caused 3 prefix invalidations; every active ["merchants"] observer refetched (e.g. Food home list, Home grocery tile list). The backend rewrites a store row on each schedule tick for due stores and on merchant-app status polls (at most once per store per 20 s, partner-store-status-snapshot.ts:56-68). After: 0 refetches for repeated heartbeats; 1 per real change or first sighting of an unlisted store.
- **Remaining limitations:** Server-side filtering of the realtime stream (per-store channels or a filter) is infrastructure work and was not done; the client still receives every merchant_stores UPDATE. React Query onlineManager is not wired to NetInfo, so refetchOnReconnect never fires (see decision D-6). RootStack left as is.

### 16. `apps/customer_app/app/address/save.tsx`

- **Route / type:** `/address/save?id=` · screen (deep-link target) · 199 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** SharedAddressSaveSheet
- **State:** Zustand in this file: useAuthStore, useLocationStore. Hooks/stores via children: authStore. React Query keys: `ADDR` (literal keys in this file: `addresses`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/public/address-share/:token/preview` → `backend/src/modules/addresses/address-share.routes.ts:16` → address_share_links
  - `POST /v1/me/address-share/claim` → `backend/src/modules/addresses/address-share.routes.ts:79` → address_share_links, customer_active_location, customer_addresses, customers
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
- **Redis suitability:** RU — R11-03 delete customer-scoped keys on change (if any are added); Customer write (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 3/3; handlers resolved: 3/3); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, +4 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/address/save.tsx`: loading 2, error 6, retry 0, offline 0, empty 0 (first: loading app/address/save.tsx:9, app/address/save.tsx:158; error app/address/save.tsx:47, app/address/save.tsx:78).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 17. `apps/customer_app/app/checkout/_layout.tsx`

- **Route / type:** checkout · layout · 121 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** CartHeader
- **State:** Zustand in this file: useCartStore. Hooks/stores via children: useDiscoveryLayout, cartStore. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, locationFlow.test.ts, recentlyRemovedStore.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/_layout.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 18. `apps/customer_app/app/checkout/index.tsx`

- **Route / type:** `/checkout` · modal · 12516 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ~35 children: BillSummarySheet, CheckoutOffersSheet, CheckoutPaymentMethodsSheet, CheckoutUpiQrPayModal, CheckoutPaymentStatusSheet, RazorpayCheckoutModal, CouponAvailable/Apply, MissedOffer sheets, DonateWith, OutOfDeliveryZone, StoreScheduleSheet, ItemCustomizationSheet, 6 inline Modals
- **State:** Zustand in this file: useAuthStore, useCartCheckoutGateStore, useCartStore, useCheckoutAddressHandoffStore, useCheckoutOfferStore, useCheckoutPaymentFailureStore, useCheckoutSheetStore, useLocationStore, useOrderStore, useRecentlyRemovedStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useStoreDeliveryQuote, useEnsureStoreLiveStatus, useLocationWeather, useRiderOnlineCheckRealtime, useCouponAvailablePrompt, useCustomerSubscription; 12 stores (cart, location, order, checkoutSheet, checkoutOffer, paymentFailure, cartCheckoutGate, checkoutAddressHandoff…). React Query keys: `["merchant-about",id]`, `SUB`, `ADDR`, `PROFILE`, `WALLET`, `ACTLOC`, `["store-delivery-quote",id,addr,"checkout-address-sheet"]`, `MERCHANT(id)`, store-offers key, `buildBillingCalculateQueryKey(...)`, `buildCheckoutOffersQueryKey(...)`, `["billing-ruleset-version"]`, `["my-orders"]` (literal keys in this file: `active-location`, `addresses`, `billing-calculate`, `billing-checkout-offers`, `billing-ruleset-version`, `me`, `merchant`, `merchant-about`, `my-orders`, `store-delivery-quote`, `wallet`). Disk/MMKV: Calculate 30 s; ruleset polled every 60 s when idle (`checkout/index.tsx:3386`); 50 `useEffect`s; quantity stepper and timer intervals (`:1095`, `:2295`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/billing/calculate` → `backend/src/modules/billing/billing.routes.ts:394` → customers, billing_delivery_rate_cards, billing_delivery_slabs, billing_discount_usages, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, +14 more
  - `GET /v1/billing/checkout-offers` → `backend/src/modules/billing/billing.routes.ts:685` → customers, billing_delivery_rate_cards, billing_delivery_slabs, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, billing_pricing_rules, +8 more
  - `GET /v1/billing/ruleset-version` → `backend/src/modules/billing/billing.routes.ts:379` → billing_ruleset_version
  - `POST /v1/orders/pending` → `backend/src/modules/orders/order.routes.ts:1152` → customers, customer_active_location, customer_addresses, customer_service_blocks, customer_wallet, merchant_menu_item_addons, merchant_menu_item_customizations, merchant_menu_items, +1 more
  - `POST /v1/orders/finalize` → `backend/src/modules/orders/order.routes.ts:1236` → customers, orders_core, customer_wallet, customer_wallet_transactions, ledger_accounts, ledger_entries, ledger_journals, ledger_references, +18 more
  - `POST /v1/orders/finalize-wallet` → `backend/src/modules/orders/order.routes.ts:1321` → customers, orders_core, customer_wallet, customer_wallet_transactions, ledger_accounts, ledger_entries, ledger_journals, ledger_references, +18 more
  - `GET /v1/orders/pending/:id` → `backend/src/modules/orders/order.routes.ts:1408` → customers, pending_orders
  - `POST /v1/orders/pending/abandon` → `backend/src/modules/orders/order.routes.ts:1529` → customers, payment_events, pending_orders
  - `POST /v1/orders/:id/cancel` → `backend/src/modules/orders/order.routes.ts:5478` → no table found at this depth
  - `GET /v1/payment/methods` → `backend/src/modules/payment/payment.routes.ts:1344` → no table found at this depth
  - `POST /v1/payment/create-order` → `backend/src/modules/payment/payment.routes.ts:1165` → pending_orders
  - `POST /v1/payment/checkout-qr` → `backend/src/modules/payment/payment.routes.ts:1405` → orders_core_payments, pending_orders, customers
  - `POST /v1/payment/upi-intent` → `backend/src/modules/payment/payment.routes.ts:1614` → no table found at this depth
  - `POST /v1/payment/checkout/fail` → `backend/src/modules/payment/payment.routes.ts:1779` → pending_orders, customer_wallet_transactions, customers, merchant_ctm_pricing_snapshot, merchant_offer_usages, offer_order_applications, order_item_commission_snapshots, orders_core, +5 more
  - `POST /v1/payment/dummy/fail` → `backend/src/modules/payment/payment.routes.ts:1706` → customers, orders_core, payment_events, pending_orders
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `PATCH /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:226` (prefix+:id match) → customer_active_location, customer_addresses
  - `DELETE /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:285` (prefix+:id match) → customer_active_location, customer_addresses
  - `POST /v1/me/addresses/:id/default` → `backend/src/modules/addresses/address.routes.ts:370` → customer_addresses
  - `PUT /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:452` → customer_active_location, customer_addresses
  - `POST /v1/me/addresses/:id/share-link` → `backend/src/modules/addresses/address-share.routes.ts:38` → address_share_links, customer_addresses, customers
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/merchants/:id/about` → `backend/src/modules/merchants/merchant.routes.ts:990` → no table found at this depth
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/merchants/:id/live-status` → `backend/src/modules/merchants/merchant.routes.ts:954` → merchant_store_operating_hours, merchant_store_rush_windows
  - `POST /v1/distance/store-quote` → `backend/src/modules/distance/distance.routes.ts:175` → customers
  - `GET /v1/geo/dispatch-serviceability` → `backend/src/modules/geo/geo.routes.ts:186` → no table found at this depth
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
  - `GET /v1/offers/store/:id` → `backend/src/modules/offers/offers.routes.ts:1512` → customers, flash_sale_redemptions
  - `GET /v1/subscription/current` → `backend/src/modules/subscription/customer-subscription.routes.ts:49` → customer_subscriptions, customers, order_cancellation_reasons, order_refunds, orders_core, subscription_plan_benefits, subscription_plans
  - `GET /v1/subscription-plans/active` → `backend/src/modules/subscription/customer-subscription.routes.ts:39` → subscription_plans
  - `GET /v1/weather/location` → `backend/src/modules/weather/weather.routes.ts:96` → no table found at this depth
- **Redis suitability:** RB — R7-01 pricing rulesets by version; R7-02 commission/offer config; R6-01 store route quote; Final payable is computed per request on the server (RX); idempotency stays in Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Ruleset version polled every 60 s while idle; 12.5k-line component with ~50 effects.
- **Improvements:** d6b8f174 (no whole-menu warm-up). No change in this pass (money path).
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 32/32; handlers resolved: 32/32); code-path review: Ruleset poll 3367-3405; error helpers (isNetworkError/getNetworkErrorMessage import).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, billSummaryToPay.test.ts, checkout-discount-display.test.ts, checkoutBillStatus.test.ts, checkoutHeaderInset.test.ts, checkoutOfferMinOrder.test.ts, +25 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/index.tsx`: loading 39, error 46, retry 24, offline 4, empty 3 (first: loading app/checkout/index.tsx:14, app/checkout/index.tsx:89; error app/checkout/index.tsx:1530, app/checkout/index.tsx:1716; retry app/checkout/index.tsx:1606, app/checkout/index.tsx:3399; offline app/checkout/index.tsx:115, app/checkout/index.tsx:2824; empty app/checkout/index.tsx:6924, app/checkout/index.tsx:8482).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Ruleset poll and component split left for a decision (D-2); see report.

### 19. `apps/customer_app/app/checkout/parcel-fare.tsx`

- **Route / type:** `/checkout/parcel-fare` · modal · 82 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ParcelFareCheckoutScreen, ParcelFarePaymentSuccessSheet
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile. React Query keys: `["order",id]`, `["parcel-fare-bill",id]`, `["parcelOrderStatus",id]` (literal keys in this file: `order`). Disk/MMKV: 15 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `POST /v1/orders/:id/parcel-fare-bill` → `backend/src/modules/orders/order.routes.ts:4088` → no table found at this depth
  - `POST /v1/orders/:id/parcel-fare-payment` → `backend/src/modules/orders/order.routes.ts:4169` → no table found at this depth
  - `POST /v1/payment/create-order` → `backend/src/modules/payment/payment.routes.ts:1165` → pending_orders
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
- **Redis suitability:** RX — —; Financial; Postgres + gateway truth (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 5/5; handlers resolved: 5/5); unit-tested modules within 2 import hops: ride-fare-gate.refund.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/parcel-fare.tsx`: loading 7, error 4, retry 0, offline 0, empty 0 (first: loading app/checkout/parcel-fare.tsx:2, app/checkout/parcel-fare.tsx:26; error app/checkout/parcel-fare.tsx:26, app/checkout/parcel-fare.tsx:42).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 20. `apps/customer_app/app/checkout/ride-fare-success.tsx`

- **Route / type:** `/checkout/ride-fare-success` · modal (re-export of RideFarePaymentSuccessScreen) · 2 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: Countdown interval (`RideFarePaymentSuccessScreen.tsx:40`)
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/ride-fare-success.tsx` + `components/ride/RideFarePaymentSuccessScreen.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 21. `apps/customer_app/app/checkout/ride-fare.tsx`

- **Route / type:** `/checkout/ride-fare` · modal · 51 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideFareCheckoutScreen, RideCheckoutBillSummary, CheckoutOffersSheet, RazorpayCheckoutModal
- **State:** Zustand in this file: useLocationStore. Hooks/stores via children: useProfile. React Query keys: `["order",id]`, `WALLET`, `ADDR`, `["my-orders","active-rides"]` (literal keys in this file: `addresses`, `my-orders`, `order`, `ride-fare-bill`, `ride-fare-checkout-offers`, `wallet`). Disk/MMKV: staleTime 0, 30 s and 60 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `POST /v1/orders/:id/ride-fare-bill` → `backend/src/modules/orders/order.routes.ts:3853` → customers, orders_core
  - `POST /v1/orders/:id/ride-fare-payment` → `backend/src/modules/orders/order.routes.ts:4013` → no table found at this depth
  - `POST /v1/payment/create-order` → `backend/src/modules/payment/payment.routes.ts:1165` → pending_orders
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
- **Redis suitability:** RX — —; Financial; Postgres + gateway truth (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, ride-fare-gate.refund.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/ride-fare.tsx` + `components/ride/RideFareCheckoutScreen.tsx`: loading 11, error 9, retry 0, offline 0, empty 0 (first: loading app/checkout/ride-fare.tsx:1, app/checkout/ride-fare.tsx:15; error app/checkout/ride-fare.tsx:15, app/checkout/ride-fare.tsx:34).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 22. `apps/customer_app/app/checkout/shop-cart.tsx`

- **Route / type:** `/checkout/shop-cart` · modal · 208 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** CartHeader, shop data
- **State:** Zustand in this file: useShopCartStore. Hooks/stores via children: shopCartStore. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — —; Cart interactions stay local; server validates at checkout (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/shop-cart.tsx`: loading 0, error 0, retry 0, offline 0, empty 2 (first: empty app/checkout/shop-cart.tsx:33, app/checkout/shop-cart.tsx:142).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 23. `apps/customer_app/app/checkout/success.tsx`

- **Route / type:** `/checkout/success` · modal · 1024 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** OrderDeliveryDetailsCard
- **State:** Zustand in this file: useScreenChromeStore. Hooks/stores via children: screenChromeStore. React Query keys: `["order",id]` (literal keys in this file: `order`). Disk/MMKV: 1 s auto-track countdown (`success.tsx:559`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
- **Redis suitability:** RX — Realtime push via Redis Pub/Sub (exists) + polling; Status authority = Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Order query 406-410 and loading row 680-690.. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/checkout/success.tsx`: loading 4, error 3, retry 0, offline 0, empty 0 (first: loading app/checkout/success.tsx:9, app/checkout/success.tsx:406; error app/checkout/success.tsx:530, app/checkout/success.tsx:531). Read: 'Loading order details…' spinner while loading. Gap: on error the card renders with route-param fallbacks only (no error state).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 24. `apps/customer_app/app/group/[groupOrderId].tsx`

- **Route / type:** `/group/[groupOrderId]` · screen (dynamic) · 301 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: useLocationStore, useStoreStatusStore. Hooks/stores via children: useProfile, useEnsureStoreLiveStatus. React Query keys: `PROFILE`, `LIVE(id)`. Disk/MMKV: No group-order backend call found (client-side share only — **unverified**)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants/:id/live-status` → `backend/src/modules/merchants/merchant.routes.ts:954` → merchant_store_operating_hours, merchant_store_rush_windows
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
- **Redis suitability:** RM — —; Low traffic; measure before any cache (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: Whole data path (40-75).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, reverseGeocodeCacheKey.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/group/[groupOrderId].tsx`: loading 0, error 5, retry 0, offline 0, empty 0 (first: error app/group/[groupOrderId].tsx:47, app/group/[groupOrderId].tsx:56). Read: 'Invalid group order' state without an id; share errors -> Alert. No group-order backend call: participants are local state (client-only feature as the inventory noted).
- **Performance evidence:** No requests of its own beyond profile and live-status.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 25. `apps/customer_app/app/group/_layout.tsx`

- **Route / type:** group · layout · 14 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** —
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/group/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 26. `apps/customer_app/app/home/_layout.tsx`

- **Route / type:** home · layout · 159 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AndroidBackHandler
- **State:** Zustand in this file: useAuthStore. Hooks/stores via children: useDiscoveryLayout, authStore. React Query keys: —. Disk/MMKV: FHL cache read
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/_layout.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 27. `apps/customer_app/app/home/category/[slug].tsx`

- **Route / type:** `/home/category/[slug]` · screen (dynamic) · 1919 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GMRestaurantCardV2, DiscoveryRestaurantCard, LovedMerchantsHorizontal, 2 inline Modals
- **State:** Zustand in this file: useDietaryPreferenceStore, useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useFoodHomeLayout, useDebouncedCoords; dietaryPreferenceStore. React Query keys: `["merchants",category,lat,lng,veg,type]`, `UAC(type)` (literal keys in this file: `category-dish-stores`, `merchants`). Disk/MMKV: 60 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
  - `GET /v1/merchants/by-dish-category` → `backend/src/modules/merchants/merchant.routes.ts:689` → merchant_menu_categories, merchant_menu_items, merchant_stores
- **Redis suitability:** RB — R4-02 geo-bucket × category list cache; Exact radius/serviceability re-checked per request (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** 85e2c8f2 (one list across category tabs). Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: Merchants query 340-375 (veg index 5 verified against the key).; unit-tested modules within 2 import hops: ViewportGate.test.tsx, appAssetDisplayUri.test.ts, applyActiveLocationFromBackend.test.ts, geoQueryKeys.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, +10 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/category/[slug].tsx`: loading 10, error 1, retry 0, offline 0, empty 3 (first: loading app/home/category/[slug].tsx:10, app/home/category/[slug].tsx:39; error app/home/category/[slug].tsx:270; empty app/home/category/[slug].tsx:767, app/home/category/[slug].tsx:1153).
- **Performance evidence:** Unmeasured: N tab switches -> 1 request (+1 for 'all').
- **Remaining limitations:** Category filtering is client-side over 20/50 rows.

### 28. `apps/customer_app/app/home/crazy-deals.tsx`

- **Route / type:** `/home/crazy-deals` · screen · 202 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** DiscoveryRestaurantCard
- **State:** Zustand in this file: useDietaryPreferenceStore, useLocationStore. Hooks/stores via children: useAddresses, useLocationWeather, useDebouncedCoords. React Query keys: `MERCHANTS(...)`. Disk/MMKV: merchantsListCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
- **Redis suitability:** RB — R5-03 offer definitions (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Merchants query 70-103 (veg index 2 verified against merchantsQueryKey).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantMenuCache.test.ts, merchantsListReuse.test.ts, networkQuality.test.ts, +5 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/crazy-deals.tsx`: loading 0, error 0, retry 1, offline 0, empty 1 (first: retry app/home/crazy-deals.tsx:145; empty app/home/crazy-deals.tsx:151). Read: RefreshControl pull-to-refresh (line 143); ListEmptyComponent (151).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 29. `apps/customer_app/app/home/free-packaging.tsx`

- **Route / type:** `/home/free-packaging` · screen · 496 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** DiscoveryPackagingGridCard, DiscoveryPackagingFilterRow
- **State:** Zustand in this file: useDietaryPreferenceStore, useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: same as crazy-deals. React Query keys: `MERCHANTS(...)`, `UAC(type)`. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
  - `GET /v1/user-app/categories` → `backend/src/modules/merchant-menu/merchant-menu.routes.ts:369` → merchant_menu_categories, merchant_menu_combos, merchant_menu_items
- **Redis suitability:** RB — R4-02 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: Merchants query (veg index 2 verified).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, isRawCoordinateText.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantMenuCache.test.ts, merchantsListReuse.test.ts, +6 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/free-packaging.tsx`: loading 0, error 0, retry 1, offline 0, empty 3 (first: retry app/home/free-packaging.tsx:353; empty app/home/free-packaging.tsx:359, app/home/free-packaging.tsx:364). Read: RefreshControl (351); ListEmptyComponent (359).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 30. `apps/customer_app/app/home/grocery.tsx`

- **Route / type:** `/home/grocery` · screen (re-export of `features/grocery-home/GroceryGridFirstHomeScreen`) · 2 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** FoodHomeHeroCarousel, GMRestaurantCardV2, FoodHomeCategoryTabs
- **State:** Zustand in this file: useFloatingDockUiStore, useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useGroceryHomeLayout, useAddresses, useDebouncedCoords. React Query keys: `MERCHANTS(...)`, `UAC("grocery")`, `["grocery-home-layout"…]` (literal keys in this file: `grocery-home-category-stores`). Disk/MMKV: layout 10 min
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants/by-dish-category` → `backend/src/modules/merchants/merchant.routes.ts:689` → merchant_menu_categories, merchant_menu_items, merchant_stores
  - `GET /v1/geo/grocery-home-layout` → `backend/src/modules/geo/geo.routes.ts:112` → cxapp_state_grocery_home_layout
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
- **Redis suitability:** RB — R3-03 categories; R4-03 grocery layout (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** a509c6b8 (layout key). Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 3/3; handlers resolved: 3/3); code-path review: Re-export of features/grocery-home/GroceryGridFirstHomeScreen.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, floatingDockUiStore.test.ts, merchantsListReuse.test.ts, safe-text.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/grocery.tsx` + `features/grocery-home/GroceryGridFirstHomeScreen.tsx`: loading 8, error 2, retry 3, offline 0, empty 4 (first: loading features/grocery-home/GroceryGridFirstHomeScreen.tsx:60, features/grocery-home/GroceryGridFirstHomeScreen.tsx:242; error features/grocery-home/GroceryGridFirstHomeScreen.tsx:245, features/grocery-home/GroceryGridFirstHomeScreen.tsx:432; retry features/grocery-home/GroceryGridFirstHomeScreen.tsx:469, features/grocery-home/GroceryGridFirstHomeScreen.tsx:473; empty features/grocery-home/GroceryGridFirstHomeScreen.tsx:59, features/grocery-home/GroceryGridFirstHomeScreen.tsx:782).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 31. `apps/customer_app/app/home/index.tsx`

- **Route / type:** `/home` · screen · 4332 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ~28 children: FoodHomeHeroCarousel, FoodOffersRibbonCarousel, FoodHomeGridFirstHeader/StickyChrome, FoodHomeFilterRow, FoodHomeCategoryTabs, GMRestaurantCardV2, ClassicStoreWithItemsCard, LovedMerchantsHorizontal, FoodHomeUnder250Section, VegMode sheet/popover, ItemCustomizationSheet
- **State:** Zustand in this file: useCartStore, useClassicFoodChromeStore, useDietaryPreferenceStore, useDiscoveryFloatingChromeStore, useFloatingDockUiStore, useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useFoodHomeLayout, useFeaturedOffersHome, useStoreBookmarks, useRecentlyViewedStores, usePreventServicesAtPin, useAddresses, useLocationWeather; 8 stores. React Query keys: `MERCHANTS(...)`, `UAC("food")`, `["flash-deals-presence",lat,lng,veg]`, `ACTLOC`, `MERCHANT(id)`, `LIVE(id)`, `menuItemConfigQueryKey`, `["ordered-together",sid,iid]`, `BOOKMARKS`, `PREVENT` (literal keys in this file: `active-location`, `classic-meals-under-price`, `classic-store-rails-grouped`, `flash-deals-presence`). Disk/MMKV: merchantsListCache, foodHomeLayoutCache, merchantMenuCache, merchantHeroWarmCache; 4 carousel/ticker intervals (`FoodOffersRibbonCarousel.tsx:237,400`, `FoodHomeHeroCarousel.tsx:321`, `FoodHomeGridFirstHeader.tsx:165`); FlashList used
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/food-home/items-under-price` → `backend/src/modules/merchants/merchant.routes.ts:1533` → customers, merchant_menu_item_images, merchant_menu_items, merchant_stores
  - `GET /v1/geo/food-home-layout` → `backend/src/modules/geo/geo.routes.ts:80` → cxapp_state_food_home_layout
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
  - `GET /v1/user-app/categories` → `backend/src/modules/merchant-menu/merchant-menu.routes.ts:369` → merchant_menu_categories, merchant_menu_combos, merchant_menu_items
  - `GET /v1/bookmarks` → `backend/src/modules/bookmarks/bookmark.routes.ts:28` → no table found at this depth
  - `POST /v1/bookmarks` → `backend/src/modules/bookmarks/bookmark.routes.ts:80` → merchant_stores
  - `GET /v1/hidden-stores` → `backend/src/modules/hidden-stores/hidden-stores.routes.ts:23` → no table found at this depth
  - `POST /v1/hidden-stores` → `backend/src/modules/hidden-stores/hidden-stores.routes.ts:46` → merchant_stores
  - `POST /v1/prevent-services/check` → `backend/src/modules/prevent-services/preventServices.routes.ts:101` (suffix match) → no table found at this depth
  - `GET /v1/weather/location` → `backend/src/modules/weather/weather.routes.ts:96` → no table found at this depth
  - `GET /v1/merchants/:id/live-status` → `backend/src/modules/merchants/merchant.routes.ts:954` → merchant_store_operating_hours, merchant_store_rush_windows
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/merchants/:sid/menu/items/:iid/full-config` → `backend/src/modules/merchants/merchant.routes.ts:781` → customers, merchant_menu_item_addons, merchant_menu_item_images, merchant_menu_item_variants, merchant_menu_items
- **Redis suitability:** RB — R3-01, R3-02, R4-01 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Classic rails and flash-deals presence each call items-under-price/grouped with different shapes (50x10, 40x6): separate keys, separate requests.
- **Improvements:** a509c6b8 (rails keyed by ~110 m cell); c51b2c5f (meals-under-price prefetch now fills exactly the key the screen reads, via one key builder). Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store. `c51b2c5f` fix(customer): meals-under-price keeps its list while a new cell loads
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 13/13; handlers resolved: 13/13); code-path review: Rail queries 1025-1090, grouped prefetch 1459-1500.; unit-tested modules within 2 import hops: ViewportGate.test.tsx, applyActiveLocationFromBackend.test.ts, classicCategoryFromPrice.test.ts, customerPrimaryTabNav.test.ts, floatingDockUiStore.test.ts, geoQueryKeys.test.ts, +19 more; new test lib/mealsUnderPriceGroupedQuery.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/index.tsx`: loading 23, error 9, retry 7, offline 0, empty 9 (first: loading app/home/index.tsx:106, app/home/index.tsx:107; error app/home/index.tsx:552, app/home/index.tsx:736; retry app/home/index.tsx:1700, app/home/index.tsx:1704; empty app/home/index.tsx:3, app/home/index.tsx:155).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Two grouped calls on Classic layout could be one superset call; not changed (different maxPrice semantics).

### 32. `apps/customer_app/app/home/meals-under-price.tsx`

- **Route / type:** `/home/meals-under-price` · screen · 1027 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MealsUnderPriceStoreBlock, FilterRow, SortSheet, ItemCustomizationSheet
- **State:** Zustand in this file: useCartCheckoutGateStore, useCartStore, useCheckoutSheetStore, useDietaryPreferenceStore, useLocationStore, useMealsUnderPriceCartUiStore, useScreenChromeStore. Hooks/stores via children: useFoodHomeLayout, useAddresses; cartStore, checkoutSheetStore, cartCheckoutGateStore. React Query keys: `["merchants-meals-under-price",lat,lng,veg]`, `["meals-under-price-menu-prices",storeIds]`, `UAC` (literal keys in this file: `addresses`, `meals-under-price-menu-prices`, `merchants-meals-under-price`). Disk/MMKV: 5 min
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
  - `GET /v1/food-home/items-under-price/grouped` → `backend/src/modules/merchants/merchant.routes.ts:1591` → customers, merchant_menu_item_images, merchant_menu_items, merchant_stores
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
- **Redis suitability:** RB — R4-04 geo-bucket items-under-price; Server 74 ms p50 today (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** placeholderData read the veg flag at key index 4 (maxPrice since e0bc5a34), so the previous list never stayed up while a new cell loaded: every key change showed the skeleton. One full GET /merchants/:id/menu per listed store (lib/mealsUnderPriceMenuSync.ts).
- **Improvements:** c51b2c5f: placeholder restored (veg flag read from the key itself); grouped key bucketed to the ~110 m cell; screen and Food-home prefetch share one key builder. `c51b2c5f` fix(customer): meals-under-price keeps its list while a new cell loads
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); code-path review: Grouped query 371-400, merchants query, menu-price sync 517-538, loading/empty flags 673-675.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, geoQueryKeys.test.ts, itemOfferDisplay.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, mealsUnderPriceGroupedQuery.test.ts, +11 more; new test lib/mealsUnderPriceGroupedQuery.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/meals-under-price.tsx`: loading 5, error 7, retry 1, offline 0, empty 4 (first: loading app/home/meals-under-price.tsx:74, app/home/meals-under-price.tsx:380; error app/home/meals-under-price.tsx:278, app/home/meals-under-price.tsx:381; retry app/home/meals-under-price.tsx:831; empty app/home/meals-under-price.tsx:823, app/home/meals-under-price.tsx:824). Read: Skeleton while (isPending\|\|isFetching) and no stores; 'Couldn't load meals' with retry on isError (line ~824); empty state when not fetching.
- **Performance evidence:** Unmeasured: GPS refinement inside one ~110 m cell no longer refetches the grouped list (1 request saved per refinement); no skeleton flash between cells.
- **Remaining limitations:** N+1 menu fetch needs a batch price endpoint (backend). Loading-state change is visible: the previous list stays while a nearby cell or new price cap loads (the behaviour written in 0a391c49); it is dropped across a veg-mode change.

### 33. `apps/customer_app/app/home/merchant/[id].tsx`

- **Route / type:** `/home/merchant/[id]` (4,170 lines) · screen (dynamic) · 4171 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MerchantDetailFlashList, MerchantStickyChrome, MerchantFloatingFab, MerchantCartDock, MerchantMenuCartSheet, StoreFilterBar/Sheet, StoreMenuSheet, plus lazily loaded StoreOffersSheet, StoreMenuItemDetailSheet and GroupOrderStartSheet, ItemCustomizationSheet, LongDistanceBottomSheet, HiddenRestaurantAckModal
- **State:** Zustand in this file: useAuthStore, useCartStore, useFlashSaleQtyLimitAckStore, useFlashSaleQtyLimitSheetStore, useLocationStore, useMerchantNavTransitionStore, useMerchantScrollStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useStoreDetailLiveStatus, useMerchantMenuRealtime, useStoreOffersRealtime, useStoreDeliveryQuote, useMenuItemBookmarks, useLongDistanceSheet, useFoodHomeLayout; cartStore, storeStatusStore, merchantScrollStore, flashSale stores. React Query keys: `MERCHANT(id)`, `LIVE(id)`, `ACTLOC`, `ADDR`, `buildStoreOffersQueryKey`, `["my-orders"]`, `["similar-merchants",id,lat,lng,type]`, `["merchant",id,"ordered-together-recs"]`, `["merchant-about",id]`, `menuItemConfigQueryKey` (literal keys in this file: `active-location`, `addresses`, `merchant`, `merchant-about`, `my-orders`, `similar-merchants`). Disk/MMKV: merchantMenuCache (sync MMKV hydrate, staleTime Infinity, delta sync), storeOffersCache (60 s), Supabase realtime on menu and offer tables
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/merchants/:id/menu/version` → `backend/src/modules/merchants/merchant.routes.ts:1040` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_stores, store_menu_price_versions, store_menu_versions
  - `GET /v1/merchants/:id/menu/delta` → `backend/src/modules/merchants/merchant.routes.ts:1069` → customers, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_stores, store_menu_price_versions, store_menu_versions
  - `GET /v1/merchants/:id/live-status` → `backend/src/modules/merchants/merchant.routes.ts:954` → merchant_store_operating_hours, merchant_store_rush_windows
  - `GET /v1/offers/store/:id` → `backend/src/modules/offers/offers.routes.ts:1512` → customers, flash_sale_redemptions
  - `POST /v1/distance/store-quote` → `backend/src/modules/distance/distance.routes.ts:175` → customers
  - `GET /v1/merchants/:id/about` → `backend/src/modules/merchants/merchant.routes.ts:990` → no table found at this depth
  - `GET /v1/merchants/:id/menu/ordered-together/recommendations` → `backend/src/modules/merchants/merchant.routes.ts:895` → merchant_menu_categories, merchant_menu_item_co_purchases, merchant_menu_items
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
  - `GET /v1/orders` → `backend/src/modules/orders/order.routes.ts:713` → merchant_store_ratings, orders_core, orders_core_items, orders_parcel, orders_ride, customers, merchant_menu_items, order_cancellation_reasons, +5 more
  - `GET /v1/bookmarks/menu-items` → `backend/src/modules/bookmarks/bookmark.routes.ts:110` → no table found at this depth
  - `POST /v1/bookmarks/menu-items` → `backend/src/modules/bookmarks/bookmark.routes.ts:179` → merchant_stores
  - `GET /v1/hidden-stores` → `backend/src/modules/hidden-stores/hidden-stores.routes.ts:23` → no table found at this depth
  - `POST /v1/hidden-stores` → `backend/src/modules/hidden-stores/hidden-stores.routes.ts:46` → merchant_stores
  - `GET /v1/billing/checkout-offers` → `backend/src/modules/billing/billing.routes.ts:685` → customers, billing_delivery_rate_cards, billing_delivery_slabs, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, billing_pricing_rules, +8 more
  - `GET /v1/customer-support/help-sections` → `backend/src/modules/customer-support/customer-support.routes.ts:485` → ticket_groups, ticket_titles
- **Redis suitability:** RQ — R5-01 menu snapshot by menuVersion; R4-05 store availability; R5-02 item full-config; Heaviest public read: 112 ms server p50, ~8 sequential DB steps; per-customer flash overlay stays per request (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Every live-status snapshot (GET /live-status answer, realtime heartbeat for an opened store) rebuilt the detail object, pushed it to this page's query and rewrote the persisted 15-menu blob (parse + stringify on the JS thread + AsyncStorage mirror), even when nothing changed.
- **Improvements:** c9b42bc0 (no-op snapshots dropped); earlier 074ac5d6 (similar stores reuse), d6b8f174 (bounded item-options warm-up), 89acd4d3 (item options owner-stamped). `c9b42bc0` perf(customer): drop live-status patches that change nothing
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 16/16; handlers resolved: 16/16); code-path review: Menu query/fetchMerchantByIdWithCache path, live-status patch path (hooks/useStoreDetailLiveStatus.ts, lib/patchMerchantLiveStatus.ts, lib/merchantMenuCache.ts).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, geoQueryKeys.test.ts, itemOfferDisplay.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, +15 more; new test lib/patchMerchantLiveStatus.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/merchant/[id].tsx`: loading 10, error 13, retry 3, offline 2, empty 0 (first: loading app/home/merchant/[id].tsx:74, app/home/merchant/[id].tsx:590; error app/home/merchant/[id].tsx:534, app/home/merchant/[id].tsx:592; retry app/home/merchant/[id].tsx:2605, app/home/merchant/[id].tsx:2608; offline app/home/merchant/[id].tsx:607, app/home/merchant/[id].tsx:2599).
- **Performance evidence:** Synthetic 15 x 60-item blob (567 KB): JSON.parse + JSON.stringify p50 26 ms, p90 117 ms in Node 24 on this host (indicative; Hermes is slower, device not measured). Saved once per unchanged snapshot.
- **Remaining limitations:** merchantMenuCache still rewrites the whole blob on each real menu write (per-store keys need a storage migration; not done). Store offers realtime still listens to all offer rows (hooks/useStoreOffersRealtime.ts).

### 34. `apps/customer_app/app/home/merchant/about/[id].tsx`

- **Route / type:** `/home/merchant/about/[id]` · screen (dynamic) · 604 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ReportFraudMenuIssueSheet, HiddenRestaurantAckModal
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useStoreBookmarks, useScheduleTick. React Query keys: `["merchant-about",id]` (5 min), `["merchant",id]` (60 s), `BOOKMARKS` (literal keys in this file: `merchant`, `merchant-about`). Disk/MMKV: useScheduleTick runs 1 s and 60 s global tickers (`hooks/useScheduleTick.ts:57,64`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants/:id/about` → `backend/src/modules/merchants/merchant.routes.ts:990` → no table found at this depth
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `POST /v1/bookmarks` → `backend/src/modules/bookmarks/bookmark.routes.ts:80` → merchant_stores
  - `POST /v1/customer-support/tickets` → `backend/src/modules/customer-support/customer-support.routes.ts:1311` → merchant_stores, orders_core, unified_tickets, merchant_store_settings
- **Redis suitability:** RB — R5-04 store metadata (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); unit-tested modules within 2 import hops: reportFraudMenuTopics.test.ts, restaurantShareLink.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/merchant/about/[id].tsx`: loading 6, error 8, retry 0, offline 0, empty 0 (first: loading app/home/merchant/about/[id].tsx:8, app/home/merchant/about/[id].tsx:69; error app/home/merchant/about/[id].tsx:148, app/home/merchant/about/[id].tsx:157).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 35. `apps/customer_app/app/home/service/[slug].tsx`

- **Route / type:** `/home/service/[slug]` · screen / redirect · 198 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** "Coming soon" Modal
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: Early `return <Redirect>` placed before `useState`/`useEffect` (Rules-of-Hooks hazard)
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/[slug].tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 36. `apps/customer_app/app/home/service/near-me.tsx`

- **Route / type:** `/home/service/near-me` · screen · 767 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GMRestaurantCardV2, NearMeFilterSheet, GatiCashHeaderPill, FlatList
- **State:** Zustand in this file: useLocationStore, useScreenChromeStore, useStoreStatusStore. Hooks/stores via children: useAddresses, useDebouncedCoords. React Query keys: pin-based merchants key, `WALLET`. Disk/MMKV: 60 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/merchants` → `backend/src/modules/merchants/merchant.routes.ts:243` → merchant_offers, merchant_ranking_metrics, merchant_store_operating_hours, merchant_stores, merchant_subscriptions, store_ranking_config
- **Redis suitability:** RB — R4-01; In-process 60 s cache today (1 ms server time on hit) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Error UI 465-470 read.; unit-tested modules within 2 import hops: ViewportGate.test.tsx, applyActiveLocationFromBackend.test.ts, isRawCoordinateText.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, +5 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/near-me.tsx`: loading 7, error 4, retry 5, offline 0, empty 1 (first: loading app/home/service/near-me.tsx:12, app/home/service/near-me.tsx:270; error app/home/service/near-me.tsx:272, app/home/service/near-me.tsx:465; retry app/home/service/near-me.tsx:325, app/home/service/near-me.tsx:328; empty app/home/service/near-me.tsx:484). Read: 'Couldn't load nearby stores.' + Try again (refetch) at 465-470; RefreshControl.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 37. `apps/customer_app/app/home/service/parcel-book.tsx`

- **Route / type:** `/home/service/parcel-book` · screen (wraps ParcelBookScreen) · 10 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ParcelOffersSheet, ParcelPaymentModeSheet, ParcelReceiverDetailsBottomSheet
- **State:** Zustand in this file: useParcelBookingStore, useScreenChromeStore. Hooks/stores via children: useRideRouteSnapshot, useNearbyRideAvailability, useFeaturedOffersParcel. React Query keys: `["featured-offers-parcel",…]`. Disk/MMKV: parcelQuoteCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/parcel/quote-batch` → `backend/src/modules/parcel/parcel.routes.ts:92` → billing_delivery_rate_cards, billing_delivery_slabs, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, billing_pricing_rules, billing_ruleset_version, +6 more
  - `GET /v1/rides/availability` → `backend/src/modules/rides/ride.routes.ts:287` → customer_ride_service_catalog, duty_logs, rider_current_locations, rider_vehicles, riders
  - `GET /v1/offers/featured` → `backend/src/modules/offers/offers.routes.ts:1621` → customers
  - `GET /v1/onboarding/category-service-assignments` → `backend/src/modules/onboarding/onboarding.routes.ts:257` → no table found at this depth
- **Redis suitability:** RB — R6-01 shared route cache (exists: L1 + Redis + DB); Booking itself = Postgres (RX) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/parcel-book.tsx` + `features/parcel/ParcelBookScreen.tsx`: loading 5, error 2, retry 3, offline 0, empty 0 (first: loading features/parcel/ParcelBookScreen.tsx:12, features/parcel/ParcelBookScreen.tsx:334; error features/parcel/ParcelBookScreen.tsx:335, features/parcel/ParcelBookScreen.tsx:452; retry features/parcel/ParcelBookScreen.tsx:132, features/parcel/ParcelBookScreen.tsx:457).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 38. `apps/customer_app/app/home/service/parcel-location.tsx`

- **Route / type:** `/home/service/parcel-location` · screen (wraps ParcelLocationSearchScreen) · 10 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** LocationSearchResultRow
- **State:** Zustand in this file: useFavoriteLocationsStore, useLocationStore, useParcelBookingStore, useRecentLocationStore, useRideMapPickerStore, useScreenChromeStore. Hooks/stores via children: useAddresses. React Query keys: `ADDR`, `ACTLOC`. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/location-search` → `backend/src/modules/location-search/location-search.routes.ts:37` → customer_addresses, popular_locations
- **Redis suitability:** RM — R6-04 request de-dup only; Mapbox temporary geocoding results must not be stored (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** 971f8389. `971f8389` fix(customer): keep location suggestions out of the next account
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Wraps features/parcel/ParcelLocationSearchScreen (uses the same search engine).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, location-search-ranking.test.ts, locationFlow.test.ts, recentLocationStore.test.ts; new test lib/locationSearchResultCache.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/parcel-location.tsx` + `features/parcel/ParcelLocationSearchScreen.tsx`: loading 5, error 3, retry 0, offline 0, empty 2 (first: loading features/parcel/ParcelLocationSearchScreen.tsx:22, features/parcel/ParcelLocationSearchScreen.tsx:445; error features/parcel/ParcelLocationSearchScreen.tsx:248, features/parcel/ParcelLocationSearchScreen.tsx:279; empty features/parcel/ParcelLocationSearchScreen.tsx:23, features/parcel/ParcelLocationSearchScreen.tsx:669).
- **Performance evidence:** No request change.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 39. `apps/customer_app/app/home/service/parcel-searching.tsx`

- **Route / type:** `/home/service/parcel-searching` · screen · 841 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideSearchingMap, RideSearchingBottomSheet, cancel sheets
- **State:** Zustand in this file: useOrderStore, useParcelBookingStore. Hooks/stores via children: useNearbyRideAvailability; orderStore. React Query keys: `["my-orders"]`, `["order",id]` (literal keys in this file: `my-orders`, `order`). Disk/MMKV: 1 s timer (`:613`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/parcel/` → `backend/src/modules/parcel/parcel.routes.ts:226` → customer_service_blocks, customers, order_timelines, orders_core, orders_parcel
  - `POST /v1/parcel/:id/cancel` → `backend/src/modules/parcel/parcel.routes.ts:293` → customers, orders_core, orders_parcel
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/rides/availability` → `backend/src/modules/rides/ride.routes.ts:287` → customer_ride_service_catalog, duty_logs, rider_current_locations, rider_vehicles, riders
- **Redis suitability:** RX — Realtime via Pub/Sub (exists) + polling; Dispatch state = Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** 4 s setInterval poll outside React Query.
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); unit-tested modules within 2 import hops: appAssetDisplayUri.test.ts, customer-order-status-machine.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/parcel-searching.tsx`: loading 0, error 10, retry 1, offline 0, empty 0 (first: error app/home/service/parcel-searching.tsx:240, app/home/service/parcel-searching.tsx:275; retry app/home/service/parcel-searching.tsx:747).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Owned by Workstream D (not touched).

### 40. `apps/customer_app/app/home/service/parcels.tsx`

- **Route / type:** `/home/service/parcels` · screen (wraps ParcelBookingScreen) · 10 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ParcelGuidelines / ProhibitedItems sheets
- **State:** Zustand in this file: useLocationStore, useOrderStore, useParcelBookingStore, useRecentLocationStore, useScreenChromeStore. Hooks/stores via children: none. React Query keys: `["me","profile","parcel"]` (**second profile key**). Disk/MMKV: 60 s
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/onboarding/category-service-assignments` → `backend/src/modules/onboarding/onboarding.routes.ts:257` → no table found at this depth
- **Redis suitability:** RO — R3-01 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** aed14a5e (shared profile query).
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, locationFlow.test.ts, recentLocationStore.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/parcels.tsx` + `features/parcel/ParcelBookingScreen.tsx`: loading 0, error 1, retry 0, offline 0, empty 0 (first: error features/parcel/ParcelBookingScreen.tsx:171).
- **Performance evidence:** Unmeasured: -1 GET /me/profile per visit.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 41. `apps/customer_app/app/home/service/ride-book.tsx`

- **Route / type:** `/home/service/ride-book` · screen · 1894 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideBookMap, RideOffersSheet, RidePreBookTipSheet, RideVehicleFareDetailsSheet, RideServiceUnavailableSheet
- **State:** Zustand in this file: useLocationStore, useRideConfirmPickupStore. Hooks/stores via children: useNearbyRideAvailability, useFeaturedOffersRide, useRideRouteSnapshot, useActivePersonRideOrders. React Query keys: `["my-orders","active-rides"]`, `["featured-offers-ride"]`, `PREVENT` (literal keys in this file: `featured-offers-ride`, `my-orders`). Disk/MMKV: 10 s; ride-quote cache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/rides/quote-batch` → `backend/src/modules/rides/ride.routes.ts:391` → billing_delivery_rate_cards, billing_delivery_slabs, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, billing_pricing_rules, billing_ruleset_version, +8 more
  - `GET /v1/rides/availability` → `backend/src/modules/rides/ride.routes.ts:287` → customer_ride_service_catalog, duty_logs, rider_current_locations, rider_vehicles, riders
  - `GET /v1/offers/featured` → `backend/src/modules/offers/offers.routes.ts:1621` → customers
  - `GET /v1/orders` → `backend/src/modules/orders/order.routes.ts:713` → merchant_store_ratings, orders_core, orders_core_items, orders_parcel, orders_ride, customers, merchant_menu_items, order_cancellation_reasons, +5 more
  - `POST /v1/prevent-services/check` → `backend/src/modules/prevent-services/preventServices.routes.ts:101` (suffix match) → no table found at this depth
- **Redis suitability:** RB — R6-01 route cache; R10-02 rider presence (later); Server computes fare from its own route (never client distance) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 5/5; handlers resolved: 5/5); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, hedgedRequest.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, mapboxReverseParse.test.ts, merchantsListReuse.test.ts, +6 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-book.tsx`: loading 20, error 2, retry 5, offline 0, empty 0 (first: loading app/home/service/ride-book.tsx:8, app/home/service/ride-book.tsx:64; error app/home/service/ride-book.tsx:555, app/home/service/ride-book.tsx:946; retry app/home/service/ride-book.tsx:79, app/home/service/ride-book.tsx:904).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 42. `apps/customer_app/app/home/service/ride-confirm-pickup.tsx`

- **Route / type:** `/home/service/ride-confirm-pickup` · screen · 642 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MapboxWebPannableMap
- **State:** Zustand in this file: useRecentLocationStore. Hooks/stores via children: recentLocationStore. React Query keys: —. Disk/MMKV: rideRouteStore snapshot
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/distance/route` → `backend/src/modules/distance/distance.routes.ts:110` → route_distance_cache
- **Redis suitability:** RB — R6-01 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: MapboxWebPannableMap.test.tsx, hedgedRequest.test.ts, mapboxReverseParse.test.ts, networkQuality.test.ts, reverseGeocodeCacheKey.test.ts, systemChromeInsets.test.ts, +2 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-confirm-pickup.tsx`: loading 4, error 1, retry 0, offline 0, empty 0 (first: loading app/home/service/ride-confirm-pickup.tsx:10, app/home/service/ride-confirm-pickup.tsx:430; error app/home/service/ride-confirm-pickup.tsx:187).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 43. `apps/customer_app/app/home/service/ride-confirm-pickup.web.tsx`

- **Route / type:** — · web-only stub (not in the Android/iOS bundle's native routes) · 47 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Not shipped in the Android/iOS app (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-confirm-pickup.web.tsx` + `components/AppText.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 44. `apps/customer_app/app/home/service/ride-map.tsx`

- **Route / type:** `/home/service/ride-map` · screen · 396 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MapboxWebPannableMap
- **State:** Zustand in this file: useRideMapPickerStore. Hooks/stores via children: rideMapPickerStore. React Query keys: —. Disk/MMKV: in-memory reverse-geocode cell cache
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — —; Client-side rendering (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: MapboxWebPannableMap.test.tsx, hedgedRequest.test.ts, mapboxReverseParse.test.ts, networkQuality.test.ts, pinAddressLookup.test.ts, reverseGeocodeCacheKey.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-map.tsx`: loading 3, error 4, retry 2, offline 0, empty 0 (first: loading app/home/service/ride-map.tsx:8, app/home/service/ride-map.tsx:211; error app/home/service/ride-map.tsx:137, app/home/service/ride-map.tsx:145; retry app/home/service/ride-map.tsx:145, app/home/service/ride-map.tsx:158).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 45. `apps/customer_app/app/home/service/ride-map.web.tsx`

- **Route / type:** — · web-only stub (not in the Android/iOS bundle's native routes) · 45 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Not shipped in the Android/iOS app (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-map.web.tsx` + `components/AppText.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 46. `apps/customer_app/app/home/service/ride-pickup.tsx`

- **Route / type:** `/home/service/ride-pickup` · screen · 2082 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideJourneyShortcuts, BookingRiderSheet, BookingForSomeoneElseSheet, ContactListSheet, ContactsPermissionModal, LocationSearchResultRow
- **State:** Zustand in this file: useFavoriteLocationsStore, useLocationStore, useRecentLocationStore, useRideMapPickerStore. Hooks/stores via children: useActivePersonRideOrders; recentLocationStore, favoriteLocationsStore, rideMapPickerStore. React Query keys: `["my-orders"…]`. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/location-search` → `backend/src/modules/location-search/location-search.routes.ts:37` → customer_addresses, popular_locations
  - `GET /v1/orders` → `backend/src/modules/orders/order.routes.ts:713` → merchant_store_ratings, orders_core, orders_core_items, orders_parcel, orders_ride, customers, merchant_menu_items, order_cancellation_reasons, +5 more
- **Redis suitability:** RM — R6-04; Client LRU stays; provider terms limit server storage (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** 971f8389. `971f8389` fix(customer): keep location suggestions out of the next account
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: getLocalSuggestions calls (1195, 1208).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, hedgedRequest.test.ts, lastCompletedRide.test.ts, lastKnownLocationCache.test.ts, location-search-ranking.test.ts, +12 more; new test lib/locationSearchResultCache.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-pickup.tsx`: loading 3, error 12, retry 0, offline 0, empty 6 (first: loading app/home/service/ride-pickup.tsx:9, app/home/service/ride-pickup.tsx:49; error app/home/service/ride-pickup.tsx:235, app/home/service/ride-pickup.tsx:580; empty app/home/service/ride-pickup.tsx:50, app/home/service/ride-pickup.tsx:1393).
- **Performance evidence:** No request change.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 47. `apps/customer_app/app/home/service/ride-searching.tsx`

- **Route / type:** `/home/service/ride-searching` · screen · 1541 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RideSearchingMap, RideSearchingBottomSheet, RideSearchTimeoutSheet, RideTripShareSheet, RideCancel sheets
- **State:** Zustand in this file: useOrderStore. Hooks/stores via children: useRideRouteSnapshot, useNearbyRideAvailability; orderStore. React Query keys: `["my-orders"]`, `["my-orders","active-rides"]`, `["order",id]` (literal keys in this file: `my-orders`, `order`). Disk/MMKV: Two 1 s timers (`:1125`, `:1146`); ride-search-timer-cache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/rides` → `backend/src/modules/rides/ride.routes.ts:560` → customer_service_blocks, customers, order_timelines, orders_core, orders_ride, ride_customer_payment_snapshots
  - `GET /v1/rides/:id` → `backend/src/modules/rides/ride.routes.ts:650` → customers, order_rider_dispatch_assignment_audit, orders_core, orders_ride, rider_vehicles
  - `POST /v1/rides/:id/cancel` → `backend/src/modules/rides/ride.routes.ts:717` → customers, orders_core, orders_ride
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/rides/availability` → `backend/src/modules/rides/ride.routes.ts:287` → customer_ride_service_catalog, duty_logs, rider_current_locations, rider_vehicles, riders
  - `POST /v1/orders/:id/share-link` → `backend/src/modules/trip-share/trip-share.routes.ts:19` → customers, orders_core, trip_share_links
- **Redis suitability:** RX — Realtime via Pub/Sub (exists); R10-02 presence later; Assignment is transactional in Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** 4 s status poll + 8 s availability poll.
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); unit-tested modules within 2 import hops: customer-order-status-machine.test.ts, hedgedRequest.test.ts, lastKnownLocationCache.test.ts, locationSearchResultCache.test.ts, mapboxReverseParse.test.ts, menuItemConfigWarmQueue.test.ts, +4 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-searching.tsx`: loading 0, error 15, retry 1, offline 0, empty 1 (first: error app/home/service/ride-searching.tsx:602, app/home/service/ride-searching.tsx:684; retry app/home/service/ride-searching.tsx:1439; empty app/home/service/ride-searching.tsx:499).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Owned by Workstream D (not touched).

### 48. `apps/customer_app/app/home/service/ride-searching.web.tsx`

- **Route / type:** — · web-only stub (not in the Android/iOS bundle's native routes) · 47 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Not shipped in the Android/iOS app (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride-searching.web.tsx` + `components/AppText.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 49. `apps/customer_app/app/home/service/ride.tsx`

- **Route / type:** `/home/service/ride` · screen (wraps RideBookingScreen) · 11 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** IntercityServicesList, ActiveRideBottomSheet, RideHomeSections
- **State:** Zustand in this file: useAppAssetsStore, useLocationStore, useRecentLocationStore. Hooks/stores via children: useActivePersonRideOrders, useFeaturedOffersRide, useWalletBalance. React Query keys: `["featured-offers-ride"…]`, `["order",id,"due-fare-pill"]`, `["my-orders"]`, `["my-orders","active-ride-extras",…]`, `WALLET` (literal keys in this file: `featured-offers-ride`). Disk/MMKV: active-person-ride-persist, myOrdersCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/rides/quote-batch` → `backend/src/modules/rides/ride.routes.ts:391` → billing_delivery_rate_cards, billing_delivery_slabs, billing_discounts, billing_packaging_slabs, billing_platform_offers, billing_pricing_rule_conditions, billing_pricing_rules, billing_ruleset_version, +8 more
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/orders` → `backend/src/modules/orders/order.routes.ts:713` → merchant_store_ratings, orders_core, orders_core_items, orders_parcel, orders_ride, customers, merchant_menu_items, order_cancellation_reasons, +5 more
  - `GET /v1/offers/featured` → `backend/src/modules/offers/offers.routes.ts:1621` → customers
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
- **Redis suitability:** RO — R3-01 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 5/5; handlers resolved: 5/5); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastCompletedRide.test.ts, ride-fare-gate.refund.test.ts, locationFlow.test.ts, recentLocationStore.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/service/ride.tsx` + `features/ride/RideBookingScreen.tsx`: loading 0, error 1, retry 0, offline 0, empty 0 (first: error features/ride/RideBookingScreen.tsx:176).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 50. `apps/customer_app/app/home/shop.tsx`

- **Route / type:** `/home/shop` · screen · 10 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ShopScreen, FilterBottomSheet
- **State:** Zustand in this file: none in this file. Hooks/stores via children: shopCartStore. React Query keys: —. Disk/MMKV: Mock catalogue
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RB — R4-02 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/home/shop.tsx` + `features/shop/index.ts`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 51. `apps/customer_app/app/index.tsx`

- **Route / type:** `/` · redirect · 252 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** none (blank hold view)
- **State:** Zustand in this file: useAuthStore. Hooks/stores via children: authStore, profileCache. React Query keys: `PROFILE` (read). Disk/MMKV: Routes to `(tabs)`, `(onboarding)` or `(auth)/login`
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: customerPrimaryTabNav.test.ts, lastKnownLocationCache.test.ts, locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/index.tsx`: loading 0, error 5, retry 0, offline 0, empty 0 (first: error app/index.tsx:176, app/index.tsx:198).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 52. `apps/customer_app/app/legal/[docId].tsx`

- **Route / type:** `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · screen (dynamic) ×2 + layout · 12 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** LegalDocViewer, MarkdownView
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Content ships in the app bundle (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/legal/[docId].tsx` + `components/LegalDocViewer.tsx`: loading 2, error 4, retry 0, offline 0, empty 0 (first: loading components/LegalDocViewer.tsx:8, components/LegalDocViewer.tsx:132; error components/LegalDocViewer.tsx:59, components/LegalDocViewer.tsx:75).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 53. `apps/customer_app/app/legal/_layout.tsx`

- **Route / type:** `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · layout · 22 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** LegalDocViewer, MarkdownView
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/legal/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 54. `apps/customer_app/app/location-address.tsx`

- **Route / type:** `/location-address` (2,657 lines) · screen · 2658 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MapboxWebPannableMap, 2 inline Modals
- **State:** Zustand in this file: useCartStore, useCheckoutAddressHandoffStore, useLocationStore, useRecentLocationStore. Hooks/stores via children: useCookingSheetKeyboardDock; checkoutAddressHandoffStore, cartStore. React Query keys: `ADDR`, `ACTLOC` (literal keys in this file: `active-location`, `addresses`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `POST /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:178` → customer_addresses
  - `PATCH /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:226` (prefix+:id match) → customer_active_location, customer_addresses
  - `POST /v1/me/addresses/:id/door-image` → `backend/src/modules/addresses/address.routes.ts:310` → customer_active_location, customer_addresses
  - `GET /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:397` → customer_active_location
  - `PUT /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:452` → customer_active_location, customer_addresses
  - `GET /v1/me/location-search` → `backend/src/modules/location-search/location-search.routes.ts:37` → customer_addresses, popular_locations
  - `GET /v1/me/location-suggestions/city` → `backend/src/modules/location-search/location-search.routes.ts:86` → popular_locations
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
  - `POST /v1/distance/store-quote` → `backend/src/modules/distance/distance.routes.ts:175` → customers
- **Redis suitability:** RB — R6-03 pincode/serviceability config; R6-04 geocode de-dup only; Mapbox terms: no persistent storage of temporary geocoding (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** 971f8389. `971f8389` fix(customer): keep location suggestions out of the next account
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 11/11; handlers resolved: 11/11); code-path review: getLocalSuggestions call (line 800).; unit-tested modules within 2 import hops: MapboxWebPannableMap.test.tsx, applyActiveLocationFromBackend.test.ts, hedgedRequest.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, mapboxReverseParse.test.ts, +9 more; new test lib/locationSearchResultCache.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/location-address.tsx`: loading 10, error 30, retry 1, offline 0, empty 6 (first: loading app/location-address.tsx:9, app/location-address.tsx:196; error app/location-address.tsx:655, app/location-address.tsx:725; retry app/location-address.tsx:1111; empty app/location-address.tsx:786, app/location-address.tsx:1492).
- **Performance evidence:** No request change.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 55. `apps/customer_app/app/location-map.tsx`

- **Route / type:** `/location-map` · screen · 410 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** MapboxWebPannableMap
- **State:** Zustand in this file: useLocationStore, useRecentLocationStore. Hooks/stores via children: locationStore. React Query keys: —. Disk/MMKV: Same invalidation
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RM — R6-04; Client-side map (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: MapboxWebPannableMap.test.tsx, applyActiveLocationFromBackend.test.ts, hedgedRequest.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, mapboxReverseParse.test.ts, +7 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/location-map.tsx`: loading 8, error 2, retry 0, offline 0, empty 1 (first: loading app/location-map.tsx:12, app/location-map.tsx:48; error app/location-map.tsx:216, app/location-map.tsx:217; empty app/location-map.tsx:46).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 56. `apps/customer_app/app/location-map.web.tsx`

- **Route / type:** — · web-only stub (not in the Android/iOS bundle's native routes) · 73 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Not shipped in the Android/iOS app (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/location-map.web.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 57. `apps/customer_app/app/location.tsx`

- **Route / type:** `/location` · screen · 1800 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AddressOptions/Confirm/NearbyLocationConfirm sheets, SavedAddressLocationCard, weather
- **State:** Zustand in this file: useLocationStore, useRecentLocationStore. Hooks/stores via children: useAddresses, useLocationWeather; locationStore, recentLocationStore. React Query keys: `["nearby-places",lat,lng]` (5 min), `ADDR`, `ACTLOC`, weather key (literal keys in this file: `active-location`, `addresses`, `nearby-places`). Disk/MMKV: Invalidates ~12 location-scoped key families (`lib/invalidateFoodHomeLocationQueries`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/location-search` → `backend/src/modules/location-search/location-search.routes.ts:37` → customer_addresses, popular_locations
  - `GET /v1/me/location-suggestions/city` → `backend/src/modules/location-search/location-search.routes.ts:86` → popular_locations
  - `PUT /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:452` → customer_active_location, customer_addresses
  - `DELETE /v1/me/addresses/:id` → `backend/src/modules/addresses/address.routes.ts:285` → customer_active_location, customer_addresses
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
  - `GET /v1/weather/location` → `backend/src/modules/weather/weather.routes.ts:96` → no table found at this depth
- **Redis suitability:** RU — —; Per-customer data (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Suggestion cache (5 min, in memory) was not owner-scoped although it merges the customer's saved addresses.
- **Improvements:** 971f8389. `971f8389` fix(customer): keep location suggestions out of the next account
- **Functional verification (V4):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 6/6; handlers resolved: 6/6); code-path review: Location search call path (services/locationSearch.service.ts searchLocations, getLocalSuggestions -> GET /me/location-search).; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, hedgedRequest.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, locationSearchResultCache.test.ts, mapboxReverseParse.test.ts, +10 more; new test lib/locationSearchResultCache.test.ts (green, sabotage-checked). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/location.tsx`: loading 10, error 29, retry 4, offline 1, empty 3 (first: loading app/location.tsx:13, app/location.tsx:380; error app/location.tsx:144, app/location.tsx:149; retry app/location.tsx:684, app/location.tsx:981; offline app/location.tsx:1089; empty app/location.tsx:619, app/location.tsx:1117).
- **Performance evidence:** No request change (cache hit rate unchanged for one account).
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 58. `apps/customer_app/app/notifications/[id].tsx`

- **Route / type:** `/notifications/[id]` · screen (dynamic) · 557 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: none. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Loads the 100-item inbox to show one notification (the list screen already loaded the same page).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); code-path review: Load effect 127-175.. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/notifications/[id].tsx`: loading 2, error 7, retry 0, offline 0, empty 0 (first: loading app/notifications/[id].tsx:15, app/notifications/[id].tsx:291; error app/notifications/[id].tsx:100, app/notifications/[id].tsx:160). Read: Loading flag; item null -> not-found state; errors swallowed into not-found.
- **Performance evidence:** Not measured.
- **Remaining limitations:** Needs a single-item endpoint or a shared owner-scoped inbox snapshot; not changed (decision D-5).

### 59. `apps/customer_app/app/notifications/index.tsx`

- **Route / type:** `/notifications` · screen · 947 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** NotificationsEmptyMailboxArt, 2 inline Modals; ScrollView `.map` over up to 100 items
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none (local state). React Query keys: none (no React Query). Disk/MMKV: Dismissed IDs stored in AsyncStorage
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/notifications/inbox` → `backend/src/modules/notifications/notification.routes.ts:1529` → notification_dispatch_logs
  - `POST /v1/notifications/:id/read` → `backend/src/modules/notifications/notification.routes.ts:1602` → notification_dispatch_logs, customer_order_notification_events
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** 100-item inbox loaded on every open and pull; PushNotificationBootstrap separately polls 40 items every 120 s.
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: load() 303-330.; unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, geoQueryKeys.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/notifications/index.tsx`: loading 5, error 9, retry 2, offline 0, empty 2 (first: loading app/notifications/index.tsx:13, app/notifications/index.tsx:555; error app/notifications/index.tsx:322, app/notifications/index.tsx:349; retry app/notifications/index.tsx:333, app/notifications/index.tsx:598; empty app/notifications/index.tsx:614, app/notifications/index.tsx:924). Read: Spinner on first load; RefreshControl; a failed reload keeps the previous list ('soft failure'), first-load failure shows the empty mailbox.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 60. `apps/customer_app/app/orders/[id].tsx`

- **Route / type:** `/orders/[id]` · screen (dynamic) · 1995 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** FoodLiveTrackingScreen, ParcelLiveTrackingScreen, RideAcceptedTrackingScreen, RideOrderDetails/Delivered, RideFarePaymentPendingScreen, RideCashPayScreen, FoodOrderDeliveredScreen, MapboxWebDeliveryMap, CustomerEtaTimeline, OrderDeliveryRatingSheet, InvoiceDownloadingToast
- **State:** Zustand in this file: useOrderStore. Hooks/stores via children: useLocationWeather, useLiveTrackingEtaMinutes, usePartnerChatUnread (via child), useRiderToPickupLiveRoute; orderStore; order WebSocket from root. React Query keys: `["order",id]`, `["orderEta",id]`, `["orderTracking",id]`, `["merchant",storeId,"tracking-map"]`, `customerSupportChatTopicsQueryKey`, `["my-orders"]`, `["your-orders"]`, `["parcelOrderStatus",id]`, partner-chat unread key (literal keys in this file: `merchant`, `my-orders`, `order`, `orderEta`, `orderTracking`, `your-orders`). Disk/MMKV: orderDetailCache; ~10 timers across children (`FoodLiveTrackingScreen.tsx:253` 8 s, `LiveTrackingStatusChip.tsx:30`, `RideAcceptedTrackingScreen.tsx:190,361`, `RideFarePaymentPendingScreen.tsx:82`, `useLiveTrackingEtaMinutes.ts:122,189`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/orders/:id/tracking` → `backend/src/modules/orders/order.routes.ts:3190` → customers, order_rider_tracking, orders_core
  - `GET /v1/eta/orders/:id` → `backend/src/modules/eta/eta.routes.ts:35` → orders_core, order_eta_history, orders_food, riders
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/rides/:id` → `backend/src/modules/rides/ride.routes.ts:650` → customers, order_rider_dispatch_assignment_audit, orders_core, orders_ride, rider_vehicles
  - `POST /v1/orders/:id/store-rating` → `backend/src/modules/orders/order.routes.ts:3380` → customers, merchant_store_ratings, orders_core
  - `POST /v1/orders/:id/cancel` → `backend/src/modules/orders/order.routes.ts:5478` → no table found at this depth
  - `POST /v1/payment/create-order` → `backend/src/modules/payment/payment.routes.ts:1165` → pending_orders
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
  - `POST /v1/distance/route` → `backend/src/modules/distance/distance.routes.ts:110` → route_distance_cache
- **Redis suitability:** RB — R9-02 tracking snapshot; ETA load cache (exists); Financial fields read from Postgres (RX) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Order poll 3-5 s, tracking 5 s while WS down, ETA 30 s, ~10 child timers.
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 10/10; handlers resolved: 10/10); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customer-order-status-machine.test.ts, geoQueryKeys.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, ride-fare-gate.refund.test.ts, +4 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/[id].tsx`: loading 8, error 18, retry 0, offline 0, empty 0 (first: loading app/orders/[id].tsx:8, app/orders/[id].tsx:209; error app/orders/[id].tsx:136, app/orders/[id].tsx:320).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Owned by Workstream D (not touched).

### 61. `apps/customer_app/app/orders/_layout.tsx`

- **Route / type:** orders · layout · 27 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** —
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 62. `apps/customer_app/app/orders/partner-chat.tsx`

- **Route / type:** `/orders/partner-chat` · screen · 624 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RiderPickupChatCustomerCard; ScrollView `.map`
- **State:** Zustand in this file: useLocationStore. Hooks/stores via children: usePartnerChatUnread, useKeyboardBottomInset. React Query keys: messages key, `partnerChatUnreadQueryKey`. Disk/MMKV: staleTime 0
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/:id/partner-chat/messages` → `backend/src/modules/orders/order.routes.ts:5373` → no table found at this depth
- **Redis suitability:** RU — —; Postgres + Supabase Realtime (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, reverseGeocodeCacheKey.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/partner-chat.tsx`: loading 13, error 9, retry 2, offline 0, empty 0 (first: loading app/orders/partner-chat.tsx:8, app/orders/partner-chat.tsx:96; error app/orders/partner-chat.tsx:148, app/orders/partner-chat.tsx:166; retry app/orders/partner-chat.tsx:361, app/orders/partner-chat.tsx:362).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 63. `apps/customer_app/app/orders/payment-confirming.tsx`

- **Route / type:** `/orders/payment-confirming` · screen · 166 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: checkoutPaymentFailureStore. React Query keys: `["pending-order-status",pendingId]` (literal keys in this file: `pending-order-status`). Disk/MMKV: **Polled every 2.5 s with `retry:true`** (unlimited retries) — `payment-confirming.tsx:42-43`
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/orders/pending/:id` → `backend/src/modules/orders/order.routes.ts:1408` → customers, pending_orders
- **Redis suitability:** RX — —; Gateway truth + Postgres; never cache payment state as authority (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** refetchInterval 2500 with retry:true: retries never end (client retryDelay 1.5 s), so a definitive 404/403 polls forever and the isError branch (clear pending payment, go home) is unreachable.
- **Improvements:** None (money path).
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Whole file (166 lines).; unit-tested modules within 2 import hops: pendingCheckoutPayment.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/payment-confirming.tsx`: loading 2, error 2, retry 0, offline 0, empty 0 (first: loading app/orders/payment-confirming.tsx:4, app/orders/payment-confirming.tsx:118; error app/orders/payment-confirming.tsx:50, app/orders/payment-confirming.tsx:99). Read: Spinner card + message; 'Go to My Orders' escape button; no error UI (isError unreachable with retry:true).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Safe change written in the report (D-1): retry transport errors and 5xx indefinitely, stop on 401/403/404.

### 64. `apps/customer_app/app/orders/payment-failure.tsx`

- **Route / type:** `/orders/payment-failure` · screen · 48 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** none
- **State:** Zustand in this file: none in this file. Hooks/stores via children: checkoutPaymentFailureStore. React Query keys: —. Disk/MMKV: `gestureEnabled:false`
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/payment-failure.tsx`: loading 2, error 0, retry 0, offline 0, empty 0 (first: loading app/orders/payment-failure.tsx:6, app/orders/payment-failure.tsx:35).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 65. `apps/customer_app/app/orders/payment-success.tsx`

- **Route / type:** — · screen · 5 lines
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/payment-success.tsx` + `app/checkout/success.tsx`: loading 4, error 3, retry 0, offline 0, empty 0 (first: loading app/checkout/success.tsx:9, app/checkout/success.tsx:406; error app/checkout/success.tsx:530, app/checkout/success.tsx:531).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 66. `apps/customer_app/app/orders/raise-ticket.tsx`

- **Route / type:** `/orders/raise-ticket` · screen · 1344 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** OrderSupportChatFlow, ReportFraudBottomSheet, AlternateContactFlow
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none significant. React Query keys: `["raise-ticket-resolve",…]`, `["order-help",…]`, `["profile"]` (**not** `PROFILE` — duplicate profile cache), `["customer-support-help-sections",…]`, `["customer-support-tickets"]`, `["support-chat-session",…]` (literal keys in this file: `customer-support-help-sections`, `customer-support-tickets`, `order-help`, `raise-ticket-resolve`). Disk/MMKV: 30 s to 5 min
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/customer-support/orders/resolve` → `backend/src/modules/customer-support/customer-support.routes.ts:651` → no table found at this depth
  - `GET /v1/orders/:id` → `backend/src/modules/orders/order.routes.ts:1610` → customers, merchant_store_ratings, orders_core, orders_core_items, orders_food, orders_parcel, orders_ride, rider_vehicles, +10 more
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `POST /v1/orders/:id/alternate-contact` → `backend/src/modules/orders/order.routes.ts:5136` → customers, orders_core, orders_food, orders_parcel, customer_addresses, pending_orders
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** aed14a5e (shared profile query).
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); unit-tested modules within 2 import hops: appAssetDisplayUri.test.ts, customer-order-status-machine.test.ts, systemChromeInsets.test.ts, locationFlow.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/raise-ticket.tsx`: loading 15, error 10, retry 1, offline 0, empty 2 (first: loading app/orders/raise-ticket.tsx:8, app/orders/raise-ticket.tsx:498; error app/orders/raise-ticket.tsx:196, app/orders/raise-ticket.tsx:343; retry app/orders/raise-ticket.tsx:343; empty app/orders/raise-ticket.tsx:637, app/orders/raise-ticket.tsx:1223).
- **Performance evidence:** Unmeasured: -1 GET /me/profile per visit.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 67. `apps/customer_app/app/orders/support-ticket-submit.tsx`

- **Route / type:** `/orders/support-ticket-submit` · screen · 230 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** CustomerSupportTicketIntakeForm
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["customer-support-tickets"]`, `["support-chat-session"]` (literal keys in this file: `customer-support-tickets`, `support-chat-session`). Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); unit-tested modules within 2 import hops: systemChromeInsets.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/orders/support-ticket-submit.tsx`: loading 1, error 2, retry 0, offline 0, empty 0 (first: loading app/orders/support-ticket-submit.tsx:177; error app/orders/support-ticket-submit.tsx:126, app/orders/support-ticket-submit.tsx:134).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 68. `apps/customer_app/app/profile/_layout.tsx`

- **Route / type:** profile · layout · 44 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** —
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 69. `apps/customer_app/app/profile/about.tsx`

- **Route / type:** `/profile/language`, `/profile/about` · screen · 179 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: languageStore. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Content ships in the app bundle (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/about.tsx`: loading 0, error 1, retry 0, offline 0, empty 0 (first: error app/profile/about.tsx:44).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 70. `apps/customer_app/app/profile/accessibility.tsx`

- **Route / type:** `/profile/accessibility` · screen · 350 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ProfileSubpageHeader
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile. React Query keys: `PROFILE`. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/accessibility.tsx`: loading 5, error 3, retry 0, offline 0, empty 0 (first: loading app/profile/accessibility.tsx:8, app/profile/accessibility.tsx:90; error app/profile/accessibility.tsx:113, app/profile/accessibility.tsx:114).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 71. `apps/customer_app/app/profile/addresses.tsx`

- **Route / type:** `/profile/addresses` · screen · 350 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** SavedAddressLocationCard, AddressOptionsBottomSheet
- **State:** Zustand in this file: useLocationStore. Hooks/stores via children: useAddresses. React Query keys: `ADDR`, `ACTLOC` (literal keys in this file: `active-location`, `addresses`). Disk/MMKV: 10 min
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `DELETE /v1/me/addresses/:id` → `backend/src/modules/addresses/address.routes.ts:285` → customer_active_location, customer_addresses
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `GET /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:397` → customer_active_location
  - `PUT /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:452` → customer_active_location, customer_addresses
- **Redis suitability:** RU — —; Per-customer (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, reverseGeocodeCacheKey.test.ts, +1 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/addresses.tsx`: loading 4, error 7, retry 0, offline 0, empty 4 (first: loading app/profile/addresses.tsx:8, app/profile/addresses.tsx:62; error app/profile/addresses.tsx:87, app/profile/addresses.tsx:121; empty app/profile/addresses.tsx:175, app/profile/addresses.tsx:187).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 72. `apps/customer_app/app/profile/collections.tsx`

- **Route / type:** `/profile/collections` · screen · 357 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** BookmarkedStoreCard, BookmarkedDishCard
- **State:** Zustand in this file: useLocationStore. Hooks/stores via children: useStoreBookmarks, useMenuItemBookmarks. React Query keys: `ADDR`, `ACTLOC`, `BOOKMARKS`, per-store keys (literal keys in this file: `active-location`, `addresses`, `bookmarked-merchants`). Disk/MMKV: storeBookmarkCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/addresses` → `backend/src/modules/addresses/address.routes.ts:94` → customer_active_location, customer_addresses
  - `GET /v1/me/active-location` → `backend/src/modules/addresses/address.routes.ts:397` → customer_active_location
  - `GET /v1/bookmarks` → `backend/src/modules/bookmarks/bookmark.routes.ts:28` → no table found at this depth
  - `POST /v1/bookmarks` → `backend/src/modules/bookmarks/bookmark.routes.ts:80` → merchant_stores
  - `GET /v1/bookmarks/menu-items` → `backend/src/modules/bookmarks/bookmark.routes.ts:110` → no table found at this depth
  - `POST /v1/bookmarks/menu-items` → `backend/src/modules/bookmarks/bookmark.routes.ts:179` → merchant_stores
  - `GET /v1/merchants/:id/menu` → `backend/src/modules/merchants/merchant.routes.ts:1148` → customers, flash_sale_redemptions, merchant_menu_categories, merchant_menu_item_images, merchant_menu_items, merchant_store_documents, merchant_store_operating_hours, merchant_store_ratings, +7 more
  - `GET /v1/merchants/:id/about` → `backend/src/modules/merchants/merchant.routes.ts:990` → no table found at this depth
  - `POST /v1/distance/store-quote` → `backend/src/modules/distance/distance.routes.ts:175` → customers
- **Redis suitability:** RU — —; Per-customer (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** Each bookmarked store card fetches menu + about + delivery quote.
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 9/9; handlers resolved: 9/9); unit-tested modules within 2 import hops: applyActiveLocationFromBackend.test.ts, customerPrimaryTabNav.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, merchantsListReuse.test.ts, queryClient.test.ts, +2 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/collections.tsx`: loading 6, error 6, retry 5, offline 0, empty 3 (first: loading app/profile/collections.tsx:8, app/profile/collections.tsx:38; error app/profile/collections.tsx:39, app/profile/collections.tsx:46; retry app/profile/collections.tsx:215, app/profile/collections.tsx:245; empty app/profile/collections.tsx:17, app/profile/collections.tsx:217).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Needs a batch endpoint (backend).

### 73. `apps/customer_app/app/profile/delete-account.tsx`

- **Route / type:** `/profile/delete-account` · screen · 486 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** 2 inline Modals
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/me/account/deletion-request` → `backend/src/modules/me/me.routes.ts:1092` → no table found at this depth
- **Redis suitability:** RU — R11-03 purge customer-scoped keys on deletion (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: menu-item-config-query.test.ts, networkQuality.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/delete-account.tsx`: loading 2, error 3, retry 0, offline 0, empty 0 (first: loading app/profile/delete-account.tsx:16, app/profile/delete-account.tsx:198; error app/profile/delete-account.tsx:64, app/profile/delete-account.tsx:65).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 74. `apps/customer_app/app/profile/devices.tsx`

- **Route / type:** `/profile/devices` · screen · 232 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ProfileSubpageHeader
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: none (local state). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/device-sessions` → `backend/src/modules/me/me.routes.ts:820` → no table found at this depth
- **Redis suitability:** RU — R8-04 cross-instance session-cache invalidation (only when >1 backend instance); Revocation record = Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); unit-tested modules within 2 import hops: menu-item-config-query.test.ts, networkQuality.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/devices.tsx`: loading 3, error 2, retry 1, offline 0, empty 3 (first: loading app/profile/devices.tsx:11, app/profile/devices.tsx:126; error app/profile/devices.tsx:95, app/profile/devices.tsx:130; retry app/profile/devices.tsx:117; empty app/profile/devices.tsx:135, app/profile/devices.tsx:136).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 75. `apps/customer_app/app/profile/edit.tsx`

- **Route / type:** `/profile/edit` · screen · 359 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["me","profile"]`, `["referral","config","customer"]` (literal keys in this file: `me`, `referral`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `GET /v1/referral/preview` → `backend/src/modules/referral/referral.routes.ts:204` → customers, merchant_parents, riders
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); unit-tested modules within 2 import hops: profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/edit.tsx`: loading 5, error 6, retry 1, offline 0, empty 0 (first: loading app/profile/edit.tsx:8, app/profile/edit.tsx:45; error app/profile/edit.tsx:117, app/profile/edit.tsx:151; retry app/profile/edit.tsx:118).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 76. `apps/customer_app/app/profile/help.tsx`

- **Route / type:** `/profile/help` · screen · 300 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["support","tickets"]` (literal keys in this file: `support`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/support/tickets` → `backend/src/modules/support/support.routes.ts:162` → ticket_participants, tickets
- **Redis suitability:** RO — R3-05; Public, rarely changes (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Query 59-65 and branches 95-110.. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/help.tsx`: loading 5, error 0, retry 2, offline 0, empty 2 (first: loading app/profile/help.tsx:8, app/profile/help.tsx:59; retry app/profile/help.tsx:65, app/profile/help.tsx:74; empty app/profile/help.tsx:103, app/profile/help.tsx:243). Read: Spinner while loading, RefreshControl. Gap: a failed fetch renders 'No tickets yet' (legacy /v1/support/tickets API).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 77. `apps/customer_app/app/profile/index.tsx`

- **Route / type:** `/profile` (tab) · screen · 5 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GmitraPlusMembershipSheet, MembershipActiveSheet, ProfilePhoto sheets, RazorpayCheckoutModal
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile, useCustomerSubscription; walletChromeStore. React Query keys: `PROFILE`, `SUB`, `PLANS`, `["referral","config","customer"]`. Disk/MMKV: 30 s expiry ticker (`:240`), animation interval (`:76`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/subscription/subscribe` → `backend/src/modules/subscription/customer-subscription.routes.ts:71` → customer_subscriptions, customers, subscription_plan_prices, subscription_plans
  - `POST /v1/subscription/verify-payment` → `backend/src/modules/subscription/customer-subscription.routes.ts:97` → customer_subscriptions, customers, payment_events, subscription_plan_prices, subscription_plans
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `GET /v1/subscription/current` → `backend/src/modules/subscription/customer-subscription.routes.ts:49` → customer_subscriptions, customers, order_cancellation_reasons, order_refunds, orders_core, subscription_plan_benefits, subscription_plans
  - `GET /v1/subscription-plans/active` → `backend/src/modules/subscription/customer-subscription.routes.ts:39` → subscription_plans
  - `POST /v1/me/profile-image` → `backend/src/modules/me/me.routes.ts:1161` → customers
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 7/7; handlers resolved: 7/7); unit-tested modules within 2 import hops: profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/index.tsx` + `app/(tabs)/profile.tsx`: loading 2, error 14, retry 1, offline 0, empty 0 (first: loading app/(tabs)/profile.tsx:8, app/(tabs)/profile.tsx:586; error app/(tabs)/profile.tsx:271, app/(tabs)/profile.tsx:311; retry app/(tabs)/profile.tsx:314).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 78. `apps/customer_app/app/profile/language.tsx`

- **Route / type:** `/profile/language`, `/profile/about` · screen · 106 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: useLanguageStore. Hooks/stores via children: languageStore. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/language.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 79. `apps/customer_app/app/profile/legal/[docId].tsx`

- **Route / type:** `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) · screen (dynamic) ×2 + layout · 12 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** LegalDocViewer, MarkdownView
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Content ships in the app bundle (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/legal/[docId].tsx` + `components/LegalDocViewer.tsx`: loading 2, error 4, retry 0, offline 0, empty 0 (first: loading components/LegalDocViewer.tsx:8, components/LegalDocViewer.tsx:132; error components/LegalDocViewer.tsx:59, components/LegalDocViewer.tsx:75).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 80. `apps/customer_app/app/profile/legal/_layout.tsx`

- **Route / type:** `/profile/legal` (index) · layout · 26 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/legal/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 81. `apps/customer_app/app/profile/legal/index.tsx`

- **Route / type:** `/profile/legal` (index) · layout + screen · 223 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — —; Content ships in the app bundle (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/legal/index.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 82. `apps/customer_app/app/profile/notifications.tsx`

- **Route / type:** `/profile/notifications` · screen · 36 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** expo-push-kit `InboxScreen`
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: none. Disk/MMKV: Duplicates `/notifications`
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/notifications/inbox` → `backend/src/modules/notifications/notification.routes.ts:1529` → notification_dispatch_logs
- **Redis suitability:** NA — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/notifications.tsx`: loading 0, error 1, retry 0, offline 0, empty 0 (first: error app/profile/notifications.tsx:30).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 83. `apps/customer_app/app/profile/referral-details/[filter].tsx`

- **Route / type:** `/profile/referral-details/[filter]` · screen (dynamic) · 191 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["referral","me"]` (literal keys in this file: `referral`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/referral/me` → `backend/src/modules/referral/referral.routes.ts:306` → customers, merchant_parents, referral_codes, referral_relationships, referral_reward_rules, referral_reward_transactions, referral_settings, riders
- **Redis suitability:** RU — —; Per-customer (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/referral-details/[filter].tsx`: loading 4, error 2, retry 0, offline 0, empty 1 (first: loading app/profile/referral-details/[filter].tsx:6, app/profile/referral-details/[filter].tsx:65; error app/profile/referral-details/[filter].tsx:65, app/profile/referral-details/[filter].tsx:99; empty app/profile/referral-details/[filter].tsx:104).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 84. `apps/customer_app/app/profile/referrals.tsx`

- **Route / type:** `/profile/referrals` · screen · 595 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** StoreBottomSheetShell
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile. React Query keys: `["referral","me"]`, `["referral","config","customer"]` (literal keys in this file: `referral`). Disk/MMKV: `referrals.tsx:113,121`
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/referral/me` → `backend/src/modules/referral/referral.routes.ts:306` → customers, merchant_parents, referral_codes, referral_relationships, referral_reward_rules, referral_reward_transactions, referral_settings, riders
  - `GET /v1/referral/config` → `backend/src/modules/referral/referral.routes.ts:144` → referral_reward_rules, referral_settings
  - `POST /v1/referral/apply` → `backend/src/modules/referral/referral.routes.ts:381` → referral_install_clicks, customer_referrals, customers, merchant_parents, referral_campaigns, referral_codes, referral_device_attributions, referral_relationships, +4 more
- **Redis suitability:** RO — Config pub/sub invalidation (exists); Reward is applied in Postgres (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** /referral/me every 10 s and /referral/config every 8 s while the screen is open.
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 3/3; handlers resolved: 3/3); code-path review: Queries 110-125.. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/referrals.tsx`: loading 3, error 4, retry 3, offline 0, empty 0 (first: loading app/profile/referrals.tsx:110, app/profile/referrals.tsx:242; error app/profile/referrals.tsx:110, app/profile/referrals.tsx:196; retry app/profile/referrals.tsx:163, app/profile/referrals.tsx:205).
- **Performance evidence:** Unmeasured: 13.5 requests/min while the screen is open.
- **Remaining limitations:** Product decision on reward latency (U-30).

### 85. `apps/customer_app/app/profile/settings.tsx`

- **Route / type:** `/profile/settings` · screen · 579 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ProfileSubpageHeader, inline Modal
- **State:** Zustand in this file: useAuthStore, useLanguageStore. Hooks/stores via children: authStore, languageStore, expo-push-kit `usePushPermissionController`. React Query keys: none. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/notifications/preferences` → `backend/src/modules/notifications/notification.routes.ts:1682` → notification_user_prefs
  - `PUT /v1/notifications/preferences/:type` → `backend/src/modules/notifications/notification.routes.ts:1691` → notification_user_prefs, customer_order_notification_events, notification_dispatch_logs
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); unit-tested modules within 2 import hops: locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/settings.tsx`: loading 3, error 5, retry 0, offline 0, empty 0 (first: loading app/profile/settings.tsx:9, app/profile/settings.tsx:431; error app/profile/settings.tsx:132, app/profile/settings.tsx:167).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 86. `apps/customer_app/app/profile/subscription.tsx`

- **Route / type:** `/profile/subscription` · screen · 495 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ProfileSubpageHeader
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useCustomerSubscription. React Query keys: `SUB`, `PLANS`. Disk/MMKV: subscriptionCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/subscription/current` → `backend/src/modules/subscription/customer-subscription.routes.ts:49` → customer_subscriptions, customers, order_cancellation_reasons, order_refunds, orders_core, subscription_plan_benefits, subscription_plans
  - `GET /v1/subscription-plans/active` → `backend/src/modules/subscription/customer-subscription.routes.ts:39` → subscription_plans
- **Redis suitability:** RO — R3-04 plan definitions; Subscribe/verify are financial (RX) (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); unit-tested modules within 2 import hops: customerPrimaryTabNav.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/subscription.tsx`: loading 4, error 0, retry 0, offline 0, empty 0 (first: loading app/profile/subscription.tsx:8, app/profile/subscription.tsx:59). Gap: no error UI found in the route file itself (children/hooks may handle it; not traced).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 87. `apps/customer_app/app/profile/ticket-create.tsx`

- **Route / type:** `/profile/ticket-create` · screen · 141 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["support","tickets"]` (literal keys in this file: `support`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/support/tickets` → `backend/src/modules/support/support.routes.ts:95` → ticket_messages, ticket_participants, tickets
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/ticket-create.tsx`: loading 2, error 6, retry 0, offline 0, empty 0 (first: loading app/profile/ticket-create.tsx:8, app/profile/ticket-create.tsx:97; error app/profile/ticket-create.tsx:32, app/profile/ticket-create.tsx:43).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 88. `apps/customer_app/app/profile/ticket/[id].tsx`

- **Route / type:** `/profile/ticket/[id]` · screen (dynamic) · 138 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AppText
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `["support","ticket",id]` (literal keys in this file: `support`). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/support/tickets/:id` → `backend/src/modules/support/support.routes.ts:246` → ticket_participants, tickets
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/ticket/[id].tsx`: loading 4, error 3, retry 0, offline 0, empty 0 (first: loading app/profile/ticket/[id].tsx:5, app/profile/ticket/[id].tsx:39; error app/profile/ticket/[id].tsx:48, app/profile/ticket/[id].tsx:66).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 89. `apps/customer_app/app/profile/verify-email.tsx`

- **Route / type:** `/profile/verify-email` · screen · 554 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ProfileSubpageHeader
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: `PROFILE`. Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/email-availability` → `backend/src/modules/me/me.routes.ts:368` → customers
  - `POST /v1/me/email-verification/send` → `backend/src/modules/me/me.routes.ts:683` → customers
  - `POST /v1/me/email-verification/confirm` → `backend/src/modules/me/me.routes.ts:735` → customers
  - `GET /v1/me/profile` → `backend/src/modules/me/me.routes.ts:310` → customers, user_profiles
  - `PATCH /v1/me/profile` → `backend/src/modules/me/me.routes.ts:426` → customers, user_profiles
- **Redis suitability:** RM — R8-03 send limiter if the provider has none; Check existing limits first (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 5/5; handlers resolved: 5/5); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/profile/verify-email.tsx`: loading 14, error 9, retry 2, offline 0, empty 0 (first: loading app/profile/verify-email.tsx:13, app/profile/verify-email.tsx:53; error app/profile/verify-email.tsx:121, app/profile/verify-email.tsx:150; retry app/profile/verify-email.tsx:153, app/profile/verify-email.tsx:235).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 90. `apps/customer_app/app/search.tsx`

- **Route / type:** `/search` · screen (card, slides up) · 1694 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** VoiceInputButton, UserAppCategoryImage, ShimmerSkeleton; 6 ScrollViews, no virtualised list
- **State:** Zustand in this file: useDietaryPreferenceStore, useLocationStore, useRecentSearchStore. Hooks/stores via children: useDebouncedSearch, useDebouncedValue; recentSearchStore, dietaryPreferenceStore. React Query keys: `["food-search-suggest",q,lat,lng,type]` (8 s), `["food-search",q,lat,lng,veg,type]` (5 s), `UAC(type)` (literal keys in this file: `food-search-suggest`). Disk/MMKV: Placeholder rotates every 2.2 s (`search.tsx:179`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/search/suggest` → `backend/src/modules/merchants/merchant.routes.ts:1460` → merchant_menu_items, merchant_stores
  - `GET /v1/search` → `backend/src/modules/merchants/merchant.routes.ts:1348` → merchant_menu_categories, merchant_menu_items, merchant_stores
  - `GET /v1/user-app/categories` → `backend/src/modules/merchant-menu/merchant-menu.routes.ts:369` → merchant_menu_categories, merchant_menu_combos, merchant_menu_items
  - `POST /v1/prevent-services/check` → `backend/src/modules/prevent-services/preventServices.routes.ts:101` (suffix match) → no table found at this depth
- **Redis suitability:** RB — R4-06 bounded popular-query cache; Normalise queries, cap cardinality, short TTL (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** a509c6b8 (search/suggest keyed by cell). Root store-status listener no longer refetches this screen's store lists on every merchant_stores heartbeat (454b4ad4): one refetch per real visibility change instead of one per row rewrite of any store.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 4/4; handlers resolved: 4/4); code-path review: Error UI 577-590 read.; unit-tested modules within 2 import hops: appAssetDisplayUri.test.ts, applyActiveLocationFromBackend.test.ts, geoQueryKeys.test.ts, lastKnownLocationCache.test.ts, locationFixSelection.test.ts, mealsUnderPriceGroupedQuery.test.ts, +7 more. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/search.tsx`: loading 12, error 4, retry 2, offline 0, empty 28 (first: loading app/search.tsx:10, app/search.tsx:38; error app/search.tsx:189, app/search.tsx:577; retry app/search.tsx:585, app/search.tsx:588; empty app/search.tsx:578, app/search.tsx:685). Read: 'Couldn't search' + message + retry (577-590); placeholder keeps previous results while typing.
- **Performance evidence:** Not measured.
- **Remaining limitations:** 6 ScrollViews, no virtualised list (<= 30 results); not changed.

### 91. `apps/customer_app/app/support/[ticketId].tsx`

- **Route / type:** `/support/[ticketId]` · screen (dynamic) · 1587 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** ChatImageViewerModal; ScrollView `.map`
- **State:** Zustand in this file: useAuthStore, useCustomerSupportReadStore, useScreenChromeStore. Hooks/stores via children: useTicketRealtime (filtered); customerSupportReadStore. React Query keys: `["customer-support-ticket",id]` (literal keys in this file: `customer-support-ticket`). Disk/MMKV: customerSupportReadStorage
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** 4 s fallback poll stays on while realtime is connected. A connected-state signal already exists (useTicketRealtime returns postgresLive, shown as 'Live').
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0); code-path review: Ticket query 230-237 and useTicketRealtime (239-247, 625-627).; unit-tested modules within 2 import hops: locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/support/[ticketId].tsx`: loading 7, error 19, retry 12, offline 0, empty 0 (first: loading app/support/[ticketId].tsx:18, app/support/[ticketId].tsx:230; error app/support/[ticketId].tsx:146, app/support/[ticketId].tsx:309; retry app/support/[ticketId].tsx:244, app/support/[ticketId].tsx:308). Read: Loading/error from the query; 'Live' / 'Reconnecting…' chip from the realtime state.
- **Performance evidence:** Unmeasured: about 15 requests/min per open ticket while realtime is live.
- **Remaining limitations:** Cadence decision (U-30): safe change = refetchInterval postgresLive ? 30 s : 4 s; not made.

### 92. `apps/customer_app/app/support/_layout.tsx`

- **Route / type:** support · layout · 31 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** AndroidBackHandler
- **State:** Zustand in this file: none in this file. Hooks/stores via children: —. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/support/_layout.tsx` + `components/AndroidBackHandler.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 93. `apps/customer_app/app/support/index.tsx`

- **Route / type:** `/support` · screen · 438 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** SupportNewTicketHost → SupportTicketStartFloatingModal; FlatList
- **State:** Zustand in this file: useAuthStore, useCustomerSupportReadStore, useScreenChromeStore. Hooks/stores via children: useCustomerTicketsListRealtime; customerSupportReadStore. React Query keys: `["customer-support-tickets"]` (staleTime 0) (literal keys in this file: `customer-support-tickets`). Disk/MMKV: Realtime with no filter, plus safety poll (`useCustomerTicketsListRealtime.ts:55`)
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/customer-support/tickets` → `backend/src/modules/customer-support/customer-support.routes.ts:1581` → unified_tickets
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1); code-path review: Query 118-130, loading 203-210, error 244-246.; unit-tested modules within 2 import hops: locationSearchResultCache.test.ts, menuItemConfigWarmQueue.test.ts, merchantMenuCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/support/index.tsx`: loading 6, error 3, retry 2, offline 0, empty 3 (first: loading app/support/index.tsx:13, app/support/index.tsx:118; error app/support/index.tsx:244, app/support/index.tsx:245; retry app/support/index.tsx:129, app/support/index.tsx:254; empty app/support/index.tsx:235, app/support/index.tsx:240). Read: Full-screen spinner while loading; error message rendered from the error (244); RefreshControl.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 94. `apps/customer_app/app/support/new.tsx`

- **Route / type:** `/support/new` · redirect (transparentModal) · 16 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** none
- **State:** Zustand in this file: none in this file. Hooks/stores via children: none. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** NA — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/support/new.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 95. `apps/customer_app/app/support/raise.tsx`

- **Route / type:** `/support/raise` · screen (wraps RaiseTicketWizard) · 19 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RaiseTicketWizard
- **State:** Zustand in this file: useScreenChromeStore. Hooks/stores via children: none. React Query keys: `["customer-recent-orders",page]`, `["customer-support-help-sections",…]` (literal keys in this file: `customer-recent-orders`, `customer-support-help-sections`, `customer-support-tickets`). Disk/MMKV: 30–60 s
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/support/raise.tsx` + `components/support/RaiseTicketWizard.tsx`: loading 11, error 4, retry 3, offline 0, empty 3 (first: loading components/support/RaiseTicketWizard.tsx:10, components/support/RaiseTicketWizard.tsx:224; error components/support/RaiseTicketWizard.tsx:202, components/support/RaiseTicketWizard.tsx:370; retry components/support/RaiseTicketWizard.tsx:202, components/support/RaiseTicketWizard.tsx:375; empty components/support/RaiseTicketWizard.tsx:242, components/support/RaiseTicketWizard.tsx:424).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 96. `apps/customer_app/app/wallet/_layout.tsx`

- **Route / type:** wallet · layout · 47 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** —
- **State:** Zustand in this file: useScreenChromeStore. Hooks/stores via children: useWalletDark, screenChromeStore. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/wallet/_layout.tsx` + `features/discovery-home/discoveryTheme.ts`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 97. `apps/customer_app/app/wallet/add-money.tsx`

- **Route / type:** `/wallet/add-money` · screen · 531 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** RazorpayCheckoutModal, WalletSubpageHeader
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useWalletDark. React Query keys: `PROFILE` (read). Disk/MMKV: —
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/me/wallet/topup/intent` → `backend/src/modules/me/me.wallet.routes.ts:857` → customer_wallet, customer_wallet_topup_intents
  - `POST /v1/me/wallet/topup/confirm` → `backend/src/modules/me/me.wallet.routes.ts:997` → customer_wallet, customer_wallet_settings, customer_wallet_topup_intents
- **Redis suitability:** RX — —; Financial; ledger + gateway truth (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V2):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); unit-tested modules within 2 import hops: lastKnownLocationCache.test.ts, merchantMenuCache.test.ts, razorpayNativeOutcome.test.ts, profileServiceCache.test.ts. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/wallet/add-money.tsx`: loading 3, error 5, retry 0, offline 0, empty 0 (first: loading app/wallet/add-money.tsx:15, app/wallet/add-money.tsx:189; error app/wallet/add-money.tsx:132, app/wallet/add-money.tsx:136).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 98. `apps/customer_app/app/wallet/faq.tsx`

- **Route / type:** `/wallet/faq` · screen · 46 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GatiCashFaqAccordion
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useWalletDark. React Query keys: —. Disk/MMKV: —
- **API → handler → tables:** none (no backend call in this route's reviewed list).
- **Redis suitability:** RO — R3-05 (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 0/0; handlers resolved: 0/0). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/wallet/faq.tsx` + `components/AndroidBackHandler.tsx` + `components/wallet/WalletSubpageHeader.tsx` + `components/wallet/GatiCashFaqAccordion.tsx`: loading 0, error 0, retry 0, offline 0, empty 0.
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

### 99. `apps/customer_app/app/wallet/index.tsx`

- **Route / type:** `/wallet` · screen · 582 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** GatiCashWalletHeader, GatiCashTopupSuccessSheet; ScrollView `.map`
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useWalletBalance, useWalletDark. React Query keys: `WALLET` (15 s), `["wallet","transactions",filter]` (30 s) (literal keys in this file: `wallet`). Disk/MMKV: walletBalanceCache
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `GET /v1/me/wallet` → `backend/src/modules/me/me.wallet.routes.ts:249` → customer_wallet, customers
  - `GET /v1/me/wallet/transactions` → `backend/src/modules/me/me.wallet.routes.ts:316` → customer_order_notification_events, customer_wallet_transactions, orders_core, orders_food
- **Redis suitability:** RX — —; Balance must come from the Postgres ledger (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V3):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 2/2; handlers resolved: 2/2); code-path review: Queries and loading/refresh flags 220-270.. No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/wallet/index.tsx`: loading 7, error 1, retry 3, offline 0, empty 1 (first: loading app/wallet/index.tsx:11, app/wallet/index.tsx:223; error app/wallet/index.tsx:65; retry app/wallet/index.tsx:226, app/wallet/index.tsx:228; empty app/wallet/index.tsx:345). Read: Loading spinner until balance and transactions arrive; RefreshControl pull-to-refresh; balance falls back to the cached walletBalanceCache value. Gap: no error UI in the file: a failed transactions fetch shows an empty list (copy/UI change, not made).
- **Performance evidence:** Not measured.
- **Remaining limitations:** Balance is ledger-authoritative (RX); no cache change proposed.

### 100. `apps/customer_app/app/wallet/settings.tsx`

- **Route / type:** `/wallet/settings` · screen · 412 lines
- **Main components (inventory 2026-12-21, source unchanged since except the commits listed):** WalletSubpageHeader, inline Modal
- **State:** Zustand in this file: none in this file. Hooks/stores via children: useProfile. React Query keys: `PROFILE`. Disk/MMKV: `GET`/`PATCH /me/wallet/settings` exist in the service but are **not called**
- **API → handler → tables** (handler resolved from the backend route declarations; tables found in the handler and up to two call levels, static, may be incomplete where the handler delegates deeper):
  - `POST /v1/me/wallet/phone-change-request` → `backend/src/modules/me/me.wallet.routes.ts:595` → customer_wallet, customer_wallet_phone_change_requests, customers
- **Redis suitability:** RU — — (class from REDIS_SCREEN_COVERAGE.md, re-checked against the endpoints above; unchanged).
- **Bottlenecks found:** None identified in this pass (static review only).
- **Improvements:** None needed or none made.
- **Functional verification (V1):** typecheck (tsc exit 0, whole project); static extraction (endpoints present in app source: 1/1; handlers resolved: 1/1). No device or emulator run.
- **Loading / error / offline:** pattern hits in `app/wallet/settings.tsx`: loading 2, error 3, retry 0, offline 0, empty 0 (first: loading app/wallet/settings.tsx:8, app/wallet/settings.tsx:210; error app/wallet/settings.tsx:88, app/wallet/settings.tsx:99).
- **Performance evidence:** Not measured.
- **Remaining limitations:** None recorded beyond the global ones in section 6.

## 5. Surfaces that are not route files

| Surface | Where | Verified how | Finding |
|---|---|---|---|
| Tabs | `app/(tabs)/_layout.tsx` (5 `Tabs.Screen`, `offers` hidden) | code read (record 8) | `freezeOnBlur:false` on Home/Food/Orders and `detachInactiveScreens={false}` are deliberate fixes (commits 9d6deeb3, fa03f168, c44fcfb7, 3c5ff840); not changed |
| Root stack | `app/_layout.tsx` (16 `Stack.Screen`; `checkout` modal, `search` card slide-up, `home` no animation; `freezeOnBlur:true` on the root stack) | code read | unchanged |
| Bottom sheets / modals | 117 files; 8 hosts mount sheets from stores at the root (CheckoutBottomSheetHost renders the whole checkout in a 94 % sheet) | count re-run (same 117 as the inventory) | 5 components with no importer (inventory §3) still unused; not deleted (not in scope) |
| Deep links | scheme `gatimitra` (`app.json`); Android App Links `/address/share`, `/addr/`, `/restaurant`, `/ref`, `/invite` (`app.config.js:106-115`); `app/+native-intent.ts`; root `AddressShareLinkCapture` (`app/_layout.tsx:1128-1186`) | code read | Both `+native-intent` (rewrites the incoming path before Expo Router resolves it) and the root `Linking` listener (`getInitialURL` + `url` event) act on geo, address-share and restaurant links. For restaurant links the listener calls `router.push('/home/merchant/<slug>')` after the router has already opened the same path, so the store page can be pushed twice (back shows the same store). Geo and address-share use `router.replace` to the same path (harmless). Not changed: deep links need a device check (decision D-7) |
| Notification deep links | `lib/notificationDeepLinkResolver.ts` → `navigateCustomerAppHref` | not re-read in this pass | — |
| Headless push task | `index.js` → `pushBackgroundTask.js` | not re-read in this pass | — |
| Order / weather WebSockets | `hooks/useOrderRealtime.ts`, `components/WeatherRealtimeSync.tsx` | not changed (order realtime is Workstream D's) | — |
| Supabase realtime at the root | `useStoreStatusRealtime` (merchant_stores, no filter), `usePreventServicesRealtime`, `useRiderOnlineCheckRealtime` | code read | store-status listener changed (454b4ad4, c9b42bc0); unfiltered stream itself unchanged (server-side filter = infra) |
| Background → foreground | `ReactQueryFocusSync` sets React Query `focusManager` from AppState; refetchInterval stops in background (default `refetchIntervalInBackground:false`) | code read | React Query `onlineManager` is not wired to NetInfo, so `refetchOnReconnect` never fires and offline queries fail instead of pausing (decision D-6) |
| Listener / timer leaks | every file with `setInterval` (pairs with `clearInterval`); every `addEventListener` / `addListener` / `.subscribe(` without a removal in the same file | scripted scan + read of the 10 flagged files | none: the 10 are guarded module-level singletons (`useScheduleTick`, `useCardAnimationsEnabled`, scroll guards, `dietaryPreferenceStore`, `addressesCache`), cleanup via returned unsubscribe (`CustomerTabBar`), or `{ once:true }` abort listeners |
| Logout / account switch | `lib/clearCustomerScopedState.ts` + owner stamps (`lib/customerScope.ts`) | every persisted key writer (19 files calling `fastSetString`; 40 files matching `setItem(`, some of them React state setters) and every module-level Map in `services/`, `lib/`, `hooks/` checked for per-customer data | one leak fixed: location suggestions (971f8389). Checked and public or already cleared: merchants list, food-home layout, featured/store offers, home ads, parcel quotes (public endpoints), item options and menus (owner-stamped), support read markers (keyed per customer), saved tip, recently viewed. Device-level by design: pending referral / address-share tokens captured before sign-in, push prompt state, last GPS fix. Open: `pending_checkout_payment_v1` has no owner stamp (money path, decision D-3; the server already refuses another account's pending id) |

## 6. Global findings that apply to many routes

1. **No offline UI layer.** There is no offline banner; `lib/networkQuality.ts` only tunes timeouts, retries and
   image quality. Screens show their own error states (orders, near-me, search, meals-under-price, support list)
   or fall back to cached data (orders, wallet balance, lists). Several screens render a failed fetch as an empty
   state: Offers tab ("No offers right now"), Help ("No tickets yet"), Wallet transactions (empty list),
   checkout success (param fallbacks). Changing those is a copy/UI change and was not made.
2. **Transport retries.** `services/api.ts` retries network errors and 503 with an adaptive budget; React Query
   retries once for other failures and never for 503/network (`lib/queryClient.ts`); mutations never retry.
   Defaults: staleTime 60 s, gcTime 30 min, `refetchOnWindowFocus:false` (focus is driven by AppState).
3. **Realtime stream size.** The root merchant_stores subscription has no filter; after 454b4ad4 the client does
   no list refetch for heartbeats, but it still receives and parses every UPDATE of every store.
4. **Persisted menu blob.** Up to 15 menus in one MMKV key, rewritten whole on each real write (parse + stringify
   on the JS thread + AsyncStorage mirror). No-op writes are gone (c9b42bc0); per-store keys would need a storage
   migration (not done).

## 7. Changes in this pass, tests and evidence

| Commit | Routes affected | What | Tests (new) | Sabotage |
|---|---|---|---|---|
| `c51b2c5f` fix(customer): meals-under-price keeps its list while a new cell loads | home/meals-under-price, home/index, (tabs)/food | `placeholderData` read the veg flag at key index 4, which became `maxPrice` when e0bc5a34 inserted `"food-only"`; the guard from 0a391c49 is restored through `lib/mealsUnderPriceGroupedQuery.ts`, which also gives the screen and the Food-home prefetch one key (~110 m cell) and one request shape | `lib/mealsUnderPriceGroupedQuery.test.ts` (6) | reading the price slot → 1 fails; veg guard removed → 2 fail |
| `454b4ad4` perf(customer): refetch store lists only when a store's visibility changes | root; every store-list screen | `lib/storeListVisibilityTracker.ts` remembers each store's last list visibility (delisted / empty menu); `hooks/useStoreStatusRealtime.ts` refetches `["merchants"]`, `["search"]`, `["food-home"]` only on a change, on the first event for a hidden/empty store, or for a visible store no cached list shows | `lib/storeListVisibilityTracker.test.ts` (8) | refetch on every visible event → 4 fail; no empty-menu transition guard → 2 fail |
| `971f8389` fix(customer): keep location suggestions out of the next account | location, location-address, ride-pickup, parcel-location; logout | suggestion cache (5 min, 100 entries) moved to `lib/locationSearchResultCache.ts`, owner-stamped (captured before the search), cleared by `clearCustomerScopedState`; `GET /v1/me/location-search` merges up to 5 saved addresses of the signed-in customer (`location-search.routes.ts:37-60`) | `lib/locationSearchResultCache.test.ts` (4) | owner check on read removed → 1 fails; on write → 1 fails |
| `c9b42bc0` perf(customer): drop live-status patches that change nothing | home/merchant/[id]; root listener | `patchMerchantDetailLiveStatus` applies a snapshot only when a field it writes changes; previously every snapshot replaced the page query data and rewrote the persisted menu blob | `lib/patchMerchantLiveStatus.test.ts` (5) | disk-path guard removed → 2 fail; query-path guard removed → 1 fail |

Measured (local, indicative): synthetic persisted-menu blob of 15 stores × 60 items (567 KB): JSON.parse +
JSON.stringify p50 26.4 ms, p90 116.7 ms over 50 runs, Node 24.5 on this memory-starved host. Hermes on a phone
was not measured. Everything else in this section is counted from code and unmeasured.

Unit tests: before this pass 453 pass / 0 fail (`npm test`, 228 s). After (c9b42bc0): 476 pass / 0 fail
(`npm test`, 460 s under the shared heavy-job lock; 23 new tests in the 4 files above, no existing test changed or skipped).

## 8. U-30 and deferred items: status after this pass

| Item | Status | Evidence / reason |
|---|---|---|
| Meals-under-price placeholder never applies | **Fixed** (`c51b2c5f`) | regression from e0bc5a34 restored to 0a391c49 behaviour |
| Unfiltered `merchant_stores` realtime subscription at the root | **Client cost fixed** (`454b4ad4`, `c9b42bc0`); stream filter open | server-side filtering is infrastructure |
| Root re-renders (`RootStack` subscriptions) | **No change, with evidence** | 3 zustand selectors (equal values skip renders) + segments; chrome changes coincide with navigations that re-render the navigator anyway; root stack already `freezeOnBlur:true`; no profile to show a separate cost |
| Hidden tabs re-rendering | **No change, deliberate** | bug fixes in 9d6deeb3, fa03f168, c44fcfb7, 3c5ff840 |
| Per-card measurement polling | **Already fixed** (`c8895a7b`) | `components/ViewportGate.tsx`: one shared 400 ms ticker for all pending gates, stops when none pending |
| Listener / interval leaks | **None found** | section 5 |
| Logout / account switching | **One leak fixed** (`971f8389`); pending-checkout owner stamp open (D-3) | section 5 |
| Zustand selectors | **No change** | no selector returns a fresh object (2026-12-22 audit, re-checked for files touched here) |
| TanStack Query defaults | **No change** | sound per family (section 6.2); `onlineManager` wiring is a behaviour change (D-6) |
| MMKV persistence size | **Partly fixed** (`c9b42bc0`, no-op writes) | per-store keys need a migration |
| Oversized checkout component / effects | **Not changed** | money path, 12.5k lines; split only with a device regression pass |
| Duplicate requests and waterfalls | `c51b2c5f` (one key for prefetch + screen), `454b4ad4` | open: notification detail re-loads the 100-item inbox (D-5); meals-under-price and collections N+1 menus (backend batch endpoints) |
| Payment-confirming poll (2.5 s, `retry:true`) | **Not changed (money path)** — D-1 | |
| Checkout ruleset re-poll (60 s) | **Not changed (money path)** — D-2 | |
| Owner tag on the saved pending-checkout payment | **Not changed (money path)** — D-3 | |
| Order tracking, ride/parcel searching cadence | **Not touched** (Workstream D) | |
| Support ticket 4 s poll while realtime is live | **Not changed** — D-4 | a connected signal exists (`postgresLive`) |
| Referral polls (8 s / 10 s) | **Not changed** — product decision | |
| FlashList / Expo Image, Reanimated / transitions, startup assets, map markers | **Not re-audited in depth** | no shown bottleneck in this pass; images use sized WebP derivatives (#299) |

### Decisions needed

- **D-1 Payment confirming (`app/orders/payment-confirming.tsx:37-43`).** `retry:true` + client `retryDelay` 1.5 s
  means a definitive 404/403 (pending order not found / not this customer's) is retried forever and the
  `isError` branch (clear pending pointer, go home) can never run. Safe change: retry network errors, 408/429 and
  5xx without limit (the payment may still be captured), stop on 401/403/404 so the existing `isError` branch
  runs; keep the 2.5 s interval. Needs the payment owner.
- **D-2 Checkout ruleset re-poll (`app/checkout/index.tsx:3367-3383`).** Polls `GET /billing/ruleset-version`
  every 60 s while checkout is idle. The server recomputes the bill at pending/finalize (billing is
  server-authoritative), so a safe change is to drop the interval and keep the refetch on focus plus the
  version comparison after each bill; or to push the version through the existing cache-version pub/sub.
- **D-3 Pending checkout payment owner stamp (`lib/pendingCheckoutPayment.ts:20`).** Stamp the customer id like the
  menu and item-options caches; on mismatch ignore the pointer (do not clear it blindly). The server already
  404s another account's pending id.
- **D-4 Support ticket poll.** `refetchInterval: postgresLive ? 30_000 : 4_000` keeps the safety net and cuts about
  13 requests/min per open ticket while realtime is live.
- **D-5 Notification detail.** Either a `GET /notifications/:id` endpoint or an owner-stamped snapshot of the inbox
  page the list just loaded.
- **D-6 React Query `onlineManager`.** Wiring it to NetInfo pauses queries offline and refetches stale ones on
  reconnect, but offline screens would then show loading instead of their error state, and paused mutations
  could hold payment flows. Needs a product decision and a device pass.
- **D-7 Deep links handled twice.** Remove the restaurant (and geo / address-share) branches from the root
  listener for URLs that `+native-intent` already rewrites, after a device check of cold and warm links.
