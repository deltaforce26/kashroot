/**
 * Build-time static pages for the indexable routes — `/r/<id>`, `/city/<slug>`,
 * `/city/<slug>/<certifier>` and `/certifier/<slug>` — plus the `404.html` Vercel
 * serves for every other path under those prefixes.
 *
 * `scripts/prerender.mjs` runs after `vite build`, fetches the public directory
 * endpoints, and hands the results to the pure functions here. Each page is the built
 * `dist/index.html` with its `<head>` rewritten for the route and a plain, facts-only
 * rendering of the page inside `#root`. The app's own script and stylesheet tags are
 * left exactly as they were, so the page boots as before: `createRoot` replaces the
 * static children of `#root` on first render (no hydration, so nothing to mismatch),
 * and `useDocumentHead` then updates the very same head tags in place.
 *
 * One rule shapes everything here: **no certificate status in a static page.** Not
 * in the body, the title, the description, the Open Graph tags or the JSON-LD. A
 * page built last week cannot know whether a certificate is still in force today,
 * and the fail-safe rule says doubt must never look like a match — so the status
 * slot carries a neutral "checking…" line and the live app fills it in. A certifier
 * is named only as the body on record (active certifiers on ACTIVE certificates, the
 * same rule the directory endpoints apply), never with a word about its standing.
 *
 * The head builders are the runtime ones (`restaurantHead.ts`, `directoryHead.ts`),
 * so the static title and description are the same strings the app sets after boot —
 * and the runtime restaurant description is held to the same no-status rule.
 */

import type {
  CertifierDirectoryOut,
  CityDirectoryOut,
  DirectoryRestaurantOut,
  RestaurantPublicOut,
} from "../api/types";
import { pickName } from "../i18n/I18nProvider";
import { DIR, STRINGS, type Lang, type Strings } from "../i18n/strings";
import {
  certifierDirectoryHead,
  certifierPath,
  cityDirectoryHead,
  cityDisplayName,
  cityPath,
  type DirectoryItemFacts,
} from "./directoryHead";
import { DEFAULT_OG_IMAGE, JSON_LD_ATTR, SITE_NAME } from "./head";
import {
  restaurantDescription,
  restaurantJsonLd,
  restaurantTitle,
  type RestaurantFacts,
} from "./restaurantHead";
import { documentTitle } from "./useDocumentHead";

/** The language crawlers get: the app's own default (see `I18nProvider`). */
export const STATIC_LANG: Lang = "he";

const OG_LOCALE: Record<Lang, string> = { he: "he_IL", en: "en_US" };

// ---------------------------------------------------------------- escaping

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text for an HTML text node *and* a double- or single-quoted attribute. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/**
 * JSON for an inline `<script type="application/ld+json">`. `<` is escaped so a name
 * containing `</script>` cannot end the tag; U+2028/9 so the text stays valid JS too.
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// ---------------------------------------------------------------- the document

/** Everything a static page declares in its `<head>`. */
export interface StaticHead {
  /** The full document title, brand suffix included. */
  title: string;
  description: string;
  /** Absolute canonical URL; omitted on the 404 page. */
  canonical?: string;
  noindex?: boolean;
  ogType?: "website" | "place";
  jsonLd?: Record<string, unknown>;
}

/**
 * The head tags `useDocumentHead` owns, matched wherever `index.html` put them, so
 * the static page carries exactly one of each — the hook later finds that one and
 * updates it in place instead of appending a second.
 */
const OWNED_HEAD_TAGS: RegExp[] = [
  /<title>[\s\S]*?<\/title>\s*/gi,
  /<meta\s[^>]*?name="(?:description|robots)"[^>]*>\s*/gi,
  /<meta\s[^>]*?property="og:(?:title|description|url|type|locale|image)"[^>]*>\s*/gi,
  /<link\s[^>]*?rel="canonical"[^>]*>\s*/gi,
  /<script\s[^>]*?type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>\s*/gi,
];

const ROOT_EMPTY = '<div id="root"></div>';

