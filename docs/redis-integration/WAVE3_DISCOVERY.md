# Wave 3, Workstream B: home, discovery, catalogue and query plans

Branch `wave3/b-discovery`, rebased onto `origin/main` at `a1f25777` (#376, Redis waves 0-8, merged). It was first
built on `c720af45`. Merged as #382 (`0aa805a3`) and deployed to the backend on 2026-12-27; migrations **0666** and
**0667** are not applied in production, so everything that depends on them stays inert (§10). CI results are in §7 and §8, kill switches in §10.

Performance numbers are **local** measurements, except where §4 and §7 say CI. The database is PostgreSQL 17 in Docker on a shared 12 GB Windows host
(see the host-starvation notes in REDIS_PERFORMANCE_RESULTS.md).
- Statement counts are exact. They are counted on the backend's own postgres.js client with its `debug` hook, so
  other database users do not affect them.
- Latencies are indicative only.

Production scale, from the read-only counts taken in wave 2: 14 stores, 9 of them visible, and about 600 active
menu items.

| Task | Status | Commit |
|---|---|---|
| W4-03 item options snapshot | done | `1a93204b`; the category amendment to 0666 is in `aa47c5ae` |
| W5-02 featured offers | done | `6fee4f0e` |
| W5-03 grocery categories | done | `aa47c5ae` |
| B-04 Mapbox Matrix only for gated rows (discovery rank 7) | done | `5eb3efcc` |
| Discovery ranks 13 and 14 (backend batch routes) | done | `7cf99b37`; database-free input tests in `27743249` |
| CI wiring for these tests, with 0666 and 0667 as pending migrations | done | `6236503f`; CI fixes in `3b52b6a9` |
| Kill switches defaulting to the previous behaviour (commission source, 0667 switch, grocery candidate read) | done | `b6b4246f`; §10 |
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
- **Commission source, behind a switch:** by default the options sheet keeps the previous commission source, the
  display resolver (`resolveStoreCommission(store)`). `MENU_FULL_CONFIG_COMMISSION=menu` uses the authoritative
  percent the menu itself uses, so item prices and menu prices always agree. The display resolver is poll-based, so
  just after a commission change the sheet can price with the old percent while the menu shows the new one. The
  default stays until the owner answers Q2 (§9). Offers and flash sales come from the menu's own inputs, as before
  (same loaders, memoised for at most 2 s and never across a schedule boundary).

**Kill switches and configuration.**
- `MENU_FULL_CONFIG_COMMISSION` is `display` by default (the previous behaviour); `menu` is the menu's percent.
- `MENU_FULL_CONFIG_CACHE=off` loads only the requested item, in one statement.
- Without 0666, each request loads its own item (also one statement).
- `MENU_FULL_CONFIG_REDIS=true` enables Redis L2, and only together with `REDIS_CACHE_ENABLED`.

**Tests.**
- Unit 2/2, plus 7/7 for the commission switch (`menu-full-config-commission.test.ts`: the default and any other
  value use the display resolver, `menu` uses the menu's percent and asks the resolver nothing).
- Real PostgreSQL with local Redis 5/5, plus the rank 13 batch test since `7cf99b37` (6/6):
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
  - **Switch, off by default:** `offer_config_versions.enabled`. While it is false the triggers write nothing and
    take no lock: the trigger's `UPDATE ... WHERE scope = 'featured' AND enabled` skips the row without locking it.
    The backend reads `enabled` with the version and shares nothing. Applying 0667 therefore changes no writer and
    no answer until the owner turns it on (Q3, §9). Each flip moves the version (a `BEFORE UPDATE OF enabled`
    trigger), so nothing cached before a flip is used after it. A write in flight at the moment it is turned on can
    be missed for at most the 60 s TTL. Re-running the migration keeps the current value.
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
- The version read is memoised for `FEATURED_OFFERS_VERSION_MEMO_MS` (2 s) and is single-flight. If the table (or
  its `enabled` column) is missing, nothing is shared and the table is checked again after 60 s. A missing scope
  row, or the switch off, also shares nothing.

**Kill switches and configuration.**
- `offer_config_versions.enabled` (database, default `false`): turn on with
  `UPDATE public.offer_config_versions SET enabled = true WHERE scope = 'featured';`, and off with `false`.
  **Keep it off in production** until this section's real-PostgreSQL suite, with the switch test and sabotage
  cases 2-4, has run in CI (§7, Q8). Today it skips there.
- `FEATURED_OFFERS_CACHE=off` turns sharing off in the backend (the triggers still record while the switch is on).
- `FEATURED_OFFERS_REDIS=true` enables Redis L2 (requires `REDIS_CACHE_ENABLED`).

**Tests.**
- Unit 2/2: version memo, single flight, kill switch, missing table (plain and drizzle-wrapped) or missing
  `enabled` column, the switch off or no scope row (no version, memoised), errors; the boundary, TTL, past-value,
  copy and single-flight behaviour of shared parts.
- Real PostgreSQL with local Redis 7/7 (8/8 with the rank 14 batch test), run before the switch was added. The
  suite now turns the switch on for these tests and has a ninth test for the switch itself, which has **not run**
  yet (Docker is down locally, and CI skips the suite; §7):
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
- While the switch is on, the single `featured` scope row serialises offer, coupon and binding writers until each
  commits. A writer with a short `lock_timeout` can then fail. Two multi-statement writers that touch the tracked
  tables in different orders can deadlock, and PostgreSQL then aborts one of them. Order placement and payment
  write none of the tracked columns. While the switch is off (the default), none of this happens.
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
- `GROCERY_CATEGORIES_NEAREST_FIRST` (default off) chooses the candidate read:
  - off: the previous read, any 80 active grocery stores in no particular order;
  - `true`: the 80 nearest inside a box around the 15 km cap. The box is a strict superset of every store's air
    gate, so it never drops a store the gate would accept.
  - The two are identical while at most 80 grocery stores match. Past that, the previous read can leave out nearby
    stores. The default stays until the owner answers Q6 (§9).
- `GROCERY_CATEGORIES_CACHE_TTL_MS` sets the TTL (default 5 min).
- `GROCERY_CATEGORIES_REDIS=true` enables Redis L2.
- Without 0666, nothing is shared, and the table is checked again after 60 s.

**Tests.** Real PostgreSQL: 7/7 locally with Redis before the switch was added. The suite now has 8 tests (the
candidate-read test is new); CI runs the 7 that need no Redis (§7):
- the shared answer equals the direct build for a location (veg and not) and for curated ids, cold and warm, and
  keeps the chip rules (dedupe, lowest display order wins, item photo before category photo, category-only chips,
  every gate);
- two locations with the same stores share one entry;
- every chip-changing write shows on the next request (rename, reorder, delete, new item in a new category, photo
  approved or rejected, item hidden), and a write to another store does not reload;
- an inactive store leaves at once;
- with `GROCERY_CATEGORIES_NEAREST_FIRST=true`, a crowd of 85 far stores keeps the near store (the crowd is removed
  after the test);
- the default candidate read has no distance order, and with the switch on it is nearest first (new test, from the
  statements the backend sends);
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

| Request | Before (old code path) | After |
|---|---|---|
| Food list | **7**, measured in CI (every row the RPC returns) | **3** (the 3 visible food stores) |
| Grocery list | 7 (code inspection; the CI run stopped at the food assertion) | **2** |
| 6 concurrent food lists from one ~110 m cell | **7** in total, measured in CI | **3** in total (in-flight join) |
| "Meals under X" (flat) | **7**, measured in CI (`distanceMode: "road"`) | **0** |
| Grouped rails, `maxStores=2` | 7 (code inspection) | **≤ 2** |
| Provider hang, partial answer or 429 | — | list answers with air km for every row, within the budget |

Note: the measured "before" numbers come from the `B04-gate` and `B04-flat` sabotage branches in CI (§7, cases 8
and 9), which restore the old code paths:
- the list passed every air row to `enrichStoresWithRoadDistance` before the type and radius gates. Run
  52058308586 shows `actual: 7, expected: 3` for one food list and for six concurrent lists;
- the flat endpoint asked for road distance. Run 52058339071 shows `actual: 7, expected: 0`.

The grocery and rails "before" values still come from reading the base code. The after column is measured
(route test, 7/7 locally and in CI).

**Business behaviour: unchanged, so no switch.** This was checked against `main`:
- Visibility still uses air distance, and the same rows pass the same gates.
- Among the shown rows, the road sort is the same sort over the same rows.
- The flat list orders by item fields, and the rails order by store id. Both read the same 80 air-nearest stores,
  because road enrichment never filtered rows.
- The one visible difference is the distance figure. The "road for every row or air for every row" rule now
  covers only the shown rows, so road km is shown in some cases where a failed hidden row used to force air km.
- The latency trade-off is Q4.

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
| 13: one options request per customisable row | app half done (`d6b8f174`: 8 eager rows, a queue of 24). Backend batch route added (`7cf99b37`) | §5.1 |
| 14: Home fires 4 featured calls | backend batch route added (`7cf99b37`); W5-02 shares the parts | §5.2 |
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

**How the sabotage runs were made.**
- *Local* (database-free guards): back up the file, break the safeguard, run its guarding test, restore, and
  compare SHA-256 with the backup. Every restore was byte-identical.
- *CI* (real-PostgreSQL guards; Docker Desktop is down on this host): for each case a throwaway branch
  `sabotage/b-<n>` was built with git plumbing from the branch head of the time. The working tree was never
  modified. The case was pushed, `pg-integration` was dispatched on it, and the branch was deleted after the run.
  Each branch commit changes only the guarded line(s) (`git diff --stat`: 1 file, 1-2 lines).
  - Runs 1-9 and the first runs of 10-11 were built on `4f48d6c5`. The reruns of 10-11 were built on `39c621d9`.
    Both heads were before the rebase onto `main`, which added only one unrelated test file. Runs 12-14 were built
    on `b6b4246f`, after the rebase.
  - All `sabotage/*` branches are deleted. The runner is `sabotage_branches.py`, kept in the session scratchpad.

| # | Safeguard | Sabotage | Run | Result and failing test |
|---|---|---|---|---|
| L1 | W4-03: snapshot used only at the store's current version | version comparison removed | local | **caught**: `menu-full-config.test.ts` "item options snapshot: single flight, version memo, reload on change, copies, kill switch, no migration" |
| L2 | W5-02: a shared part expires at its next start/end | `nextBoundary` always null | local | **caught**: `featured-offers.cache.test.ts` "featured offers shared part: expires at its boundary, ..." |
| L3 | B-04: concurrent calls join an in-flight pair | flight lookup disabled | local | **caught**: `matrixBatching.test.ts` "concurrent lists from one cell share pairs already in flight", "budget: returns at the budget; ..." |
| L4 | B-04: at most `MAPBOX_MATRIX_MAX_CONCURRENCY` batches in flight | default raised to 64 | local | **caught**: `matrixBatching.test.ts` "runs at most MAPBOX_MATRIX_MAX_CONCURRENCY batches at once (default 4)" |
| 1 | W4-03: flash-sale use is per customer | customer id → `null` | 52057902320 | **not caught**: green (76 pass, 1 skip); the guard `menu-full-config.pg.test.ts` skips in CI |
| 2 | W5-02: first-order free delivery is per customer | eligibility check removed | 52057943399 | **not caught**: green; the guard `featured-offers.pg.test.ts` skips in CI |
| 3 | W5-02: coupon usage limit re-checked per request | recheck skipped | 52057979565 | **not caught**: green; same reason |
| 4 | W5-02: keys carry the version | version → `0` in the merchant banner key | 52058020143 | **not caught**: green; same reason |
| 5 | W5-03: key carries each store's menu version | `@version` dropped | 52058068011 | **caught**: "menu writes move the version and show on the next request; other stores do not reload" (a renamed category kept its old name) |
| 6 | W5-03: candidates read nearest first | `ORDER BY s.id` | 52058253417 | **caught**: "more than 80 grocery stores in range: the nearest are read" |
| 7 | W5-03: air gate per request, outside the shared entry | gate → `1e9` km | 52058280000 | **caught** (3): "shared answers equal the direct build and keep the chip rules", "locations with the same qualifying stores share one entry", "menu writes move the version ..." |
| 8 | B-04: Matrix only for gated rows | old order (road for every row, then gate) | 52058308586 | **caught** (6): "Matrix is asked only for rows that pass the type and air-radius gates" (`actual: 7, expected: 3`), "concurrent lists from one cell ask each pair once" (7 vs 3), "provider error / hang / partial: the list answers with air km for every row", "Redis configured but refusing connections changes nothing" |
| 9 | B-04: the flat endpoint asks Matrix nothing | `distanceMode: "road"` | 52058339071 | **caught**: "food rails: meals-under asks nothing; grouped rails ask only for the stores they show" (`actual: 7, expected: 0`) |
| 10 | Rank 13: at most 24 ids | cap → 10,000 | 52058375708, then 52059675359 | first **not caught** (only the skipped real-PostgreSQL suite guarded it). After the database-free `discovery-batch-input.test.ts` (`27743249`): **caught**, "rank 13 route: more than MENU_FULL_CONFIG_BATCH_MAX distinct ids, or none, is a 400" (`actual: 200, expected: 400`) |
| 11 | Rank 14: a repeated type is a 400 | check removed | 52058414779, then 52059722224 | first **not caught**; after `27743249`: **caught** (2), "rank 14 types: a repeated, unknown or malformed entry, a bad limit or an empty list is refused", "rank 14 route: every refused input is a 400 with the reason" |
| 12 | Switch: item options commission defaults to the display resolver | default → `menu` | 52076468741 | **caught** (4): `menu-full-config-commission.test.ts` "MENU_FULL_CONFIG_COMMISSION=undefined / \"\" / \"authoritative\" / \"MENU-ish\": the display resolver, as before" |
| 13 | Switch: no sharing while `offer_config_versions.enabled` is false | reader ignores `enabled` | 52076519091 | **caught**: `featured-offers.cache.test.ts` "featured offers version: single flight, memo window, kill switch, missing table, errors" ("switched off: nothing shared") |
| 14 | Switch: grocery candidates use the previous read by default | default → nearest first | 52076557662 | **caught**: `groceryHomeMenuCategories.pg.test.ts` "candidate read: the previous unordered read by default, nearest first only with GROCERY_CATEGORIES_NEAREST_FIRST=true" ("default: no distance order") |

**Not caught in CI (cases 1-4).** The W4-03 and W5-02 real-PostgreSQL suites skip in CI, because the frozen CI
baseline lacks their tables. Both suites passed locally before Docker went down (6/6 and 8/8).

**CI-B1: what existing migrations can add.**
- *Rule:* the coordinator ran a read-only catalog of production for these objects (structure only, kept out of the
  repository). The rule for the CI schema is that it comes from version-controlled sources only, and no further
  production-derived schema goes into the repository.
- *Item options tables:*
  - `merchant_menu_item_customizations`: the definition in `0010_merchant_domain_complete.sql` matches production
    column for column (names, types, nullability, defaults), with the same primary key, unique key, cascading
    foreign key and indexes.
  - `merchant_menu_item_addons`: 0010, then 0237 and 0603, match production. The one exception is production's
    non-negative price check, which comes from 0120.
  - `merchant_menu_item_variants`: production's table has an older shape than 0010's. It has three more columns
    (`item_id`, and `price_mode` and `image_url` from 0103), its `variant_id`, `menu_item_id` and `variant_price`
    are nullable, and `variant_id` has no unique key. 0010 (then 0237, 0238, 0603) would give a stricter table.
    Neither the code nor the test reads the columns that differ.
  - **0010 cannot run on the CI baseline.** It indexes `merchant_parents.status`, a column production does not have.
    Experiment run 52086568123 (throwaway branch, deleted) stops in "Load schema" with
    `ERROR: column "status" does not exist`.
  - No other migration creates `merchant_menu_item_variants`:
    - 0103, 0115 and 0119 only alter it, so they fail while it is missing. 0115 also creates the other two tables,
      but for that reason it cannot run either.
    - The copies of 0010 in the dashboard, cxsite and partnersite folders are identical.
    - `dashboard/schema.sql` and `partnersite/drizzle/schema.sql` are not migrations, and their headers say they are
      not meant to be run. They define the variants table as 0010 does.
    - 0120 cannot run either: it alters `merchant_menu_combos`, which CI does not have.
  - The suite stays skipped. This is owner question **CI-B1a** (§9).
- *Featured offers tables:*
  - No migration in any folder creates `states`, `regions`, `districts`, `divisions`, `post_offices` or `pincodes`
    (an India Post import).
  - `pincode_post_offices` and the `geo_pricing_level` type are created only by dashboard 0170, which assumes those
    six tables exist. `billing_discounts` is created only by dashboard 0160.
  - The suite stays skipped. This is owner question **CI-B1b** (§9).
- *No CI tooling change was needed,* because nothing could be added. The baseline loader still reads
  `backend/drizzle` only.
- *What stays unproven in CI:*
  - sabotage cases 1-4;
  - the new 0667 switch test, which also guards the trigger's `AND v.enabled` condition.
  - Their only evidence is local runs from before Docker went down; the switch test has not run anywhere.
  - **The 0667 switch must not be turned on in production until the featured offers suite, with its switch test and
    sabotage cases 2-4, has run in CI.**

**Final verification.** The branch head after the rebase onto `main` (`a1f25777`) and the kill-switch commit
(`b6b4246f`):
- `pg-integration` runs both phases (tests on the current production schema, then the pending migrations applied,
  rolled back and re-applied, then the tests again). `integration` and the PR checks (`ci`, `backend`) also run.
  - On `b6b4246f`, `pg-integration` 52076412620 was green in every step:
    - current production schema: 34 pass, 3 skipped (of 37); worker outbox 25/25; outbox relay 3/3;
    - pending migrations (0661, 0662, 0663, 0666, 0667) applied, each rolled back, re-applied;
    - after the pending migrations: 89 pass, 1 skipped (of 90). The skip is the grocery Redis case, because CI has
      no `REDIS_INTEGRATION_URL`. The item options and featured offers real-PostgreSQL suites skip at suite level
      and name their missing tables;
    - worker outbox after the migrations 6/6; price and business-time units 200/200 in each of three server
      zones; backend cache units 51/51.
  - `integration` 52076424812 was green on the same commit.
  - Runs on the pull request head are listed in the pull request description.
- Locally, under the shared heavy lock and with no database: full backend `tsc --noEmit` exit 0; 11/11 unit tests
  pass (commission switch 7, featured-offers cache 2, item options snapshot 2). The changed test files also typecheck,
  with a temporary config, because `tsconfig.json` excludes tests.

Tests also failed on code that was wrong during development, before it was fixed:
- the W5-02 unit test caught a double load of a value past its boundary;
- `tsc` caught a nullable `name` on platform banners;
- the first CI run (51981141702) caught a fake Matrix provider whose "hang" held no event-loop handle, which
  Node 22 ends early. The two real-PostgreSQL suites whose tables the CI baseline lacks now skip and name every
  missing table, instead of failing in `before()` (`3b52b6a9`).


## 8. CI and register

**CI wiring (`pg-integration.yml`).** This edit was made at the coordinator's request. The shared rules otherwise
leave workflows to the coordinator.

- Added to "Tests after the pending migrations": the four real-PostgreSQL files
  `merchants/menu-full-config.pg.test.ts`, `merchants/groceryHomeMenuCategories.pg.test.ts`,
  `merchants/merchant-list-matrix.pg.test.ts` and `offers/featured-offers.pg.test.ts`.
- Also added to that step, because no other CI step runs backend unit tests: the database-free unit files
  `merchants/menu-full-config.test.ts`, `offers/featured-offers.cache.test.ts` and
  `distance/matrixBatching.test.ts`, then `merchants/discovery-batch-input.test.ts` (`27743249`) and
  `merchants/menu-full-config-commission.test.ts` (`b6b4246f`).
- Path filters: grocery categories, the list Matrix test, `offers/featured-offers*`, `offers/offers.routes.ts`,
  `distance/distance.service.ts`, `distance/matrixBatching*` and `merchants/discovery-batch-input*`.
- `pending-migrations.txt`: `0666_store_menu_config_versions.sql` and `0667_offer_config_versions.sql`. CI applies
  each one, rolls it back, re-applies it, and applies it again to check that it is idempotent.
- Redis-backed cases skip in CI because there is no `REDIS_INTEGRATION_URL`. Locally they passed against Redis on
  127.0.0.1:6380.
- The workflow runs on pull requests (with path filters), on pushes to `main`, and on `workflow_dispatch`. A pushed
  branch alone does not start it.

**Production migrations:** 0666 and 0667 are not applied in production. 0661-0663 (from #376) are not applied
either; 0664 and 0665 are. The code works without 0666 and 0667: with no version table, nothing is shared. 0667
also changes nothing after it is applied until its switch is turned on. Both are independent of 0661-0663.

**Proposed task-register rows:**

| Id | Task | Status | Evidence / next step |
|---|---|---|---|
| W4-03 | Item options snapshot (0666) | implemented; tested locally; in CI the migration cycle and unit tests pass, but the real-PostgreSQL suite skips (the baseline lacks 3 tables) | §1, §7; production needs 0666 (approval); CI evidence needs CI-B1 |
| W5-02 | Featured offers shared parts (0667) | implemented; tested locally before the switch; in CI the migration cycle and unit tests pass, but the real-PostgreSQL suite skips (the baseline lacks 10 tables) | §2, §7; production needs 0667 (approval), then the switch (owner); CI evidence needs CI-B1 |
| W5-03 | Grocery chips per store set and version | implemented; tested locally and in CI (without Redis); 3 sabotages caught in CI | §3, §7; needs the amended 0666 |
| B-04 | Matrix only for gated rows (rank 7) | implemented; tested locally and in CI (route 7/7, unit 9/9); before/after elements measured in CI | §4, §7 |
| R-13 | Batch item options route | backend done | customer app adoption: new row FE-R13 |
| R-14 | Batch featured route | backend done | customer app adoption: new row FE-R14 |
| FE-R13 (new) | Customer app: use `/menu/full-configs` for the eager rows and queue flushes | not started | §5.1 |
| FE-R14 (new) | Customer app: one `/featured/batch` call in `FeaturedOffersPrefetch` | not started | §5.2 |
| R-5 | Full list result cache | not started (deliberately) | §5.3; needs a store-status version table first (new row R-5a) |
| R-5a (new) | Store-status version table (as 0666, for `merchant_stores` visibility and status columns) | not started | prerequisite for R-5 |
| W14-01 | Query plans, synthetic catalogue | done locally (no index justified) | §6 |
| W14-02 (new) | `search_dishes_nearby`: trigram prefilter before `similarity()` (function rewrite and parity tests) | not started | §6: 204 ms at 18,000 items in the box; about 4 ms at production size |
| CI-B1 (new) | CI baseline: add the item options, geography and coupon tables (§7) from existing migrations, after a read-only production catalog check | done: the catalog was compared; no existing migration can add these tables (§7) | §7; W4-03 and W5-02 still have no real-PostgreSQL CI evidence; sabotages 1-4 are not caught in CI |
| CI-B1a (new) | Item options tables in CI from the three `CREATE TABLE` blocks of 0010, copied verbatim | owner question Q7 | then unskip `menu-full-config.pg.test.ts` and re-run sabotage case 1 |
| CI-B1b (new) | India Post geography tables in CI from a test-only definition | owner question Q8 | then compare and add the existing migrations for the other objects (dashboard 0160 and 0170, backend 0187, 0193 and 0496), unskip `featured-offers.pg.test.ts`, re-run sabotage cases 2-4 and the 0667 switch test |
| W14-03 (new) | Cold commission resolution: 3 statements per store on items-under-price | not started (billing/commission owners) | §6 |


## 9. Questions and limitations

**Questions** (current behaviour is kept until each is answered):
1. **Rails radius.** "Meals under X" and its rails do not apply the per-store `delivery_radius_km` air gate that
   the lists use. This predates this work and is kept as it is. Is it intended?
2. **Item options commission.** Should the item options sheet price with the same commission the menu uses? Today
   it uses the display resolver, which can lag a commission change for a short time, so the sheet and the menu can
   briefly show different prices for the same item. If yes, set `MENU_FULL_CONFIG_COMMISSION=menu`. Until then the
   default keeps today's behaviour.
3. **0667 writer queueing.** Turning the 0667 switch on makes offer, coupon and binding writers (admin, partner
   site, offer lifecycle job) wait for each other until each commits. A writer with a short lock timeout can then
   fail, and two writers can rarely deadlock (PostgreSQL aborts one). Order and payment paths are not affected. Is
   that acceptable, so the switch can be turned on after 0667 is applied? Or should the version be split per table
   first? Until then the switch stays off and nothing changes.
4. **B-04 latency.** The media statement now runs before Matrix (one pool round trip in series), in exchange for
   fewer paid Matrix elements. Is this acceptable?
5. **Featured batch failures.** In `/featured/batch`, a type that fails is listed in `failed` and the other types
   still answer; the single route would have returned a 5xx. Is that the wanted contract?
6. **Grocery chips with more than 80 grocery stores.** Today the chips read any 80 grocery stores, so with more
   than 80 on the platform, nearby stores can be left out of the chips. Should they read the 80 nearest instead?
   If yes, set `GROCERY_CATEGORIES_NEAREST_FIRST=true`. Up to 80 stores the answer is the same either way.
7. **CI-B1a, item options tables in CI.** The migration that creates the three item options tables (0010) also
   indexes a column production does not have, so CI cannot run it. May CI create these three tables from 0010's own
   `CREATE TABLE` blocks, copied verbatim into a test-only file? The e2e fixture on `ci/wave3-test-infra` already does
   this, and the source is the migration, not production. Without this, the W4-03 database tests do not run in CI.
8. **CI-B1b, geography tables in CI.** May CI define the India Post geography tables (states, regions, districts,
   divisions, post_offices, pincodes) with a test-only definition, since no migration creates them? Without this,
   the home offers database tests do not run in CI, and the 0667 switch should stay off in production.

**Limitations:**
- **Performance numbers are local.** No production numbers exist. The B-04 element counts were measured in CI.
- **Not run in CI:** the W4-03 and W5-02 real-PostgreSQL suites, sabotage cases 1-4 and the 0667 switch test (§7,
  Q7, Q8). Do not turn the 0667 switch on in production until they have run.
- **Docker Desktop went down** after the W14-01 "before" run. Because of that:
  - the sabotage runs whose guard is a real-PostgreSQL test were run in CI instead (§7). Four of them (W4-03, W5-02)
    are guarded by suites that CI cannot run yet (CI-B1a, CI-B1b);
  - the new 0667 switch test in `featured-offers.pg.test.ts` has not run anywhere. The migration itself is applied,
    rolled back and re-applied in CI;
  - the B-04 "before" counts for the food list, the concurrent lists and the flat endpoint were measured in CI.
    The grocery and rails counts still come from code inspection;
  - no "after" query-plan run was made (no index was proposed, so none was needed).
- In an earlier session, a narrow `tsc` was started while the host had about 0.8 GB free, against the memory
  throttle. All later type checks ran under the shared lock.

## 10. Kill switches and defaults

Every switch below defaults to the behaviour on `main` (or to "nothing shared"), so this branch can be deployed
before its migrations, and 0667 can be applied before anyone decides on Q3.

| Switch | Where | Default | Effect when changed |
|---|---|---|---|
| `MENU_FULL_CONFIG_COMMISSION` | backend env | `display` (previous behaviour) | `menu`: item options use the menu's own commission (Q2) |
| `offer_config_versions.enabled` | database row, scope `featured` (0667) | `false`: triggers record nothing, take no lock, nothing shared | `true`: offer writes move the version (writers queue, Q3) and the carousel shares its location parts. Not before the featured offers suite has run in CI (Q8) |
| `GROCERY_CATEGORIES_NEAREST_FIRST` | backend env | off (previous candidate read) | `true`: the nearest 80 grocery stores are read (Q6) |
| `MENU_FULL_CONFIG_CACHE` | backend env | on (shared only with 0666) | `off`: each request loads its own item |
| `MENU_FULL_CONFIG_REDIS` | backend env | off | `true` with `REDIS_CACHE_ENABLED`: Redis L2 |
| `FEATURED_OFFERS_CACHE` | backend env | on (shared only with 0667 and its switch on) | `off`: every request builds the carousel from the database |
| `FEATURED_OFFERS_REDIS` | backend env | off | `true` with `REDIS_CACHE_ENABLED`: Redis L2 |
| `GROCERY_CATEGORIES_CACHE` | backend env | on (shared only with 0666) | `off`: nothing shared |
| `GROCERY_CATEGORIES_REDIS` | backend env | off | `true` with `REDIS_CACHE_ENABLED`: Redis L2 |
| `MAPBOX_MATRIX_MAX_CONCURRENCY` | backend env | 4 (range 1-16) | Matrix batches in flight at a time |

Migrations: `0666_store_menu_config_versions.sql` and `0667_offer_config_versions.sql`, each with a `_rollback.sql`.
Both are listed in `backend/test-support/pg-ci/pending-migrations.txt` and are idempotent. Each one:
- resets `lock_timeout` and `statement_timeout` at the end;
- enables RLS on its new table, and revokes table access from anon and authenticated;
- revokes EXECUTE on its new functions from PUBLIC, anon and authenticated.

The 0666 per-store version row makes menu writes to the same store queue behind each other while a writer's
transaction is open. That is the same pattern as 0662 (on `main`), so 0666 has no separate database switch. Its
backend switches are `MENU_FULL_CONFIG_CACHE` and `GROCERY_CATEGORIES_CACHE`.
