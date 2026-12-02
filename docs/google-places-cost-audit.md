# Google Places / Maps API cost audit

**Date:** 2026-12-02
**Status:** audit done. **Approved plan (2026-12-02), being implemented:** Fix 1 (revised),
open-now badge on tiles, Fixes 2–4, and the usage counter with per-`place_id` counts (§5).
Fix 5 and Redis are **not** in scope.
**Trigger:** monthly Google Maps Platform bill went from ~₪27 to ~₪68, reported as mostly
Place Photos (~$7 / 1,000 after the free tier). Goals: cut the bill and make it predictable.

## Agent handoff — read first

- **Decision taken after the audit (overrides the original Fix 1):** the user wants every
  grid tile to show an **"open now"** badge. That needs opening hours, and any hours field
  bills Place Details at the **Enterprise** tier. So tiles **keep** the full field mask
  (`photos,regularOpeningHours,currentOpeningHours`). Only the *photo-redirect* half of
  Fix 1 stays (see "Fix 1 (revised)").
- **Approved plan (Option A):** Fix 1 (revised) + open-now badge on tiles + Fixes 2–4 +
  the usage counter (§5), which also counts calls per `place_id`.
- **Deployment fact (from the user):** the production Render server **does not sleep**,
  even though `render.yaml` says `plan: free` with a spin-down comment. The in-process
  Places cache therefore survives between visits and is lost only on redeploy/restart.
  There is one `uvicorn` process, so one cache. **Redis is not needed** and is out of scope.
- **Cache TTL stays at 10 minutes for now.** Once the per-`place_id` counts show how often
  the same store is fetched within a day, the user decides whether to lengthen it. Open
  questions for that decision: Google's terms on caching Places content (only place IDs may
  be stored indefinitely, lat/lng up to 30 days; check the current Places Service Specific
  Terms), and the unpublished lifetime of the signed `photoUri`. Hours could take a longer
  TTL than photo URIs, because "open now" is computed locally from the cached weekly periods.
- **Longer term (Options B/C):** take open-now from Kashroot's own `opening_hours` table
  and drop the Enterprise call from tiles. That is data work. Hours may **not** be copied
  from Google (Places terms forbid storing Places content).
- **Google terms constraints:** place IDs may be stored indefinitely. Photo bytes, hours and
  other Places content must not be persisted. Short-lived in-process/Redis caching is fine.
  Photos must stay 302 redirects to Google's short-lived `photoUri`.
- Follow `CLAUDE.md` and `STANDARDS.md`: constants in `*_consts.py`, docstrings, unittest,
  ruff. Any new table needs Row-Level Security via `enable_rls_sql`. Latest migration is `0011`.

## Prices used (Google list prices; verify against the billing console)

| SKU | USD / 1,000 | Free / month |
|---|---|---|
| Place Details Photos (Photo Media) | 7 | 1,000 |
| Place Details Enterprise (any hours field) | 20 | 1,000 |
| Place Details Essentials IDs Only (`photos`, `id`, `name`) | 0 | unlimited |
| Place Details Essentials (e.g. `location`) | 5 | 10,000 |
| Text Search Pro | 32 | 5,000 |
| Geocoding | 5 | 10,000 |
| Dynamic Maps (Maps JS) | 7 | 10,000 |
| Autocomplete Requests (without a completed session) | 2.83 | 10,000 |

First check for the user: in Cloud Billing → Reports, group by SKU and see whether
"Place Details Enterprise" is a line next to "Place Details Photos".

## 1. Inventory of every Google call