export function renderHeadTags(head: StaticHead, origin: string, lang: Lang = STATIC_LANG): string {
  const tags = [
    `<title>${escapeHtml(head.title)}</title>`,
    `<meta name="description" content="${escapeHtml(head.description)}" />`,
  ];
  if (head.noindex) tags.push('<meta name="robots" content="noindex" />');
  if (head.canonical) tags.push(`<link rel="canonical" href="${escapeHtml(head.canonical)}" />`);
  tags.push(
    `<meta property="og:title" content="${escapeHtml(head.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(head.description)}" />`,
  );
  if (head.canonical) tags.push(`<meta property="og:url" content="${escapeHtml(head.canonical)}" />`);
  tags.push(
    `<meta property="og:type" content="${head.ogType ?? "website"}" />`,
    `<meta property="og:locale" content="${OG_LOCALE[lang]}" />`,
    `<meta property="og:image" content="${escapeHtml(origin + DEFAULT_OG_IMAGE)}" />`,
  );
  if (head.jsonLd) {
    tags.push(
      `<script type="application/ld+json" ${JSON_LD_ATTR}>${serializeJsonLd(head.jsonLd)}</script>`,
    );
  }
  return tags.map((tag) => `    ${tag}\n`).join("");
}

/**
 * The built `index.html` with the route's head and body. Throws if the template is
 * not the shape this expects — a silent no-op here would ship ~900 copies of the
 * generic shell, which is the bug this whole module exists to fix.
 */
export function renderDocument(
  template: string,
  head: StaticHead,
  bodyHtml: string,
  origin: string,
  lang: Lang = STATIC_LANG,
): string {
  if (!template.includes(ROOT_EMPTY)) throw new Error(`template has no empty ${ROOT_EMPTY}`);
  if (!/<\/head>/i.test(template)) throw new Error("template has no </head>");
  let html = template;
  for (const pattern of OWNED_HEAD_TAGS) html = html.replace(pattern, "");
  html = html.replace(/<html\b[^>]*>/i, `<html lang="${lang}" dir="${DIR[lang]}">`);
  // Right after `<meta charset>`, so the title and description lead the document.
  const tags = renderHeadTags(head, origin, lang);
  html = /<meta charset="utf-8" \/>\n/i.test(html)
    ? html.replace(/<meta charset="utf-8" \/>\n/i, (charset) => charset + tags)
    : html.replace(/<\/head>/i, (close) => `${tags}  ${close}`);
  // Function replacers throughout: a `$&` in a restaurant name is text, not a pattern.
  return html.replace(ROOT_EMPTY, () => `<div id="root">${bodyHtml}</div>`);
}

// ---------------------------------------------------------------- page bodies

/** One restaurant as a static page needs it — no certificate state anywhere. */
export interface StaticRestaurant {
  id: string;
  nameHe: string;
  nameEn: string | null;
  addressHe: string | null;
  cityHe: string | null;
  cityEn: string | null;
  citySlug: string | null;
  /** Certifiers on record (active certifier, ACTIVE certificate); `slug` null when unknown. */
  certifiers: { slug: string | null; nameHe: string; nameEn: string | null }[];
}

/** The page frame the app's screens use, so the swap at boot does not jump. */
function frame(inner: string): string {
  return (
    '<div class="shell"><main class="shell__scroll" style="padding:24px var(--gutter,16px)">' +
    inner +
    "</main></div>"
  );
}

