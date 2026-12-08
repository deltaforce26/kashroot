# SEO runbook — getting Kashroot into Google

What the web app exposes to crawlers, the two settings that name the public origin,
and the one-time Search Console steps. Companion to `deploy-runbook.md`.

> **What ranks, in one line:** the restaurant pages. `/r/<id>` renders without a
> profile (facts only — name, address, certifier, certificate validity — plus a
> "set your profile" call-to-action), so every listed restaurant is a real, indexable
> page. Everything else in the app is either a redirect (`/`) or `noindex` (the
> profile-dependent screens).

---

## What a crawler sees

| URL | Indexable? | Notes |
|---|---|---|
| `/` | **yes** | Anonymous visitors get the landing page: what the app does, a call-to-action into onboarding, and every city with a sample of restaurant links (from `GET /v1/directory`, facts only). Those links are how the `/r/<id>` pages get discovered. Visitors with a profile get the Home list at the same URL. `WebSite` JSON-LD on both. |
| `/r/<id>`, `/city/<slug>`, `/city/<slug>/<certifier>`, `/certifier/<slug>` | **yes** | **Prerendered at build time** (see below): real title, description, canonical, `og:*`, `<h1>` and content in the raw HTML. Unknown ids/slugs get a real **404** (`dist/404.html`, `noindex`). |
| `/r/<id>` (runtime) | **yes** | Profile-free facts page. `Restaurant` JSON-LD (name, address, geo, phone). No verdict, no cuisine claim, no rating markup — a certificate says "certified by X", never "is kosher"; the app reports facts, it never rules. |
| `/onboarding/*`, `/search`, `/saved*`, `/map`, `/profile`, `/filters` | `noindex` | Thin, profile-dependent, or legacy redirects. Also disallowed in `robots.txt`. |
| `/robots.txt` | static | Served by Vercel from `web/public/`. **Never** proxied to the API: if the API is asleep and `robots.txt` times out, Google pauses crawling the whole site. |
| `/sitemap.xml` | proxied | `web/vercel.json` rewrites it to `GET /v1/sitemap.xml` on the API, which lists `/` and every `/r/<id>` with `lastmod`. |

The language toggle is client-side state, not a URL, so there are no `hreflang`
alternates — one URL serves both languages, Hebrew first.

---

## Settings that name the public origin

Absolute URLs (sitemap entries, canonical, `og:url`) need to know the site's origin.
The public address is **`https://kashroot.app`**, and both settings are committed:

| Where | Key | Effect |
|---|---|---|
| Render (API) | `KASHROOT_PUBLIC_WEB_ORIGIN` | In `render.yaml`. Origin used in sitemap URLs. Without it the API falls back to `X-Forwarded-Host`, and only when that host ends in `.vercel.app` (anything else is client input and is ignored in favour of the API's own host, which would put `onrender.com` URLs in the sitemap). If the Render service was created before this line existed, add it in the dashboard by hand. |
| Vercel (web) | `VITE_SITE_ORIGIN` | In `web/.env.production`, so every `vite build` gets it, previews included. Adds the `Sitemap:` line to `robots.txt` and pins canonical/`og:url`. A preview pointing its canonical at the real site is intended; Vercel already `noindex`es preview URLs. |

Both name the **same** origin, without a trailing slash. If the domain ever changes,
change both files together — a canonical that is already indexed keeps competing with
the new domain until it is updated.

---

## One-time setup

1. **Domain.** Vercel → Project → Domains → add `kashroot.app` (and `www.kashroot.app`
   redirecting to it, so there is one canonical host). Add
   `https://kashroot.app/*` to the Google Maps browser key's referrer allowlist
   (`deploy-runbook.md` §3).
2. **Search Console.** https://search.google.com/search-console → Add property →
   **Domain** `kashroot.app`, verified with the DNS TXT record Google shows, added at
   the registrar. This covers http/https and www in one property. (Fallback: the
   URL-prefix property and the HTML-tag method — paste the
   `<meta name="google-site-verification" …>` tag into `web/index.html` `<head>` and
   redeploy.)
3. **Submit the sitemap.** Search Console → Sitemaps → `https://<origin>/sitemap.xml`.
   Before submitting, open it in a browser and confirm it lists restaurants; the
   first hit after idle pays the Render cold start (~50 s), which Google tolerates
   but the keep-warm pinger from `deploy-runbook.md` §5 makes unnecessary.
4. **Request indexing** for `/` and a handful of restaurant URLs via URL Inspection.
   This starts the first crawl days earlier than waiting for discovery.
5. **Bing** (optional, ~10 min): https://www.bing.com/webmasters can import the
   Search Console property in one click.

---

## Checks

```bash
curl -s https://<origin>/robots.txt
curl -s https://<origin>/sitemap.xml | head -20
# Prerendered: 200, the restaurant's own title/canonical/h1, no JS needed
curl -s -w '%{http_code}\n' https://<origin>/r/<id> | grep -oE '<title>[^<]*|rel="canonical" href="[^"]*"|<h1>[^<]*|^[0-9]{3}$'
# Unknown id: 404 + noindex (not the app shell with 200)
curl -s -o /dev/null -w '%{http_code}\n' https://<origin>/r/00000000-0000-0000-0000-000000000000
# SPA routes still 200
curl -s -o /dev/null -w '%{http_code}\n' https://<origin>/search
```

After the app boots, the runtime head (`src/seo/useDocumentHead.ts`) updates the same
tags in place. URL Inspection → "View crawled page" → "More info" confirms the
rendered `<head>`. Then
watch Search Console → Pages for the `/r/…` URLs to move from "Discovered" to
"Indexed"; expect days to a few weeks on a new domain.

---

## Known limits and the next steps that would move ranking

- **Prerendered pages are as fresh as the last deploy** — see the next section.
- **Restaurant titles are `<name>, <address>, <city> · Kashroot`** (city dropped
  when the address already ends in it; either part dropped when missing), the same at
  build time and after boot, so chain branches no longer share a title (0 duplicate
  titles across 662 restaurant pages, Dec 2026). Address spellings that differ from
  the city name (e.g. "פתח תקווה" vs "פתח תקוה") still repeat the city.
- **URLs are UUIDs.** `/r/<uuid>` works but `/r/<slug>` reads better in results.
  Needs a stored, unique slug per restaurant and a redirect from the UUID form.
- **Coverage is the moat, for search too.** Every restaurant added to the corpus is
  another indexable page.

---

## Build-time prerendering

`npm run build` (in `web/`) = `tsc` → `vite build` → `node scripts/prerender.mjs`.
The script reads `GET /v1/sitemap.xml`, fetches one `GET /v1/directory/cities/<slug>`
per city and one `GET /v1/directory/certifiers/<slug>` per certifier (any restaurant
those miss falls back to `GET /v1/restaurants/<id>`), and writes one HTML file per
sitemap URL — `dist/r/<id>.html`, `dist/city/<slug>.html`,
`dist/city/<slug>/<certifier>.html`, `dist/certifier/<slug>.html` — plus
`dist/404.html`. Templates live in `web/src/seo/prerender.ts` (unit-tested in
`src/test/prerender.test.tsx`) and reuse the runtime head builders, so the static and
live titles match. Each file is the built `index.html` with the route's head and a
plain facts-only body inside `#root`; React's `createRoot` replaces it on boot (no
hydration), so the app behaves exactly as before.

