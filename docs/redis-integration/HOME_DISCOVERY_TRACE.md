# Customer home, startup, discovery and search: end-to-end trace

Branch `feat/redis-wave2` at `fa53c3df`. Read-only: nothing was run against a database, Redis or Mapbox.
Line numbers are from the working tree on 2026-12-21. Another engineer is editing backend files at the same time, so
backend line numbers may drift by a few lines. Query counts come from reading the code. **No latency figures are
claimed.** "Unverified" means the code points that way but production data or behaviour was not checked.

Abbreviations: FE = `apps/customer_app`, BE = `backend/src`, RQ = React Query, S = number of distinct stores in a
result set (the nearby RPC caps this at 50).

---

## 1. Key findings

1. **The same geo resolution runs about 8 times on a cold Home open.** `resolveGeoLocation`
   (`BE/modules/billing/geoLocationResolver.ts:153`) takes up to about 14 queries, and none of its results are cached.
   It runs in `/geo/services` (1×), `/geo/food-home-layout` (1×), `/offers/featured` FOOD (2×) and GROCERY (2×), and
   PARCEL and RIDE (1× each). `/geo/services` and the layout endpoint never use the 12 offer/coupon-binding queries it
   always runs.
2. **The "meals under ₹X" endpoints have N+1 query loops.** `foodHomeItemsUnderPrice.service.ts` runs the same
   flash-sale query once per store. It loads merchant offers per store with a *sequential* `await` inside a `for`
   loop. For a signed-in customer it also runs 2 UPDATEs and 1 SELECT per store. Food home fires 2–3 of these calls
   per open.
3. **`/v1/offers/featured` (FOOD/GROCERY) is a 6-stage waterfall with a duplicate geo resolve.** The geo resolve runs
   once inside `fetchPlatformBannerOffers` and again in `fetchHomeFeaturedOffers`.
4. **The customer listing has no server result cache.** `/v1/merchants` runs about 10 queries plus Mapbox on every
   call. The 550 m nearby cell cache in `merchant.service.ts` only serves `/v1/stores/nearby`. The customer app never
   calls that endpoint (`getNearbyStores` has no callers); only the rider app's `useDemandZones` uses it.
5. **The nearby RPC scans every active store and returns at most 50 rows.** `get_nearby_merchant_stores` computes
   haversine for every ACTIVE store with a visible menu, with no bounding box, and ends with `LIMIT LEAST(max_limit, 50)`
   (`backend/drizzle/0608_pure_veg_store_filter.sql:138-140`). It runs 4–5 times on a Home open and 7–8 times once Food is opened too.
6. **Several discovery surfaces skip the store's own `delivery_radius_km` air gate** (see section 9).

---

## 2. Cold start: splash and bootstrap (`FE/app/_layout.tsx`)

| # | Step | File:line | Network | Order / gating |
|---|------|-----------|---------|----------------|
| 1 | Module load: restore API URL override, `ensureMapboxSearchReady()` | `_layout.tsx:233-263` | none | before render |
| 2 | Sync session peek → returning user goes straight to tabs | `_layout.tsx:323-329, 437-488` | none | sync |
| 3 | Process-once bootstrap: `hydrateAuth`, last-known location, early GPS kicks (0/800/2000/4000 ms) | `_layout.tsx:491-565` | GPS only | parallel, fire-and-forget |
| 4 | `pullSavedPlacesFromServer` | `_layout.tsx:576` | GET `/v1/me/saved-places` | on session |
| 5 | `prefetchHomeScreenData` | `_layout.tsx:588`, `lib/prefetchHomeScreenData.ts:32-78` | GET `/v1/bookmarks` (RQ `store-bookmarks`, stale 60 s); GET `/v1/me/wallet` (stale 60 s); GET `/v1/weather/location` | location-store hydrate first (awaited), then the 3 calls in parallel |
| 6 | `AppAssetsPrefetch` | `_layout.tsx:866` | GET `/v1/app-assets/customer` | immediate |
| 7 | `UserAppCategoriesPrefetch` | `components/UserAppCategoriesPrefetch.tsx:30-42` | GET `/v1/user-app/categories?store_type=FOOD` and `=GROCERY` (RQ `userAppCategories`, stale 24 h, gc 7 d) | disk hydrate awaited, then both in parallel |
| 8 | `AddressesPrefetch` | `_layout.tsx:869` | GET `/v1/me/addresses` | immediate |
| 9 | `FeaturedOffersPrefetch` | `components/FeaturedOffersPrefetch.tsx:27-44` | GET `/v1/offers/featured` ×4: FOOD and GROCERY+PARCEL pills at +40 ms, RIDE at +940 ms (stale 5 min, gc 30 min; key includes customer id) | timers |
| 10 | `WeatherPrefetch` | `_layout.tsx:873` | same weather key (deduplicated) | — |
| 11 | Post-splash phase 2: realtime syncs, location watch | `_layout.tsx:938-951` | websockets | after splash |
| 12 | Post-splash phase 3: `FoodHomeLayoutPrefetch`, profile, wallet, service blocks, subscription plans, push bootstrap | `_layout.tsx:953-966` | see section 4; GET `/v1/me/profile`, `/v1/me/service-blocks`, subscription plans | after splash |

