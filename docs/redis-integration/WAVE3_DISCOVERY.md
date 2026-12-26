# Wave 3, Workstream B: home, discovery, catalogue and query plans

Branch `wave3/b-discovery`, rebased onto `origin/feat/redis-wave2` at `6428ac47` (it was first built on
`c720af45`). Nothing here is merged or deployed.

All numbers are **local** measurements. The database is PostgreSQL 17 in Docker on a shared 12 GB Windows host
(see the host-starvation notes in REDIS_PERFORMANCE_RESULTS.md).
- Statement counts are exact. They are counted on the backend's own postgres.js client with its `debug` hook, so
  other database users do not affect them.
- Latencies are indicative only.

Production scale, from the read-only counts taken in wave 2: 14 stores, 9 of them visible, and about 600 active
menu items.

| Task | Status | Commit |
|---|---|---|
| W4-03 item options snapshot | done | `9a2c5db9`; the category amendment to 0666 is in `c5bf08f3` |
| W5-02 featured offers | done | `77649713` |
| W5-03 grocery categories | done | `c5bf08f3` |
| B-04 Mapbox Matrix only for gated rows (discovery rank 7) | done | `2f1c6bbf` |
| Discovery ranks 13 and 14 (backend batch routes) | done | `ed64369e` |
| CI wiring for these tests, with 0666 and 0667 as pending migrations | done | `32d1476b` |
| Discovery ranks 11 and 12 | already done in the customer app before this wave (`85e2c8f2`, `074ac5d6`) | — |
| Discovery rank 5 (full list result cache) | not done; evidence in §5 | — |
| W14-01 query plans | done locally; no index justified (§6) | — |

Migrations: **0666** (amended in this wave) and **0667**. Both have been applied, rolled back and re-applied
locally, and neither has been applied in production. The data API guard test passes with both applied (4/4).

---

## 1. W4-03: item options from a versioned per-store snapshot

**Problem.** `GET /v1/merchants/:id/menu/items/:itemId/full-config` cost 6–8 SQL statements plus 2 REST reads per
item. Opening a store fires it for every customisable row at once, so the cost was N+1 per store.

**Design.**
- **Migration 0666** adds `store_menu_config_versions`, one row per store. Statement-level triggers with
  transition tables move a store's row on every insert, update and delete, whoever writes:
  - tables tracked: items, item images, variants, customisation groups, add-ons, and (amended in W5-03) menu
    categories;
  - writers covered: backend, partner site, dashboard, imports, console;
  - the version is strictly increasing, using `GREATEST(clock_timestamp(), previous + 1 ms)`;
  - a statement that changes no row records nothing;
  - RLS is on, the anon and authenticated roles are revoked, and the functions are `SECURITY DEFINER` with a fixed
    `search_path`.
- **`menu-full-config.ts`** loads every visible item's options for a store in **one statement**. The result is
  shared per (store, version):
  - the newest version wins;
  - it is bounded by store count and approximate bytes (least recently used out first) and by
    `MENU_FULL_CONFIG_TTL_MS` (5 min);
  - concurrent loads share one flight;
  - the version is memoised for `MENU_FULL_CONFIG_VERSION_MEMO_MS` (2 s), the same bound the store-row memo already
    had.
- **Prices are never in the snapshot.** The menu's own price inputs (authoritative commission, item offers, flash
  sales) and this customer's flash-sale use are applied per request.
- **Behaviour change (intended):** the commission is now the authoritative value the menu uses, where it used to be
  the display resolver. Item prices and menu prices now always agree. This is question Q2 in §9.

**Kill switches and configuration.**
- `MENU_FULL_CONFIG_CACHE=off` loads only the requested item, in one statement.
- Without 0666, each request loads its own item (also one statement).
- `MENU_FULL_CONFIG_REDIS=true` enables Redis L2, and only together with `REDIS_CACHE_ENABLED`.

**Tests.**
- Unit 2/2.
- Real PostgreSQL with local Redis 5/5, plus the rank 13 batch test since `ed64369e` (6/6):
  - answers are byte-identical to the direct load, signed out and signed in;
  - flash-sale use stays per customer;
  - a burst of 32 requests costs 1 load;
  - every tracked write moves the version and shows on the next request;
  - Redis L2 serves after the in-process copy is cleared, and a refusing Redis changes nothing.
