# Redis — Key Registry

Format for new keys: `gatimitra:{env}:v1:{domain}:{entity}:{id}[:{qualifier}]` — written below without the
`gatimitra:{env}:v1:` prefix (added by `packages/redis/keys.ts`). `{env}` ∈ `prod|stg|dev`.

Rules: identifiers are internal numeric ids or validated codes; personal identifiers (phone, email, IP) only as
`hmac(…)` with a server-side key; ASCII `[a-z0-9:_-]`, ≤ 200 bytes; a `v1` bump invalidates a whole schema; no key
without a TTL except queue/lease internals on the non-evicting database. Cluster note: GatiMitra runs standalone; if
Cluster is ever needed, multi-key operations are limited to `{store:123}`-style hash tags per entity, never one global tag.

## 1. Existing keys (observed or defined in code, 2026-12-20)

| Key (current form) | Owner | Type | TTL | Personal data | Fate |
|---|---|---|---|---|---|
| `bull:q.payment.reconcile:*` | payment-worker / `packages/queue` | BullMQ | completed 24 h; failed forever | no | keep on `ops`; failed retention 7 d (R12-02) |
| `bull:q.payment.webhook-retry:*` | payment-worker | BullMQ | — (empty) | would contain webhook payloads | keep or retire (R12-01) |
| `bull:q.push.send:*` | notification-worker / backend | BullMQ | failed forever | device tokens + notification text | retire while `PUSH_USE_QUEUE=0`; if kept, short retention |
| `bull:q.eta.recalc:*` | eta-worker | BullMQ | — (empty) | no | retire or wire up (R12-01) |
| `bull:q.referral.*`, `bull:q.financial-rule.*` | — | BullMQ | never created | — | decide in R12-01 |
| `lock:tick:{name}` (19 ticks), `lock:{reconciler}` (6), `lock:force_assignment:{orderCoreId}` | backend | string token | tick-specific PX | no | → `lease:tick:{name}` (R1-05) |
| `cache:force_assignment:order:{orderCoreId}` / `:rider:{riderId}` | backend | JSON | 1 h | rider ids | → `dispatch:force:{orderCoreId}` on `ops` (workflow state) |
| `cache:dispatch…retry…{sessionId}` / realert de-dup `{session}:{wave}:{rider}` | backend | string | 300 s | no | → `dispatch:*` on `ops` |
| `cache:commission:store:{storeId}` (5 min) | backend (until Wave 2 deploys) | JSON | 300 s | no | Wave 2: `commission:store:{storeId}` via `getOrLoad` (L1 30 s; L2 only with `REDIS_CACHE_ENABLED`, codec format); later `pricing:commission:{storeId}:v{n}` |
| `cache:distance:{profile}:{points}` (10 min) | backend distance | JSON | 600 s | coordinates (rounded) | Wave 2: written/read only with `REDIS_CACHE_ENABLED`; → `route:{provider}:{profile}:{hash}` compact (Wave 6) |
| `cache:store_load:{storeId}` (20 s) | backend ETA (until Wave 2 deploys) | number | 20 s | no | Wave 2: `store_load:{storeId}` via `getOrLoad` (L1 20 s) |
| `cache:prevent-services:active-v1` | backend (until Wave 2 deploys; still deleted on invalidation for old instances) | JSON | 30 s | no | Wave 2: `prevent-services:active-v1` via `getOrLoad` (L1 30 s) |
| `otp:send:{cd,w15,w1h,day}:{10 digits}[:{date}]` | backend, dashboard, partnersite, cxsite | counter | 60 s – 24 h | **phone digits** | → `rl:otp:{hmac(phone)}:{window}` (R8-01) |
| ws-gateway burned tickets | ws-gateway | string | ticket lifetime (60 s) | ticket id | keep → `ws:ticket:{jti}` |
| channels `order:{id}`, `rider:{id}`, `store:{id}`, `zone:{key}`, `config:referral` | backend, dashboard → ws-gateway | Pub/Sub | — | event payloads | keep names (clients depend on them); add `seq` |
| `gm.events` stream | outbox-relay | stream | MAXLEN ~100k | — | never created; retire with Kafka path or keep dormant |
| dashboard: `bootstrap_{authUserId}`, `customers:{systemUserId}:{filters}`, `orders_core:{systemUserId}:{params}`, `rider_summary_v7:{riderId}:{query}`, rider document keys | dashboard | JSON | 15–30 s | admin-scoped data | → `dash:*` with prefix and own ACL user (R11-04) |

## 2. Proposed keys

