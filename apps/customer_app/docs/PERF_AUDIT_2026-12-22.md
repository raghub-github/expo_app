# Customer app performance pass — 2026-12-22

Branch: written on a worktree branch from `feat/redis-wave2` (`2818bb05`), then cherry-picked onto `feat/redis-wave2` (PR #376) unchanged (`85e2c8f2`..`2309c9ab`).
Scope: `apps/customer_app` only. No UI, copy, layout or business-rule changes; no new dependencies; no backend,
native, `app.config.js` or `eas.json` changes. Backend files were read (not changed) to prove that each cache-key
change returns the same answer.

Nothing here was measured on a device. Request savings are counted from the code; render savings are reasoned, not
profiled. "Unmeasured" below means exactly that.

## 1. Changes

| # | Commit | What changed | Saving (unmeasured) | How it was verified |
|---|--------|--------------|---------------------|---------------------|
| 1 | `perf(customer): reuse one merchants list across category tabs` | `app/home/category/[slug].tsx:344-372`: the `/v1/merchants` key no longer contains the active category (never sent to the API, filtering is client-side). It is keyed by the limit, which is the only request input that differs (20 for "all", 50 for a category). | N category-tab switches → 1 request (+1 for "all"). About 10 DB queries + Mapbox Matrix per avoided call (HOME_DISCOVERY_TRACE §7). | Read `merchantService.getMerchants` and `GET /v1/merchants` (`merchant.routes.ts:310-750`): inputs are lat/lng/limit/offset/veg/storeType only. `placeholderData` veg index updated for the new key shape. tsc. |
| 2 | `perf(customer): reuse the nearby list for a merchant's similar stores` | `lib/merchantsListCache.ts` `readCompleteCachedMerchantsList`; used in `app/home/merchant/[id].tsx:1176-1205`. The "similar merchants" row reuses the Food/Grocery home list for the same ~110 m bucket, no veg flag and same store type, **only when** that list came from the network within 5 min, is not invalidated, and holds ≤ 8 stores (fewer than its own limit, so it is the whole eligible pool). Otherwise it fetches as before. | −1 `/v1/merchants` call per merchant open when the condition holds. Production has ≤ 6 visible stores per 30 km box (HOME_DISCOVERY_TRACE §11), so today it holds almost always. | Backend: without ranking the server slices the distance-ordered pool to `limit` and then sorts by discovery score (`merchant.routes.ts:521, 705-730`), so the first 8 of a 50-row list are *not* the limit-8 answer in general. With ≤ 8 eligible stores both requests return the same set in the same order. Disk seeds never qualify (only `fetchAndCacheMerchantsList` records a bucket). 6 unit tests in `lib/merchantsListReuse.test.ts`, including a sabotage run (guard removed → 2 tests fail). |
| 3 | `perf(customer): warm item options for the rows a customer can tap` | Removed the whole-catalogue full-config warm-up from the merchant page and from checkout. New shared queue `queueMenuItemFullConfigPrefetch` (`lib/menu-item-config-query.ts:156`): ≤ 4 requests app-wide, skips warm/optionless items, ≤ 24 waiting (oldest dropped). Warmed: first 8 items with options in display order (`MerchantDetailFlashList` on data change: past orders, combos, first rows, menu-search results); rows reported by the list's viewability callback plus the next two rows (front of the queue); companions inside the options sheet; checkout "complete your meal" items (`checkout/index.tsx:6836-6841`; cart lines keep their own warm-up). | Cold menu open: one request per customizable item in the catalogue → ≈ 8 + rows scrolled to. Merchant → checkout no longer re-queues the whole menu. | Traced every path that opens `ItemCustomizationSheet` on the merchant page and checkout (list rows, item details, companions, grocery carousel neighbours, cart line edit, upsell) — each is warmed before it can be tapped, as before. 4 queue tests + row-helper test (`lib/menuItemConfigWarmQueue.test.ts`), sabotage run (front ordering / concurrency removed → 2 fail). |
| 4 | `perf(customer): stop GPS jitter refetching layouts, rails and search` | (a) Food/grocery layout keys (`lib/foodHomeLayoutCache.ts:166`, `hooks/useGroceryHomeLayout.ts:12`) drop lat/lng when pincode (6 digits) and state are both usable: `resolveGeoRefs` (`geoLocationResolver.ts:156-201`) only reverse-geocodes coordinates when one of them is missing. States the backend `sanitize` treats as missing (`null`, `none`, `undefined`, dashes…) keep the coordinates. (b) `classic-meals-under-price`, `classic-store-rails-grouped`, `flash-deals-presence` (`app/home/index.tsx:1001-1063`), `merchants-meals-under-price`, `food-search`, `food-search-suggest` keyed by the same 3 dp cell as `merchantsQueryKey` (`lib/geoQueryBucket.ts`). Requests still send exact coordinates. | A pin refine inside one place / one 110 m cell no longer refetches 1 layout + up to 3 rail calls on Food home (items-under-price is the heaviest discovery endpoint) or re-runs an identical search. | Backend read for (a). `lib/geoQueryKeys.test.ts` + bucket-equality test against `merchantsGeoBucket`. tsc. |
| 5 | `fix(customer): keep item options and checkout prefs out of the next account` | `lib/menu-item-config-cache.ts`: entries stamped with the customer they were fetched for (captured before the request, same rule as `merchantMenuCache`); cleared with the waiting warm-ups in `clearCustomerScopedState`. The same teardown now removes the last-used pay instrument and recently viewed stores. | Isolation, not speed. Without it, the options sheet could show account A's item prices (full-config reads `customerPk`, `merchant.routes.ts:~906`) to account B for up to 15 min, because the sheet uses the cache as `initialData` with a 15 min staleTime. | Owner test in `lib/menuItemConfigWarmQueue.test.ts`; sabotage (owner check removed → fails). |
| 6 | `perf(customer): use the shared profile query on parcel and raise-ticket` | `features/parcel/ParcelBookingScreen.tsx:107`, `app/orders/raise-ticket.tsx:209` use `useProfile()` instead of private `["me","profile","parcel"]` / `["profile"]` keys. | −1 `GET /v1/me/profile` per visit; name/phone prefill paints from the warm cache. The private keys were also never refreshed by profile edits. | Both screens read only `full_name` and `mobile_number`; same `profileService.getProfile()` underneath. tsc. |

## 2. Screen-by-screen audit

Routes from `docs/redis-integration/CUSTOMER_ROUTE_INVENTORY.md`. "Deferred" means written up, not changed.

| Screen / area | Finding | file:line | Action |
|---|---|---|---|
| Root `app/_layout.tsx` | `RootStack` subscribes to 3 screen-chrome values + segments, so the root navigator re-renders on every focus that sets status-bar chrome. | `app/_layout.tsx:1573, 1607-1609` | Deferred: splitting the spacer/status bar out is a root refactor with status-bar regression risk; needs device check. |
| Root `app/_layout.tsx` | Inventory says a 5 s permission recheck runs for the app lifetime. It runs only while the location permission sheet is open. | `app/_layout.tsx:1518-1530` | No issue. |
| Root realtime | `merchant_stores` UPDATE subscription with no filter, mounted at the root on every device. The merchant page also listens to all `merchant_offers` / `merchant_offer_applicability` changes (debounced, any store). | `hooks/useStoreStatusRealtime.ts:127-131` (mounted `app/_layout.tsx:1036`), `hooks/useStoreOffersRealtime.ts:42,47` | Deferred: needs server-side filtering/channels (infra). |
| Tabs `(tabs)/_layout.tsx` | `freezeOnBlur:false` on Home/Food/Orders and `detachInactiveScreens={false}`: hidden tabs keep re-rendering on store/realtime updates. | `(tabs)/_layout.tsx:127, 156, 169, 177` | Deferred: looks deliberate (blank/stale flash on return); needs a device A/B. |
| Zustand selectors (all routes) | No selector returns a fresh object/array. Whole-store destructuring only on small stores: `recentLocationStore` (location, location-address), `recentSearchStore` (search), `languageStore`, `shopCartStore`. | e.g. `app/location.tsx:312`, `app/search.tsx:185` | No action: these stores change only on the user's own actions on those screens (≈1 extra render on hydrate). |
| Home `(tabs)/index.tsx` | Grocery tile downloads the 50-row list to test non-emptiness; home ads `_=Date.now()` cache-buster. | `hooks/useNearbyGroceryAvailability.ts:44-52`, `services/homeAdsApi.ts:57` | No action: list call is shared with the prefetch; ads have a 45 s module cache. |
| Food home `home/index.tsx` | Rail keys used raw coordinates. | `home/index.tsx:1001-1063` | Fixed (change 4). |
| Food/grocery layout | Keys used raw coordinates although the answer depends on (pincode, state). | `lib/foodHomeLayoutCache.ts:166`, `hooks/useGroceryHomeLayout.ts:12` | Fixed (change 4). |
| Category `home/category/[slug]` | Identical list refetched per category tab. | `[slug].tsx:344-372` | Fixed (change 1). |
| Meals under price `home/meals-under-price` | `placeholderData` reads `queryKey[4]` as the veg flag, but index 4 is `maxPrice`, so the placeholder never applies (screen shows loading on every key change). | `meals-under-price.tsx:400` | Deferred: fixing it changes what the screen shows while loading (UX decision). The grouped key was left unbucketed so behaviour stays identical. |
| Meals under price | One full `GET /merchants/:id/menu` per listed store. | `lib/mealsUnderPriceMenuSync.ts:10` | Deferred: needs a batch price endpoint (backend). |
| Search `search.tsx` | Search/suggest keys used raw GPS. 6 ScrollViews, no virtualised list. | `hooks/useDebouncedSearch.ts:113`, `search.tsx:199-203, 430` | Keys fixed (change 4). Virtualisation deferred (layout risk; ≤ 30 results). |
| Merchant `home/merchant/[id]` | Similar-merchants call; full-config per customizable item. | `[id].tsx:1176-1205, 762-780, 2831` | Fixed (changes 2, 3). |
| Merchant menu cache | Up to 15 full menus re-`JSON.stringify`'d on every write, on the JS thread. | `lib/merchantMenuCache.ts:106` | Deferred: needs per-store keys + migration of the blob; measure first. |
| Checkout `checkout/index.tsx` | Warmed every customizable item in the menu on open. Ruleset poll every 60 s while idle. | `checkout/index.tsx:6836-6841, 3381` | Warm-up fixed (change 3). Ruleset poll deferred (billing freshness rule). |
| Payment confirming | 2.5 s poll with `retry: true` (unlimited retries). | `orders/payment-confirming.tsx:42-43` | Deferred: money path; change only with the payment owner. |
| Orders tab `(tabs)/orders.tsx` | Up to 50 orders rendered with `.map` in a ScrollView. | `(tabs)/orders.tsx:301, 524` | Deferred: converting to a virtualised list changes scroll/layout behaviour; device test needed. |
| Order tracking `orders/[id]` | Order poll 3–5 s, tracking 5 s while WS down, ETA 30 s, ~10 child timers. | `orders/[id].tsx:229, 416, 433` | Deferred: live-tracking freshness rules. |
| Ride / parcel searching | 4 s status polls; parcel uses raw `setInterval`. | `home/service/ride-searching.tsx:1253`, `home/service/parcel-searching.tsx:592` | Deferred: dispatch-state freshness. |
| Raise ticket / parcel booking | Duplicate profile queries. | `orders/raise-ticket.tsx:209`, `ParcelBookingScreen.tsx:107` | Fixed (change 6). |
| Support ticket `support/[ticketId]` | 4 s fallback poll stays on while realtime is connected. | `support/[ticketId].tsx:234` | Deferred: realtime-miss safety net; needs a connected-state signal first. |
| Referrals `profile/referrals` | `/referral/config` every 8 s, `/referral/me` every 10 s. | `profile/referrals.tsx:113, 121` | Deferred: product decision on how fast a reward appears. |
| Notification detail `notifications/[id]` | Loads the 100-item inbox to show one item. | `notifications/[id].tsx:137` | Deferred: needs a single-item endpoint or a shared inbox cache. |
| Collections `profile/collections` | Each bookmarked store card fetches menu + about + delivery quote. | `components/collections/BookmarkedStoreCard` | Deferred: needs a batch endpoint. |
| Logout / account switch | Item full-config cache (customer-priced) survived logout; last pay instrument and recently viewed stores were not cleared. | `lib/menu-item-config-cache.ts`, `lib/clearCustomerScopedState.ts` | Fixed (change 5). |
| Logout / account switch | `pending_checkout_payment_v1` (resume pointer) is not owner-stamped. The server 404s a pending id that is not the caller's (`order.routes.ts:1409-1440`), so nothing leaks, but the next account's app may try to resume it. | `lib/pendingCheckoutPayment.ts:20` | Deferred: money-resume path; recommend an owner stamp, not a clear. |
| Images | Sized WebP derivatives already shipped (#299); not re-audited per screen. | — | No action. |

## 3. Verification

All commands run from `apps/customer_app` in the worktree.

| Check | Command | Before | After |
|---|---|---|---|
| TypeScript | `node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | exit 0 | exit 0 (after changes 3, 4 and 5/6) |
| Unit tests | `npm test` | 439 pass / 0 fail | 453 pass / 0 fail (14 new tests: `lib/merchantsListReuse.test.ts`, `lib/menuItemConfigWarmQueue.test.ts`, `lib/geoQueryKeys.test.ts`; no existing test changed or skipped) |
| Sabotage | guard removed in source, new tests run, source restored | — | reuse guard → 2 fail; queue front/concurrency → 2 fail; owner check → 1 fail |
| Android bundle | `npx expo export --platform android --output-dir <scratch>` | — | exit 0 in 10 min 24 s, one Hermes bundle (12.7 MB) |

Not done: device profiling, request counting against a live backend, EAS build. Every saving in section 1 comes
from reading the code.

## 4. Follow-up pass — 2026-12-25 (Workstream E)

Branch: worktree branch from `feat/redis-wave2` at `c720af45`. Same rules as above: `apps/customer_app` only, no
UI, copy, business-rule, native-config or dependency change; nothing measured on a device. Route-by-route
records for all 100 route files: [`docs/redis-integration/CUSTOMER_ROUTE_VERIFICATION.md`](../../../docs/redis-integration/CUSTOMER_ROUTE_VERIFICATION.md).

### 4.1 Changes

| # | Commit | What changed | Saving (unmeasured unless stated) | How it was verified |
|---|--------|--------------|-----------------------------------|---------------------|
| 7 | `c51b2c5f` fix(customer): meals-under-price keeps its list while a new cell loads | §2's deferred placeholder bug. The guard read the veg flag at key index 4; e0bc5a34 inserted `"food-only"` at index 1, so index 4 became `maxPrice` and the placeholder never applied. `lib/mealsUnderPriceGroupedQuery.ts` builds the key (veg flag read from the key, not an index), buckets it to the ~110 m cell, and is used by the screen and the Food-home prefetch, which now fill the same entry with the same request shape (15 × 8, unchanged). | Restores the behaviour written in 0a391c49: the previous list stays while a nearby cell or new price cap loads, and is dropped across a veg-mode change. A pin refine inside one cell no longer refetches the grouped list. | 6 tests; sabotage: read the price slot → 1 fails, no veg guard → 2 fail. tsc. |
| 8 | `454b4ad4` perf(customer): refetch store lists only when a store's visibility changes | Root `merchant_stores` listener (`hooks/useStoreStatusRealtime.ts`) invalidated every `["merchants"]`, `["search"]`, `["food-home"]` query on each UPDATE with `has_customer_visible_menu = true`. The schedule engine rewrites a store row (`live_status_updated_at = NOW()`) on each per-store tick: the 30 s engine for due stores and merchant-app status polls, at most once per store per 20 s (`partner-store-status-snapshot.ts:56-68`). New `lib/storeListVisibilityTracker.ts` keeps each store's last visibility; lists are refetched only on a change, on the first event for a hidden or empty-menu store, or for a visible store that no cached list shows yet. | Every open store list on every device refetched once per heartbeat of every store; now 0 for heartbeats, 1 per real change. | 8 tests; sabotage: refetch on every visible event → 4 fail, no empty-menu transition guard → 2 fail. tsc. |
| 9 | `971f8389` fix(customer): keep location suggestions out of the next account | The location search engine's 5 min in-memory suggestion cache had no owner, but `GET /v1/me/location-search` merges up to 5 of the signed-in customer's saved addresses into the suggestions. Cache moved to `lib/locationSearchResultCache.ts` with the owner-stamp pattern (owner captured before the search, late answers dropped, reads only for the owner) and cleared in `clearCustomerScopedState`. | Isolation, not speed. | 4 tests; sabotage: read check removed → 1 fails, write check removed → 1 fails. tsc. |
| 10 | `c9b42bc0` perf(customer): drop live-status patches that change nothing | `patchMerchantDetailLiveStatus` (called for every `GET /live-status` answer and every realtime event of a store opened this session) always replaced the store page's query data and rewrote the persisted menu blob (up to 15 menus: parse + stringify on the JS thread, then an AsyncStorage mirror). It now applies a snapshot only when a field it writes changes. | Synthetic 15 × 60-item blob (567 KB): parse + stringify p50 26.4 ms, p90 116.7 ms (50 runs, Node 24.5, this host; Hermes not measured) saved per unchanged snapshot. | 5 tests (real QueryClient, cache module mocked); sabotage: disk guard removed → 2 fail, query guard removed → 1 fails. tsc. |

### 4.2 Items from §2 re-checked, not changed

- Root `RootStack` re-renders: only on real chrome-value changes (zustand equality) and segment changes, which
  coincide with navigations; no separate cost shown without a profile.
- Hidden tabs (`freezeOnBlur:false`, `detachInactiveScreens={false}`): deliberate bug fixes (9d6deeb3, fa03f168,
  c44fcfb7, 3c5ff840).
- Per-card measurement polling: already one shared 400 ms ticker (`components/ViewportGate.tsx`, c8895a7b).
- Leaks: no unpaired interval or listener (10 flagged files are guarded singletons or self-cleaning).
- Payment-confirming poll, checkout ruleset re-poll, pending-checkout owner stamp: money paths, written up as
  decisions D-1 to D-3 in the route verification doc §8 with the safe change for each.
- Support poll while realtime is live, notification detail inbox load, React Query `onlineManager`, deep links
  handled twice: decisions D-4 to D-7 there.

### 4.3 Verification

| Check | Before (c720af45) | After (c9b42bc0) |
|---|---|---|
| TypeScript (`tsc -p tsconfig.json --noEmit`) | exit 0 | exit 0 after each change |
| Unit tests (`npm test`) | 453 pass / 0 fail | 476 pass / 0 fail |
| New tests | — | 23 in 4 files, each with a sabotage run (above) |

Not done: device profiling, live request counting, `expo export` (run by the coordinator), EAS build.