- A one-off old-versus-new comparison over 549 random requests found 0 differences.

**Benchmark** (one-off harness, not committed). One store with 120 items, every item's options requested once.
- "previous" is the base code (`c720af45`), with its 2 REST reads emulated against the same database and counted
  separately.
- Burst 4 means 4 requests in flight at a time, which is how a menu open warms rows.
- Each configuration starts cold: memos expired, snapshot cleared.

| Configuration | Statements per request | REST per request | p50 ms | p95 ms | Wall ms (120 requests) |
|---|---|---|---|---|---|
| previous, signed out, burst 1 | 5.68 | 2 | 24.1 | 37.2 | 3030 |
| new, snapshot off (also the no-0666 fallback), signed out, burst 1 | 1.04 | 0 | 10.1 | 23.6 | 1434 |
| **new, snapshot on, signed out, burst 1** | **0.06** | 0 | 0.2 | 0.7 | 162 |
| previous, signed out, burst 4 | 5.75 | 2 | 46.3 | 100.2 | 1963 |
| new, snapshot on, signed out, burst 4 | 0.06 | 0 | 0.9 | 1.9 | 167 |
| previous, signed in, burst 1 | 8.70 | 2 | 49.6 | 83.9 | 6425 |
| new, snapshot off, signed in, burst 1 | 4.17 | 0 | 32.9 | 59.9 | 4505 |
| **new, snapshot on, signed in, burst 1** | **3.11** | 0 | 26.2 | 61.2 | 3690 |
| previous, signed in, burst 4 | 8.68 | 2 | 92.1 | 147.0 | 3159 |
| new, snapshot on, signed in, burst 4 | 3.06 | 0 | 36.1 | 91.8 | 1348 |

- Signed in, the remaining ~3 statements per request are the customer's own flash-sale use and price inputs, which
  are per customer by design.
- The snapshot load itself is one statement. It took 12.4 ms for a 60-item store in the W14-01 dataset (§6).


## 2. W5-02: featured offers (`GET /v1/offers/featured`)

**Problem.** Every call rebuilt everything: platform banners, checkout coupons, geo bindings and the merchant offer
banners for the nearby stores. That was 12.33 statements per call, and Home makes 4 calls when it opens.

**Design.**
- **Migration 0667** adds `offer_config_versions`, with the scope `featured`. Statement triggers move it:
  - on `billing_platform_offers`, `billing_discounts` and `merchant_offers`, as `UPDATE OF` the columns the
    carousel reads. The usage counters `budget_used`, `used_count`, `current_uses` and `updated_at` do not move it,
    so orders never invalidate the cache;
  - on any write to `merchant_offer_applicability`, `geo_platform_offer_bindings` and
    `geo_billing_discount_bindings`.
  - RLS is on, with revokes and `SECURITY DEFINER`, as in 0666.
- **Shared parts.** Each is keyed by `(location refs or exact nearby store set, version)` in hashed key parts, with
  no whitespace, no raw text and no coordinates:
  - platform candidates per (service type, refs);
  - coupons per (service type, refs);
  - merchant banners per exact nearby store set;
  - RIDE/PARCEL platform banners.
- Each shared part **expires at the next start or end instant** of anything it holds, so an ended offer is never
  served and a starting one is never missed. The TTL `FEATURED_OFFERS_CACHE_TTL_MS` (60 s) bounds everything else.
  - A value that is already past its boundary when it loads is used once and not kept.
- **Per request, never shared:**
  - the nearby store list;
  - the customer's first-order free-delivery eligibility;
  - the coupon usage-limit recheck, one statement and only when the list contains a limited coupon;
  - merging, deduping and the limit.
- The version read is memoised for `FEATURED_OFFERS_VERSION_MEMO_MS` (2 s) and is single-flight. If the table is
  missing, nothing is shared and the table is checked again after 60 s.

**Kill switches and configuration.**
- `FEATURED_OFFERS_CACHE=off` turns sharing off.
- `FEATURED_OFFERS_REDIS=true` enables Redis L2 (requires `REDIS_CACHE_ENABLED`).

