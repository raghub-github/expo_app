# Customer app — route and screen inventory

Source: `apps/customer_app` on branch `feat/redis-wave2`, read-only static analysis on 2026-12-21. Nothing was run on a device.

How it was built:
- Every file under `apps/customer_app/app` was counted.
- Each route's import graph was followed three levels deep through `hooks/`, `components/` and `features/`, and one level through `lib/`.
- Every `api.<verb>(path)` call and every `fetch(url)` in `services/`, `lib/`, `hooks/`, `components/`, `features/`, `app/` and `packages/expo-push-kit` was extracted.

**Reading the tables**
- Paths are relative to the API base and all start with `/v1`, which is left out (`GET /orders/:id` means `GET /v1/orders/:id`).
- `ext:` marks a third-party call made straight from the device: Mapbox (geocoding v5/v6, Search Box, Directions, Matrix) and public OSRM.
- An API call reached only through a child component or hook is "reachable from the screen" — the code can call it, but whether it does at runtime was not traced. These are listed after "via".
- React Query defaults (`lib/queryClient.ts`): `staleTime` 60 s, `gcTime` 30 min, no query persister, at most one retry, never for writes. The axios transport (`services/api.ts`) also retries network errors and 503s.
- Persistent caches go through `lib/fastKv.ts`, which uses MMKV (`gatimitra-customer-fast`), falling back to AsyncStorage. Main ones: `merchantMenuCache` (up to 15 menus in one blob), `myOrdersCache`, `orderDetailCache`, `addressesCache`, `profileCache`, `walletBalanceCache`, `subscriptionCache`, `merchantsListCache`, `foodHomeLayoutCache`, `featuredOffersHomeCache`, `storeOffersCache`, `userAppCategoryCache`, `storeBookmarkCache`, `weatherCacheStorage`, `menu-item-config-cache` (15 min TTL), `appAssetsCache`.
- Shared key constants:
  - `PROFILE` = `["me","profile"]` (5 min)
  - `ADDR` = `["addresses"]`, `ACTLOC` = `["active-location"]` (10 min)
  - `WALLET` = `["wallet","balance"]`
  - `MERCHANT(id)` = `["merchant",id]` (staleTime Infinity, kept fresh by version/ETag and delta)
  - `LIVE(id)` = `["merchant",id,"live-status"]`
  - `SUB` = `["subscription","current"]`, `PLANS` = `["subscription-plans","active"]` (10 min)
  - `BOOKMARKS` = `["store-bookmarks"]`
  - `BLOCKS` = `["customer","service-blocks"]` (polled every 180 s)
  - `PREVENT` = `["prevent","check","service-pin",lat,lng]` (polled every 300 s)
  - `MERCHANTS(lat,lng,veg,type)` (60 s)
  - `UAC(type)` = user-app categories (24 h)
  - `FHL` = food-home layout (10 min)

## 1. Route files (`app/`) — 100 files

| Type | Count | Files |
|---|---:|---|
| Layout (`_layout.tsx`) | 13 | root, `(auth)`, `(onboarding)`, `(tabs)`, `checkout`, `group`, `home`, `legal`, `orders`, `profile`, `profile/legal`, `support`, `wallet` |
| Screen | 71 | listed in section 2 |
| Modal-presented screen | 6 | everything under `checkout/`, because the root Stack declares `checkout` with `presentation:"modal"` (`app/_layout.tsx:1791`) |
| Redirect | 2 | `app/index.tsx` (auth/onboarding gate, `router.replace`); `support/new.tsx` (`transparentModal` that runs `router.replace('/support?newTicket=1')`) |
| Alias (re-exports another route) | 3 | `(tabs)/food.tsx` → `home/index`; `profile/index.tsx` → `(tabs)/profile`; `orders/payment-success.tsx` → `checkout/success` |
| Web-only platform variant | 4 | `location-map.web`, `ride-map.web`, `ride-confirm-pickup.web`, `ride-searching.web` (each is a stub) |
| `+native-intent.ts` | 1 | deep-link path rewriter (section 4) |
| **Total** | **100** | 95 native route files = 95 URL paths, of which 12 are dynamic `[param]` routes; 3 groups; 5 tabs (`offers` is hidden with `href:null`) |

Other presentation options:
- `search` is a `card` with `slide_from_bottom`, not a modal.
- `home` uses `animation:"none"`.
- `freezeOnBlur` is set on the root, home, auth, onboarding and checkout stacks.
- `home/service/[slug]` is a screen that renders `<Redirect>` for parcels and near-me, and a "coming soon" modal otherwise.

## 2. Route-by-route table

Column key: **Hooks/stores** — `*Store` = zustand. **API** — direct calls first, then "via" for calls from children or hooks. **Cache** — staleTime, polling, persistent caches.

