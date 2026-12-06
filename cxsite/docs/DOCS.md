# Project Documentation (Single Doc)

All feature/API docs live in this file. Add new sections below; do not create a new .md file until this file reaches 5000 lines.

---

# 1. Brand directory (removed)

The customer-site brand directory is removed. Do not restore it.

Removed surface:

- Category sections on location pages: Food Delivery Brands, Fashion Brands, Pharma & Health Brands, Electronics & Tech Brands, Explore More Brands, including “No brands available in this location” and “Coming Soon” empty states.
- `components/home/BrandSections.tsx`, `components/home/BrandsByLocationView.tsx`, `components/brand/BrandNotFound404.tsx`
- `app/brand/[id]`, `GET /api/brands`, `GET /api/brands/[parent_merchant_id]`

Location URLs (`/{city}/{area}` and `/india/{city}/{area}/All`) still sync the header location via `LocationFromUrlSync`. They render the same landing sections as home (`LandingHero`, `LandingFoodPromise`, `LandingAppShowcase`). Store discovery stays on `/india/All/Stores` and `/order`.

---

# 2. Location Search – Documentation

This section describes **location search** behaviour: manual address search, worldwide results, and how the UI works.

## Overview

Users can set their delivery/location in two ways:

1. **Auto-detect** – Browser geolocation + reverse geocoding to show address.
2. **Manual search** – Type any address; results come from both **local service points** (Supabase) and **worldwide geocoding** (Nominatim/OpenStreetMap).

Manual search now returns results for **any address worldwide** (e.g. "gaya", "Mumbai", "London"), not only pre-stored service points.

## Behaviour

### Manual search flow

1. User focuses the location input (or types in it).
2. `LocationPopup` opens and shows:
   - **Auto-detect current location** (with map pin).
   - **Popular localities** (from `/api/locations/popular`) when the input is empty.
   - **Live search results** when the user types (debounced ~300ms).

3. Search request goes to:
   ```
   GET /api/locations/search?q={query}&limit=15
   ```

4. Backend:
   - Queries **Supabase** `service_points` (active only) by `name` / `city` (ilike).
   - In parallel calls **Nominatim** (OpenStreetMap) for worldwide geocoding.
   - Merges both, dedupes by `location_name` + `city`, and returns a single list.

5. Each result has:
   - `id` (number; negative for Nominatim to avoid clashes with DB IDs)
   - `location_name` (display name)
   - `city`
   - `latitude`, `longitude`

6. User selects a result → display text and `localStorage` are updated; popup closes.

### Auto-detect flow

- Uses browser `geolocation` and then:
  ```
  GET /api/locations/reverse-geocode?lat={lat}&lon={lon}&nocache=1
  ```
- Response `displayName` is shown as the location and can be stored.

## API: Worldwide search

**Endpoint:** `GET /api/locations/search`

| Query param | Type   | Description                    |
|------------|--------|--------------------------------|
| `q`        | string | Search query (trimmed, length-capped) |
| `limit`    | number | Max results (default 15, max 20)      |

**Response:** JSON array of:

```ts
{
  id: number
  location_name: string
  city: string
  latitude: number
  longitude: number
}
```

**Implementation details:**

- **Local:** Supabase `service_points` with `is_active = true`, `name` / `city` ilike match.
- **Worldwide:** Nominatim `https://nominatim.openstreetmap.org/search` with:
  - `format=json`, `addressdetails=1`, `limit`
  - Required `User-Agent` header (e.g. `GatiMitraLocationSearch/1.0`).
- Results are merged: local first, then Nominatim; duplicates (same `location_name` + `city`) are skipped.
- Final list is limited by `limit`.

## UI components (location)

- **Header** – Uses `LocationPopup` with `searchQuery={locationSearchQuery}` and `onSelectLocation` to update the displayed location and close the popup.
- **LocationPopup** (`components/location-search/LocationPopup.tsx`) – Renders:
  - Auto-detect option
  - Popular localities (when no query)
  - "Search results" section with "No locations found" when the list is empty, or a list of clickable results (map pin + `location_name`, `city`).
- **LocationSearchBar** – Can also use `LocationPopup` for a standalone location search bar.

## Files touched (location)

| Path | Role |
|------|------|
| `app/api/locations/search/route.ts` | Search API: Supabase + Nominatim merge, response shape |
| `components/location-search/LocationPopup.tsx` | Popup UI, calls `/api/locations/search` for live results |
| `components/layout/Header.tsx` | Wires location state and `LocationPopup` |

## Summary (location)

- **Manual location search** uses both **local service points** and **Nominatim** so users get results for any address worldwide.
- Same response shape and same popup UI; no extra config or API key for Nominatim (respect its usage policy and rate limits).

---

# 3. Search Bar (Global Search) – Documentation

This section describes the **global search bar** on the homepage: score-based suggestions (dishes + restaurants) and the suggestions modal behaviour.

## Overview

The main search bar (next to the location input) is a **global search** that returns:

- **Dishes** – From `menu_items` (item name, category, category_item).
- **Restaurants** – From `restaurants` (restaurant name, address).

Results are **score-based** (relevance) and shown in a **suggestions modal** below the search bar. The **search bar's style does not change** when the modal is open.