**Startup API gate** (`FE/lib/startup-api-gate.ts`): for 8 s, gated calls are limited to `startupApiParallel` by
network tier, with a 2.5 s maximum wait. The bypass list covers `/v1/offers`, `/v1/geo/`, `/v1/weather`,
`/v1/app-assets`, `/v1/home*`, `/v1/me/addresses|active-location|profile|wallet|service-blocks` and `/v1/merchants`.
**Still gated:** `/v1/user-app/categories`, `/v1/bookmarks`, `/v1/me/saved-places`, `/v1/food-home/*`, `/v1/search*`
and subscription plans.

**RQ defaults** (`FE/lib/queryClient.ts`): staleTime 60 s, gcTime 30 min, one retry (none on 503 or network errors),
no refetch on focus.

---

## 3. Home tab (`FE/app/(tabs)/index.tsx`)

| UI block | Hook / file:line | Endpoint | RQ key / stale | Notes |
|----------|------------------|----------|----------------|-------|
| Service tiles (Food/Ride/Parcel enable/grey) | `useCustomerGeoServiceAvailability` `:232` → `hooks/useGeoServiceAvailability.ts:55-91` | GET `/v1/geo/services?pincode&state&lat&lng` | `["geo","services",pincode,state,~110 m bucket]`, stale 90 s, poll 180 s with backoff | Prevent-services realtime invalidates it |
| Grocery tile presence | `useNearbyGroceryAvailability` `:233` → `hooks/useNearbyGroceryAvailability.ts:44-52` | GET `/v1/merchants?storeType=GROCERY&limit=50` | `merchantsQueryKey` `["merchants",bucket(3dp),veg,st]`, stale 60 s | Uses the full list only to test whether it is non-empty |
| "Top stores near you" rail | `useTopStoresNearYou` `:238` → `components/home/HomeTopStoresNearYou.tsx:70-79` | GET `/v1/merchants?storeType=FOOD` (veg=false) | same key family | With veg mode on, this is a *second* FOOD call next to the prefetch's veg=true call |
| Location header, weather banner | `useLocationWeather` `:326` | GET `/v1/weather/location` | stale 30 min (clear weather), gc 30 d | BE: zone row in `weather_cache` table; Open-Meteo on a miss |
| Promo carousel | `useFeaturedOffersHome` `:355` | GET `/v1/offers/featured?serviceType=FOOD` | `["featured-offers-home",customerId,lat,lng,pincode,state,city]` (coords rounded), stale 5 min | Per-customer key |
| Ads strip | `components/HomeAdsStrip.tsx:100-110` → `services/homeAdsApi.ts:47-71` | GET `/v1/home-ads/customer?placement=home&_=<now>` (plain `fetch`, not axios) | module Map, TTL 45 s | Cache-buster defeats the BE `Cache-Control: private, max-age=5` header |
| Active-order dock, addresses | `useAddresses`, `useActiveLocation` | GET `/v1/me/addresses`, `/v1/me/active-location` (stale 2 min) | — | Per customer |
| Account blocks | `useCustomerServiceBlocks` `:247` | GET `/v1/me/service-blocks` | stale 90 s, poll | Per customer |

**Order:** everything starts in parallel once a pin exists. There is one waterfall: the listing pin
(`resolveMerchantListingCoords`) waits for `useAddresses` and `useActiveLocation` when a saved address is the active pin.

---

## 4. Food home (`FE/app/home/index.tsx`; also the Food tab via `(tabs)/food.tsx`)

| UI block | file:line | Endpoint | RQ key / stale |
|----------|-----------|----------|----------------|
| Layout variant (classic / grid_first / discovery), hero media, CTA tiles | `useFoodHomeLayout` `:423`; prefetch `components/FoodHomeLayoutPrefetch.tsx:57-83` | GET `/v1/geo/food-home-layout` | `["food-home-layout",pincode,state,lat,lng]` with **raw** coords, stale 10 min |
| Restaurant list (filters and sort are client-side, `lib/merchantListing.ts:104`) | `:543-593`; prefetch `FoodHomeLayoutPrefetch.tsx:115-120` | GET `/v1/merchants?lat&lng&limit=≤50&veg&storeType=FOOD` | `merchantsQueryKey`, stale 60 s, `retry: 2`, refetch on mount |
| Category rail | `:657-667` | GET `/v1/user-app/categories?store_type=FOOD` | stale 24 h |
| Offers carousel | `:612` | GET `/v1/offers/featured` (FOOD) | as on Home |
| Classic "meals under ₹X" rail | `:999-1023` | GET `/v1/food-home/items-under-price?limit=48` | `["classic-meals-under-price",lat,lng,max,veg]` (raw coords), stale 60 s |
| Classic per-store item rails | `:1026-1049` | GET `/v1/food-home/items-under-price/grouped?max_stores=50&items_per_store=10` | raw coords, stale 60 s |
| "Flash deals" chip presence | `:1060-1080` | GET `.../grouped?max_price=5000&max_stores=40&items_per_store=6` | raw coords, stale 60 s |
| Grid layout meals card warm-up | `:1462-1485` | GET `.../grouped?max_stores=15&items_per_store=8` | prefetch |
| Store lock (Prevent Services) | `usePreventServicesAtPin` `:303` | POST `/v1/prevent-services/check` | stale 120 s, poll 300 s |
| Hidden stores, bookmarks, weather | `:302, :389, :394` | GET `/v1/hidden-stores`, `/v1/bookmarks`, weather | — |

