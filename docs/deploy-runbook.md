# Deploy runbook — hosted MVP

Getting Kashroot onto a public URL: the FastAPI service on **Render**, the consumer PWA
on **Vercel**, both pointed at the existing **Supabase** database.

The moderation console (`admin/`) is deliberately **not** deployed. Its auth is still
bearer tokens in `sessionStorage` (NOTES.md), which is not fit for a public origin.

> **Architecture constraint that drives all of this:** the API mounts **no CORS
> middleware**, on purpose (`app/main.py`). The browser therefore must never call the
> API cross-origin. Vercel reverse-proxies `/v1/*` and `/api/*` through to Render, so
> every request the browser makes is same-origin. Do not "fix" a failing request by
> adding CORS — fix the rewrite.

---

## Order matters

Migrations first, then the API, then the web app. Deploying code whose models are ahead
of the database is the failure this ordering avoids — and on the free tier nothing runs
migrations for you (see "Free tier" below).

---

## 1. Database — already done, verify only

The Supabase project is populated and current. Confirm before deploying:

```powershell
.venv\Scripts\python.exe -m app.cli db-check
```

Expect `alembic revision 0015_google_accounts`, `postgis 3.3.7` and
`row-level security ... all protected`. An unprotected table fails the check: on
Supabase it is readable and writable by anyone with the project URL (see
`docs/supabase-runbook.md`).

If a future change adds a migration, run it **from your machine, before pushing**, with
the **session pooler** URL (port 5432):

```powershell
$env:KASHROOT_DATABASE_URL="postgresql+psycopg://postgres.<ref>:<pw>@aws-1-eu-west-1.pooler.supabase.com:5432/postgres"
.venv\Scripts\python.exe -m alembic upgrade head
```

DDL needs one stable session, which the transaction pooler cannot give it.

### Business place ids for Places enrichment

Run `kashroot places-resolve --apply` once after each `kashroot geocode --apply` run.
`geocode` fills `google_place_id` from the legacy Geocoding API's
`"{address}, {city}"` query, which resolves the *street address's* place id, not the
business's — so `PlacesService.enrichment` (photos/hours) came back empty for almost
every restaurant. `places-resolve` fills the separate `google_business_place_id`
column via one Places (New) Text Search call per unresolved restaurant (name +
address + city, hard-restricted to a 1 km box around its geocoded point, up to 10
candidates, accepted within 150m of that point), and
`/v1/restaurants/{id}/places` prefers that column, falling back to `google_place_id`
only when no business id was resolved.

This is a one-off cost, not a per-request one: each restaurant is searched once —
accepted or rejected, the row is stamped `business_place_resolved_at` and a plain
re-run skips it, so re-running only pays for restaurants never tried (newly
geocoded ones). `--force` re-searches every row and may replace an accepted id.
Text Search is billed per call, same tier as Geocoding. The
key needs **Places API (New)** enabled — the same key `geocode` and the enrichment
endpoints already use (`KASHROOT_GOOGLE_PLACES_API_KEY` / `KASHROOT_GOOGLE_MAPS_API_KEY`).

The seed CSV can also carry a known `google_business_place_id` per row (see
`data/README.md`) — `seed-import` stores it with `business_place_source = seed_csv`,
and `places-resolve` never spends an API call on that row, `--force` included; the
CLI's `protected_seed` stat line counts how many rows `--force` skipped for this
reason. Addresses with no house number (malls: `קניון רמות`, `מרכז מסחרי נווה יעקב`)
get a 400m acceptance radius instead of the usual 150m, since the restaurant's own
geocoded point there is the whole complex's centroid, not one storefront.

A candidate outside the radius is still accepted (reason `accepted_street_match`) when
its formatted address names the same street and house number as ours — this is how a
same-name chain branch whose geocoded point is off (e.g. a neighbourhood suffix in the
address) resolves; the limitation is that our address must carry a house number and it
must match exactly, so street-name variants without a number never match.

If a restaurant's geocoded point is wrong because its address was dirty, clean the
address, then run `kashroot geocode --force` (dry run first) to re-geocode rows that
already have a point (`needs_review` rows are still skipped). It overwrites the point and
clears text-search business place ids so `places-resolve` picks the row up again; ids
that came from the seed CSV are kept.

---

## 2. API on Render

`render.yaml` at the repo root is a Blueprint. In the Render dashboard:
**New → Blueprint** → connect `deltaforce26/kashroot` → it reads `render.yaml`.