| Key | Type | TTL | Written by | Read by | Task |
|---|---|---|---|---|---|
| `config:app-assets:{app}` | string (brotli) | 15 min ± jitter | loader on miss; TTL (assets are uploaded from the dashboard) | `/v1/app-assets/{app}` | R3-01 |
| `config:banners:zone:{zoneId}:v{n}` | string | 5 min | loader | featured, home-ads | R3-02 |
| `config:user-app-categories:{STORE_TYPE}` (implemented, Wave 5) | string (codec) | L1 60 s; Redis 60 s only with L2 on | loader; `upsertUserAppCategoryAllTab` invalidates | `/v1/user-app/categories` | R3-03 — grocery home categories are location-dependent and not cached (W5-03) |
| `config:subscription-plans:customer:active` (implemented, Wave 5) | string (codec) | L1 30 s; Redis 30 s only with L2 on | loader | `/v1/subscription-plans/active` | R3-04 — display only; checkout reads prices from the database (`loadCheckoutPrice`) |
| `config:help:{section}:v{n}` | string | 60 min | loader | help sections, FAQ | R3-05 |
| `geo:bucket:{h3r7}` → zone/pincode | string | 24 h | loader | geo layouts, serviceability | R6-03 |
| `geo:layout:{food,grocery}:{zoneId}:v{n}` | string | 5 min | loader | food/grocery home layout | R4-03 |
| `stores:cand:{h3r7}:{storeType}` | string (ids + coords) | 60 s ± 10 s | loader | nearby, store lists | R4-01 / R4-02 |
| `store:{id}:avail` | hash `{live,status,until,updatedAt}` | 15 s; overwritten on change | loader; backend status writers + schedule tick after commit; partnersite/dashboard via internal invalidate (R4-05) | live-status, lists, menu header | R4-05 |
| `store:{id}:meta:v{n}` | string | 30 min | loader | about, menu header | R5-04 |
| `menu:snap:{storePk}:{catalogVersion}` (implemented, Wave 4) | string (codec; brotli above 2 KB) | 60 s (`MENU_SNAPSHOT_TTL_MS`) | loader | `/v1/merchants/:id/menu` (no search) | R5-01 — customer-agnostic rows before pricing; commission, offers and flash sales are applied per request, so their versions are not in the key. In-process copy is one entry per store (≤ 500 stores / 32 MB). Redis copy only with `REDIS_CACHE_ENABLED=true` **and** `MENU_SNAPSHOT_REDIS=true` |
| `menu:{storeId}:item:{itemId}:f{itemFingerprint}` | string | 10 min | loader | item full-config | R5-02 |

| `offers:store:{storeId}:v{n}`, `offers:zone:{zoneId}:v{n}` | string | 5 min | loader | offers, checkout offers, menu pricing | R5-03 |
| `reco:{storeId}:ordered-together` | string | 20 min | loader | recommendations | R5-05 |
| `search:{zoneId}:{sha1(normalised q)}` | string | 60–120 s | loader (only popular queries) | search, suggest | R4-06 |
| `pricing:ruleset:v{n}` | string (brotli) | immutable, 24 h | loader | bill engine | R7-01 (`n` = Postgres `billing_ruleset_version`, which the dashboard bumps; no Redis marker) |
| `commission:store:{storeId}` (implemented, Waves 2–3) | string (codec) | L1 30 s, Redis 5 min | loader | resolver | R7-02 — entry carries the `cache_versions` counter it was built from; money paths compare it with the database on every use, so the version is in the value, not the key |
| `route:{provider}:{profile}:{sha1(o,d,vehicle,cfgVer[,tbucket])}` | string (compact) | 10–30 min | distance service | quotes, ETA | R6-01 |
| `order:{id}:track` | hash `{status,seq,eta,riderLat,riderLng,at}` | 15 min after last write | backend after commit | tracking, active orders | R9-02 |
| `cust:{customerId}:active-orders` | string (ids + seq) | 30 s | backend after commit | orders tab poll | R9-01 |
| `rider:{id}:loc` / `riders:geo:{cityId}` | hash / GEO | 30 s presence | rider location ingest | dispatch candidates | R10 (later) |
| `rl:otp:{hmac(phone)}:{cd,15m,1h,1d}` | counter | window | OTP request | OTP request | R8-01 |
| `rl:ip:{hmac(ip)}:{route-group}` | counter | window | rate-limit store | rate limiter | R8-05 (multi-instance) |
| `sess:revoked:{sub}` | string | 45 s (= L1 session cache) | logout-all / device revoke | auth plugin (multi-instance) | R8-04 |
| `lease:tick:{name}` | string (owner token) | tick TTL | tick runner | tick runner | R1-05 |
| `dispatch:force:{orderCoreId}` / `dispatch:force-rider:{riderId}` | JSON / string | 1 h | force assignment | force assignment | R1-05 (move) |
| `inv` (channel) | Pub/Sub | — | writers after commit | all instances (L1 drop) | R2-04 |

### Where each version number comes from

The dashboard and partnersite write many tables directly to Postgres, so a version kept only in Redis and bumped only
by backend code would miss their edits. Every `v{n}` therefore comes from Postgres, or the key relies on its TTL alone.

| Version | Source | Moves when |
|---|---|---|
| `menuVer` / `catalogVersion` | `getMenuVersion` fingerprint: MAX `updated_at` of items, categories, images; expired out-of-stock timers; `store_menu_versions.changed_at` (0662). `menuVer` also includes the store row; `catalogVersion` does not (store rows change many times a day) | any menu, category or image change — `updated_at` is now maintained by triggers (0662), deletes and moves are recorded per store |
| `itemFingerprint` | new per-item fingerprint over the item's variant, add-on and modifier rows (R5-02) | a configuration edit; `getMenuVersion` does not cover these tables (F-18) |
| `offerVer`, `offers:store` `n` | existing `merchant_stores.offer_pricing_cache_version` (`bump_store_offer_pricing_cache_version`) | partnersite offer publish/update (`/v1/internal/offers/invalidate`) |
| `offers:zone` `n` | none today: TTL only (5 min) until a zone offer version exists | — |
| `cache_versions(scope = commission)` | migration 0661: statement-level triggers on store rules, subscriptions, plans and the default config | any commission-relevant write from any app (one bump per statement; unrelated columns do not bump) |
| `pricing:ruleset` `n` | existing `billing_ruleset_version` (dashboard `billing-admin.ts`) | edits from the 5 dashboard writers that bump it (6 other pricing writers do not; see R7-01) |
| `store:{id}:meta` `n` | `merchant_stores.updated_at` epoch | store profile edit |
| banners, categories, plans, help, geo layouts `n` | `MAX(updated_at)` of the source table (one indexed query, L1 ≤ 30 s), or TTL only where staleness is harmless | admin edit |