**Order:** layout and list start in parallel. The items-under-price queries wait for `layoutReady`, so they run in a
waterfall after `/geo/food-home-layout`.

The list has **no pagination**. The app always sends `offset=0` (no caller passes `offset`), and the BE ignores
`offset` anyway: `listStores` (`merchant.service.ts:751-770`) never passes it to `listStoresNearby` or the RPC.

**Grocery home** (`FE/features/grocery-home/GroceryGridFirstHomeScreen.tsx`):
- GET `/v1/merchants?storeType=GROCERY` at `:247-273`;
- GET `/v1/geo/grocery-home-layout` at `:165`;
- categories at `:293`;
- GET `/v1/merchants/by-dish-category` when a category tab is chosen, at `:352-378`.

**Category screen** (`FE/app/home/category/[slug].tsx`):
- GET `/v1/merchants` at `:343-356`, keyed `["merchants",activeCategory,lat,lng,veg,st]`. The category is *not* sent
  to the BE, so every tab switch refetches an identical list.
- GET `/v1/merchants/by-dish-category?q=<label>&limit=50&maxDistanceKm=15` at `:489-514`.

---

## 5. Search (`FE/app/search.tsx`, `FE/hooks/useDebouncedSearch.ts`)

| Step | file:line | Endpoint | RQ key / stale |
|------|-----------|----------|----------------|
| Results (150 ms debounce, abort on new keystroke) | `search.tsx:188-194`, `useDebouncedSearch.ts:99-124` | GET `/v1/search?q&limit=30&offset=0&lat&lng&veg&storeType` | `["food-search",q,lat,lng,veg,st]` with raw GPS, stale 5 s |
| Autocomplete (150 ms debounce, ≥2 chars) | `search.tsx:196-216` | GET `/v1/search/suggest?q&limit=8&lat&lng&storeType` | `["food-search-suggest",q,lat,lng,st]`, stale 8 s |
| "What's on your mind" grid | `search.tsx:236-244` | categories (cached) | stale 24 h |

- Each debounced keystroke fires **2 requests in parallel** (search + suggest).
- No pagination: `offset` is always 0, limit 30.
- The client re-filters stores to those that sell a matched dish (`useDebouncedSearch.ts:77-86`).
- Search uses `useLocationStore.coords` (`search.tsx:185`). Lists use `resolveMerchantListingCoords`, where the
  selected address wins (unverified whether the two ever differ in practice).

---

## 6. Opening a merchant from Home, Food or Search

1. Press-in → `prefetchMerchantDetail` (`FE/lib/prefetchMerchantDetail.ts:117-170`), via
   `components/GMRestaurantCardV2.tsx:162` and `lib/navigateToMerchant.ts:59`.
   - Cold store: GET `/v1/merchants/:id/menu` (RQ `MERCHANT_DETAIL_QUERY_KEY`, stale ∞).
   - Warm store: GET `/menu/version`, then `/menu/delta` only when the version changed (`lib/merchantMenuSync.ts:61-69`).
   - Also GET `/v1/merchants/:id/live-status` (stale 30 s) and GET `/v1/offers/store/:id` (forced).
2. Screen mount (`FE/app/home/merchant/[id].tsx`):
   - menu query `:593` (+ forced fetch `:629` when there is no cached menu);
   - GET `/v1/orders?limit=50` "my orders" `:1129`;
   - addresses and active-location `:916-928`;
   - POST `/v1/distance/store-quote`;
   - GET `/v1/offers/store/:id` `:1053`;
   - **GET `/v1/merchants?limit=8` "similar merchants"** `:1157-1174` (a separate key, so the cached home list is not
     reused);
   - ordered-together recommendations `:1281`;
   - menu-item bookmarks `:551`.
3. After the first menu paint: **one GET `/menu/items/:itemId/full-config` per customizable item**, 4 at a time
   (`[id].tsx:752` → `lib/menu-item-config-query.ts:110-134`).