It deploys from **`main`**. Make sure the work you want live is on `main`, not `dev`.

### Environment variables to paste

Render prompts for every var marked `sync: false`. None of them are in git.

| Key | Value |
|---|---|
| `KASHROOT_DATABASE_URL` | Supabase **transaction** pooler, port **6543**, scheme `postgresql+psycopg://` |
| `KASHROOT_SUPABASE_URL` | Supabase Project URL |
| `KASHROOT_SUPABASE_SERVICE_KEY` | The **secret** key (`sb_secret_…`), never the publishable one |
| `KASHROOT_ADMIN_API_TOKENS` | `{}` — the admin console is not deployed, so nothing should authenticate |
| `KASHROOT_GOOGLE_MAPS_API_KEY` | Server-side Geocoding key. Not the browser key |
| `KASHROOT_GOOGLE_PLACES_API_KEY` | Server-restricted key with **Places API (New)** enabled, for the restaurant-detail photos/hours endpoint. Optional — falls back to `KASHROOT_GOOGLE_MAPS_API_KEY` when unset, so one server key with both APIs enabled covers both. Not the browser key; unset means the endpoint degrades (no photos/hours) rather than failing |
| `KASHROOT_GOOGLE_OAUTH_CLIENT_ID` | OAuth web client ID for Google sign-in (§3a). Optional; unset turns sign-in off |
| `KASHROOT_PUBLIC_WEB_ORIGIN` | `https://kashroot.app` — set in `render.yaml`; add it by hand if the service predates that line. Used in `/sitemap.xml` URLs (see `docs/seo-runbook.md`) |

> **The database URL here differs from your local `.env`.** Local uses the *session*
> pooler (5432) because it also runs migrations. The deployed app should use the
> *transaction* pooler (**6543**) — same host and credentials, different port. Prepared
> statements auto-disable for it (`app/db/connection.py`).

> `KASHROOT_ADMIN_API_TOKENS` set to `{}` makes every admin endpoint 401. That is the
> correct posture for a public deployment with no real moderator accounts.

> Places photos/hours are cached in Redis (or in-process if Redis is unreachable)
> for 10 minutes and never written to the database — restarting the service or
> letting an entry expire just costs one more Google call, nothing is lost.

### Free tier

The service is on `plan: free`, which means two things:

1. **No `preDeployCommand`.** Migrations are the manual step in §1. It is commented out
   in `render.yaml` with the line to restore if you upgrade.
2. **It spins down after ~15 minutes idle**, and the next request pays a **~50 second**
   cold start. See §5.

### Verify

```powershell
curl https://<your-service>.onrender.com/health
curl https://<your-service>.onrender.com/health/db
```

Expect `{"status":"ok",...}` and a PostGIS version. **Write down the real hostname** —
Render only gives you `kashroot-api.onrender.com` if that name is globally free, and
§3 hardcodes it.

---

## 3. Web app on Vercel

**New Project** → same repo → **Root Directory: `web`**. `web/vercel.json` supplies the
build command, output directory and rewrites.

### Point the rewrites at the real API host

`web/vercel.json` currently names `https://kashroot-api.onrender.com`. If Render gave
you a different hostname, edit both rewrite destinations to match **before** deploying.
A wrong host here fails as a 404 on every API call, with no CORS error to hint at why.

### Environment variables

| Key | Value |
|---|---|
| `VITE_API_MODE` | `live` |
| `VITE_GOOGLE_OAUTH_CLIENT_ID` | Same value as `KASHROOT_GOOGLE_OAUTH_CLIENT_ID` (§3a). Unset hides sign-in |
| `VITE_GOOGLE_MAPS_BROWSER_KEY` | The referrer-restricted **browser** key |
| `VITE_GOOGLE_MAPS_MAP_ID` | A map ID from the Cloud console (optional, recommended) |
| `VITE_SITE_ORIGIN` | The same public origin as `KASHROOT_PUBLIC_WEB_ORIGIN`; pins canonical URLs and adds the `Sitemap:` line to `robots.txt` (optional, see `docs/seo-runbook.md`) |

All of these are baked in at build time, so changing any of them needs a redeploy, not
a restart.

The browser key needs **Maps JavaScript API**, **Geocoding API** and **Places API
(New)** enabled in the Cloud project and allowed in the key's API restrictions. Places
powers the location sheet's as-you-type address completions; without it the field
offers none and says nothing, and a submitted address still goes through the geocoder.

