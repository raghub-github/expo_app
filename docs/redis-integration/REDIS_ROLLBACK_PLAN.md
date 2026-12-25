# Redis — Rollback Plan

Redis never holds the only copy of business data (orders, payments, wallets, settlements, menus, prices). Every
rollback below therefore loses at most cached copies, counters and transient state.

## 1. Switches (no deploy needed)

| Switch | Effect when off / changed | Used for |
|---|---|---|
| `REDIS_CACHE_ENABLED` | **default off** (as built): `getOrLoad` caches are L1 + Postgres; `true` adds the Redis L2 tier and the route cache's Redis tier; set back to off to remove all cache traffic from Redis | any cache problem; capacity |
| `REDIS_CACHE_TIMEOUT_MS` (250) / `REDIS_COMMAND_TIMEOUT_MS` (500) | raise if a slower network makes healthy calls time out | latency regression after a network change |
| `ALLOW_REMOTE_DB_IN_DEV`, `REDIS_ALLOW_REMOTE_IN_DEV` | development only: allow a remote database / Redis outside production | local workflow; never needed in production |
| `MENU_SNAPSHOT_CACHE=off` | customer menu loads from the database on every request (the menu version and ETag stay as they are) | menu snapshot problems |
| `MENU_SNAPSHOT_REDIS` | default off: the menu snapshot never uses Redis even when `REDIS_CACHE_ENABLED=true` | menu snapshot Redis traffic |
| `GEO_REFS_CACHE=off` | geo refs (pincode, state → billing geo ids) resolved from the database on every call | geo hierarchy problems (B-01) |
| `STORE_LIST_ENRICHMENT_CACHE=off` | store-list card values (rating, completed-order count, prep average, prep buffer, menu photo) load from the database on every request, as before; `STORE_LIST_ENRICHMENT_TTL_MS` (60000) shortens or lengthens the cache | store-list card problems (B-09) |
| `CACHE_VERSION_POLL_MS` (5000) | how often each instance re-reads `cache_versions`; 1000–60000 | commission display freshness vs database reads |
| Per-feature flags (layout, availability, …, later waves) | one cache back to the old path; per store where supported | targeted rollback |
| `REDIS_REALTIME_ENABLED=false` | publishing stops; apps poll (existing behaviour when the socket is down) | realtime problems |
| `REDIS_LOCK_FALLBACK=none` | today's behaviour (skip ticks while Redis is unavailable) | if the local fallback misbehaves |
| `REDIS_URL` per service | back to the previous database (kept until retirement) | infrastructure problems during R1 |

Changing env values needs a service restart (`docker compose … up -d <service>`); after a manual recreate, reload nginx
(known requirement on this VPS).

## 2. Per-stage rollback

| Stage | Rollback | Data impact |
|---|---|---|
| R1-01..03 new database | point the service back to the old `REDIS_URL`; restart | BullMQ repeatable reconcile re-registers; in-flight OTP counters reset (in-process limits cover) |
| R1-04 client hardening | redeploy the previous image (`:sha` tag) | none |
| R1-05 lock policy | `REDIS_LOCK_FALLBACK=none`, or previous image | none |
| R1-06 key prefix | previous image; old database still has the old key names until retired | counters reset |
| R2 cache library | previous image | none |
| R2-05 cache migrations (commission, store load, prevent rules) | previous image | none (L1 only; old Redis keys age out) |
| Shared payment reconcile lock | previous image (the two schedulers then run unlocked against each other again) | none |
| Worker heartbeat HEALTHCHECK | previous worker images | none |
| Development isolation | not applicable to production (`NODE_ENV=production` bypasses it) | none |
| R3–R6 caches | flag off; keys age out by TTL (no deletes needed) | none |
| R7-02 commission version (0661) | previous image; or run `0661_cache_versions_commission_rollback.sql` (drops the triggers, function and table). With the new code still deployed and the table gone, money paths read the database on every call | none |
| R5-06 menu change tracking (0662) | run `0662_store_menu_versions_rollback.sql` (drops 9 triggers, 4 functions, the table); the code falls back to `updated_at` only within 60 s | none; `updated_at` values written while the triggers existed stay |
| Rider subscription charges (F-21, F-32) | previous image (charges go back to unlocked postings and time-based renewal references) | none; references already written stay valid |
| Renewal reference index (0663) | run `0663_rider_subscription_renewal_ref_unique_rollback.sql`; the wallet row lock still keeps one charge per period | none |
| R5-01 menu snapshot | `MENU_SNAPSHOT_CACHE=off`, or previous image | none |
| B-01 geo refs cache | `GEO_REFS_CACHE=off`, or previous image | none |
| B-09 store-list card values | `STORE_LIST_ENRICHMENT_CACHE=off`, or previous image | none |
| R8-01 OTP limiter | previous image per app; new keys expire within 24 h | limit windows restart once |
| R9 tracking/realtime | flag off; apps poll | none |
| R12 retention | previous defaults | none |

## 3. Procedure

1. Decide: user-visible error, wrong price/stock, or latency regression → roll back first, investigate after.
2. Flip the narrowest switch that removes the symptom; restart the affected service only.
3. Verify: `/v1/health`, the endpoint's server timing, error logs, tick logs, payment reconcile.
4. If a switch is not enough: redeploy the previous image by its `:sha` tag (existing deploy practice).
5. Record the event in `REDIS_PROGRESS.md` with the cause and the follow-up task.

## 4. Never during rollback

`FLUSHALL`/`FLUSHDB`, pattern deletes, `CONFIG SET` on production, deleting the old database before 7 quiet days,
or editing Postgres data to "match" a cache.