Menu versioning, ETag and the menu snapshot cache (`menu-snapshot.cache.ts`, family `menu-snapshot`) are already done
and are out of scope here.

---

## 7. Backend handlers (query counts per call, cache miss)

Stages are counted as sequential `await`s on the critical path. "≤12 bindings" means one SQL function call per resolved
geo level (pincode, post_office, division, district, region, state) for offers, plus the same again for coupons.

| Endpoint | Handler (file:line) | DB work | Stages | External | Existing cache |
|----------|---------------------|---------|--------|----------|----------------|
| GET `/v1/geo/services` | `modules/geo/geo.routes.ts:144` → `geoServiceAvailability.service.ts:198` | `resolveGeoLocation` (state-by-prefix 1–3, chain join 1, **≤12 bindings, unused here**); 3× `geo_resolve_pincode` RPC in parallel (`:99-117`); fallback flags 1; `prevent_services_check_point` 1 (uncached, `preventServices.engine.ts:625`) | 5 | Mapbox reverse geocode only when pincode or state is missing (in-process LRU, 24 h, 5k entries) | none |
| GET `/v1/geo/food-home-layout` | `geo.routes.ts:80` → `cxapp-home/cxappFoodHomeLayout.service.ts:470` | `resolveGeoLocation` (~14, needs only `refs.state`) + layout row 1 (up to 4 on a legacy schema) | 4 | as above | none (`Cache-Control: private, max-age=0`) |
| GET `/v1/geo/grocery-home-layout` | `geo.routes.ts:112` → `cxappGroceryHomeLayout.service.ts:56` | same pattern, ~15 | 4 | as above | none |
| GET `/v1/merchants` | `merchants/merchant.routes.ts:310-736` | RPC `get_nearby_merchant_stores` 1 (+1 veg eligibility); media 1 (`merchant-store-sql.ts:177`); ranking 0 (dark) or 3; 7 batched enrichments in parallel (offer headlines, ratings, schedule, completed-order counts, menu prep average, prep buffer, hero photos `:548-573`). About 10 queries, **no N+1** | 3–4 | Mapbox Matrix on up to 50 rows, ≤3 batches of 24 (`distance.service.ts:572`), budget 1.2 s; per-store `getRoute` fallback (`merchant.service.ts:861`) | Matrix pair cache, in-process only, 6 h, 20k pairs, origin at 3 dp; **no result cache** |
| GET `/v1/stores/nearby` (rider app only) | `merchant.routes.ts:270` → `merchant.service.ts:356` | bbox SELECT 1 + schedule 1 | 2 | Matrix ≤15 | `nearbyResultCache`, in-process, 0.005° cell, 60 s (5 s when empty or a Mapbox failure), 1000 entries |
| GET `/v1/food-home/items-under-price` | `merchant.routes.ts:1598` → `foodHomeItemsUnderPrice.service.ts:239` | RPC 1 (+veg); `filterToFoodStoreIds` 1; items 1; commission × S (`getOrLoad` family `commission`, L1 30 s / Redis 5 min); **flash offers × S, the same store-independent query every time** (`:221-236` → `flashSaleRedemption.service.ts:250`); **merchant offers × S, sequential** (`:313`); signed-in customer: **+2 UPDATE +1 SELECT per store with a matching flash offer** (`flashSaleRedemption.service.ts:360-367`, `:196`) | 5 + S | Matrix (road mode `:255`, not needed by the flat DTO) | commission only |
| GET `/v1/food-home/items-under-price/grouped` | `merchant.routes.ts:1656` → `:329` | same as above; row limit up to 50×10×4 = 2000; S up to 50 | 5 + S | Matrix (`:348`) | commission only |
| GET `/v1/offers/featured` FOOD/GROCERY | `offers/offers.routes.ts:1611` → `fetchHomeFeaturedOffers :1414` | nearby RPC (limit 30, air) 1 → merchant offers 1 + item images ≤2 → platform offers: `resolveGeoLocation` ~14 + rows 1 + first-order check 1 → **`resolveGeoLocation` again ~14** (`:1460`) → coupons 1. About 35 queries | **6** | reverse geocode (cached) | none (`withDbSlot` limiter) |
| GET `/v1/offers/featured` RIDE/PARCEL | `:1424-1446` → `fetchRideFeaturedOffersFast :1267` | `resolveGeoLocation` ~14 + platform 1 + coupons 1 | 3 | — | none |
| GET `/v1/search` | `merchant.routes.ts:1413` → `merchant.service.ts:2773` | geo path: 2 Supabase **REST** RPCs (`search_stores_nearby`, `search_dishes_nearby`) + 2 SQL in parallel (`:3205`); gate SELECT 1 (`:3095`, already filters store_type); **`filterSearchResultByStoreType` 1, redundant** (`:2794`). That is 6, or 12 on a typo retry | 3 (6 with retry) | Supabase REST HTTP hop | none |
| GET `/v1/search` without coordinates | `merchant.service.ts:3304-3375` | REST RPC → category → SQL stores → store rows: 4 **sequential** | 4 | Supabase REST | none |
| GET `/v1/search/suggest` | `merchant.routes.ts:1525` → `searchSuggest.ts:24` | stores ILIKE `%q%` 1 → menu items ILIKE `%q%` 1, **sequential**, nationwide (`hasGeo` unused, `:62, :138`) | 2 | — | none; no `pg_trgm` index in any migration (unverified in prod) |
| GET `/v1/merchants/by-dish-category` | `merchant.routes.ts:754` → `merchant.service.ts:3386` | 1 ILIKE CTE over items and categories, `LIMIT limit*3` with no ORDER BY or geo filter (`:3462`), then haversine in JS | 1 | — | none |
| GET `/v1/user-app/categories` | `merchant.routes.ts:1558` → `userAppCategory.service.ts:47` | 2 sequential on a miss | 2 | — | **`getOrLoad` family `public-config`, 60 s** (W5-01) |
| POST `/v1/prevent-services/check` | `prevent-services/preventServices.routes.ts:101` | `prevent_services_check_point` 1–2 | 1–2 | — | none (the cached rule snapshot exists at `preventServices.engine.ts:521` but is not used here) |
| GET `/v1/weather/location` | `weather/weather.routes.ts:97` → `weather.service.ts:316` | `weather_cache` row; history and event writes on refresh | 1–4 | Open-Meteo on a miss | DB zone cache |
| GET `/v1/home-ads/customer` | `home-ads/home-ads.routes.ts:53` | 1 | 1 | — | HTTP `private, max-age=5` |