function link(href: string, text: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

function crumbs(items: { href: string; text: string }[]): string {
  return `<nav class="hint" style="text-align:start">${items.map((item) => link(item.href, item.text)).join(" › ")}</nav>`;
}

function restaurantList(restaurants: DirectoryRestaurantOut[], lang: Lang): string {
  const rows = restaurants.map((restaurant) => {
    const name = pickName(lang, restaurant.name_he, restaurant.name_en);
    const address = restaurant.address_he ? ` — ${escapeHtml(restaurant.address_he)}` : "";
    return `<li>${link(`/r/${restaurant.restaurant_id}`, name)}${address}</li>`;
  });
  return `<ul>${rows.join("")}</ul>`;
}

export function restaurantFacts(restaurant: StaticRestaurant, lang: Lang): RestaurantFacts {
  return {
    id: restaurant.id,
    nameHe: restaurant.nameHe,
    nameEn: restaurant.nameEn,
    cityHe: restaurant.cityHe,
    cityEn: restaurant.cityEn,
    addressHe: restaurant.addressHe,
    phone: null,
    website: null,
    geo: null,
    certifierNames: restaurant.certifiers.map((c) => pickName(lang, c.nameHe, c.nameEn)),
  };
}

export interface StaticPage {
  /** The URL path, e.g. `/r/<id>`. */
  path: string;
  head: StaticHead;
  body: string;
}

export function restaurantPage(
  restaurant: StaticRestaurant,
  origin: string,
  lang: Lang = STATIC_LANG,
): StaticPage {
  const t = STRINGS[lang];
  const path = `/r/${restaurant.id}`;
  const facts = restaurantFacts(restaurant, lang);
  const name = pickName(lang, restaurant.nameHe, restaurant.nameEn);
  const other = name === restaurant.nameHe ? restaurant.nameEn : restaurant.nameHe;
  const city = restaurant.cityHe
    ? cityDisplayName(restaurant.cityHe, restaurant.cityEn, lang, t)
    : null;

  const rows: string[] = [];
  if (restaurant.addressHe) {
    rows.push(`<dt>${escapeHtml(t.staticPage.address)}</dt><dd>${escapeHtml(restaurant.addressHe)}</dd>`);
  }
  if (city) {
    const value = restaurant.citySlug ? link(cityPath(restaurant.citySlug), city) : escapeHtml(city);
    rows.push(`<dt>${escapeHtml(t.staticPage.city)}</dt><dd>${value}</dd>`);
  }
  if (restaurant.certifiers.length > 0) {
    const value = restaurant.certifiers
      .map((c) => {
        const label = pickName(lang, c.nameHe, c.nameEn);
        return c.slug ? link(certifierPath(c.slug), label) : escapeHtml(label);
      })
      .join(" · ");
    rows.push(`<dt>${escapeHtml(t.staticPage.certifiers)}</dt><dd>${value}</dd>`);
  }

  const trail = [{ href: "/", text: SITE_NAME }];
  if (city && restaurant.citySlug) trail.push({ href: cityPath(restaurant.citySlug), text: city });

  const body = frame(
    crumbs(trail) +
      `<h1>${escapeHtml(name)}</h1>` +
      (other && other !== name ? `<p>${escapeHtml(other)}</p>` : "") +
      (rows.length > 0 ? `<dl>${rows.join("")}</dl>` : "") +
      `<p class="hint" role="status">${escapeHtml(t.staticPage.statusPending)}</p>`,
  );

  return {
    path,
    head: {
      title: documentTitle(restaurantTitle(facts, lang, t), t.seo.brandTitle),
      description: restaurantDescription(facts, lang, t),
      canonical: origin + path,
      ogType: "place",
      jsonLd: restaurantJsonLd(facts, lang),
    },
    body,
  };
}

function directoryItems(restaurants: DirectoryRestaurantOut[]): DirectoryItemFacts[] {
  return restaurants.map((r) => ({ id: r.restaurant_id, nameHe: r.name_he, nameEn: r.name_en }));
}

/** Title, description and JSON-LD from the runtime head builder; canonical from `path`. */
function directoryHead(
  options: ReturnType<typeof cityDirectoryHead>,
  path: string,
  origin: string,
  t: Strings,
): StaticHead {
  return {
    title: documentTitle(options.title, t.seo.brandTitle),
    description: options.description,
    canonical: origin + path,
    ...(options.jsonLd ? { jsonLd: options.jsonLd } : {}),
  };
}

/** `/city/<slug>` — or, with `certifierSlug`, the city narrowed to one certifier. */
export function cityPage(
  city: CityDirectoryOut,
  certifierSlug: string | null,
  origin: string,
  lang: Lang = STATIC_LANG,
  /** The sitemap's own spelling of the path, so the canonical is that exact string. */
  sitemapPath?: string,
): StaticPage {
  const t = STRINGS[lang];
  const facet = certifierSlug ? city.certifiers.find((c) => c.slug === certifierSlug) : null;
  if (certifierSlug && !facet) {
    throw new Error(`certifier ${certifierSlug} is not on the city page for ${city.city_slug}`);
  }
  const restaurants = facet
    ? city.restaurants.filter((r) => r.certifier_slugs.includes(facet.slug))
    : city.restaurants;
  const path = sitemapPath ?? cityPath(city.city_slug, facet?.slug);
  const head = cityDirectoryHead(
    {
      citySlug: city.city_slug,
      cityHe: city.city_he,
      cityEn: city.city_en,
      restaurantCount: city.restaurant_count,
      certifier: facet
        ? { slug: facet.slug, nameHe: facet.name_he, nameEn: facet.name_en, restaurantCount: restaurants.length }
        : null,
      restaurants: directoryItems(restaurants),
    },
    city.city_slug,
    facet?.slug,
    lang,
    t,
  );
  const cityName = cityDisplayName(city.city_he, city.city_en, lang, t);

  let inner: string;
  if (facet) {
    const certifier = pickName(lang, facet.name_he, facet.name_en);
    inner =
      crumbs([
        { href: "/", text: SITE_NAME },
        { href: cityPath(city.city_slug), text: cityName },
      ]) +
      `<h1>${escapeHtml(t.directory.cityCertifierTitle(cityName, certifier))}</h1>` +
      `<p>${escapeHtml(t.directory.cityCertifierIntro(cityName, certifier, restaurants.length))}</p>` +
      `<p>${link(cityPath(city.city_slug), t.directory.allInCity(cityName))} · ${link(certifierPath(facet.slug), certifier)}</p>`;
  } else {
    const facets = city.certifiers.map(
      (c) =>
        `<li>${link(cityPath(city.city_slug, c.slug), pickName(lang, c.name_he, c.name_en))} (${c.restaurant_count})</li>`,
    );
    inner =
      crumbs([{ href: "/", text: SITE_NAME }]) +
      `<h1>${escapeHtml(cityName)}</h1>` +
      `<p>${escapeHtml(t.directory.cityIntro(cityName, city.restaurant_count))}</p>` +
      (facets.length > 0
        ? `<h2>${escapeHtml(t.directory.facetsTitle)}</h2><ul>${facets.join("")}</ul>`
        : "");
  }
  inner += `<h2>${escapeHtml(t.directory.restaurantsTitle)}</h2>${restaurantList(restaurants, lang)}`;

  return { path, head: directoryHead(head, path, origin, t), body: frame(inner) };
}

export function certifierPage(
  certifier: CertifierDirectoryOut,
  origin: string,
  lang: Lang = STATIC_LANG,
  /** The sitemap's own spelling of the path, so the canonical is that exact string. */
  sitemapPath?: string,
): StaticPage {
  const t = STRINGS[lang];
  const path = sitemapPath ?? certifierPath(certifier.slug);
  const head = certifierDirectoryHead(
    {
      slug: certifier.slug,
      nameHe: certifier.name_he,
      nameEn: certifier.name_en,
      restaurantCount: certifier.restaurant_count,
      cityCount: certifier.cities.length,
      restaurants: directoryItems(certifier.restaurants),
    },
    certifier.slug,
    lang,
    t,
  );
  const name = pickName(lang, certifier.name_he, certifier.name_en);
  const cities = certifier.cities.map(
    (c) =>
      `<li>${link(cityPath(c.city_slug, certifier.slug), cityDisplayName(c.city_he, c.city_en, lang, t))} (${c.restaurant_count})</li>`,
  );
  const inner =
    crumbs([{ href: "/", text: SITE_NAME }]) +
    `<h1>${escapeHtml(name)}</h1>` +
    `<p>${escapeHtml(t.directory.certifierIntro(name, certifier.restaurant_count, certifier.cities.length))}</p>` +
    (cities.length > 0 ? `<h2>${escapeHtml(t.directory.citiesTitle)}</h2><ul>${cities.join("")}</ul>` : "") +
    `<h2>${escapeHtml(t.directory.restaurantsTitle)}</h2>${restaurantList(certifier.restaurants, lang)}`;

  return { path, head: directoryHead(head, path, origin, t), body: frame(inner) };
}

/** `dist/404.html`: noindex, no canonical, a way home — and the app still boots. */
export function notFoundPage(lang: Lang = STATIC_LANG): StaticPage {
  const t = STRINGS[lang];
  return {
    path: "/404",
    head: {
      title: documentTitle(t.staticPage.notFoundTitle, t.seo.brandTitle),
      description: t.seo.siteDescription,
      noindex: true,
    },
    body: frame(
      `<h1>${escapeHtml(t.staticPage.notFoundTitle)}</h1>` +
        `<p>${escapeHtml(t.staticPage.notFoundBody)}</p>` +
        `<p>${link("/", t.directory.notFoundHome)}</p>`,
    ),
  };
}

// ---------------------------------------------------------------- data assembly

function fromDirectoryRow(
  row: DirectoryRestaurantOut,
  city: { cityHe: string | null; cityEn: string | null; citySlug: string | null },
): StaticRestaurant {
  return {
    id: row.restaurant_id,
    nameHe: row.name_he,
    nameEn: row.name_en,
    addressHe: row.address_he,
    ...city,
    certifiers: row.certifier_names_he.map((nameHe, index) => ({
      slug: row.certifier_slugs[index] ?? null,
      nameHe,
      nameEn: row.certifier_names_en[index] ?? null,
    })),
  };
}

/**
 * Every restaurant the city and certifier directories mention, keyed by id. City
 * rows win (they carry the city slug); certifier rows fill in restaurants with no
 * city slug. A restaurant in neither — no city slug and no certifier on record — is
 * left for the caller to fetch one by one.
 */
export function restaurantsFromDirectories(
  cities: CityDirectoryOut[],
  certifiers: CertifierDirectoryOut[],
): Map<string, StaticRestaurant> {
  const out = new Map<string, StaticRestaurant>();
  for (const city of cities) {
    for (const row of city.restaurants) {
      out.set(
        row.restaurant_id,
        fromDirectoryRow(row, { cityHe: city.city_he, cityEn: city.city_en, citySlug: city.city_slug }),
      );
    }
  }
  for (const certifier of certifiers) {
    for (const row of certifier.restaurants) {
      if (out.has(row.restaurant_id)) continue;
      out.set(
        row.restaurant_id,
        fromDirectoryRow(row, { cityHe: row.city_he, cityEn: row.city_en, citySlug: row.city_slug }),
      );
    }
  }
  return out;
}

/**
 * A restaurant from `GET /v1/restaurants/{id}`, for the few the directories miss.
 * Certificates are read only to decide which certifier to *name* — the same
 * active-certificate rule the directories apply — and their state goes no further.
 */
export function restaurantFromPublic(out: RestaurantPublicOut): StaticRestaurant {
  const seen = new Set<string>();
  const certifiers: StaticRestaurant["certifiers"] = [];
  for (const certificate of out.certificates) {
    if (certificate.status !== "active" || seen.has(certificate.certifier.id)) continue;
    seen.add(certificate.certifier.id);
    certifiers.push({ slug: null, nameHe: certificate.certifier.name_he, nameEn: certificate.certifier.name_en });
  }
  return {
    id: out.restaurant_id,
    nameHe: out.name_he,
    nameEn: out.name_en,
    addressHe: out.address_he,
    cityHe: out.city_he,
    cityEn: null,
    citySlug: null,
    certifiers,
  };
}

// ---------------------------------------------------------------- URLs

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One path segment, percent-decoded. City slugs are ASCII when the records carry an
 * English name and fall back to Hebrew otherwise (`slugify_city` in
 * app/ingestion/normalize.py), so `%D7%…` segments are legitimate and are written
 * to disk under their decoded (UTF-8) name — the name a static host looks up for
 * the encoded request URL. What is refused is anything that could escape the
 * output directory or is not a real name: empty, `.`/`..`, a separator, a control
 * character, or an undecodable escape.
 */
export function decodeSegment(raw: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new Error(`undecodable path segment: ${raw}`);
  }
  if (!decoded || decoded === "." || decoded === ".." || /[/\\\u0000-\u001f\u007f]/.test(decoded)) {
    throw new Error(`unsafe path segment: ${raw}`);
  }
  return decoded;
}