| # | Location | API / SKU | Trigger | Requests |
|---|---|---|---|---|
| A | `app/services/places.py` `GooglePlacesClient.place_details` (~l.113). Field mask `PLACES_FIELD_MASK` in `app/services/places_consts.py:39` = `photos,regularOpeningHours,currentOpeningHours` | Place Details (New). **Enterprise** because of the hours fields | `GET /v1/restaurants/{id}/places` (`app/api/public_places.py:70`) | Detail page (`web/src/views/Restaurant.tsx`, `RestaurantPublic.tsx`): 1. Grid: 1 per tile within 200px of the viewport (`web/src/components/RestaurantCard.tsx:134`, hook `useTileRestaurantPlaces` in `web/src/hooks/useApi.ts`), about 8–12 per Home/search page plus more while scrolling |
| A′ | same client call, reached from `PlacesService.photo_redirect_uri` → `_get_details` (`places.py` ~l.259) | Place Details **Enterprise** | Every photo request whose cached Details (10-minute TTL) has expired. It only needs `photos[].name` but fetches hours too | +1 Enterprise call per cold photo request — **pure waste** |
| B | `places.py` `GooglePlacesClient.photo_uri` (~l.148), with `skipHttpRedirect=true` | **Place Details Photos** | `GET /v1/restaurants/{id}/photos/{index}?w=` (`public_places.py:92`), once per `<img>` | Tile: 1 at `w=680` (`TILE_PHOTO_WIDTH_PX`, `RestaurantCard.tsx:128`). Detail page: hero 1 at `w=800` plus gallery up to `MAX_PHOTOS = 10` (`places_consts.py:52`), loaded with `loading="lazy"` in a horizontal strip (`PlacesGallery.tsx`). The cache key includes width, so tile → detail bills photo 0 **twice** |
| C | `places.py` `GooglePlacesClient.search_text` (~l.181), called from `app/ingestion/places_resolve.py` (~l.250) | Text Search **Pro** (mask: id, displayName, location, businessStatus, formattedAddress) | Manual CLI `kashroot places-resolve` (`app/cli.py:208`) | Batch over restaurants that have `geo`. Skips already-resolved rows, but **the default dry run calls Google too**, so dry run + `--apply` pays twice (~1,300 calls for 657 rows). No per-user cost |
| D | `app/ingestion/geocode.py` `GoogleGeocoder.geocode` (~l.198) | Geocoding | CLI `kashroot geocode` | Batch only. Every response is cached in the `geocode_cache` table forever |
| E | `web/src/map/useGoogleMaps.ts:59,79` (`@googlemaps/js-api-loader`, libraries `maps` and `marker`) | Dynamic Maps | `web/src/views/MapView.tsx:224` | Once per page load that opens the map (module-level promise) |
| F | `useGoogleMaps.ts:233` `AutocompleteSuggestion.fetchAutocompleteSuggestions` | Autocomplete (New), with session token | `SearchBar.tsx:168`, `LocationSheet.tsx:117`. 250ms debounce | Free when the session ends in a selection, otherwise billed per request |
| G | `useGoogleMaps.ts:251` `place.fetchFields({fields:["location"]})` | Place Details Essentials | Selecting a suggestion; resets the token correctly | 1 per selection |
| H | `useGoogleMaps.ts:118` `geocodeAddress`, `:162` `reverseGeocodeArea` | Geocoding (client) | LocationSheet submit (`LocationSheet.tsx:137`); SearchBar reverse geocode once per GPS fix (`SearchBar.tsx:100`, WeakMap cache) | Low |

No Google calls happen during build or SSR (Vite SPA), and none from search, list, directory or
sitemap endpoints (`app/api/public.py` has no Places usage).

## 2. Waste checklist