### 7.1 Fan-out on one cold Home open, then opening Food (classic layout, one backend instance, empty caches)

| Shared work | Runs | Source |
|-------------|------|--------|
| `resolveGeoLocation` (≈14 queries each) | **8** (geo/services 1, layout 1, featured FOOD 2, GROCERY 2, PARCEL 1, RIDE 1) | about 110 queries for one location (upper bound: fully seeded chain) |
| `get_nearby_merchant_stores` full-scan RPC | **7–8** (merchants FOOD, GROCERY, FOOD veg if veg mode is on, featured FOOD and GROCERY, 3× items-under-price) | the RPC computes haversine on every ACTIVE store with a visible menu |
| Mapbox Matrix | merchants ×2–3 + items-under-price ×3 → mostly pair-cache hits after the first call on the same instance | in-process pair cache |
| items-under-price per-store queries | 3 calls × (2S + up to 3S per customer); S ≤ 50 | `foodHomeItemsUnderPrice.service.ts` |

---

## 8. Existing caches on these paths

| Cache | Location | Key / scope | TTL | Shared across instances? |
|-------|----------|-------------|-----|--------------------------|
| `public-config` (`getOrLoad`) | `BE/lib/public-config-cache.ts:37` | `config:user-app-categories:<TYPE>`, plans | 60 s / 30 s | Redis L2 only with `REDIS_CACHE_ENABLED=true` |
| `commission` (`getOrLoad`) | `BE/modules/commission/commission.cache.ts:56` | per store | L1 30 s, Redis 5 min | yes (flag) |
| `prevent_services` (`getOrLoad`) | `preventServices.engine.ts:521` | active rule snapshot | 30 s | yes (flag); unused by `/geo/services` and `/check` |
| `menu-snapshot`, `store_load` | `menu-snapshot.cache.ts:139`, `eta/restaurantLoad.ts:34` | per store | per config / 20 s | — |
| `nearbyResultCache` | `merchant.service.ts:163-190` | 0.005° cell, radius, limit | 60 s | no (in-process); **rider app only** |
| Matrix pair cache | `distance.service.ts:526-561` | origin (3 dp) to destination (5 dp) | 6 h | no |
| Route cache (`getRoute`) | `distance.service.ts:62-120, 299-380` | memory, then Redis, then `route_distance_cache` table | — | yes |
| Reverse-geocode LRU | `geoLocationResolver.ts:47-83` | lat/lng at 3 dp | 24 h | no |
| Customer pk | `BE/lib/customer-auth.ts` `pkCache` | JWT sub | short | no |
| Store memo | `merchant-store-sql.ts:220` | public store id | 2 s | no (menu path) |
| Client | RQ + MMKV/AsyncStorage per list (`merchantsListCache`, `foodHomeLayoutCache`, `featuredOffersHomeCache`, `userAppCategoryCache`) | see tables above | — | device only |

---

## 9. Rules any optimisation must preserve

- **Visibility = AIR distance ≤ min(15 km, store `delivery_radius_km`)**, using the exact request coordinates
  (`effectiveServiceRadiusKm`, `merchant.service.ts:206`; route gate `merchant.routes.ts:464-500`;
  `MAX_RADIUS_KM=15`, `:143`). Road km (Mapbox/OSRM) is for display, ETA and sorting only. A list must use one
  distance type: when any road distance is missing, the whole list uses air distance (`merchant.service.ts:489-493, 850-853`).