### 2.1 Startup / auth / onboarding

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/` · `app/index.tsx` | redirect | none (blank hold view) | authStore, profileCache | none directly (session validation is in authStore: `GET /me/profile`, unverified) | `PROFILE` (read) | Routes to `(tabs)`, `(onboarding)` or `(auth)/login` |
| root · `app/_layout.tsx` | layout | ~40 root mounts: GlobalFloatingCart, CheckoutBottomSheetHost, CheckoutPaymentFailedSheet, CartCheckoutGateHost, CartUpdatedModal, FlashSaleQtyLimitSheetHost, ServiceBlocked/AccountBlocked/ServiceBlock hosts, CustomerPermissionSheetsHost, PushNotificationBootstrap, LiveOrderProgressNotification, LegalConsentGate, 9 `*Prefetch` components, WeatherRealtimeSync, LocationWatchSync, CustomerResumeReconcile, AppErrorBoundary | useActiveOrdersHydration, useOrderRealtime, usePreventServicesRealtime, useRiderOnlineCheckRealtime, useStoreStatusRealtime, useDiscoveryLayout; 11 stores | `GET /orders/pending/:id`, referral `GET /referral/config` + `POST /referral/apply`, `PATCH /me/profile`; via children: everything in section 5 | `["referral","config","customer"]`, `["my-orders"]` and all prefetch keys | See section 5 |
| `/(auth)/login` · `(auth)/login.tsx` | screen | AppText, 2 inline Modals | useKeyboardBottomInset | `POST /auth/otp/request` | none | AsyncStorage |
| `/(auth)/otp` · `(auth)/otp.tsx` | screen | OtpCodeInputs | authStore | `POST /auth/otp/verify`, `POST /auth/supabase/exchange-customer`, `POST /auth/otp/request` (resend), `GET /me/profile`, `GET`/`POST /me/legal-consent` | `PROFILE` | 1 s resend timer (`:107`); writes profileCache |
| `/(onboarding)` · `(onboarding)/index.tsx` | screen | HomeTabSkeletons | screenChromeStore | `GET /me/profile`, `GET /me/email-availability`, `PATCH /me/profile`, `GET /referral/config`, `GET /referral/preview`, `POST /referral/apply` | `PROFILE`, `["referral","config","customer"]` | 60 s |
| `/(onboarding)/consent` | screen | AppText | screenChromeStore | `GET`/`POST /me/legal-consent`, `GET /me/profile` | `PROFILE` | none |
| `/(onboarding)/permissions` | screen | SmsPermissionBottomSheet, PermissionPromptBottomSheet | authStore, smsPermissionStore, notificationPushPromptStore | `PATCH /me/profile`; push registration through expo-push-kit `POST /push/register` (inferred, unverified) | `PROFILE` | none |

### 2.2 Home and discovery

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| tabs · `(tabs)/_layout.tsx` | layout | CustomerTabBar, AndroidBackHandler | authStore, useCustomerServiceBlocks, useGeoServiceAvailability, useAddresses | via hooks: `GET /me/service-blocks`, `GET /geo/services`, `GET /me/addresses`, `GET /me/active-location` | `BLOCKS`, `ADDR`, `ACTLOC`, `geoServicesQueryKey` | Service blocks polled every 180 s; geo services every 180 s with backoff |
| `/(tabs)` · `(tabs)/index.tsx` (Home) | screen | HomeScreenHeader, HomeServicesRow, HomeTopStoresNearYou, HomePromoCarousel, HomeBrandBanner, HomeAdsStrip, weather | useHomeScreenLayout, useFeaturedOffersHome, useCustomerGeoServiceAvailability, useCustomerServiceBlocks, useLocationWeather, useAddresses, useNearbyGroceryAvailability, useHomeSkeletonFlags; locationStore, appAssetsStore | via: `GET /home-ads/customer?placement=home` (raw fetch, in-memory TTL), `GET /offers/featured`, `GET /geo/services`, `GET /me/service-blocks`, `GET /weather/location`, `GET /me/wallet`, `POST /prevent-services/check`, addresses | `["featured-offers-home"…]`, `["weather"…]`, `["geo","services"…]`, `["merchants"…]`, `BLOCKS`, `WALLET`, `PREVENT`, service-offer-pill keys, `featuredOffersRideQueryKey` | featuredOffersHomeCache, weatherCacheStorage, walletBalanceCache; promo carousel `setInterval` (`components/home/HomePromoCarousel.tsx:418`) |
| `/food` · `(tabs)/food.tsx` | alias | renders `home/index` | — | same as `/home` | same | — |
| `/offers` · `(tabs)/offers.tsx` | screen (hidden tab) | HomeFeaturedOfferCard | useDebouncedCoords, locationStore | `GET /offers/featured` | `["featured-offers-tab",lat,lng,pincode]` | 2 min |
| home · `home/_layout.tsx` | layout | AndroidBackHandler | useDiscoveryLayout, authStore | none | — | FHL cache read |
| `/home` · `home/index.tsx` (Food home, 4,331 lines) | screen | ~28 children: FoodHomeHeroCarousel, FoodOffersRibbonCarousel, FoodHomeGridFirstHeader/StickyChrome, FoodHomeFilterRow, FoodHomeCategoryTabs, GMRestaurantCardV2, ClassicStoreWithItemsCard, LovedMerchantsHorizontal, FoodHomeUnder250Section, VegMode sheet/popover, ItemCustomizationSheet | useFoodHomeLayout, useFeaturedOffersHome, useStoreBookmarks, useRecentlyViewedStores, usePreventServicesAtPin, useAddresses, useLocationWeather; 8 stores | `GET /food-home/items-under-price` and `…/grouped`; via: `GET /geo/food-home-layout`, `GET /merchants`, `GET /user-app/categories`, `GET`/`POST /bookmarks`, `GET`/`POST /hidden-stores`, `POST /prevent-services/check`, `GET /weather/location`, `GET /merchants/:id/live-status`; menu prefetch on card press `GET /merchants/:id/menu`; item sheet `GET /merchants/:sid/menu/items/:iid/full-config`, `GET …/ordered-together` | `MERCHANTS(...)`, `UAC("food")`, `["flash-deals-presence",lat,lng,veg]`, `ACTLOC`, `MERCHANT(id)`, `LIVE(id)`, `menuItemConfigQueryKey`, `["ordered-together",sid,iid]`, `BOOKMARKS`, `PREVENT` | merchantsListCache, foodHomeLayoutCache, merchantMenuCache, merchantHeroWarmCache; 4 carousel/ticker intervals (`FoodOffersRibbonCarousel.tsx:237,400`, `FoodHomeHeroCarousel.tsx:321`, `FoodHomeGridFirstHeader.tsx:165`); FlashList used |
| `/home/grocery` · `home/grocery.tsx` | screen (re-export of `features/grocery-home/GroceryGridFirstHomeScreen`) | FoodHomeHeroCarousel, GMRestaurantCardV2, FoodHomeCategoryTabs | useGroceryHomeLayout, useAddresses, useDebouncedCoords | `GET /merchants/by-dish-category`; via `GET /geo/grocery-home-layout`, `GET /merchants`, categories, bookmarks, prevent check, wallet | `MERCHANTS(...)`, `UAC("grocery")`, `["grocery-home-layout"…]` | layout 10 min |
| `/home/category/[slug]` | screen (dynamic) | GMRestaurantCardV2, DiscoveryRestaurantCard, LovedMerchantsHorizontal, 2 inline Modals | useFoodHomeLayout, useDebouncedCoords; dietaryPreferenceStore | `GET /merchants`, `GET /merchants/by-dish-category`; via categories, bookmarks, prevent check | `["merchants",category,lat,lng,veg,type]`, `UAC(type)` | 60 s |
| `/home/crazy-deals` | screen | DiscoveryRestaurantCard | useAddresses, useLocationWeather, useDebouncedCoords | via `GET /merchants`, bookmarks, weather, prevent check | `MERCHANTS(...)` | merchantsListCache |
| `/home/free-packaging` | screen | DiscoveryPackagingGridCard, DiscoveryPackagingFilterRow | same as crazy-deals | via `GET /merchants`, `GET /user-app/categories` | `MERCHANTS(...)`, `UAC(type)` | — |
| `/home/meals-under-price` | screen | MealsUnderPriceStoreBlock, FilterRow, SortSheet, ItemCustomizationSheet | useFoodHomeLayout, useAddresses; cartStore, checkoutSheetStore, cartCheckoutGateStore | `GET /merchants`, `GET /food-home/items-under-price/grouped`, `GET /me/addresses`; **one `GET /merchants/:id/menu` per store in the list** (`lib/mealsUnderPriceMenuSync.ts:10`) | `["merchants-meals-under-price",lat,lng,veg]`, `["meals-under-price-menu-prices",storeIds]`, `UAC` | 5 min |
| `/home/service/near-me` | screen | GMRestaurantCardV2, NearMeFilterSheet, GatiCashHeaderPill, FlatList | useAddresses, useDebouncedCoords | `GET /merchants`; via wallet, bookmarks, prevent check | pin-based merchants key, `WALLET` | 60 s |
| `/home/service/[slug]` | screen / redirect | "Coming soon" Modal | none | none | — | Early `return <Redirect>` placed before `useState`/`useEffect` (Rules-of-Hooks hazard) |
| `/home/shop` · `home/shop.tsx` | screen | ShopScreen, FilterBottomSheet | shopCartStore | none — static `features/shop/data.ts` | — | Mock catalogue |

### 2.3 Search

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/search` · `search.tsx` | screen (card, slides up) | VoiceInputButton, UserAppCategoryImage, ShimmerSkeleton; 6 ScrollViews, no virtualised list | useDebouncedSearch, useDebouncedValue; recentSearchStore, dietaryPreferenceStore | `GET /search/suggest`; via `GET /search` (useDebouncedSearch), `GET /user-app/categories`, `POST /prevent-services/check` | `["food-search-suggest",q,lat,lng,type]` (8 s), `["food-search",q,lat,lng,veg,type]` (5 s), `UAC(type)` | Placeholder rotates every 2.2 s (`search.tsx:179`) |