| Check | Result |
|---|---|
| Photos for results never shown | Tiles use an IntersectionObserver ✅, but the `200px` look-ahead (`TILE_PREFETCH_MARGIN`) fetches tiles the user may scroll past. The gallery's `loading="lazy"` in a horizontal scroller may still load all 10 photos depending on the browser ⚠️ |
| Multiple photos per place | Tile: photo 0 only ✅. Detail page: up to 10 ⚠️ |
| Re-fetch on re-render or navigation | `useQuery` (`hooks/useApi.ts:42`) has stable deps and no loops ✅. Server cache `CACHE_TTL_SECONDS = 600`, in-process only (no Redis in `render.yaml`). The production server does not sleep (user-confirmed), so the cache lasts until redeploy; the 10-minute TTL is the limiting factor ⚠️ |
| Field masks | Present everywhere ✅. A′ asks for hours when only photo names are needed ⚠️ |
| Autocomplete session tokens | Used ✅. The token isn't reset when the user abandons a search, so those requests are billed per request (minor) ⚠️ |
| Server-side loops, build or SSR calls | Only the CLIs C and D, which are idempotent. The `places-resolve` dry run double-bills ⚠️ |
| Client-exposed key | Server key never bundled ✅. Browser key `VITE_GOOGLE_MAPS_BROWSER_KEY` is *documented* as referrer-restricted (`web/.env.example`, `docs/deploy-runbook.md:185`) but this can't be checked from code. **User must confirm in Cloud Console:** HTTP referrers = `kashroot.app/*` plus the Vercel domain; API restriction = Maps JavaScript, Places API (New), Geocoding. Server key: API restriction = Places API (New), Geocoding |

**Terms note, separate from cost:** `geocode_cache` and `Restaurant.geo` keep Geocoding results
(coordinates) indefinitely. Google's terms allow caching coordinates for up to 30 days. This
needs a separate product decision.

## 3. Proposed fixes, by estimated savings

### Fix 1 (revised) — photo redirect asks only for `photos`, not hours

*Original Fix 1 also switched tiles to photos-only. That part is **dropped**: tiles need hours
for the open-now badge.*

**Savings:** removes Enterprise calls caused by photo requests (A′). No change to photo count.

```diff
--- a/app/services/places_consts.py
 PLACES_FIELD_MASK = "photos,regularOpeningHours,currentOpeningHours"
+#: The photo redirect needs only photo names. "photos" alone is billed as Place Details
+#: Essentials (IDs Only), which has no charge; the hours fields are Enterprise.
+PLACES_PHOTOS_ONLY_FIELD_MASK = "photos"
 ...
 CACHE_KEY_DETAILS_TEMPLATE = f"{CACHE_KEY_PREFIX}:details:{{place_id}}"
+CACHE_KEY_DETAILS_PHOTOS_TEMPLATE = f"{CACHE_KEY_PREFIX}:details-photos:{{place_id}}"
```

```diff
--- a/app/services/places.py
-    def place_details(self, place_id: str) -> dict[str, Any]:
+    def place_details(self, place_id: str, field_mask: str = PLACES_FIELD_MASK) -> dict[str, Any]:
         ...
-            REQUEST_HEADER_FIELD_MASK: PLACES_FIELD_MASK,
+            REQUEST_HEADER_FIELD_MASK: field_mask,

     def photo_redirect_uri(self, place_id, index, width_px):
         ...
-        details = self._get_details(place_id)
+        details = self._get_details(place_id, photos_only=True)

-    def _get_details(self, place_id: str) -> dict[str, Any] | None:
-        cache_key = CACHE_KEY_DETAILS_TEMPLATE.format(place_id=place_id)
-        cached = self._cache.get(cache_key)
-        if cached is not None:
-            return cached
+    def _get_details(self, place_id: str, photos_only: bool = False) -> dict[str, Any] | None:
+        full_key = CACHE_KEY_DETAILS_TEMPLATE.format(place_id=place_id)
+        full = self._cache.get(full_key)
+        if full is not None:
+            return full  # a full response also answers a photos-only question
+        cache_key = (
+            CACHE_KEY_DETAILS_PHOTOS_TEMPLATE.format(place_id=place_id) if photos_only else full_key
+        )
+        if photos_only and (cached := self._cache.get(cache_key)) is not None:
+            return cached
         ...
-            details = self._client.place_details(place_id)
+            details = self._client.place_details(
+                place_id, PLACES_PHOTOS_ONLY_FIELD_MASK if photos_only else PLACES_FIELD_MASK
+            )
         ...
         self._cache.set(cache_key, details, CACHE_TTL_SECONDS)
```