- A cache keyed by a coordinate cell must store *candidates* and **re-apply the exact air gate per request**.
  `nearbyResultCache` does not do this: it caches the already-gated result per 550 m cell (`:170-178, :430`).
- Open/closed comes from `merchant_stores` flags plus operating hours evaluated at request time
  (`getScheduleTimesForStores`; IST, no store timezone column). Cached store rows must recompute `liveStatus` per
  request, or keep the TTL at or below the store-status realtime tolerance.
- Prevent Services rules must still reach clients within about 1 s through realtime invalidation. `/geo/services`
  and `/prevent-services/check` read the database on purpose (they are the lock authority).
- `/v1/merchants` server order is authoritative: ranking when enabled, otherwise the discovery score. The client must
  not re-rank.
- Grocery lists must not show food offer headlines (`merchant.routes.ts:552-557`), and meals-under must exclude
  grocery stores.
- Geo-bound offers and coupons: closest binding wins, and the union over every resolved level is the effective set
  (`geoRefFromPincode.ts:283-381`). Offer visibility errors toward hiding.

**Per-customer data (must never enter a shared cache entry):**
- `/v1/offers/featured`: first-order free-delivery eligibility (`offers.routes.ts:73`) and per-customer platform
  filtering (W5-02 notes the split needed).
- `/v1/food-home/items-under-price*`: flash-sale entries filtered by this customer's redemptions.
- Everything under `/v1/me/*`, `/v1/bookmarks`, `/v1/hidden-stores`, `/v1/orders`.

`/v1/merchants`, `/v1/search`, `/v1/search/suggest`, `/geo/*` and categories do not read `request.auth`, so their
responses depend only on location and query parameters.

---

## 10. Correctness problems noticed (not fixed)

| # | Problem | Evidence |
|---|---------|----------|
| C1 | Meals-under (flat and grouped) shows items from stores whose own `delivery_radius_km` excludes the customer. Only the 15 km RPC radius applies. | `foodHomeItemsUnderPrice.service.ts:250-260, 343-356` (no `effectiveServiceRadiusKm`) |
| C2 | Featured "deals" merchant banners use nearby stores without the per-store radius gate. | `offers.routes.ts:921` (`listStores` air, limit 30) |
| C3 | by-dish-category: `maxDistanceKm` accepts up to 50 (> 15 km ceiling), there is no per-store radius gate, and SQL `LIMIT limit*3` runs before any geo filter or ORDER BY, so nearby matches can be dropped when more than 150 stores match nationwide. | `merchant.service.ts:3399, 3462, 3487` |
| C4 | The RPC caps at 50 rows (`0608…sql:140`), but `/v1/merchants` over-fetches up to 100 so it can filter by store_type afterwards (`merchant.routes.ts:356-359`). In mixed areas GROCERY (and FOOD) lists are cut to whatever falls in the nearest 50. `offset` is ignored. | `merchant.routes.ts:356-367`, `merchant.service.ts:766-770` |
| C5 | `nearbyResultCache` reuses one exact-coordinate gate result for the whole 550 m cell. At a store's radius edge, visibility for other users in the cell can be wrong by up to about 390 m. Rider demand zones only. | `merchant.service.ts:170-178, 383-392, 430` |
| C6 | Autocomplete is not geo-scoped. It suggests stores in other cities or outside their delivery radius. | `searchSuggest.ts:62, 138` |
| C7 | A GET discovery request writes: `reconcileStaleFlashSaleRedemptions` runs 2 UPDATEs per store per items-under-price call for a signed-in customer. | `flashSaleRedemption.service.ts:196-230, 360-367` |
| C8 | Search gates on `coords` while lists gate on the selected-address pin (unverified whether they diverge). | `search.tsx:185` versus `home/index.tsx:367-376` |

One input-handling item was moved to the private audit for review. No cross-customer data was found shared on these paths. The featured-offers RQ key includes the
customer id (`featuredOffersHomeCache.ts:64-67`).

---

## 11. Ranked optimisation candidates

Effects are derived from the code. "Cache" means a `@gatimitra/redis` `getOrLoad` family (L1, plus Redis L2 behind
`REDIS_CACHE_ENABLED`).

