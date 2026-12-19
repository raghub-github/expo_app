# Function Coverage

Functions added or changed, with their tests. F-xx numbers refer to the audit's function cards.

| Function | File | Phase | Tests | Status |
|---|---|---|---|---|
| `parseCheckoutFinancialMetadata`, `resolveServerMissedOfferCompensation` | `backend/src/lib/missed-offer-verification.ts` | 01 | `missed-offer-verification.test.ts` (24) | Automated tests passed |
| `platformOfferMinCartOnlyLock` | `backend/src/modules/billing/platformOffersApply.ts` | 01 | `missedOfferLock.test.ts` | Automated tests passed |
| `merchantOfferMinOrderOnlyLock` | `backend/src/modules/billing/merchantOffersCheckout.ts` | 01 | `missedOfferLock.test.ts` | Automated tests passed |
| `listCheckoutBillOffers` (server-only probe) | `backend/src/modules/billing/billing.service.ts` | 01 | full suite | Implemented |
| `resolveMissedOfferUnlockForPlacement`, `createPendingOrder` (metadata), `persistOfferSnapshots` (usage) | `backend/src/modules/orders/order.placement.service.ts` | 01 | full suite | Implemented |
| `parseMissedOfferCompensation`, GatiCash cap | `backend/src/lib/checkout-gaticash-adjustments.ts` | 01 | `missed-offer-verification.test.ts` | Automated tests passed |
| `chooseFareKm`, `resolveAuthoritativeTripKm`, `resolveQuoteTripKm`, `isUsableCoordinate` | `backend/src/modules/distance/authoritative-trip-distance.ts` | 01 | `authoritative-trip-distance.test.ts` (24) + sabotage run | Automated tests passed |
| `placeRideOrder` (distance) | `backend/src/modules/rides/ride.placement.service.ts` | 01 | `ride.placement.distance.test.ts` (7) | Automated tests passed |
| `placeParcelOrder` (distance, guard), `parcelChargeExceedsShownFare` | `backend/src/modules/parcel/parcelPlacement.service.ts` | 01 | `parcelPlacement.distance.test.ts` (7) | Automated tests passed |
| Ride/parcel quote + booking handlers | `rides/ride.routes.ts`, `parcel/parcel.routes.ts` | 01 | `ride.quote.route.test.ts` (21) | Automated tests passed |
| Older `POST /v1/orders` handler (unpaid refusal) | `orders/order.routes.ts` | 01 | `order.legacyPost.route.test.ts` (2) + sabotage run | Automated tests passed |
| `fetchMapboxRoute` (parallel profiles) | `distance/distance.service.ts` | 01 | full suite (selection logic unchanged) | Implemented |
| `runPlaceOrderFlow`, `handleRazorpaySuccess` | `apps/customer_app/app/checkout/index.tsx` | 01 | typecheck; device pending | Device verification pending |
| `queryClient` defaults | `apps/customer_app/lib/queryClient.ts` | 01 | `lib/queryClient.test.ts` (2) | Automated tests passed |
| Quote services (`getRideFareQuote*`, `getParcelFareQuoteBatch`) | `apps/customer_app/services/*` | 01 | typecheck | Device verification pending |
| OTP clipboard detection | `apps/customer_app/app/(auth)/otp.tsx` | 01 | typecheck | Device verification pending |