The `PlacesClient` Protocol and the test fakes in `tests/test_places_service.py` need the new
`field_mask` parameter. Add a test that `photo_redirect_uri` on a cold cache sends the
`photos` mask, and that a cached full response is reused.

### Open-now badge on tiles (frontend only, follows the decision)

`GET /v1/restaurants/{id}/places` already returns `hours.open_now`. In `RestaurantGridCard`
(`web/src/components/RestaurantCard.tsx` ~l.200), read `places.data?.hours?.openNow` and render
the same `open-badge` markup that `RestaurantHero.tsx` uses. Show nothing when it is `null`.
Keep it visually apart from the verdict pill: Google hours are never kashrut evidence. The
grid uses the Google attribution already on the tile (`tile__credit`). No backend change and no
extra Google cost: tiles already make this Enterprise call today and discard the hours.

### Fix 2 — cap detail-page photos at 4 (was 10)

**Savings:** up to 60% of detail-page photo calls (worst case 10 → 4). The hero keeps photo 0;
the gallery keeps its attribution line (`Restaurant.tsx` ~l.296).

```diff
--- a/app/services/places_consts.py
-MAX_PHOTOS = 10
+MAX_PHOTOS = 4
```

### Fix 3 — tiles fetch only after 300ms on screen

**Savings:** an estimated 20–40% of tile photo calls **and** tile Enterprise Details calls (fast
scrolling and the 200px look-ahead). Trade-off: the photo and badge appear ~300ms after the tile.

```diff
--- a/web/src/components/RestaurantCard.tsx
-const TILE_PREFETCH_MARGIN = "200px 0px";
+const TILE_PREFETCH_MARGIN = "0px";
+/** A tile must stay on screen this long before it pays for Places data, so a fast fling past it costs nothing. */
+const TILE_DWELL_MS = 300;
 ...
-    const observer = new IntersectionObserver(
-      (entries) => {
-        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
-      },
-      { rootMargin: TILE_PREFETCH_MARGIN },
-    );
+    let timer: number | undefined;
+    const observer = new IntersectionObserver(
+      (entries) => {
+        window.clearTimeout(timer);
+        if (entries.some((entry) => entry.isIntersecting)) {
+          timer = window.setTimeout(() => setNear(true), TILE_DWELL_MS);
+        }
+      },
+      { rootMargin: TILE_PREFETCH_MARGIN },
+    );
     observer.observe(node);
-    return () => observer.disconnect();
+    return () => { window.clearTimeout(timer); observer.disconnect(); };
```

Update the tile tests that stub IntersectionObserver to advance fake timers.

### Fix 4 — one photo width everywhere

**Savings:** 1 photo call per tile → detail navigation (~15–25% of detail-page photo calls).
Google charges the same for any width.

```diff
--- a/web/src/components/RestaurantCard.tsx
-const TILE_PHOTO_WIDTH_PX = 680;
-function atTileWidth(url: string): string { ... }
 ...
-              src={atTileWidth(photo.url)}
+              src={photo.url}
```

### Fix 5 — small items (less than 5% each)

- **Autocomplete:** export `endAutocompleteSession()` (sets `sessionToken = null`) from
  `useGoogleMaps.ts`, and call it when `LocationSheet` closes or `SearchBar` loses focus without
  a selection.
- **`places-resolve` dry run:** make it free, reporting "would call API" for unresolved rows the
  way `geocode` already does.
- **Deferred:** raising `CACHE_TTL_SECONDS`. Decide after the per-`place_id` counts (§5) show
  how many calls a longer TTL would save; see the handoff section for the terms and `photoUri`
  questions. Redis is not needed while there is a single, always-on process.