- **No certificate status in static HTML** — not in body, title, description, `og:*`
  or JSON-LD. The status slot reads "בודקים את סטטוס התעודה…" until the live app
  answers. A static page can be weeks old; doubt must never look like a match.
  The restaurant meta/`og:description` the app sets after boot is the *same*
  status-free text (`staticPage.restaurantDescription`), so a snippet Google takes
  from the rendered page cannot show a status either.
- **Non-ASCII slugs.** `slugify_city` falls back to Hebrew when a city has no English
  name; the sitemap percent-encodes it. The page is written under the *decoded*
  name (`dist/city/קרית-טבעון.html`), which is the file a static host looks up for
  the encoded request URL; the canonical is the sitemap's encoded path, unchanged.
  Segments that are empty, `.`/`..`, contain a separator or control character, or
  don't decode, fail the build.
- **Vercel routing** (`web/vercel.json`): `cleanUrls: true` serves `r/<id>.html` at
  `/r/<id>`; `trailingSlash: false` 308s `/r/<id>/` to the canonical form. The SPA
  catch-all excludes `/r/`, `/city/`, `/certifier/`, so a path there with no file gets
  `404.html` with status 404 (it still loads the app, so a person sees the page if
  the listing exists live). Removed listings return 404, not 410.
- **Fail-loud build.** If the API is unreachable after retries (5 attempts, 90 s
  timeout each, for Render cold starts), any sitemap entry can't be rendered, or the
  sitemap holds implausibly few entries (< 200 restaurants / 20 cities / 5
  certifiers; override with `PRERENDER_MIN_*`), the build fails and Vercel keeps the
  previous deployment. There is no "plain SPA" fallback on purpose: with the
  narrowed rewrite, a build without pages would 404 the whole catalogue.
  `PRERENDER_API_ORIGIN` points the script at another API.
- **PWA:** prerendered pages are excluded from the service-worker precache
  (`globIgnores` in `vite.config.ts`); an installed app navigates via `index.html`.

### Keeping pages fresh

A restaurant added after the last build 404s on a hard load (in-app navigation still
works) until the next deploy; a removed one keeps its stale page until then. Options,
not set up yet:

1. **Deploy hook on data change.** Vercel → Project → Settings → Git → Deploy Hooks →
   create one; call it (`curl -X POST <hook-url>`) after `kashroot seed-import --apply`
   or an admin publish. Keep the URL secret (env var on the API / admin side).
2. **Daily scheduled rebuild** as a safety net — e.g. a GitHub Actions `schedule:`
   workflow or a Render cron job that POSTs the same hook once a day.