| Rank | Problem (evidence) | Proposed change | Expected effect | Risk | Needs |
|------|--------------------|-----------------|-----------------|------|-------|
| 1 | Featured FOOD/GROCERY runs `resolveGeoLocation` twice and is a 6-stage waterfall (`offers.routes.ts:1448-1467`, `:1055`) | Resolve geo once and pass it to `fetchPlatformBannerOffers`. Run nearby ‖ geo ‖ coupons, then merchant ‖ platform banners. | −14 queries per FOOD/GROCERY call (−28 per Home cold start); 6 → 3 stages | Low; behaviour identical | BE |
| 2 | `/geo/services` and the layout endpoints run 12 unused binding queries (`geoLocationResolver.ts:200-203`) | Add a `refsOnly` option (skip offer/coupon ids) for `geo/services`, food- and grocery-home-layout | about 14 → 2 queries per call (−24 per Home + Food cold start: geo/services + food layout) | Low | BE |
| 3 | items-under-price N+1 (`foodHomeItemsUnderPrice.service.ts:221-236, 309-325`) | Load FLASH_SALE offers once per request and filter by store in JS; batch merchant offers with `store_id = ANY()`; batch customer usage in one query; run the stale-reservation reconcile once per request (or move it to the order path) | 2S (+3S per customer) → 3–4 queries; removes up to S≈50 sequential round trips per call; Food home makes 2–3 calls | Medium: pricing parity with `getMenuByStoreId`, covered by PGlite parity tests | BE |
| 4 | Every call re-resolves geo for the same pin, 8× per Home open (section 7.1) | Cache `refs` by sanitised (pincode, state, city, coords at 3 dp when reverse geocoding is used), TTL about 10 min. Cache offer/coupon ids by refs with a short TTL (≤60 s; admin edits) | after #1–#2: about 8 resolves → 1 load per instance per TTL | Low for refs; medium for binding staleness (bounded by TTL) | cache, BE |
| 5 | `/v1/merchants` has no result cache; about 10 queries plus Mapbox per call, called 2–4× per Home + Food (`merchant.routes.ts:310`) | Cache *candidates plus enrichment* by (cell at 3 dp, veg, storeType, limit), TTL 30–60 s. Per request, re-apply the exact air gate (section 9), recompute open/closed and the status label, then sort | about 10 queries + Matrix → 0 on a hit (R4-01) | Medium: must not copy the C5 bug; status freshness | cache, BE |
| 6 | Nearby RPC full scan, capped at 50 (`0608…sql:84-140`) | New migration: bbox predicate on `latitude/longitude` (box sized to 15 km), optional `store_type` filter argument, cap raised to 100. Keep the rollback file. | per-call cost goes from "all active stores" to "stores in the 30 km box"; fixes C4 | Medium: function change; index existence on prod unverified (`merchant_stores_location_idx` referenced at `merchant-store-sql.ts:142`) | index/migration, BE |
| 7 | Matrix runs on every pre-filter row (≤50), including other store types and out-of-radius rows (`merchant.routes.ts:410-421`); items-under-price flat asks for road km it never returns (`:255`) | Gate and filter first, then enrich only the page; use `distanceMode:"air"` for the flat items endpoint | fewer Matrix destinations (≤3 batches → usually 1); no Matrix for the flat endpoint | Low; display only | BE |
| 8 | Matrix all-null without timeout (e.g. 401/429) falls back to per-store `getRoute` on up to 50 stores, 5 at a time (`merchant.service.ts:850-881`) | Return air distances, as the budget path already does | worst case 50 Directions/OSRM calls + 50 route-cache DB lookups → 0, exactly when Mapbox is failing | Low | BE |
| 9 | Search: a redundant store-type query (`merchant.service.ts:2794` after the `:3095` gate); 2 RPCs go over Supabase REST (`:3207`) | Skip the post-filter on the geo path (the gate already filters by type); call both RPCs through `getSql()` like `callNearbyMerchantStoresSql` | 6 → 5 queries (10 on a typo retry); removes 2 HTTP hops per search | Low | BE |
| 10 | Suggest: 2 sequential nationwide `%q%` scans, no trigram index (`searchSuggest.ts:69-118`) | Run both in parallel; add a `pg_trgm` GIN index on `merchant_menu_items.item_name` and the store names; geo-scope (fixes C6) | 2 → 1 stage; scan → index (unverified table sizes) | Medium: index build on a hot table | index, BE |
| 11 | Category screen refetches an identical `/v1/merchants` list per category tab (`category/[slug].tsx:344`) | Drop `activeCategory` from the key (filtering is client-side), or read `merchantsQueryKey` data | N tab switches → 1 request | Low | FE |
| 12 | Merchant page "similar merchants" makes its own `/v1/merchants` call (`[id].tsx:1157-1174`) | Derive from the cached `merchantsQueryKey` list for the same bucket; fetch only on a miss | −1 request (≈10 queries) per merchant open when the list is warm | Low | FE |
| 13 | Full-config prefetch: one request per customizable item on each cold menu open (`menu-item-config-query.ts:110-134`) | Prefetch only the first visible rows (e.g. 8), or add a batch endpoint (`/menu/full-configs?ids=`) | N → ≤8 (or 1) requests per menu open | Low (prefetch only) | FE (+BE for batch) |
| 14 | Home fires 4 featured calls (FOOD, GROCERY pill, PARCEL pill, RIDE) that repeat the same geo and nearby work (`FeaturedOffersPrefetch.tsx:31-38`) | After #1/#4, batch them into one endpoint (`serviceTypes=FOOD,GROCERY,PARCEL,RIDE`) sharing one geo resolve and one nearby list; then the W5-02 split cache | 4 requests → 1; 6 geo resolves → 1 | Medium: response shape change, per-customer split | FE + BE (+cache) |
| 15 | List enrichment aggregates all history per request: completed-order count `count(*)` over `orders_food` and recency-weighted ratings (`merchant-store-order-stats.ts:9-33`, `merchant-store-ratings.ts:26-54`) | Cache per store (`getOrLoad`, 5–10 min), or use maintained counters | 2 aggregate scans per list call → cache hits | Low (display only); index on `orders_food.merchant_store_id` unverified | cache, BE |