### 2.4 Merchant and menu

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/home/merchant/[id]` (4,170 lines) | screen (dynamic) | MerchantDetailFlashList, MerchantStickyChrome, MerchantFloatingFab, MerchantCartDock, MerchantMenuCartSheet, StoreFilterBar/Sheet, StoreMenuSheet, plus lazily loaded StoreOffersSheet, StoreMenuItemDetailSheet and GroupOrderStartSheet, ItemCustomizationSheet, LongDistanceBottomSheet, HiddenRestaurantAckModal | useStoreDetailLiveStatus, useMerchantMenuRealtime, useStoreOffersRealtime, useStoreDeliveryQuote, useMenuItemBookmarks, useLongDistanceSheet, useFoodHomeLayout; cartStore, storeStatusStore, merchantScrollStore, flashSale stores | `GET /merchants/:id/menu`, `GET /merchants/:id/menu/version` (ETag), `GET /merchants/:id/menu/delta?since=`, `GET /merchants/:id/live-status`, `GET /offers/store/:id`, `POST /distance/store-quote`, `GET /merchants/:id/about`, `GET /merchants/:id/menu/ordered-together/recommendations`, `GET /merchants` (similar stores), `GET /orders` (reorder), `GET`/`POST /bookmarks/menu-items`, `GET`/`POST /hidden-stores`; via `GET /billing/checkout-offers` (cart dock), full-config, `GET /customer-support/help-sections` and ticket creation (report sheet) | `MERCHANT(id)`, `LIVE(id)`, `ACTLOC`, `ADDR`, `buildStoreOffersQueryKey`, `["my-orders"]`, `["similar-merchants",id,lat,lng,type]`, `["merchant",id,"ordered-together-recs"]`, `["merchant-about",id]`, `menuItemConfigQueryKey` | merchantMenuCache (sync MMKV hydrate, staleTime Infinity, delta sync), storeOffersCache (60 s), Supabase realtime on menu and offer tables |
| `/home/merchant/about/[id]` | screen (dynamic) | ReportFraudMenuIssueSheet, HiddenRestaurantAckModal | useStoreBookmarks, useScheduleTick | `GET /merchants/:id/about`, `GET /merchants/:id/menu`, `POST /bookmarks`; via help-sections, `POST /customer-support/tickets` and upload, hidden-stores | `["merchant-about",id]` (5 min), `["merchant",id]` (60 s), `BOOKMARKS` | useScheduleTick runs 1 s and 60 s global tickers (`hooks/useScheduleTick.ts:57,64`) |
| `/group/[groupOrderId]` · `group/[groupOrderId].tsx` | screen (dynamic) | AppText | useProfile, useEnsureStoreLiveStatus | via `GET /merchants/:id/live-status`, `GET /me/profile` | `PROFILE`, `LIVE(id)` | No group-order backend call found (client-side share only — **unverified**) |
| group · `group/_layout.tsx` | layout | — | — | — | — | — |

### 2.5 Cart and checkout (modal stack)

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| checkout · `checkout/_layout.tsx` | layout | CartHeader | useDiscoveryLayout, cartStore | none | — | — |
| `/checkout` · `checkout/index.tsx` (12,515 lines; also mounted as a bottom sheet by CheckoutBottomSheetHost) | modal | ~35 children: BillSummarySheet, CheckoutOffersSheet, CheckoutPaymentMethodsSheet, CheckoutUpiQrPayModal, CheckoutPaymentStatusSheet, RazorpayCheckoutModal, CouponAvailable/Apply, MissedOffer sheets, DonateWith, OutOfDeliveryZone, StoreScheduleSheet, ItemCustomizationSheet, 6 inline Modals | useStoreDeliveryQuote, useEnsureStoreLiveStatus, useLocationWeather, useRiderOnlineCheckRealtime, useCouponAvailablePrompt, useCustomerSubscription; 12 stores (cart, location, order, checkoutSheet, checkoutOffer, paymentFailure, cartCheckoutGate, checkoutAddressHandoff…) | **Billing:** `POST /billing/calculate` (in-flight dedup), `GET /billing/checkout-offers`, `GET /billing/ruleset-version`. **Order:** `POST /orders/pending`, `POST /orders/finalize`, `POST /orders/finalize-wallet`, `GET /orders/pending/:id`, `POST /orders/pending/abandon`, `POST /orders/:id/cancel`. **Payment:** `GET /payment/methods`, `POST /payment/create-order`, `POST /payment/checkout-qr`, `POST /payment/upi-intent`, `POST /payment/checkout/fail`, `POST /payment/dummy/fail`. **Address:** `GET`/`PATCH`/`DELETE /me/addresses…`, `POST /me/addresses/:id/default`, `PUT /me/active-location`, `POST /me/addresses/:id/share-link`. **Other:** `GET /me/profile`, `GET /merchants/:id/about`, `GET /merchants/:id/menu`, `GET /merchants/:id/live-status`, `POST /distance/store-quote`, `GET /geo/dispatch-serviceability`, `GET /me/wallet`, `GET /offers/store/:id`, `GET /subscription/current`, `GET /subscription-plans/active`, `GET /weather/location`; ext Mapbox reverse geocode | `["merchant-about",id]`, `SUB`, `ADDR`, `PROFILE`, `WALLET`, `ACTLOC`, `["store-delivery-quote",id,addr,"checkout-address-sheet"]`, `MERCHANT(id)`, store-offers key, `buildBillingCalculateQueryKey(...)`, `buildCheckoutOffersQueryKey(...)`, `["billing-ruleset-version"]`, `["my-orders"]` | Calculate 30 s; ruleset polled every 60 s when idle (`checkout/index.tsx:3386`); 50 `useEffect`s; quantity stepper and timer intervals (`:1095`, `:2295`) |
| `/checkout/shop-cart` | modal | CartHeader, shop data | shopCartStore | none (local) | — | — |
| `/checkout/ride-fare` | modal | RideFareCheckoutScreen, RideCheckoutBillSummary, CheckoutOffersSheet, RazorpayCheckoutModal | useProfile | `GET /orders/:id`; via `POST /orders/:id/ride-fare-bill`, `POST /orders/:id/ride-fare-payment`, `POST /payment/create-order`, `GET /me/wallet`, `GET /me/addresses` | `["order",id]`, `WALLET`, `ADDR`, `["my-orders","active-rides"]` | staleTime 0, 30 s and 60 s |
| `/checkout/parcel-fare` | modal | ParcelFareCheckoutScreen, ParcelFarePaymentSuccessSheet | useProfile | `GET /orders/:id`; via `POST /orders/:id/parcel-fare-bill`, `POST /orders/:id/parcel-fare-payment`, `POST /payment/create-order`, `GET /me/wallet` | `["order",id]`, `["parcel-fare-bill",id]`, `["parcelOrderStatus",id]` | 15 s |
| `/checkout/ride-fare-success` | modal (re-export of RideFarePaymentSuccessScreen) | AppText | none | none | — | Countdown interval (`RideFarePaymentSuccessScreen.tsx:40`) |
| `/checkout/success` | modal | OrderDeliveryDetailsCard | screenChromeStore | `GET /orders/:id` | `["order",id]` | 1 s auto-track countdown (`success.tsx:559`) |

### 2.6 Payment

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/orders/payment-confirming` | screen | AppText | checkoutPaymentFailureStore | `GET /orders/pending/:id` | `["pending-order-status",pendingId]` | **Polled every 2.5 s with `retry:true`** (unlimited retries) — `payment-confirming.tsx:42-43` |
| `/orders/payment-failure` | screen | none | checkoutPaymentFailureStore | none (returns to checkout) | — | `gestureEnabled:false` |
| `/orders/payment-success` | alias → `checkout/success` | | | `GET /orders/:id` | `["order",id]` | — |
| `/wallet/add-money` | screen | RazorpayCheckoutModal, WalletSubpageHeader | useWalletDark | `POST /me/wallet/topup/intent`, `POST /me/wallet/topup/confirm` | `PROFILE` (read) | — |

