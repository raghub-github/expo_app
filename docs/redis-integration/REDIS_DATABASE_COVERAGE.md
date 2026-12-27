# Redis — Database Query Caching Suitability

Table names verified against the production catalog (read-only, 2026-12-20). Row counts are today's sizes where they
matter for sizing. "Cache form" is what Redis would hold — never the table itself.

| Data (tables) | Read pattern today | Volatility | Shared across customers? | Redis verdict | Cache form | Invalidation |
|---|---|---|---|---|---|---|
| Stores: `merchant_stores`, `merchant_store_settings`, `merchant_store_cuisines`, `merchant_store_media_files` | nearby/list/menu/about (in-process 60 s nearby cache) | low | yes | **Beneficial** (R4/R5) | candidates by geo bucket; metadata by version | store update bumps version |
| Store status: `merchant_store_availability`, `merchant_store_operating_hours`, `merchant_store_scheduled_closures`, `merchant_store_holidays`, `merchant_store_status_*` | every list/menu (live status) | minutes | yes | **Beneficial** (R4-05) | `store:{id}:avail` hash (15 s) | backend writers delete after commit; partnersite/dashboard via internal invalidate; TTL bounds the rest |
| Menu: `merchant_menu_items` (606 rows; ≤ 129 per store), `merchant_menu_categories`, `merchant_menu_item_variants`, `merchant_menu_item_addons`, `merchant_menu_addon_groups`, `merchant_menu_customization_*`, `merchant_menu_item_availability`, `merchant_menu_category_availability`, `merchant_menu_item_images` | menu (~8 sequential DB steps, 112 ms server p50), item full-config | hours | yes | **Strongly justified at scale** (R5-01/02) | brotli snapshot by `menu_version` | version bump after commit |
| Co-purchase: `merchant_menu_item_co_purchases` | ordered-together | daily | yes | Beneficial (R5-05) | per-store list | TTL |
| Offers: `merchant_offers`, `merchant_offer_applicability`, `offer_category_mappings`, `commission_offers`, `geo_platform_offer_bindings` | menu pricing, offers tab, checkout offers | hours | yes (definitions) | **Beneficial** (R5-03) | definitions by version | version bump on edit |
| Offer usage: `merchant_offer_usages`, `flash_sale_redemptions`, `customer_coupon_usage`, `customer_coupons` | eligibility at checkout/placement | per order | **no** | **Inappropriate** | — | — (transactional limits stay in Postgres) |
| Commission: `platform_commission_defaults`, `platform_commission_rules`, `merchant_store_commission_rules`, `provider_commission_rules`, `merchant_commission_offer` | every menu/bill (L1 30 s + Redis 5 min today) | rare | yes | **Keep + harden** (R7-02) | resolved commission by version | Postgres commission version bumped by writers (today TTL only, F-19) |
| Billing rules: `billing_ruleset_version`, `billing_pricing_rules`, `billing_pricing_rule_conditions`, `billing_tax_configs`, `billing_delivery_rate_cards`, `delivery_rate_cards`, `delivery_rate_card_*`, `pricing_rules`, `dynamic_pricing_rules`, `geo_service_pricing_rules`, `geo_fallback_pricing_slabs`, `geo_billing_discount_bindings`, `state_surge_*`, `surge_settings`, `parcel_customer_pricing`, `ride_customer_pricing` | every bill/quote (in-process rule cache 60 s, rate card 5 min, ride quote config 90 s) | rare, versioned | yes | **Beneficial** (R7-01) | immutable ruleset bodies by version | publish writes a new version |
| Subscriptions: `subscription_plans`, `subscription_plan_prices`, `subscription_plan_benefits` | plans screen, bill benefits | rare | yes | Optional (R3-04) | plan list by version | admin edit |
| Customer subscription: `customer_subscriptions` | bill, profile | per purchase | no | Unnecessary | — | — |
| Geo reference: `pincodes` (165,621), `post_offices` (163,811), `pincode_post_offices`, `geo_coverage`, `weather_zones` | resolve location → pincode/zone (in-process reverse cache 24 h / 5,000) | static | yes | **Beneficial** (R6-03) | bucket → zone/pincode | dataset version |
| Route cache: `route_distance_cache` (2,533 rows, 4.6 MB) | L3 behind memory + Redis | 30 min TTL | yes | Keep as durable tier (R6-01) | — | TTL |
| Weather: `weather_cache`, `weather_geocode_cache`, `zone_weather_snapshots` | weather widget, ETA adjustment | 8 min | yes | Optional (R6-05) | — | TTL |
| App config: `app_static_assets`, `home_ads`, `user_app_category`, `user_app_category_meta` | startup, home | rare | yes | Optional → Beneficial with >1 instance (R3) | config by version | admin edit |
| Prevent services: `prevent_service_rules`, `prevent_service_locations`, `prevent_service_services` | checks (Redis 30 s today) | rare | yes | Keep + timeout | active rules | existing `cacheDel` |
| Orders: `orders_core` (99), `orders_food`, `orders_parcel`, `orders_ride`, `orders_core_items`, `orders_core_item_addons`, `order_tax_lines` | detail, list, tracking poll | per event | no | **Inappropriate as authority**; read snapshot only (R9) | `order:{id}:track`, `cust:{id}:active-orders` | written after commit with `seq` |
| Dispatch: `order_dispatch_sessions`, `dispatch_events`, `order_rider_dispatch_*`, `rider_dispatch_offer_stats` | dispatch engine, waves | seconds | n/a | Keep in Postgres; Redis for de-dup/workflow flags (exists) | — | — |
| Rider location: `rider_location_events`, `rider_location_history`, `order_rider_tracking` | tracking, dispatch | seconds | n/a | **Beneficial later** (R10) for latest position/presence | `rider:{id}:loc`, GEO | overwrite + TTL |
| Payments: `payment_intents`, `payment_transactions`, `payment_events`, `payment_webhook_events`, `payment_refund_ledger`, `payment_reconciliation_*`, `orders_core_payments` | checkout, webhooks, reconciler | per event | no | **Inappropriate** | — | — |
| Wallets: `customer_wallet`, `customer_wallet_transactions`, `customer_wallet_credit_lots`, `wallet_ledger*`, `rider_wallet`, `merchant_wallet*` | balance, history | per event | no | **Inappropriate** | — | — |
| Customers: `customers` (475), `customer_addresses` (185), `customer_preferences`, `customer_veg_mode_preferences`, `customer_store_bookmarks`, `customer_menu_item_bookmarks`, `customer_hidden_stores` | profile, addresses, bookmarks | per user action | no | Unnecessary | — | — |
| Sessions: `user_device_sessions`, `customer_sessions` | every authenticated request (in-process 45 s) | login/logout | no | Signal only (R8-04, multi-instance) | `sess:revoked:{sub}` | logout-all / revoke |
| Referral: `customer_referrals`, `customer_referral_rewards`, `referral_configuration_audit` | referral screens | rare | config only | Keep config bus | — | existing Pub/Sub |
| Support: `customer_support_chat_*`, `customer_disputes`, `customer_order_fraud_report_options` | support screens | per message | no (options: yes) | Unnecessary (options optional) | — | — |
| Notifications: `notification_dispatch_logs` (19,204) | delivery tracking | per push | no | Unnecessary | — | — |
| Outbox: `event_outbox` (52 rows, all `financial_rule.*`, unpublished) | outbox-relay | — | — | Keep in Postgres (durable) | — | — |

Query-level notes for implementation:
- Menu: `getMenuVersion` (Postgres `menu_version` expression) runs on every menu request before the 304 check. Keep it
  in Postgres (L1 ≤ 5 s only): partnersite writes menus directly, so a Redis copy of the version could be stale. It is
  one indexed query; the saving comes from the snapshot, which replaces the remaining menu queries.
- Commission: `resolveStoreCommission` runs on menu, bill and order snapshot paths; the Redis read gets a timeout first
  (R1-04) — today it has none.
- Nearby/lists: candidates by geo bucket are a superset; `min(MAX_RADIUS_KM, delivery_radius_km)` air-distance check
  and live status filter stay per request (approved rule).