**Tests.**
- Unit 2/2: version memo, single flight, kill switch, missing table (plain and drizzle-wrapped), errors; the
  boundary, TTL, past-value, copy and single-flight behaviour of shared parts.
- Real PostgreSQL with local Redis 7/7 (8/8 with the rank 14 batch test):
  - byte-identical to the direct build for 4 service types × 3 customers (signed out, eligible for first-order free
    delivery, returning) × 2 limits, cold and warm;
  - no free-delivery leak between customers in either order;
  - every tracked write moves the version and shows on the next answer, and usage counters do not move it;
  - a coupon that reaches its usage limit leaves at once;
  - an offer that ends, and a merchant offer and a coupon that start, change the carousel at that instant with no
    write;
  - Redis L2 works, and a refusing Redis changes nothing.

**Measurements** (12 requests: signed out, free-delivery-eligible and returning customers, steady state):

| | Statements per request | Local ms per request | Bytes |
|---|---|---|---|
| Direct build (`FEATURED_OFFERS_CACHE=off`, the same as the base code path) | 12.33 | 61.1 | 3280 |
| Shared parts | 6.33 | 30.9 | 3280 |

**Limitations.**
- Merchant banner item photos and names, and the geo hierarchy, are not versioned. Staleness is bounded by the 60 s
  TTL.
- If one binding lookup fails, the shared part can stay up to the TTL without that binding (fails closed: fewer
  banners, never wrong ones).
- If an admin lowers `used_count` to reopen a coupon, the coupon reappears only on the TTL or the next version.
- The single `featured` scope row serialises offer, coupon and binding writers until each commits. Order placement
  and payment write none of the tracked columns.
- A zero-row write statement on the three `UPDATE OF` tables still moves the version. This is harmless: one reload.

## 3. W5-03: grocery categories (`GET /v1/merchants/grocery-home-categories`)

**Problem.**
- The geo branch read up to 80 grocery stores in **no order**. With more than 80 grocery stores nationwide, a far
  store could push a near one out of the row limit.
- Every request then ran 3–4 category statements.

**Design.**
- **Store rows are read per request, in one statement:**
  - type, visibility, veg mode and the per-store air-radius gate (`min(15 km, delivery_radius_km)`) decide which
    stores qualify, exactly as before;
  - the geo branch now adds a bounding box (15 km, padded 1 %; no box near the poles or the antimeridian) and reads
    nearest first;
  - each store's menu version comes from `store_menu_config_versions` in the same statement.
- **The chips for the qualifying stores are shared** under `gcat:sha256(sorted "pk@version")`. The key has no
  coordinates and nothing per customer, so every location with the same stores shares one entry. A store with no
  version row has had no menu write since 0666, and its version is "0".
- **0666 amendment:** `merchant_menu_categories` is tracked too, because the chips read categories together with
  items and photos.
- **Stock:** the chips never read `in_stock`, so a stock change cannot change them. Hidden items move the version.

**Kill switches and configuration.**
- `GROCERY_CATEGORIES_CACHE=off` turns sharing off.
- `GROCERY_CATEGORIES_CACHE_TTL_MS` sets the TTL (default 5 min).
- `GROCERY_CATEGORIES_REDIS=true` enables Redis L2.
- Without 0666, nothing is shared, and the table is checked again after 60 s.

**Tests.** Real PostgreSQL with local Redis, 7/7:
- the shared answer equals the direct build for a location (veg and not) and for curated ids, cold and warm, and
  keeps the chip rules (dedupe, lowest display order wins, item photo before category photo, category-only chips,
  every gate);
- two locations with the same stores share one entry;
- every chip-changing write shows on the next request (rename, reorder, delete, new item in a new category, photo
  approved or rejected, item hidden), and a write to another store does not reload;
- an inactive store leaves at once;
- a crowd of 85 far stores keeps the near store;
- Redis L2 works, and a refusing Redis changes nothing.

**Measurements:**

| | Statements per request | Local ms per request |
|---|---|---|
| Direct build (same statements as the base code) | 3 | 24.8 |
| Shared | 1 | 9.4 |