### 2.7 Orders and tracking

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/orders` (tab) · `(tabs)/orders.tsx` | screen | RideHistoryRow, RideActiveHistoryRow, ReorderUnavailableBottomSheet, HomeAdsStrip; GH ScrollView with `.map` (not virtualised) | useReorderStoreEligibility, useAddresses; orderStore, locationStore | `GET /orders?limit=50`, `GET /orders/:id` (prefetched on row tap with staleTime 0, `:910`); via reorder `GET /merchants/:id/menu`, `GET /merchants/:id/live-status`, `POST /distance/store-quote`, `GET /home-ads/customer?placement=orders` | `["my-orders"]` (staleTime 0, `refetchOnMount`/`refetchOnWindowFocus` `"always"`, 8 s poll while active orders exist — `:749`), `["order",id]`, `["store-live-status",id]` | myOrdersCache (initialData), orderDetailCache |
| orders · `orders/_layout.tsx` | layout | — | — | — | — | — |
| `/orders/[id]` · `orders/[id].tsx` | screen (dynamic) | FoodLiveTrackingScreen, ParcelLiveTrackingScreen, RideAcceptedTrackingScreen, RideOrderDetails/Delivered, RideFarePaymentPendingScreen, RideCashPayScreen, FoodOrderDeliveredScreen, MapboxWebDeliveryMap, CustomerEtaTimeline, OrderDeliveryRatingSheet, InvoiceDownloadingToast | useLocationWeather, useLiveTrackingEtaMinutes, usePartnerChatUnread (via child), useRiderToPickupLiveRoute; orderStore; order WebSocket from root | `GET /orders/:id` (polled every 3–5 s), `GET /orders/:id/tracking` (5 s while the WebSocket is down — `:433`), `GET /eta/orders/:id` (30 s — `:416`), `GET /merchants/:id/menu` (map), `GET /rides/:id`, `POST /orders/:id/store-rating`; via tip, cancel (`POST /orders/:id/cancel`, `/rides/:id/cancel`, `/parcel/:id/cancel`), `POST …/delivery-instructions`, `…/merchant-instructions`, `…/alternate-contact`, `…/post-delivery-feedback`, `…/rider-tip`, `…/ride-fare-bill`, `…/ride-invoice-email`, `GET …/receipt`, `GET …/invoice`, `GET …/partner-chat/unread` (30 s), `POST …/share-link`, `POST /payment/create-order`, `GET /me/wallet`; route via ext Mapbox Directions → ext OSRM → `POST /distance/route` | `["order",id]`, `["orderEta",id]`, `["orderTracking",id]`, `["merchant",storeId,"tracking-map"]`, `customerSupportChatTopicsQueryKey`, `["my-orders"]`, `["your-orders"]`, `["parcelOrderStatus",id]`, partner-chat unread key | orderDetailCache; ~10 timers across children (`FoodLiveTrackingScreen.tsx:253` 8 s, `LiveTrackingStatusChip.tsx:30`, `RideAcceptedTrackingScreen.tsx:190,361`, `RideFarePaymentPendingScreen.tsx:82`, `useLiveTrackingEtaMinutes.ts:122,189`) |
| `/orders/partner-chat` | screen | RiderPickupChatCustomerCard; ScrollView `.map` | usePartnerChatUnread, useKeyboardBottomInset | `GET /orders/:id/partner-chat/messages` (8 s — `:39`), `POST …/messages`, `GET …/unread` (30 s) | messages key, `partnerChatUnreadQueryKey` | staleTime 0 |
| `/orders/raise-ticket` | screen | OrderSupportChatFlow, ReportFraudBottomSheet, AlternateContactFlow | none significant | `GET /customer-support/orders/resolve`, `GET …/help-sections`, `POST …/tickets`, `POST …/fraud-reports`, `GET /orders/:id`, `GET /me/profile`; via `GET …/fraud-report-options`, `POST`/`GET`/`PATCH …/support-chat/sessions…`, `POST …/sessions/:id/messages`, `GET …/recent-orders`, `POST /orders/:id/alternate-contact` | `["raise-ticket-resolve",…]`, `["order-help",…]`, `["profile"]` (**not** `PROFILE` — duplicate profile cache), `["customer-support-help-sections",…]`, `["customer-support-tickets"]`, `["support-chat-session",…]` | 30 s to 5 min |
| `/orders/support-ticket-submit` | screen | CustomerSupportTicketIntakeForm | none | `GET …/orders/resolve`, `PATCH …/support-chat/sessions/:id`, `POST …/tickets` + `fetch POST …/tickets/:id/upload` | `["customer-support-tickets"]`, `["support-chat-session"]` | — |

### 2.8 Ride and parcel

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/home/service/ride` | screen (wraps RideBookingScreen) | IntercityServicesList, ActiveRideBottomSheet, RideHomeSections | useActivePersonRideOrders, useFeaturedOffersRide, useWalletBalance | via `POST /rides/quote-batch`, `GET /orders/:id`, `GET /orders`, `GET /offers/featured`, `GET /me/wallet` | `["featured-offers-ride"…]`, `["order",id,"due-fare-pill"]`, `["my-orders"]`, `["my-orders","active-ride-extras",…]`, `WALLET` | active-person-ride-persist, myOrdersCache |
| `/home/service/ride-pickup` | screen | RideJourneyShortcuts, BookingRiderSheet, BookingForSomeoneElseSheet, ContactListSheet, ContactsPermissionModal, LocationSearchResultRow | useActivePersonRideOrders; recentLocationStore, favoriteLocationsStore, rideMapPickerStore | `GET /me/location-search`; ext Mapbox Search Box / geocoding (`searchPlacesEnriched`, `geocodeAddressToCoord`); via `GET /orders` | `["my-orders"…]` | — |
| `/home/service/ride-map` | screen | MapboxWebPannableMap | rideMapPickerStore | ext Mapbox reverse geocode | — | in-memory reverse-geocode cell cache |
| `/home/service/ride-confirm-pickup` | screen | MapboxWebPannableMap | recentLocationStore | ext reverse geocode; route ext Mapbox → ext OSRM → `POST /distance/route` | — | rideRouteStore snapshot |
| `/home/service/ride-book` | screen | RideBookMap, RideOffersSheet, RidePreBookTipSheet, RideVehicleFareDetailsSheet, RideServiceUnavailableSheet | useNearbyRideAvailability, useFeaturedOffersRide, useRideRouteSnapshot, useActivePersonRideOrders | `POST /rides/quote-batch`; via `GET /rides/availability` (8 s — `useNearbyRideAvailability.ts:54`), `GET /offers/featured`, route chain, `GET /orders`, `POST /prevent-services/check` | `["my-orders","active-rides"]`, `["featured-offers-ride"]`, `PREVENT` | 10 s; ride-quote cache |
| `/home/service/ride-searching` | screen | RideSearchingMap, RideSearchingBottomSheet, RideSearchTimeoutSheet, RideTripShareSheet, RideCancel sheets | useRideRouteSnapshot, useNearbyRideAvailability; orderStore | `POST /rides`, `GET /rides/:id` (4 s — `:1253`), `POST /rides/:id/cancel`, `POST …/search-window-ended`, `POST …/extend-search`, `GET /orders/:id`; via `GET /rides/availability` (8 s), `POST /orders/:id/share-link` | `["my-orders"]`, `["my-orders","active-rides"]`, `["order",id]` | Two 1 s timers (`:1125`, `:1146`); ride-search-timer-cache |
| `/home/service/parcels` | screen (wraps ParcelBookingScreen) | ParcelGuidelines / ProhibitedItems sheets | none | via `GET /me/profile`, `GET /onboarding/category-service-assignments` | `["me","profile","parcel"]` (**second profile key**) | 60 s |
| `/home/service/parcel-location` | screen (wraps ParcelLocationSearchScreen) | LocationSearchResultRow | useAddresses | ext Mapbox search, `GET /me/location-search`, addresses | `ADDR`, `ACTLOC` | — |
| `/home/service/parcel-book` | screen (wraps ParcelBookScreen) | ParcelOffersSheet, ParcelPaymentModeSheet, ParcelReceiverDetailsBottomSheet | useRideRouteSnapshot, useNearbyRideAvailability, useFeaturedOffersParcel | via `POST /parcel/quote-batch`, `GET /rides/availability` (8 s), `GET /offers/featured`, `GET /onboarding/category-service-assignments`, route chain | `["featured-offers-parcel",…]` | parcelQuoteCache |
| `/home/service/parcel-searching` | screen | RideSearchingMap, RideSearchingBottomSheet, cancel sheets | useNearbyRideAvailability; orderStore | `POST /parcel/`, `POST /parcel/:id/cancel`, `GET /orders/:id` (4 s `setInterval`, outside React Query — `:592`), `GET /rides/availability` | `["my-orders"]`, `["order",id]` | 1 s timer (`:613`) |

