#!/usr/bin/env node
/**
 * Build-time prerendering: one static HTML file per indexable URL, written into
 * `dist/` after `vite build`. Run by `npm run build`; see docs/seo-runbook.md
 * ("Build-time prerendering") for the why and for what keeps the pages fresh.
 *
 * 1. Read the URL list from the API's sitemap — the same list Google is given.
 * 2. Fetch the bulk directory endpoints: one `GET /v1/directory/cities/<slug>` per
 *    city (its restaurants also yield every `/city/<slug>/<certifier>` page) and one
 *    `GET /v1/directory/certifiers/<slug>` per certifier. Together they cover nearly
 *    every restaurant; the rest are fetched one by one from `GET /v1/restaurants/<id>`.
 * 3. Render each page with the pure functions in `src/seo/prerender.ts`, loaded
 *    through Vite's SSR module loader so the TypeScript head builders and string
 *    tables the app uses at runtime are the ones used here.
 *
 * The build FAILS rather than degrading: `vercel.json` sends `/r/`, `/city/` and
 * `/certifier/` to `404.html` unless a file exists, so a build that wrote no pages
 * would 404 the whole catalogue. Any failed fetch (after retries), any sitemap entry
 * that cannot be rendered, or implausibly low counts stop the build with a message.
 *
 * Environment:
 *   PRERENDER_API_ORIGIN  API to read from (default https://kashroot-api.onrender.com)
 *   VITE_SITE_ORIGIN      public origin for canonical URLs (.env.production; default https://kashroot.app)
 *   PRERENDER_MIN_RESTAURANTS / _CITIES / _CERTIFIERS   sanity floors (200 / 20 / 5)
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, loadEnv } from "vite";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(WEB_ROOT, "dist");

const API = (process.env.PRERENDER_API_ORIGIN || "https://kashroot-api.onrender.com").replace(/\/+$/, "");
// The same origin the app's runtime canonicals use: `.env.production` (or the shell).
const ORIGIN = (loadEnv("production", WEB_ROOT, "VITE_").VITE_SITE_ORIGIN || "https://kashroot.app")
  .trim()
  .replace(/\/+$/, "");
// The head builders read the origin through `import.meta.env`; pin it to the same value.
process.env.VITE_SITE_ORIGIN = ORIGIN;

const MIN = {
  restaurants: Number(process.env.PRERENDER_MIN_RESTAURANTS ?? 200),
  cities: Number(process.env.PRERENDER_MIN_CITIES ?? 20),
  certifiers: Number(process.env.PRERENDER_MIN_CERTIFIERS ?? 5),
};

const ATTEMPTS = 5;
// Render's free tier cold-starts in ~30–60 s; the first request gets the most time.
const TIMEOUT_MS = 90_000;
const CONCURRENCY = 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** GET with timeout and retry on network errors, 429 and 5xx. 404 returns null. */
async function get(pathname, kind = "json") {
  const url = `${API}${pathname}`;
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: kind === "json" ? "application/json" : "application/xml" },
      });
      if (response.status === 404) return null;
      if (response.ok) return kind === "json" ? await response.json() : await response.text();
      lastError = new Error(`HTTP ${response.status}`);
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < ATTEMPTS) {
      console.warn(`[prerender] ${url} failed (${lastError.message}), retry ${attempt}/${ATTEMPTS - 1}`);
      await sleep(2000 * attempt);
    }
  }
  throw new Error(`[prerender] ${url} failed after ${ATTEMPTS} attempts: ${lastError?.message}`);
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function writePage(relative, html) {
  const file = path.resolve(DIST, relative);
  // Segments are validated in parseSitemapRoute; this is the belt to those braces.
  if (!file.startsWith(DIST + path.sep)) throw new Error(`[prerender] refusing to write outside dist: ${relative}`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html, "utf8");
}

