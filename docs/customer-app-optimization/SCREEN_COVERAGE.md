# Screen Coverage

Generated from `apps/customer_app/app/**/*.tsx` (excluding layouts). Feature components
touched outside `app/` are listed under the screen that hosts them.

| Screen (route file) | Status | Phase | Notes |
|---|---|---|---|
| `(auth)/login.tsx` | Not started |  |  |
| `(auth)/otp.tsx` | Implemented — Device verification pending | 01 | Clipboard read on events, not polled |
| `(onboarding)/consent.tsx` | Not started |  |  |
| `(onboarding)/index.tsx` | Not started |  |  |
| `(onboarding)/permissions.tsx` | Not started |  |  |
| `(tabs)/food.tsx` | Not started |  |  |
| `(tabs)/index.tsx` | Not started |  |  |
| `(tabs)/offers.tsx` | Not started |  |  |
| `(tabs)/orders.tsx` | Not started |  |  |
| `(tabs)/profile.tsx` | Not started |  |  |
| `address/save.tsx` | Not started |  |  |
| `checkout/index.tsx` | Implemented — Device verification pending | 01 | Single placement path; offer-unlock rejection handling; flash-sale message kept |
| `checkout/parcel-fare.tsx` | Not started |  |  |
| `checkout/ride-fare-success.tsx` | Not started |  |  |
| `checkout/ride-fare.tsx` | Not started |  |  |
| `checkout/shop-cart.tsx` | Not started |  |  |
| `checkout/success.tsx` | Not started |  |  |
| `group/[groupOrderId].tsx` | Not started |  |  |
| `home/category/[slug].tsx` | Not started |  |  |
| `home/crazy-deals.tsx` | Not started |  |  |
| `home/free-packaging.tsx` | Not started |  |  |
| `home/grocery.tsx` | Not started |  |  |
| `home/index.tsx` | Not started |  |  |
| `home/meals-under-price.tsx` | Not started |  |  |
| `home/merchant/[id].tsx` | Not started |  |  |
| `home/merchant/about/[id].tsx` | Not started |  |  |
| `home/service/[slug].tsx` | Not started |  |  |
| `home/service/near-me.tsx` | Not started |  |  |
| `home/service/parcel-book.tsx` | Implemented — Device verification pending | 01 | `features/parcel/ParcelBookScreen.tsx`: quotes send the drop point |
| `home/service/parcel-location.tsx` | Not started |  |  |
| `home/service/parcel-searching.tsx` | Implemented — Device verification pending | 01 | Booking opts in to the shown-fare guard |
| `home/service/parcels.tsx` | Not started |  |  |
| `home/service/ride-book.tsx` | Implemented — Device verification pending | 01 | Quotes send stops (server-routed fare) |
| `home/service/ride-confirm-pickup.tsx` | Not started |  |  |
| `home/service/ride-confirm-pickup.web.tsx` | Not started |  |  |
| `home/service/ride-map.tsx` | Not started |  |  |
| `home/service/ride-map.web.tsx` | Not started |  |  |
| `home/service/ride-pickup.tsx` | Not started |  |  |
| `home/service/ride-searching.tsx` | Not started |  |  |
| `home/service/ride-searching.web.tsx` | Not started |  |  |
| `home/service/ride.tsx` | Not started |  |  |
| `home/shop.tsx` | Not started |  |  |
| `index.tsx` | Not started |  |  |
| `legal/[docId].tsx` | Not started |  |  |
| `location-address.tsx` | Not started |  |  |
| `location-map.tsx` | Not started |  |  |
| `location-map.web.tsx` | Not started |  |  |
| `location.tsx` | Not started |  |  |
| `notifications/[id].tsx` | Not started |  |  |
| `notifications/index.tsx` | Not started |  |  |
| `orders/[id].tsx` | Not started |  |  |
| `orders/partner-chat.tsx` | Not started |  |  |
| `orders/payment-confirming.tsx` | Not started |  |  |
| `orders/payment-failure.tsx` | Not started |  |  |
| `orders/payment-success.tsx` | Not started |  |  |
| `orders/raise-ticket.tsx` | Not started |  |  |
| `orders/support-ticket-submit.tsx` | Not started |  |  |
| `profile/about.tsx` | Not started |  |  |
| `profile/accessibility.tsx` | Not started |  |  |
| `profile/addresses.tsx` | Not started |  |  |
| `profile/collections.tsx` | Not started |  |  |
| `profile/delete-account.tsx` | Not started |  |  |
| `profile/devices.tsx` | Not started |  |  |
| `profile/edit.tsx` | Not started |  |  |
| `profile/help.tsx` | Not started |  |  |
| `profile/index.tsx` | Not started |  |  |
| `profile/language.tsx` | Not started |  |  |
| `profile/legal/[docId].tsx` | Not started |  |  |
| `profile/legal/index.tsx` | Not started |  |  |
| `profile/notifications.tsx` | Not started |  |  |
| `profile/referral-details/[filter].tsx` | Not started |  |  |
| `profile/referrals.tsx` | Not started |  |  |
| `profile/settings.tsx` | Not started |  |  |
| `profile/subscription.tsx` | Not started |  |  |
| `profile/ticket-create.tsx` | Not started |  |  |
| `profile/ticket/[id].tsx` | Not started |  |  |
| `profile/verify-email.tsx` | Not started |  |  |
| `search.tsx` | Not started |  |  |
| `support/[ticketId].tsx` | Not started |  |  |
| `support/index.tsx` | Not started |  |  |
| `support/new.tsx` | Not started |  |  |
| `support/raise.tsx` | Not started |  |  |
| `wallet/add-money.tsx` | Not started |  |  |
| `wallet/faq.tsx` | Not started |  |  |
| `wallet/index.tsx` | Not started |  |  |
| `wallet/settings.tsx` | Not started |  |  |

Total: 86 screens; Phase 01 touched 5.