### 2.9 Location and address

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/location` · `location.tsx` | screen | AddressOptions/Confirm/NearbyLocationConfirm sheets, SavedAddressLocationCard, weather | useAddresses, useLocationWeather; locationStore, recentLocationStore | ext Mapbox (search, forward v6, reverse, nearby places), `GET /me/location-search`, `GET /me/location-suggestions/city`, `PUT /me/active-location`, `DELETE /me/addresses/:id`, `POST …/default`, `POST …/share-link`, `PATCH /me/profile`, `GET /weather/location` | `["nearby-places",lat,lng]` (5 min), `ADDR`, `ACTLOC`, weather key | Invalidates ~12 location-scoped key families (`lib/invalidateFoodHomeLocationQueries`) |
| `/location-map` | screen | MapboxWebPannableMap | locationStore | ext reverse geocode | — | Same invalidation |
| `/location-address` (2,657 lines) | screen | MapboxWebPannableMap, 2 inline Modals | useCookingSheetKeyboardDock; checkoutAddressHandoffStore, cartStore | `GET`/`POST`/`PATCH /me/addresses`, `POST /me/addresses/:id/door-image`, `GET`/`PUT /me/active-location`, `GET /me/location-search`, `GET /me/location-suggestions/city`, `GET`/`PATCH /me/profile`, `POST /distance/store-quote`; ext Mapbox geocoding, Directions and Matrix (`getRoadDistance`, `getRoadDistancesFrom`) | `ADDR`, `ACTLOC` | — |
| `/address/save?id=` | screen (deep-link target) | SharedAddressSaveSheet | authStore | `GET /public/address-share/:token/preview`, `POST /me/address-share/claim`, `GET /me/addresses` | `ADDR` | — |

### 2.10 Profile, settings, wallet, membership

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/profile` (tab) · `(tabs)/profile.tsx`; alias `profile/index.tsx` | screen | GmitraPlusMembershipSheet, MembershipActiveSheet, ProfilePhoto sheets, RazorpayCheckoutModal | useProfile, useCustomerSubscription; walletChromeStore | `POST /subscription/subscribe`, `POST /subscription/verify-payment`, `fetch POST /me/profile-image`, `GET /referral/config`; via `GET /me/profile`, `GET /subscription/current`, `GET /subscription-plans/active` | `PROFILE`, `SUB`, `PLANS`, `["referral","config","customer"]` | 30 s expiry ticker (`:240`), animation interval (`:76`) |
| profile · `profile/_layout.tsx` | layout | — | — | — | — | — |
| `/profile/edit` | screen | AppText | none | `GET`/`PATCH /me/profile`, `GET /referral/config`, `GET /referral/preview` | `["me","profile"]`, `["referral","config","customer"]` | — |
| `/profile/verify-email` | screen | ProfileSubpageHeader | none | `GET /me/email-availability`, `POST /me/email-verification/send`, `POST /me/email-verification/confirm`, `GET`/`PATCH /me/profile` | `PROFILE` | — |
| `/profile/accessibility` | screen | ProfileSubpageHeader | useProfile | `PATCH /me/profile` | `PROFILE` | — |
| `/profile/addresses` | screen | SavedAddressLocationCard, AddressOptionsBottomSheet | useAddresses | `DELETE /me/addresses/:id`, `POST …/share-link`; via `GET /me/addresses`, `GET`/`PUT /me/active-location`, `POST …/default` | `ADDR`, `ACTLOC` | 10 min |
| `/profile/collections` | screen | BookmarkedStoreCard, BookmarkedDishCard | useStoreBookmarks, useMenuItemBookmarks | `GET /me/addresses`, `GET /me/active-location`; via `GET`/`POST /bookmarks`, `GET`/`POST /bookmarks/menu-items`, **per card** `GET /merchants/:id/menu` + `GET /merchants/:id/about` + `POST /distance/store-quote` | `ADDR`, `ACTLOC`, `BOOKMARKS`, per-store keys | storeBookmarkCache |
| `/profile/subscription` | screen | ProfileSubpageHeader | useCustomerSubscription | via `GET /subscription/current`, `GET /subscription-plans/active` | `SUB`, `PLANS` | subscriptionCache |
| `/profile/referrals` | screen | StoreBottomSheetShell | useProfile | `GET /referral/me` (**10 s poll**), `GET /referral/config` (**8 s poll**), `POST /referral/apply` | `["referral","me"]`, `["referral","config","customer"]` | `referrals.tsx:113,121` |
| `/profile/referral-details/[filter]` | screen (dynamic) | AppText | none | `GET /referral/me` | `["referral","me"]` | — |
| `/profile/settings` | screen | ProfileSubpageHeader, inline Modal | authStore, languageStore, expo-push-kit `usePushPermissionController` | `GET /notifications/preferences`, `PUT /notifications/preferences/:type`, push register/unregister | none | — |
| `/profile/notifications` | screen | expo-push-kit `InboxScreen` | none | `GET /notifications/inbox`, `POST …/read`, `…/click`, `…/read-all`, `…/clear-all` (package) | none | Duplicates `/notifications` |
| `/profile/devices` | screen | ProfileSubpageHeader | none | `GET /me/device-sessions` | none (local state) | — |
| `/profile/delete-account` | screen | 2 inline Modals | none | `POST /me/account/deletion-request` | — | — |
| `/profile/language`, `/profile/about` | screen | AppText | languageStore | none | — | — |
| `/profile/legal` (index) · `profile/legal/_layout.tsx` + `index.tsx` | layout + screen | AppText | none | none (bundled registry) | — | — |
| `/profile/legal/[docId]`, `/legal/[docId]` (+ `legal/_layout.tsx`) | screen (dynamic) ×2 + layout | LegalDocViewer, MarkdownView | none | optional CDN `fetch` with 2.5 s timeout, otherwise bundled copy (`lib/legal-registry.ts:362`) | — | — |
| `/profile/help` | screen | AppText | none | `GET /support/tickets` (**legacy ticket API**) | `["support","tickets"]` | — |
| `/profile/ticket-create` | screen | AppText | none | `POST /support/tickets` | `["support","tickets"]` | — |
| `/profile/ticket/[id]` | screen (dynamic) | AppText | none | `GET /support/tickets/:id` | `["support","ticket",id]` | — |
| wallet · `wallet/_layout.tsx` | layout | — | useWalletDark, screenChromeStore | none | — | — |
| `/wallet` | screen | GatiCashWalletHeader, GatiCashTopupSuccessSheet; ScrollView `.map` | useWalletBalance, useWalletDark | `GET /me/wallet`, `GET /me/wallet/transactions` | `WALLET` (15 s), `["wallet","transactions",filter]` (30 s) | walletBalanceCache |
| `/wallet/settings` | screen | WalletSubpageHeader, inline Modal | useProfile | `POST /me/wallet/phone-change-request` | `PROFILE` | `GET`/`PATCH /me/wallet/settings` exist in the service but are **not called** |
| `/wallet/faq` | screen | GatiCashFaqAccordion | useWalletDark | none | — | — |