## 4. B-04: Mapbox Matrix only for rows that can be shown (discovery rank 7)

**Problem.**
- `/v1/merchants` asked Matrix for every row before filtering: up to 100 rows with the type over-fetch, including
  other store types and stores outside their own delivery radius.
- The flat "meals under X" endpoint asked for road km that it never returns.
- The grouped rails asked for all 80 nearby stores.

**Design.**
- **List route.**
  - Card media (store type, delivery radius) is read first, then the existing type and air-radius gates run, then
    road distance is asked only for the rows that pass.
  - Visibility is unchanged and is still decided on air distance. Road km is used only for display, ETA and sort.
  - Sorting the gated rows by road km gives the same order as gating a road-sorted list.
  - The all-or-nothing rule (road km for every row, or air km for every row) now applies to the shown rows.
- **Cost:** the media statement now runs before Matrix instead of beside it, which adds one pool round trip in
  series. Wave 2 left rank 7 undone for this reason. It is accepted here because one statement is cheaper than the
  Matrix elements it saves, and those elements count against a paid quota.
- **Flat items-under-price:** uses air rows, because its response has no distance.
- **Grouped rails:** road km only for the stores the rail shows (one budgeted call).
- **`getMatrixDistancesDetailed`:**
  - destinations are deduped (by pair key with the cache, by exact coordinates without it);
  - concurrent calls from one ~110 m cell join a pair already in flight (cache users only, and every flight is
    always settled);
  - batches of 24 run at most `MAPBOX_MATRIX_MAX_CONCURRENCY` (default 4, range 1–16) at a time;
  - `matrixStats()` exposes counters for requests, elements, dedupes, joins and cache hits.
- A null answer is **never** replaced by straight-line distance inside Matrix. Fares use their own path (no cache),
  which is unchanged.

**Tests.**
- Unit: 9 new tests (dedupe with and without the cache, concurrent join, concurrency bound, timeout, budget join,
  partial answer, 429, provider numbers). The existing Matrix and list-road suites still pass: 32/32 in the
  combined run.
- Route test on real PostgreSQL with a fake provider, 7/7. It uses 7 synthetic stores: 3 visible food stores, 2
  grocery stores, and 2 food stores outside their own radius.

**Matrix elements.** Counted with `matrixStats()` against a fake provider on real PostgreSQL. The 7 synthetic
stores are within 6 km of the customer.

| Request | Before (base code) | After |
|---|---|---|
| Food list | every row the RPC returns: 7 (code inspection, see note) | **3** (the 3 visible food stores) |
| Grocery list | 7 (code inspection) | **2** |
| 6 concurrent food lists from one ~110 m cell | up to 6 × 7; the pair cache only helps after the first answer | **3** in total (in-flight join) |
| "Meals under X" (flat) | 7 (code inspection: `distanceMode: "road"` on the 80-row list) | **0** |
| Grouped rails, `maxStores=2` | 7 (code inspection) | **≤ 2** |
| Provider hang, partial answer or 429 | — | list answers with air km for every row, within the budget |

Note: the "before" column was **not measured**. Docker Desktop on the host went down before the old-code run (the
`B04-gate` and `B04-flat` sabotage runs, which restore the old code paths) could be made. The before numbers come
from reading the base code: it passed every air row (`airItems`) to `enrichStoresWithRoadDistance` before the type
and radius gates, and the rails passed all 80 nearby rows. The after column is measured (route test, 7/7).

