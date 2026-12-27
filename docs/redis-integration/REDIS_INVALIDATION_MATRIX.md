# Redis — Invalidation Matrix

All invalidation runs **after the Postgres transaction commits** (never inside it), then broadcasts on the `inv`
channel so every backend instance drops its L1 copy. TTL is a safety net only.

| Event | Origin (app / surface) | Write path (owner) | Redis action | Keys | Notes |
|---|---|---|---|---|---|
| Menu item create/update/delete, price change, variant/add-on change | Merchant app, partnersite, dashboard | menu write services (merchant app via backend; partnersite and dashboard write Postgres directly) | nothing: 0662 triggers keep `updated_at` and record deletes/moves, which moves `catalogVersion`; the next request loads a new snapshot key | `menu:snap:*` | implemented (Wave 4). Variant/add-on/customization edits are not in the menu list snapshot (the list shows flags only); the item-config snapshot (R5-02) is not built yet |
| Item availability toggle | Merchant app, partnersite | same | same (stock columns live on `merchant_menu_items`) | same | time-based expiry (`out_of_stock_until`) needs no event: effective stock is computed per request |
| Store open/close, busy, pause | Merchant app, partnersite, schedule tick (`tick:store-schedule`), dashboard | backend status writers and the schedule tick; partnersite (`store-operations`, `schedule-off`) and dashboard write Postgres directly | backend writers delete `store:{id}:avail` after commit and publish `store:{id}` (existing channel); partnersite/dashboard call a new internal invalidate route (same secret pattern as `/v1/internal/offers/invalidate`); until then the 15 s TTL bounds staleness | `store:{id}:avail`, `stores:cand:*` unaffected | **does not** touch the menu snapshot |
| Store metadata (name, images, radius, address) | partnersite, dashboard | store update | bump `store:{id}:meta` version; delete `stores:cand:{bucket}` for old+new bucket if location/radius changed | `store:{id}:meta:*`, `stores:cand:*` | radius change affects visibility |
| Merchant offer create/edit/expire, flash sale | partnersite, dashboard | offers services (`/v1/internal/offers/invalidate` exists) | `bump_store_offer_pricing_cache_version` (exists) moves `offerVer`; the next request uses a new `offers:`/`menu:` key | `offers:*`, `menu:*:o{n}` | redemption counts never cached |
| Platform/zone offer, coupon | dashboard | offers admin | bump `offers:zone:{id}` | `offers:zone:*` | |
| Commission change | dashboard, partnersite, backend, SQL console | any writer, directly to Postgres | nothing in application code: 0661 triggers bump `cache_versions(commission)`; each instance polls it every 5 s and drops its commission entries; money paths compare on every use | `commission:store:*` | implemented (Wave 3) |
| Pricing ruleset / geo pricing / delivery slabs / surge rules / tax | dashboard | `billing-admin.ts` bumps `billing_ruleset_version` in Postgres | nothing: the next bill reads version n+1 and loads `pricing:ruleset:v{n+1}` | `pricing:ruleset:*` | immutable bodies. six dashboard pricing writers do not bump it (delivery rate cards, dynamic pricing, fallback slabs, `pricing_rules`, rider leg pricing, rider surge): their tables stay outside the snapshot (R7-01) |
| Subscription plan edit | dashboard | subscription admin | bump `config:subscription-plans` | | |
| Banner / ad / app asset change | dashboard | admin routes | bump/delete config keys | `config:*` | |
| Zone / serviceability / pincode change | dashboard | geo admin | bump zone version; delete `geo:layout:*:{zone}` | `geo:*` | |
| Prevent-services rule change | dashboard | engine (`cacheDel` exists) | delete `config:prevent-services:*` | | |
| Referral config change | dashboard | `referral.config.service` (Pub/Sub exists) | publish `config:referral` | | already implemented |
| Order status transition | Rider app, merchant app, dashboard, ticks | order services | `HSET order:{id}:track` with `seq`; rewrite `cust:{id}:active-orders`; publish `order:{id}` | tracking keys | clients apply only newer `seq` |
| Rider location update | Rider app | location ingest | `HSET order:{id}:track` (throttled); later `rider:{id}:loc` | | ≤ 1 publish per 3–5 s per order |
| Customer profile / address update | Customer app | me/address routes | none today (no shared cache) | — | keep it that way |
| Wallet transaction | backend | wallet ledger | none (never cached) | — | |
| Logout-all / device revoke | Customer/rider/merchant apps, dashboard | session services | `SET sess:revoked:{sub} EX 45` (multi-instance only) | | L1 session cache 45 s |
| Account deletion | Customer app | deletion workflow | delete `cust:{id}:*`, `sess:*:{sub}`; rate-limit keys expire on their own | customer-scoped keys | R11-03 |