### 2.11 Support

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| support · `support/_layout.tsx` | layout | AndroidBackHandler | — | — | — | — |
| `/support` | screen | SupportNewTicketHost → SupportTicketStartFloatingModal; FlatList | useCustomerTicketsListRealtime; customerSupportReadStore | `GET /customer-support/tickets` | `["customer-support-tickets"]` (staleTime 0) | Realtime with no filter, plus safety poll (`useCustomerTicketsListRealtime.ts:55`) |
| `/support/new` | redirect (transparentModal) | none | none | none | — | — |
| `/support/raise` | screen (wraps RaiseTicketWizard) | RaiseTicketWizard | none | via `GET …/recent-orders`, `GET …/help-sections`, `POST …/tickets` | `["customer-recent-orders",page]`, `["customer-support-help-sections",…]` | 30–60 s |
| `/support/[ticketId]` | screen (dynamic) | ChatImageViewerModal; ScrollView `.map` | useTicketRealtime (filtered); customerSupportReadStore | `GET …/tickets/:id/messages` (**4 s poll even while realtime is connected** — `:51`, `:234`), `POST …/messages`, `fetch POST …/upload`, `POST …/rating`, `POST …/reopen` | `["customer-support-ticket",id]` | customerSupportReadStorage |

### 2.12 Other

| URL · file | Type | Main components | Hooks / stores | API calls | RQ keys | Caching / notes |
|---|---|---|---|---|---|---|
| `/notifications` | screen | NotificationsEmptyMailboxArt, 2 inline Modals; ScrollView `.map` over up to 100 items | none (local state) | `GET /notifications/inbox?limit=100`, `POST /notifications/:id/read`, `…/:id/click`, `…/read-all` | none (no React Query) | Dismissed IDs stored in AsyncStorage |
| `/notifications/[id]` | screen (dynamic) | AppText | none | **Loads the whole inbox (`limit=100`) to show one item** (`[id].tsx:137`), then `POST …/click` and `…/read` | none | — |

## 3. Bottom sheets and modals that are not routes

117 component files match `<Modal>`, `StoreBottomSheetShell`/`PermissionBottomSheetShell`, or `*Sheet*`/`*Modal*` names. They break down as:
- **95 screen-like sheets or modals** (listed below).
- **8 hosts** that mount sheets from a store or the root: CheckoutBottomSheetHost (`checkoutSheetStore`, renders the full CheckoutScreen in a 94 % sheet), CustomerPermissionSheetsHost, CustomerServiceBlockSheetHost, FlashSaleQtyLimitSheetHost, CartCheckoutGateHost, ServiceBlockedGateHost, CustomerAccountBlockedGateHost, SupportNewTicketHost.
- **2 shells:** StoreBottomSheetShell, PermissionBottomSheetShell.
- **7 embedded widgets** that are not screens: HomeAdsStrip, SavedAddressLocationCard, VegModePopover, MerchantNavTransitionShutter, InvoiceDownloadingToast, CustomerTabBarCurvedSheet, GrocerySheetProductCarousel.
- **2 route-rendered screens:** RideFareCheckoutScreen, ParcelFareCheckoutScreen.
- **2 inline panels:** ActiveRideBottomSheet, RideSearchingBottomSheet.
- **5 unused files** — no importer found: LocationAddressPickerSheet, MealsUnderPriceNavTransitionShutter, RazorpayCheckoutWebView, SupportPhotoPreviewModal, AllServicesBottomSheet.

Separately, 14 route files declare 25 inline `<Modal>` or shell instances (6 of them in `checkout/index.tsx`).