### Hard ceiling (no code; user action)

In Cloud Console → Places API (New) → Quotas, set daily caps on Photo Media and Place Details
requests, and add a Billing budget alert. That is the only guaranteed limit on the bill.

### Combined estimate

About 55–70% fewer photo calls; the shekel saving is larger because of the 1,000 free photos a
month. With the open-now decision, tile Enterprise calls fall only through Fix 3 (~20–40%), and
A′ is eliminated. Estimated Enterprise cost ≈ (tile views + detail views − 1,000) / 1,000 × $20.

## 4. Open-now options (from the follow-up discussion)

- **A (recommended now):** Google hours on tiles, keep the Enterprise call. Cost = status quo
  for tiles, minus A′ and the Fix 3 reduction.
- **B (long term):** Kashroot's own hours. `opening_hours` table exists
  (`app/models/restaurant.py:159`, with Shabbat/chag rule types), Fit Score has an `open_now`
  component (`app/match/fit.py`), but **only 1 of 657 seed rows has `opening_hours_he`** and
  `is_open_now` is hard-coded to `None` (`app/services/matching.py:118`). Sources: restaurant
  websites, owner portal, moderators — never Google. Then tiles drop the Enterprise call and get
  correct chag / erev chag handling, which Google usually lacks.
- **C:** own hours where present, Google otherwise. A gradual move from A to B.

## 5. Usage logging and forecast (proposed)

Count every billable call where it is made, so none is missed. Persist the counts so they
survive redeploys and restarts.

- **Migration `alembic/versions/0012_places_usage_daily.py`:** table
  `places_usage_daily(day date, sku text, place_id text, count int, PRIMARY KEY (day, sku, place_id))`,
  plus `op.execute(enable_rls_sql("places_usage_daily"))`. `place_id` is `''` for calls with no
  place (Text Search, Geocoding). Storing place IDs is allowed by Google's terms. Per-place rows
  let the CLI report the repeat rate: calls that a longer cache TTL would have avoided.
- **`app/services/places_usage.py`:**
  ```python
  def record(sku: str) -> None:
      """Count one billable Google call. Fail-open: a counting error never blocks the request."""
      logger.info(LOG_PLACES_CALL, sku)  # "google_api_call sku=%s", greppable in Render logs
      try:
          with session_scope() as s:  # app.db.session
              s.execute(text(UPSERT_SQL), {"day": today_il(), "sku": sku})
              # INSERT ... ON CONFLICT (day, sku) DO UPDATE SET count = places_usage_daily.count + 1
      except Exception:  # noqa: BLE001 - counting must never break enrichment
          logger.warning(LOG_PLACES_USAGE_WRITE_FAILED, sku)
  ```
- **Hooks**, called after each successful response:
  - `GooglePlacesClient.place_details` → `"details_enterprise"` or `"details_ids_only"` (by mask)
  - `GooglePlacesClient.photo_uri` → `"place_photo"`
  - `GooglePlacesClient.search_text` → `"text_search_pro"`
  - `GoogleGeocoder.geocode` → `"geocoding"`
- **`app/services/places_usage_consts.py`:** `{sku: (usd_per_1000, free_per_month)}` from the
  price table above.
- **CLI `kashroot places-usage [--month YYYY-MM]`:** daily counts per SKU, month-to-date totals,
  straight-line projection to month end, cost per SKU =
  `max(0, projected − free) / 1000 × price`, and the total. Also, per SKU, distinct places per
  day and "calls a once-per-day cache would have avoided" (calls − distinct places per day).
- **Tests (unittest):** forecast maths; each client method records exactly once (via
  `httpx.MockTransport`, no real network); a failed write does not raise.
- **Client-side calls** (Maps JS, Autocomplete, browser Geocoding) are not counted server-side.
  They are small; see Cloud Console → APIs & Services → Metrics.