## User flow

1. User types in the search input (e.g. "coffee", "biryani").
2. Input is **debounced** (~300ms); then:
   ```
   GET /api/search?q={encodedQuery}
   ```
3. A **suggestions modal** appears below the search bar with:
   - **Header:** "Results for 'query'" and "X found".
   - **List:** Dishes and restaurants in one scrollable list (no separate section headers).
4. Each row:
   - **Circular thumbnail** (dish/restaurant image or fallback icon).
   - **Line 1 (bold):** Dish name or restaurant name.
   - **Line 2 (muted):** Secondary info with ` • ` separator (e.g. restaurant name, category, price for dishes; address or "View menu" for restaurants).
5. Clicking a row:
   - **Dish** → `/order?restaurant={restaurant_id}` and modal closes.
   - **Restaurant** → `/restaurant/{restaurant_id}` and modal closes.
6. Modal closes when user clicks **outside** the search bar or the modal (no overlap; small gap between bar and modal). Search bar styling stays the same when modal is open.

## API: Global search

**Endpoint:** `GET /api/search`

| Query param | Type   | Description        |
|------------|--------|--------------------|
| `q`        | string | Search query (required, trimmed) |

**Response:** JSON array of mixed items. Each item has `type` and `score`:

**Dish (`type: 'dish'`):**

```ts
{
  type: 'dish'
  id: number
  item_name: string
  category: string
  category_item: string
  restaurant_id: number
  price?: number
  image_url?: string
  score: number  // 100 | 80 | 60 | 40
}
```

**Restaurant (`type: 'restaurant'`):**

```ts
{
  type: 'restaurant'
  restaurant_id: string
  restaurant_name: string
  image_url?: string
  address?: string
  score: number
}
```

**Scoring (relevance):**

- **100** – Exact match (query equals field).
- **80** – Field starts with query.
- **60** – Field contains query.
- **40** – Fallback when matched via DB but no stronger rule.

Dishes: score = max of scores from `item_name`, `category`, `category_item`.  
Restaurants: score from `restaurant_name` or `address`.  
Results are **sorted by score descending**. Limits: up to 20 dishes, 10 restaurants, then combined and re-sorted.

## Suggestions modal (UI)

- **Position:** Fixed; placed with `top: rect.bottom + 10` so there is a **10px gap** between the search bar and the modal (no overlap).
- **Search bar:** Always the same style (rounded, border) whether the modal is open or not; no conditional classes on the bar when results are shown.
- **Layout:** Magicpin-style:
  - Circular thumbnails.
  - Bold primary line (name).
  - Secondary line with ` • ` (e.g. "Restaurant • Category • ₹price" or address).
- **States:**
  - Loading: Spinner + "Searching for 'query'…".
  - Results: Scrollable list (max height ~440px).
  - No results: "No results for 'query'", "Try different keywords or check spelling", "Clear search" link.
- **Click outside:** Modal closes if click is outside both the search bar and the modal container (`searchRef` and `searchResultsRef`).

## Implementation details (search)

### Backend (`app/api/search/route.ts`)

- **Dishes:** Supabase `menu_items`, `is_active = true`, ilike on `item_name`, `category`, `category_item`; then score computed and top 20 taken.
- **Restaurants:** Supabase `restaurants`, ilike on `restaurant_name`; then score (and optional address); top 10.
- Both run in parallel (`Promise.all`). Query string is escaped for ilike (e.g. `%`, `_`).
- Combined list sorted by `score` desc and returned (no global limit beyond the per-type limits above).

### Frontend (`components/layout/Header.tsx`)

- **State:** `searchQuery`, `debouncedSearchQuery`, `searchResults`, `searchLoading`, `showSearchResults`, `searchDropdownRect`, `searchRef`, `searchResultsRef`.
- **Fetch:** On `debouncedSearchQuery` change, call `/api/search?q=...`; if response is an array and not `{ error }`, set `searchResults`; else set `[]`.
- **Dropdown position:** When `showSearchResults` and `searchQuery` are set, measure `searchRef` with `getBoundingClientRect()` and set `searchDropdownRect` with `top: rect.bottom + 10` so the modal sits 10px below the bar with no overlap.
- **Modal:** Renders only when `showSearchResults && searchQuery`. Splits `searchResults` into dishes and restaurants by `type`, then renders a single list (dishes first, then restaurants) with circular image, title, secondary line, and link.

## Files touched (search)

| Path | Role |
|------|------|
| `app/api/search/route.ts` | Global search API: dishes + restaurants, scoring, response shape |
| `components/layout/Header.tsx` | Search input, debounce, fetch, suggestions modal, positioning, click-outside, links |

## Summary (search)

- **Global search** returns **dishes** and **restaurants** with **score-based** relevance (exact > starts with > contains).
- **Suggestions modal** shows a single list with circular thumbs and two-line layout; **10px gap** below the search bar, **no overlap**; **search bar style unchanged** when modal is open.
- **Error handling:** API errors or non-array response → empty results, no crash.
- **Navigation:** Dish → order page for that restaurant; restaurant → restaurant page.

---

*End of doc. Add new sections above this line; keep a single DOCS.md until it reaches 5000 lines.*