| Area | # | Components (where they are opened from) |
|---|---:|---|
| Root / global | 11 | AppAlertModal, CartUpdatedModal, GlobalFloatingCart (cart sheet), CheckoutPaymentFailedSheet (checkoutPaymentFailureStore), CustomerAccountBlockedBottomSheet, ServiceBlockedBottomSheet, LocationPermissionModal, SmsPermissionBottomSheet, FlashSaleQtyLimitSheet (flashSaleQtyLimitSheetStore), CartOutsideDeliveryRangeScreen and CheckoutAddressSelectSheet (both via CartCheckoutGateHost / cartCheckoutGateStore) |
| Permissions | 2 | PermissionPromptBottomSheet, ContactsPermissionModal |
| Home / discovery / shop | 7 | ItemCustomizationSheet, VegModeSettingsSheet, MealsUnderPriceSortSheet, NearMeFilterSheet, MerchantRatingExplainerSheet, WeatherDetailsSheet, shop FilterBottomSheet |
| Merchant / menu | 10 | GroupOrderStartSheet, StoreMenuItemDetailSheet, StoreOffersSheet (these three are `lazy()`), StoreMenuSheet, StoreFilterSheet, StoreScheduleSheet, MerchantMenuCartSheet, LongDistanceBottomSheet, HiddenRestaurantAckModal, ReportFraudMenuIssueSheet |
| Cart / checkout | 14 | BillSummarySheet, CheckoutOffersSheet, CheckoutPaymentMethodsSheet, CheckoutPaymentStatusSheet, CheckoutUpiQrPayModal, CheckoutTakeawayConfirmModal, CheckoutAlmostThereModal, CouponAvailableBottomSheet, CouponApplyCelebration, MissedOfferUnlockSheet, MissedOfferWalletCelebration, DonateWithBottomSheet, OutOfDeliveryZoneSheet, DeliveryPartnerInstructionSheet |
| Payment | 1 | RazorpayCheckoutModal (used by checkout, profile, add-money, tip, ride and parcel fare) |
| Orders / tracking | 15 | FoodOrderCancelSheet, FoodCancelReasonSheet, FoodOrderCancelledAckSheet, FoodOrderTipSheet, OrderBillBreakdownSheet, OrderDeliveryRatingSheet, OrderItemCustomizationModal, CookingRequestBottomSheet, DeliveryPartnerSafetyBottomSheet, DeliveryPartnerPostRatingSheet, RestaurantPostDeliveryRatingSheet, ReorderUnavailableBottomSheet, ReportFraudBottomSheet, AlternateContactFlow, AlternateContactNameSheet |
| Ride / parcel | 24 | Ride: RidePreBookTipSheet, RideOffersSheet, RideVehicleFareDetailsSheet, RideServiceUnavailableSheet, RideSearchTimeoutSheet, RideSearchingTripDetailsSheet, RideCancelReasonSheet, RideCancelConfirmSheet, BookingRiderSheet, BookingForSomeoneElseSheet, ContactListSheet, RideTripShareSheet, RideTripDetailsSheet, RideCancelledAckSheet, RideCaptainRatingSheet, RideInvoiceEmailGateSheet, RideTollNoticeSheet, RideCheckoutBillSummary. Parcel: ParcelGuidelinesBottomSheet, ParcelProhibitedItemsBottomSheet, ParcelOffersSheet, ParcelPaymentModeSheet, ParcelReceiverDetailsBottomSheet, ParcelFarePaymentSuccessSheet |
| Profile / wallet | 5 | GmitraPlusMembershipSheet, MembershipActiveSheet, ProfilePhotoSourceSheet, ProfilePhotoViewerSheet, GatiCashTopupSuccessSheet |
| Address | 4 | AddressOptionsBottomSheet, AddressConfirmBottomSheet, NearbyLocationConfirmBottomSheet, SharedAddressSaveSheet |
| Support | 2 | SupportTicketStartFloatingModal, ChatImageViewerModal |
| **Total** | **95** | |

## 4. Deep links

| Entry | Handling |
|---|---|
| Custom scheme | `gatimitra://` (`app.json`) |
| Android App Links (`autoVerify`) | `https://gatimitra.com` paths `/address/share`, `/addr/`, `/restaurant`, `/ref`, `/invite` (`app.config.js:106-115`) |
| Android map intents (separate filter) | `geo:`, `google.navigation:`, `maps.google.com`, `google.com/maps`, `maps.app.goo.gl`, `goo.gl/maps` (`app.config.js:120-132`) |
| iOS | `applinks:gatimitra.com` (`app.config.js:65-69`) |
| `app/+native-intent.ts` `redirectSystemPath` | geo/maps link → location-map path (`lib/geoOpenLink.ts`); address share → `/address/save?id=<token>` (`lib/addressShareLink.ts`); restaurant share → `/home/merchant/<slug>` (`lib/restaurantShareLink.ts`); `/ref/:code`, `/invite/:code` or `?code=` → `/profile/referrals?code=…&autoApply=1` |
| Root `Linking` listener (`app/_layout.tsx:1132-1183`) | `getInitialURL` plus the `url` event. Handles geo links (`router.replace`), marketing URLs (`pathFromGatimitraMarketingUrl`, `:1108`), address share (stored via `lib/pendingAddressShare.ts`; goes to login first if signed out), and restaurant slugs (`router.push`) |
| Notification deep links | `lib/notificationDeepLinkResolver.ts` → `navigateCustomerAppHref` (inbox screens and push responses) |
| Share builders (outbound) | `lib/merchantShare.ts`, `restaurantShareLink.ts`, `referralShare.ts`, `mealsUnderPriceShare.ts`; `POST /me/addresses/:id/share-link`; trip share `POST /orders/:id/share-link` |

Risk, **unverified**: address-share, restaurant and geo URLs are handled both in `+native-intent.ts` and in the root `Linking` listener, so a cold-start link may navigate twice. `initialHandledRef` only deduplicates repeat calls within the listener.

## 5. Background flows and startup work

| Flow | Where | What it does |
|---|---|---|
| Headless notification task | `index.js` → `pushBackgroundTask.js:81-107` (`expo-task-manager` `BACKGROUND-NOTIFICATION-TASK`) | Patches `myOrdersCache` status from the push payload; updates or dismisses the native live-order progress notification |
| Foreground push | `components/PushNotificationBootstrap.tsx:516` (`setNotificationHandler`); expo-push-kit `controller.ts:494,518,531,540` (response, received, token listeners, last response) | `POST /push/register` and `/push/unregister`; campaign inbox poll `GET /notifications/inbox?limit=100` every 120 s plus on resume (`:737-743`) |
| Order WebSocket | `hooks/useOrderRealtime.ts` (root `_layout.tsx:1007`) | `POST /auth/ws-ticket` (`:756`) then `wss …/v1/ws?ticket=` (`:784`); heartbeat (`:552`); health probe (`:199`) |
| Weather WebSocket | `components/WeatherRealtimeSync.tsx:156` | Same ticket pattern; heartbeat (`:117`) |
| Supabase realtime at the root | `useStoreStatusRealtime` (`merchant_stores` UPDATE, **no filter**, `:124-131`); `usePreventServicesRealtime` (`prevent_service_signals`, all events); `useRiderOnlineCheckRealtime` (`rider_online_check_signals`) | Patches storeStatusStore and invalidates prevent/availability queries |
| Screen-level realtime | `useMerchantMenuRealtime` (menu tables, filter optional), `useStoreOffersRealtime` (`merchant_offers` and `merchant_offer_applicability` **with no store filter**, `:42,47`), `useTicketRealtime` (filtered), `useCustomerTicketsListRealtime` (no filter) | — |
| Active-order hydration | `hooks/useActiveOrdersHydration.ts:100-118` (root) | `GET /orders?limit=50`; staleTime 0; `refetchOnMount`/`refetchOnWindowFocus` `"always"`; **8 s poll for the whole app lifetime while any trackable order exists** |
| Live-order notification | `components/LiveOrderProgressNotification.tsx` | Reads `["my-orders"]`; Android ongoing notification |
| Foreground GPS | `components/LocationWatchSync.tsx:194` | Polls GPS every 20 s (`FOREGROUND_GPS_POLL_MS`) → reverse geocode (ext Mapbox) → `PUT /me/active-location` |
| Permission recheck | `app/_layout.tsx:1530` | `setInterval(recheck, 5_000)` for the app lifetime, plus on resume |
| Resume reconcile | `CustomerResumeReconcile`, `CustomerServiceBlocksSync`, `AbandonedCartReminderBootstrap` | `POST /me/active-location/reconcile`; service blocks every 180 s; `POST /me/abandoned-cart/schedule` and `/cancel` on AppState changes |
| AppState listeners | 34 `AppState.addEventListener` call sites in 31 files | e.g. `PushNotificationBootstrap.tsx:637,743`, `useScheduleTick`, `useLiveTrackingEtaMinutes`, `WalletBalancePrefetch` |
| Startup prefetches (root) | AddressesPrefetch, FeaturedOffersPrefetch, WeatherPrefetch, UserAppCategoriesPrefetch, ProfilePrefetch, WalletBalancePrefetch, SubscriptionPlansPrefetch, FoodHomeLayoutPrefetch, AppAssetsPrefetch | Addresses + active location, `GET /offers/featured`, `GET /weather/location`, `GET /user-app/categories`, profile, `GET /me/wallet`, `GET /subscription-plans/active`, `GET /geo/food-home-layout` + `GET /merchants` + featured offers, `GET /app-assets/customer`; also `POST /me/app-health/reports` (`lib/appHealthReporter.ts:88`) and saved-places sync `PUT /me/saved-places/sync` |
| Global tickers | `hooks/useScheduleTick.ts:57,64` | Shared 60 s and 1 s notify loops for store open/close labels |