Unit-level, measured (`matrixBatching.test.ts`):
- 130 destinations make 6 requests with at most 4 in flight (1 with `MAPBOX_MATRIX_MAX_CONCURRENCY=1`).
- Duplicates are asked once.
- A concurrent second call for the same 3 pairs adds 0 elements (it joins the first call's flight).


## 5. Remaining discovery ranks (HOME_DISCOVERY_TRACE.md §11)

| Rank | Status | Evidence |
|---|---|---|
| 7: Matrix only for gated rows | done (B-04) | §4 |
| 11: category tabs refetch the list | already done in the app (`85e2c8f2`): the category is not part of the query key | `app/home/category/[slug].tsx:345-357` |
| 12: "similar merchants" makes its own list call | already done in the app (`074ac5d6`): it reuses the cached list when that list is the whole pool | `app/home/merchant/[id].tsx:1174-1206` |
| 13: one options request per customisable row | app half done (`d6b8f174`: 8 eager rows, a queue of 24). Backend batch route added (`ed64369e`) | §5.1 |
| 14: Home fires 4 featured calls | backend batch route added (`ed64369e`); W5-02 shares the parts | §5.2 |
| 5: full `/v1/merchants` result cache | **not done** | §5.3 |

### 5.1 Rank 13: `GET /v1/merchants/:id/menu/full-configs?ids=a,b,c`

- Up to 24 ids, trimmed and deduped. Each config is exactly the single-item route's answer, and unknown ids are
  listed in `missing`.
- Measured with 8 ids signed out: **14 statements either way**. The batch saves 7 HTTP requests and 7 auth and
  customer lookups, not statements, because the single route already shares the snapshot and the memos.

**Customer-app change needed (not made here):**
- In `lib/menu-item-config-query.ts`, send the eager rows (`MENU_CONFIG_EAGER_PREFETCH_ROWS = 8`) and later queue
  flushes (at most 24) as one batch call.
- Seed each item's existing query key from `configs[itemId]`, and fall back to the single route for any id the
  batch did not answer.

### 5.2 Rank 14: `GET /v1/offers/featured/batch?types=FOOD:6,GROCERY:3,PARCEL:3,RIDE:10`

- Each entry is exactly what `/featured` returns for that type and limit, with one customer lookup.
- Each type takes its own DB slot, as separate requests would.
- A failing type is listed in `failed` while the others still answer. Malformed input is a 400.

**Customer-app change needed (not made here):**
- In `components/FeaturedOffersPrefetch.tsx`, replace the three prefetches (FOOD ribbon, limit 6; GROCERY and PARCEL
  pills, limit 3; RIDE, limit 10 at +940 ms) with one batch call.
- Seed `featuredOffersHome`, `serviceOfferPillQueryKey(GROCERY|PARCEL)` and the ride key from `results`. The
  response shape per type equals `{ offers }` of the single route.
- Retry any type listed in `failed` through the single route. Keep the single routes for refetches.
- Effect: 4 requests become 1 per Home open, and the +940 ms RIDE delay can go.

### 5.3 Rank 5: full list result cache, not done

- A list request now costs **4.07 statements** with a warm enrichment cache (wave 2, §3h of
  REDIS_PERFORMANCE_RESULTS.md): the RPC, the media, offer headlines and the schedule. Matrix is now gated (B-04)
  and pair-cached for 6 h.
- The most a candidate cache could remove is the RPC and the media statement. That is 2 statements on a 14-row
  table, where the RPC's full scan is a few milliseconds at production size (§6).
- What it would risk:
  - **status freshness:** `operational_status`, `is_accepting_orders` and the manual override come from the same
    rows, and a store that closes must leave the list at once;
  - **C5:** the gate must be re-applied on exact coordinates, never on a cell.
- A safe version needs a versioned store-status table (as 0666 does for menus), so that a cached candidate set is
  invalidated by any store write. That is a separate task with its own migration. Proposed register row: §8.

## 6. W14-01: query plans on a synthetic catalogue (local only)

**Method.** A one-off harness (not committed) builds a synthetic catalogue in the **local** database, under the
pg-test advisory lock:
- 500 stores: 300 in one 22 km "city" and 200 spread over 4° × 4° of sea; one third grocery;
- 3,000 categories, 30,000 items, 27,000 variants, 12,000 customisation groups and 48,000 add-ons;
- 15,000 photos, 1,000 merchant offers, 300 platform offers and 300 coupons bound to a synthetic state and
  pincode, and 10,000 ratings;
- no `orders_food` rows (see below).

After `ANALYZE`, it:
- calls the real routes in process: both lists, grocery chips, menu, full-config, search, suggest, both
  items-under-price routes, and featured for FOOD and RIDE;
- captures every statement the routes send, with parameters, through the postgres.js debug hook;
- replays each distinct SELECT under `EXPLAIN (ANALYZE, BUFFERS)`, warm, inside a transaction that is rolled back;
- deletes everything afterwards (0 synthetic stores left).

It explained 109 distinct SELECTs with 0 replay errors. The dataset took 85 s to build and 84 s to delete.

**Statements per route** (cold process, first call, includes one-off warm-ups such as commission rules and
cache-version reads):

| Route | Statements | Sum of execution time of its distinct SELECTs |
|---|---|---|
| list FOOD (limit 40) | 17 | 44.4 ms |
| list GROCERY | 8 | 36.4 ms |
| grocery categories | 3 | 31.7 ms |
| menu | 47 | 12.1 ms |
| full-config (snapshot load) | 2 | 12.5 ms |
| search | 5 | 230.1 ms |
| suggest | 2 | 15.6 ms |
| items under price | 47 | 22.3 ms |
| items under price, grouped | 50 | 21.7 ms |
| featured FOOD | 14 | 39.2 ms |
| featured RIDE | 10 | 14.5 ms |

**Slowest statements (warm, execution time):**

| ms | Route | Statement | Plan notes |
|---|---|---|---|
| 203.8 | search | `search_dishes_nearby(q, lat, lng, lim)` | SQL function, not inlined; 3,970 buffer hits. It scores every item of every store in the 0.2° box (about 18,000 items here) with `LIKE` and `similarity()` |
| 26.7 | grocery categories | category and items join, `ORDER BY display_order, name, id LIMIT 500` | index scans; cost is the per-item photo subquery over ~6,000 grocery items. Runs once per (store set, version) since W5-03 |
| 16.4 | search | `search_stores_nearby` | box-limited; fine |
| 14.0 / 12.3 | list | recency-weighted ratings aggregate (10,000 ratings) | index on `store_id`; cached 60 s per store since wave 2 rank 15 |
| 13.3 | suggest | nationwide `%q%` item-name match | joins 499 stores; 516 hits |
| 12.4 | full-config | per-store options snapshot (60 items) | index scans; once per (store, version) |
| 10–11.5 | featured | `geo_*_ids_effective_for_location` (×3) | 319 hits each; inside the W5-02 shared parts (once per refs and version) |
| 4.4–6.2 | list, rails, featured | `get_nearby_merchant_stores` | sequential scan of `merchant_stores` (300 rows kept, 200 removed); the rank 6 full scan, cheap at 500 stores |

**Sequential scans on user tables.** None touched a table large enough to matter:
- `merchant_stores` (500 rows), where the planner prefers a scan to `merchant_stores_location_idx` at this size;
- `merchant_menu_categories` (3,000 rows, the store search's category match);
- `billing_platform_offers` and `billing_discounts` (300 rows each);
- small settings, commission and version tables.

Every query on `merchant_menu_items`, variants, add-ons, photos, offers and ratings used an index.

**Indexes added: none (0668 and 0669 are unused).**
- No plan showed a scan or sort that an index would remove at this size, let alone at production size.
- The one expensive statement, `search_dishes_nearby` at 30,000 items, is CPU in `similarity()` over every
  candidate row. A plain index does not help. A trigram GIN index (`gin_trgm_ops` on `lower(item_name)`) would
  need the function rewritten to prefilter with `%`/`ILIKE` before scoring, with parity tests on the ranking. That
  is a function change, not an index. Production has about 600 items, which scales to roughly 4 ms.
- Proposed register row: §8.
- A planned "after" run for any candidate index was not possible: Docker Desktop went down after the "before" run.

**Other findings (no change made; outside this workstream's files):**
- A cold `items under price` request sends 47 statements, and the grouped route sends 50. The extra statements are
  per-store commission resolution (`merchant_store_commission_rules`, three statements per store) on a cold
  commission cache. Warm, they are cache hits. Commission resolution belongs to the billing and commission owners.
- 47 statements (32 distinct) were captured during a cold `menu` request. They include two push-token lookups
  (`native_device_push_tokens`, `expo_push_token`). The capture covers the whole process, so these may come from
  background work running at the same time rather than from the menu route. Not traced further.
- `orders_food` was not populated. Its insert triggers (items sync, OTP generation, order sync) need full order
  fixtures. The completed-order count uses `orders_food_merchant_store_id_idx` and is cached 60 s per store
  (wave 2 rank 15).


## 7. Sabotage runs and final verification

**Final verification**, after rebasing onto `origin/feat/redis-wave2` (`6428ac47`), run under the shared heavy lock
with no database configured:
- full backend `tsc --noEmit -p tsconfig.json`: exit 0 (2 min 15 s);
- touched unit files: **36/36 pass**. These are `featured-offers.cache`, `matrixDistances`, `matrixBatching`,
  `merchant.listRoad`, `menu-full-config`, `distance.service`, `distance.route-cache` and the migration data API
  guard (4);
- the four real-PostgreSQL files load and skip cleanly without `DB_INTEGRATION_URL`.

**Real-PostgreSQL results** (before Docker went down, on this branch's code before the rebase; the rebase touched
none of these files):

| File | Result |
|---|---|
| `menu-full-config.pg.test.ts` | 6/6 (with local Redis) |
| `featured-offers.pg.test.ts` | 8/8 (with local Redis) |
| `groceryHomeMenuCategories.pg.test.ts` | 7/7 (with local Redis) |
| `merchant-list-matrix.pg.test.ts` | 7/7 |

The 0666 cycle was also run: 18 triggers, then rollback (0 triggers, table gone), then apply (18), then re-apply
(18, idempotent). The data API guard passed 4/4.

**Sabotage runs.** Each safeguard was backed up, broken, its guarding test run, and the file restored. Every
restore was verified byte-identical with SHA-256.

| Safeguard | Sabotage | Result |
|---|---|---|
| W4-03: an in-process snapshot is used only at the store's current version | version comparison removed | **caught** by `menu-full-config.test.ts` (reload on change) |
| W5-02: a shared part expires at its next start/end instant | `nextBoundary` always null | **caught** by `featured-offers.cache.test.ts` |
| B-04: concurrent calls join an in-flight pair | flight lookup disabled | **caught** by `matrixBatching.test.ts` (2 tests) |
| B-04: at most `MAPBOX_MATRIX_MAX_CONCURRENCY` batches in flight | default raised to 64 | **caught** by `matrixBatching.test.ts` |
| W4-03: flash-sale use is per customer | customer id dropped | not run: guarded only by a real-PostgreSQL test |
| W5-02: first-order free delivery is per customer | eligibility forced on | not run (real-PostgreSQL only) |
| W5-02: coupon usage limit is re-checked | recheck skipped | not run (real-PostgreSQL only) |
| W5-02: keys carry the version | version dropped from the merchant banner key | not run (real-PostgreSQL only) |
| W5-03: key carries each store's version | `@version` dropped | not run (real-PostgreSQL only) |
| W5-03: nearest first | `ORDER BY s.id` | not run (real-PostgreSQL only) |
| W5-03: air gate per request | gate removed | not run (real-PostgreSQL only) |
| B-04: gate before Matrix | old route restored | not run (real-PostgreSQL only); this would also have measured the "before" element count |
| B-04: flat endpoint asks nothing | `distanceMode: "road"` | not run (real-PostgreSQL only) |
| Rank 13: 24-id cap | cap removed | not run (real-PostgreSQL only) |
| Rank 14: a repeated type is a 400 | check removed | not run (real-PostgreSQL only) |

The 11 runs not made are blocked only by Docker Desktop being down on this host. The runner script is ready and
needs nothing else.

Tests also failed on code that was wrong during development, before it was fixed:
- the W5-02 unit test caught a double load of a value past its boundary;
- `tsc` caught a nullable `name` on platform banners.


## 8. CI and register

**CI wiring (`pg-integration.yml`).** This edit was made at the coordinator's request. The shared rules otherwise
leave workflows to the coordinator.

- Added to "Tests after the pending migrations": the four real-PostgreSQL files
  `merchants/menu-full-config.pg.test.ts`, `merchants/groceryHomeMenuCategories.pg.test.ts`,
  `merchants/merchant-list-matrix.pg.test.ts` and `offers/featured-offers.pg.test.ts`.
- Also added to that step, because no other CI step runs backend unit tests: the database-free unit files
  `merchants/menu-full-config.test.ts`, `offers/featured-offers.cache.test.ts` and
  `distance/matrixBatching.test.ts`.
- Path filters: grocery categories, the list Matrix test, `offers/featured-offers*`, `offers/offers.routes.ts`,
  `distance/distance.service.ts` and `distance/matrixBatching*`.
- `pending-migrations.txt`: `0666_store_menu_config_versions.sql` and `0667_offer_config_versions.sql`. CI applies
  each one, rolls it back, re-applies it, and applies it again to check that it is idempotent.
- Redis-backed cases skip in CI because there is no `REDIS_INTEGRATION_URL`. Locally they passed against Redis on
  127.0.0.1:6380.
- The workflow runs on pull requests (with path filters), on pushes to `main`, and on `workflow_dispatch`. A pushed
  branch alone does not start it.

**Production migrations:** 0666 and 0667 are not applied in production. The code works without them: with no
version table, nothing is shared.

**Proposed task-register rows:**

| Id | Task | Status | Evidence / next step |
|---|---|---|---|
| W4-03 | Item options snapshot (0666) | implemented and tested locally; CI pending | §1; production needs 0666 (approval) |
| W5-02 | Featured offers shared parts (0667) | implemented and tested locally; CI pending | §2; production needs 0667 (approval) |
| W5-03 | Grocery chips per store set and version | implemented and tested locally; CI pending | §3; needs the amended 0666 |
| B-04 | Matrix only for gated rows (rank 7) | implemented and tested locally; CI pending | §4; "before" element count not measured (Docker down) |
| R-13 | Batch item options route | backend done | customer app adoption: new row FE-R13 |
| R-14 | Batch featured route | backend done | customer app adoption: new row FE-R14 |
| FE-R13 (new) | Customer app: use `/menu/full-configs` for the eager rows and queue flushes | not started | §5.1 |
| FE-R14 (new) | Customer app: one `/featured/batch` call in `FeaturedOffersPrefetch` | not started | §5.2 |
| R-5 | Full list result cache | not started (deliberately) | §5.3; needs a store-status version table first (new row R-5a) |
| R-5a (new) | Store-status version table (as 0666, for `merchant_stores` visibility and status columns) | not started | prerequisite for R-5 |
| W14-01 | Query plans, synthetic catalogue | done locally (no index justified) | §6 |
| W14-02 (new) | `search_dishes_nearby`: trigram prefilter before `similarity()` (function rewrite and parity tests) | not started | §6: 204 ms at 18,000 items in the box; about 4 ms at production size |
| W14-03 (new) | Cold commission resolution: 3 statements per store on items-under-price | not started (billing/commission owners) | §6 |


## 9. Questions and limitations

**Questions** (current behaviour is kept until each is answered):
1. **Rails radius.** "Meals under X" and its rails do not apply the per-store `delivery_radius_km` air gate that
   the lists use. This predates this work and is kept as it is. Is it intended?
2. **Full-config commission.** Item options now use the authoritative commission, the same one the menu uses.
   They used the display resolver before. Item and menu prices now agree. Confirm that this is wanted.
3. **0667 writer serialisation.** The single `featured` scope row serialises offer, coupon and binding writers
   until each commits (admin, partner site, offer lifecycle job). Order and payment paths write none of the tracked
   columns. Is this acceptable, or should the scope be split per table?
4. **B-04 latency.** The media statement now runs before Matrix (one pool round trip in series), in exchange for
   fewer paid Matrix elements. Is this acceptable?
5. **Featured batch failures.** In `/featured/batch`, a type that fails is listed in `failed` and the other types
   still answer; the single route would have returned a 5xx. Is that the wanted contract?

**Limitations:**
- **Local measurements only.** No production numbers exist.
- **Docker Desktop went down** after the W14-01 "before" run. Because of that:
  - the sabotage runs whose guarding test is a real-PostgreSQL test were not run (§7);
  - the B-04 "before" element counts come from code inspection;
  - no "after" query-plan run was made (no index was proposed, so none was needed).
- In an earlier session, a narrow `tsc` was started while the host had about 0.8 GB free, against the memory
  throttle. All later type checks ran under the shared lock.