**Status (2026-12-21):** ranks 1, 2 and 4 are implemented on `feat/redis-wave2`: featured FOOD/GROCERY
resolves geo once (the two banner loads stay sequential under the DB-01 gate); `/v1/geo/services` and the food and
grocery layouts use `resolveGeoRefs` (no binding lookups); the refs are cached in process for 10 min per
(pincode, state), only for complete answers from well-formed input, never in Redis. Offer and coupon bindings are
not cached. Measurements: REDIS_PERFORMANCE_RESULTS.md §3e. Rank 3 (2026-12-22): items-under-price loads flash sales,
merchant offers and the customer's flash usage for all stores together (53 → 6 statements for 20 stores signed out;
§3f); the stale-reservation pass runs once per request across the stores with a flash sale (still on this read path,
as before). Rank 8 (2026-12-22): a Mapbox Matrix failure now returns straight-line km for the list, with no
per-store route requests. Rank 7 is not done: reordering it would serialise the media query in front of Mapbox
(`/v1/merchants` now has a route-level test on real PostgreSQL, see rank 15). Rank 9 (2026-12-22): both search functions run on the Postgres pool
(no REST hop) and the geo path no longer runs the second store-type query (6 → 5 statements, no REST request;
§3g). While testing it, both functions were found failing in production on columns that no longer exist
(`merchant_menu_items.search_vector`, `merchant_stores.logo_url`; confirmed read-only), so location search there
lists no dishes and no function-ranked stores, only the name/cuisine/category matches. Migration 0665 repairs both
(needs approval for production, U-27); until then the search logs the failure once per 10 min and answers from its
other queries, as it does today. Rank 10 (2026-12-22): production holds 9 visible stores and 582 active menu items
(read-only count), so the suggest scans cost little and a trigram index would be an unnecessary index; not added.
Suggestions with a location now use the location search rule (fixes C6); still 2 statements. Rank 6 deferred:
production has 14 stores (at most 6 visible in any 30 km box), so the 50-row cap (C4) cannot bite and a full scan of
the table is cheap; revisit when one area approaches 50 visible stores. Rank 15 and the enrichment part of rank 5
(2026-12-23): the five card values that do not depend on location (rating, completed-order count, menu prep average,
prep buffer, menu hero photo) are cached per store in process for 60 s (`STORE_LIST_ENRICHMENT_CACHE=off` turns it
off); offer headlines and schedule stay per request and nothing location-dependent is cached, so the air gate (C5)
and open/closed are untouched. 9.00 → 4.07 statements per list request with a warm cache (§3h). The full result cache
of rank 5 is not done (C5 and status freshness).

**Smaller items, not ranked:**
- Food-home-layout and grocery-layout RQ keys use raw lat/lng, but the layout depends only on state
  (`foodHomeLayoutCache.ts:166`). Key by (pincode, state) so GPS jitter does not refetch.
- The items-under-price and search RQ keys also use raw coordinates. Bucket them as `merchantsQueryKey` does.
- Home ads' `_=Date.now()` cache-buster (`homeAdsApi.ts:57`) defeats the 5 s HTTP cache. It is harmless given the
  45 s module cache.
- `useNearbyGroceryAvailability` downloads a full 50-row list just to test whether it is non-empty. That is fine
  while the list call is shared with the prefetch.

---

## 12. Unverified

- Production table sizes (stores, menu items, orders, ratings), so the scan costs in #6, #10 and #15 are inferred.
- Whether `merchant_stores_location_idx`, a `pg_trgm` extension or an `orders_food(merchant_store_id)` index exists in
  production.
- Whether `coords` and the selected-address listing pin diverge for real users (C8), and whether
  `FoodHomeLayoutPrefetch` (uses `coords`) and the Home rail (uses the service pin) end up in different buckets.
- The store-ranking path (`rankHomeFoodPool`) query count when `STORE_RANKING_HOME_FOOD_ENABLED` is on (read as
  config + 2).
- The cxsite web client and other callers of these endpoints were not traced.