async function main() {
  const started = Date.now();
  const template = await readFile(path.join(DIST, "index.html"), "utf8");

  const vite = await createServer({
    root: WEB_ROOT,
    configFile: false,
    logLevel: "error",
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const pre = await vite.ssrLoadModule("/src/seo/prerender.ts");

    console.log(`[prerender] reading ${API}/v1/sitemap.xml`);
    const xml = await get("/v1/sitemap.xml", "text");
    if (!xml) throw new Error("[prerender] sitemap returned 404");
    const routes = pre.sitemapLocs(xml).map(pre.parseSitemapRoute);
    const skipped = routes.filter((route) => route === null).length;
    const restaurantRoutes = routes.filter((r) => r?.kind === "restaurant");
    const cityRoutes = routes.filter((r) => r?.kind === "city");
    const certifierRoutes = routes.filter((r) => r?.kind === "certifier");
    const citySlugs = [...new Set(cityRoutes.map((r) => r.citySlug))];

    const tooFew = [
      ["restaurants", restaurantRoutes.length],
      ["cities", citySlugs.length],
      ["certifiers", certifierRoutes.length],
    ].filter(([key, count]) => count < MIN[key]);
    if (tooFew.length > 0) {
      throw new Error(
        `[prerender] sitemap has implausibly few entries (${tooFew.map(([k, n]) => `${k}=${n} < ${MIN[k]}`).join(", ")}). ` +
          "Refusing to ship a build where most listings would 404.",
      );
    }

    const fetchAll = async (label, slugs, endpoint) => {
      const out = await mapLimit(slugs, CONCURRENCY, async (slug) => {
        const data = await get(endpoint(slug));
        if (!data) throw new Error(`[prerender] ${label} ${slug} is in the sitemap but the API answers 404`);
        return data;
      });
      return new Map(out.map((data, index) => [slugs[index], data]));
    };
    const cities = await fetchAll("city", citySlugs, (s) => `/v1/directory/cities/${encodeURIComponent(s)}`);
    const certifierSlugs = certifierRoutes.map((r) => r.certifierSlug);
    const certifiers = await fetchAll(
      "certifier",
      certifierSlugs,
      (s) => `/v1/directory/certifiers/${encodeURIComponent(s)}`,
    );

    const restaurants = pre.restaurantsFromDirectories([...cities.values()], [...certifiers.values()]);
    const missing = restaurantRoutes.map((r) => r.id).filter((id) => !restaurants.has(id));
    console.log(`[prerender] ${missing.length} restaurant(s) not in any directory; fetching individually`);
    await mapLimit(missing, CONCURRENCY, async (id) => {
      const data = await get(`/v1/restaurants/${id}`);
      if (!data) throw new Error(`[prerender] restaurant ${id} is in the sitemap but the API answers 404`);
      restaurants.set(id, pre.restaurantFromPublic(data));
    });

    const pages = [];
    for (const route of routes) {
      if (!route || route.kind === "home") continue;
      let page;
      if (route.kind === "restaurant") {
        page = pre.restaurantPage(restaurants.get(route.id), ORIGIN);
      } else if (route.kind === "city") {
        page = pre.cityPage(cities.get(route.citySlug), route.certifierSlug, ORIGIN, undefined, route.path);
      } else {
        page = pre.certifierPage(certifiers.get(route.certifierSlug), ORIGIN, undefined, route.path);
      }
      if (page.path !== route.path) {
        throw new Error(`[prerender] rendered path ${page.path} is not the sitemap's ${route.path}`);
      }
      pages.push({ page, file: route.file });
    }

    await mapLimit(pages, 32, ({ page, file }) =>
      writePage(file, pre.renderDocument(template, page.head, page.body, ORIGIN)),
    );
    const notFound = pre.notFoundPage();
    await writePage("404.html", pre.renderDocument(template, notFound.head, notFound.body, ORIGIN));

    const count = (kind, certifierPair) =>
      routes.filter((r) => r?.kind === kind && (certifierPair === undefined || !!r.certifierSlug === certifierPair))
        .length;
    console.log(
      `[prerender] wrote ${pages.length} pages + 404.html in ${((Date.now() - started) / 1000).toFixed(1)}s: ` +
        `${count("restaurant")} restaurants, ${count("city", false)} cities, ` +
        `${count("city", true)} city×certifier, ${count("certifier")} certifiers` +
        (skipped ? ` (${skipped} sitemap entries outside the prerendered prefixes left to the SPA)` : ""),
    );
  } finally {
    await vite.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exit(1);
});