## 6. Totals

| Kind | Count |
|---|---:|
| Files under `app/` | 100 |
| Native route files (URL paths) | 95 |
| Layouts | 13 |
| Screens | 71 |
| Modal-presented screens (checkout stack) | 6 |
| Redirects | 2 |
| Aliases | 3 |
| Web platform variants | 4 |
| `+native-intent` | 1 |
| Dynamic `[param]` routes | 12 |
| Route groups | 3 |
| Tabs (1 hidden) | 5 |
| Screen-like sheets / modals (non-route) | 95 |
| Sheet hosts | 8 |
| Inline route modals (instances / files) | 25 / 14 |
| Unused modal components | 5 |
| HTTP call sites (axios in `services/` 156 incl. 6 long-generic calls added by hand; direct `api` in app/lib/features 6; raw `fetch` 5 = 2 uploads + home-ads + 2 ws-ticket; expo-push-kit 9) | 176 |

## 7. Unresolved

These screens' API calls could not be fully resolved:
- `app/index.tsx` — session validation runs inside `authStore`; which call it makes at this route was not traced.
- `(onboarding)/permissions.tsx` — push token registration goes through expo-push-kit; inferred, not traced.
- `group/[groupOrderId].tsx` — no group-order endpoint found. Either the feature is client-only, or the backend is unwired.
- `(tabs)/index.tsx` — the internals of `useHomeScreenLayout` and `useNearbyGroceryAvailability` were not read line by line.
- `home/index.tsx`, `checkout/index.tsx`, `home/merchant/[id].tsx`, `orders/[id].tsx` — the "via" calls are reachable from these screens, but the conditions under which they actually run were not traced.
- `lib/merchantMenuSync.ts` — the delta/ETag trigger conditions are summarised, not traced.

## 8. Visible performance risks (static reading; none measured)

1. `hooks/useActiveOrdersHydration.ts:113` — root query polls `GET /orders?limit=50` every 8 s for the app lifetime while any trackable order exists, with staleTime 0 and `refetchOnWindowFocus:"always"`. The Orders tab adds a second observer of the same key (`app/(tabs)/orders.tsx:749`).
2. `app/orders/payment-confirming.tsx:42-43` — polls every 2.5 s with `retry:true`, so retries are unlimited.
3. `app/support/[ticketId].tsx:51,234` — 4 s poll stays on even when `useTicketRealtime` is connected.
4. `app/profile/referrals.tsx:113,121` — referral config (static data) polled every 8 s and `/referral/me` every 10 s.
5. `app/orders/[id].tsx:229-262,416,433` — order poll every 3–5 s, plus tracking every 5 s while the WebSocket is down, plus ETA every 30 s, plus 30 s partner-chat unread, plus about 10 child timers.
6. `app/home/service/ride-searching.tsx:1253` and `parcel-searching.tsx:592` — 4 s status polls; parcel polls with raw `setInterval` outside React Query. `useNearbyRideAvailability.ts:54` adds 8 s availability polling on ride and parcel screens.
7. `hooks/useStoreStatusRealtime.ts:124-131` — unfiltered `merchant_stores` UPDATE subscription on every customer device. `useStoreOffersRealtime.ts:42,47` is the same for all offer rows.
8. `lib/mealsUnderPriceMenuSync.ts:10-13` — `Promise.all` of a full `GET /merchants/:id/menu` per listed store (N+1 menu fetch).
9. `lib/merchantMenuCache.ts:105-111` — up to 15 full menus kept in one blob and re-`JSON.stringify`'d on every write on the JS thread.
10. `app/notifications/[id].tsx:137` — fetches 100 inbox items to show one. `PushNotificationBootstrap.tsx:737` re-polls the same 100-item inbox every 120 s.
11. `app/_layout.tsx:1530` — 5 s permission/location recheck interval for the app lifetime. `LocationWatchSync.tsx:194` adds 20 s GPS polls with reverse geocode (ext Mapbox cost; whether distance gating applies is unverified).
12. Large inline screen modules: `app/checkout/index.tsx` (12,515 lines, 50 `useEffect`, 11 queries, 26 `.map`, 8 ScrollViews, no virtualised list), `app/home/index.tsx` (4,331 lines), `app/home/merchant/[id].tsx` (4,170), `app/_layout.tsx` (1,808 lines, 33 effects, 30 store selectors). CheckoutScreen is also mounted as a sheet by `components/checkout/CheckoutBottomSheetHost.tsx`.
13. Non-virtualised lists: `app/(tabs)/orders.tsx:1173,1220` (up to 50 orders), `app/notifications/index.tsx:618` (up to 100), `app/wallet/index.tsx:352`, `app/support/[ticketId].tsx:661`, `app/orders/partner-chat.tsx:385`, `app/search.tsx` (6 ScrollViews).
14. `app/profile/collections.tsx` (via `components/collections/BookmarkedStoreCard`) — each bookmarked store card fetches its menu, about page and a delivery quote.
15. Duplicate caches for the same data: profile is cached under `["me","profile"]`, `["profile"]` (`orders/raise-ticket.tsx`) and `["me","profile","parcel"]` (`features/parcel/ParcelBookingScreen`). Support tickets come from two APIs: legacy `/v1/support/tickets` (`profile/help`) and `/v1/customer-support/tickets` (`/support`).
