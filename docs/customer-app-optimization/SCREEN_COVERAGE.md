# Screen Coverage

Generated from `apps/customer_app/app/**` route files. `Status`/`Phase` track the optimisation
programme per screen. `Phase 01 check` is the result of the per-screen impact check run on
2026-12-19: every route file's import graph was walked (static, `require()` and dynamic
`import()`) and each screen that can reach code or endpoints changed in Phase 01 was reviewed.

| Screen (route file) | Status | Phase | Notes | Phase 01 check |
|---|---|---|---|---|
| `(auth)/login.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(auth)/otp.tsx` | Implemented — Device verification pending | 01 | Clipboard read on events, not polled | Updated: clipboard read on app-foreground/clipboard events instead of an 800 ms poll |
| `(onboarding)/consent.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(onboarding)/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(onboarding)/permissions.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(tabs)/food.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(tabs)/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(tabs)/offers.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(tabs)/orders.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `(tabs)/profile.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `address/save.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `checkout/index.tsx` | Implemented — Device verification pending | 01 | Single placement path; offer-unlock rejection handling; flash-sale message kept | Updated: single placement path (pending → pay → finalize, one idempotency key); offer-unlock rejection refreshes the bill |
| `checkout/parcel-fare.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `checkout/ride-fare-success.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `checkout/ride-fare.tsx` | Not started |  |  | Checked: billing/order responses unchanged (offer probe is server-only) |
| `checkout/shop-cart.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `checkout/success.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `group/[groupOrderId].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/category/[slug].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/crazy-deals.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/free-packaging.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/grocery.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/meals-under-price.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/merchant/[id].tsx` | Not started |  |  | Checked: billing responses unchanged; fraud-report write already shows errors |
| `home/merchant/about/[id].tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `home/service/[slug].tsx` | Not started |  |  | Checked: not affected |
| `home/service/near-me.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/service/parcel-book.tsx` | Implemented — Device verification pending | 01 | `features/parcel/ParcelBookScreen.tsx`: quotes send the drop point | Updated: quote sends drop coordinates (server route) |
| `home/service/parcel-location.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/service/parcel-searching.tsx` | Implemented — Device verification pending | 01 | Booking opts in to the shown-fare guard | Updated: asks the server never to charge above the shown fare; error retry returns to booking for a fresh quote; 409 id-conflict retry is safe (nothing was created) |
| `home/service/parcels.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/service/ride-book.tsx` | Implemented — Device verification pending | 01 | Quotes send stops (server-routed fare) | Updated: quote sends the trip's stops so the shown fare uses the server route |
| `home/service/ride-confirm-pickup.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/service/ride-confirm-pickup.web.tsx` | Not started |  |  | Checked: not affected |
| `home/service/ride-map.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/service/ride-map.web.tsx` | Not started |  |  | Checked: not affected |
| `home/service/ride-pickup.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `home/service/ride-searching.tsx` | Not started |  |  | Checked: shows the server's readable booking error (incl. route-unavailable / fare-changed); retry returns to ride-book for a fresh quote |
| `home/service/ride-searching.web.tsx` | Not started |  |  | Checked: not affected |
| `home/service/ride.tsx` | Implemented — Device verification pending | 01 |  | Updated: intercity fare list sends `stops: []` (same route rule as booking) |
| `home/shop.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `legal/[docId].tsx` | Not started |  |  | Checked: not affected |
| `location-address.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `location-map.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `location-map.web.tsx` | Not started |  |  | Checked: not affected |
| `location.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `notifications/[id].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `notifications/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `orders/[id].tsx` | Not started |  |  | Checked: ride/parcel status + cancel calls unchanged; invoice-email and alternate-contact writes already show errors |
| `orders/partner-chat.tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `orders/payment-confirming.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `orders/payment-failure.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `orders/payment-success.tsx` | Not started |  |  | Checked: order reads only — unchanged |
| `orders/raise-ticket.tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `orders/support-ticket-submit.tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `profile/about.tsx` | Not started |  |  | Checked: not affected |
| `profile/accessibility.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/addresses.tsx` | Implemented — Device verification pending | 01 |  | Updated: delete failure now shows an alert (writes are no longer auto-retried) |
| `profile/collections.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/delete-account.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/devices.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/edit.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/help.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/language.tsx` | Not started |  |  | Checked: not affected |
| `profile/legal/[docId].tsx` | Not started |  |  | Checked: not affected |
| `profile/legal/index.tsx` | Not started |  |  | Checked: not affected |
| `profile/notifications.tsx` | Not started |  |  | Checked: not affected |
| `profile/referral-details/[filter].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/referrals.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/settings.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/subscription.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/ticket-create.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/ticket/[id].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/verify-email.tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `search.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `support/[ticketId].tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `support/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `support/new.tsx` | Not started |  |  | Checked: not affected |
| `support/raise.tsx` | Not started |  |  | Checked: its write action already shows an error itself (no auto-retry needed) |
| `wallet/add-money.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `wallet/faq.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `wallet/index.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `wallet/settings.tsx` | Not started |  |  | Checked: only shared modules (query defaults, routing) — no behaviour change |

## Layouts and router entry files

| File | Phase 01 check |
|---|---|
| `(auth)/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(onboarding)/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `(tabs)/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `+native-intent.ts` | Checked: not affected |
| `_layout.tsx` | Checked: root layout — shared modules only; no behaviour change |
| `checkout/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `group/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `home/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `legal/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `orders/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `profile/legal/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `support/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |
| `wallet/_layout.tsx` | Checked: only shared modules (query defaults, routing) — no behaviour change |

Total: 86 screens + 14 layout/entry files = 100 route files, all checked.
Phase 01 updated 7 screens; the rest were reviewed and need no change.
Device verification of the updated screens is pending (runbook §10).