interface RouteBase {
  /** The path exactly as the sitemap spells it (percent-encoded): the canonical. */
  path: string;
  /** Output file relative to `dist/`, decoded, e.g. `city/חיפה.html`. */
  file: string;
}

export type SitemapRoute =
  | { kind: "home"; path: string }
  | (RouteBase & { kind: "restaurant"; id: string })
  | (RouteBase & { kind: "city"; citySlug: string; certifierSlug: string | null })
  | (RouteBase & { kind: "certifier"; certifierSlug: string });

/** All `<loc>` values of a sitemap, in order. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((match) =>
    (match[1] ?? "").replace(/&amp;/g, "&"),
  );
}

/**
 * The route a sitemap URL names; null for paths outside the prerendered prefixes.
 * Throws on anything under those prefixes it cannot write as a file — they 404
 * without one, so an entry the build cannot write would 404 in production.
 */
export function parseSitemapRoute(loc: string): SitemapRoute | null {
  const path = new URL(loc).pathname;
  if (path === "/") return { kind: "home", path };
  const raw = path.split("/").slice(1);
  const prefix = raw[0];
  if (prefix !== "r" && prefix !== "city" && prefix !== "certifier") return null;
  const maxParts = prefix === "city" ? 3 : 2;
  if (raw.length < 2 || raw.length > maxParts) throw new Error(`sitemap entry cannot be prerendered: ${loc}`);
  const parts = raw.slice(1).map(decodeSegment);
  const file = `${[prefix, ...parts].join("/")}.html`;
  const [a, b] = parts as [string, string | undefined];
  if (prefix === "r") {
    if (!UUID.test(a)) throw new Error(`sitemap entry cannot be prerendered: ${loc}`);
    return { kind: "restaurant", path, file, id: a.toLowerCase() };
  }
  if (prefix === "certifier") return { kind: "certifier", path, file, certifierSlug: a };
  return { kind: "city", path, file, citySlug: a, certifierSlug: b ?? null };
}