Without a map ID the app falls back to Google's development ID, `DEMO_MAP_ID`. The
map still draws, but the ID is documented as development-only, cannot be styled, and
is not something to demo on. The pins are advanced markers, which need *some* map ID
either way; if the browser cannot build one the app now falls back to classic pins
rather than failing the screen (`web/src/map/pins.ts`).

> Never put `KASHROOT_GOOGLE_MAPS_API_KEY` (the server geocoding key) here. Anything
> prefixed `VITE_` is compiled into the bundle and published to the world.

### Google Maps key — the step that is always forgotten

The browser key is restricted by HTTP referrer. Until the Vercel domain is on its
allowlist, the map screen fails **in production only** — it works locally, so it looks
fine right up until the demo.

In Google Cloud Console → Credentials → the browser key → Website restrictions, add:

```
https://kashroot.app/*
https://<your-project>.vercel.app/*
```

The map degrading to its striped placeholder is the symptom. That fallback is designed
and honest, so it is survivable live — but it should be a choice, not a surprise.

---

## 3a. Google sign-in (optional)

1. **Migrate first.** Run `alembic upgrade head` (session pooler, §1) so
   `0015_google_accounts` is applied *before* deploying this code. The new `app_user`
   columns are read by the API, so the reverse order breaks it.
2. In Google Cloud Console → **Google Auth Platform / APIs & Services**: configure the
   consent screen, then **Credentials → Create credentials → OAuth client ID →
   Web application**.
3. Under **Authorized JavaScript origins** add every origin that serves the button:
   `https://kashroot.app`, `https://<your-project>.vercel.app`, and for local work
   `http://localhost` and `http://localhost:5173`. No redirect URI and no client
   secret are needed.
4. Set the client ID as `KASHROOT_GOOGLE_OAUTH_CLIENT_ID` on Render and as
   `VITE_GOOGLE_OAUTH_CLIENT_ID` on Vercel (then redeploy the web app). The two must
   match, or every sign-in answers 401.

The session cookie is first-party because Vercel rewrites `/v1/*`; keep it that way.
Sign-in is rate limited per client IP, by default 1000 per hour and 10000 per day. The
limits are deliberately high: with `KASHROOT_TRUST_PROXY_HEADERS` off, all visitors
behind the proxy share one bucket, so a tight limit would let one script lock everybody
out. Tune `KASHROOT_GOOGLE_SIGN_IN_RATE_LIMIT_PER_HOUR` / `_PER_DAY` if needed.

---

## 4. End-to-end verification

Do this on a phone, not just a laptop — the audience will be on phones.

- [ ] `https://<vercel-domain>/` loads, onboarding appears
- [ ] Certifier picker lists **three** badatzim (`rabbanut_bnei_brak` was merged away)
- [ ] Pick "Selected Badatzim" + glatt + chalav yisrael → Jerusalem list renders
- [ ] אייס סטורי → **MATCH**, evidence panel names certifier, attributes, expiry
- [ ] חומוס אליהו → **NO_MATCH** on `attribute_false: glatt`
- [ ] דנבר סטייק האוס → **UNKNOWN**, expired
- [ ] Bnei Brak + glatt → several MATCHes under Badatz Rav Landa
- [ ] Hebrew RTL correct; language toggle works
- [ ] Map screen: either a real map, or the striped placeholder with its explanation
- [ ] Open in a private window — a first-time visitor with no cached profile

---

## 5. Cold start — the live-demo hazard

On the free tier the first request after idle takes ~50 seconds. If the audience opens
the link themselves, whoever taps first pays that, and a spinner with no explanation
reads as broken.

Two mitigations, both worth having:

**Keep it warm.** Point any free uptime pinger (cron-job.org, UptimeRobot) at
`https://<your-service>.onrender.com/health` every **10 minutes**. Under Render's
~15-minute idle window that keeps the instance up. Set it up the day before, not the
morning of.

**Warm it by hand before presenting.** Load `/health` in a browser tab ~2 minutes
before you start, and confirm it returns instantly rather than hanging.

If it does go cold mid-demo, the app now says it is waking up rather than showing a
bare spinner — but that is a consolation prize, not a plan.

---

## Rollback

- **Web:** Vercel keeps every deployment. Promote the previous one — instant.
- **API:** Render → Deploys → redeploy the previous commit.
- **Database:** there is no automatic rollback. Schema changes go through Alembic
  (`alembic downgrade -1`); data changes are audited in `audit_log` but not reversible
  by a single command. This is why the merge script had a dry run.
