/**
 * The build-time static pages (src/seo/prerender.ts): escaping, the head rewrite,
 * the page bodies — and the product rule that no certificate status is ever written
 * into a static page, whatever the API handed the build.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CertifierDirectoryOut, CityDirectoryOut, RestaurantPublicOut } from "../api/types";
import { I18nProvider } from "../i18n/I18nProvider";
import { STRINGS } from "../i18n/strings";
import { JSON_LD_ATTR } from "../seo/head";
import {
  certifierPage,
  decodeSegment,
  cityPage,
  escapeHtml,
  notFoundPage,
  parseSitemapRoute,
  renderDocument,
  restaurantFacts,
  restaurantFromPublic,
  restaurantPage,
  restaurantsFromDirectories,
  serializeJsonLd,
  sitemapLocs,
  type StaticRestaurant,
} from "../seo/prerender";
import { restaurantHead } from "../seo/restaurantHead";
import { useDocumentHead } from "../seo/useDocumentHead";

const ORIGIN = "https://kashroot.app";
const he = STRINGS.he;

/** A cut-down built index.html: the parts the rewrite must keep or replace. */
const TEMPLATE = `<!doctype html>
<html lang="he" dir="rtl">
  <head>
    <meta charset="utf-8" />
    <meta
      name="description"
      content="generic"
    />
    <meta property="og:title" content="generic" />
    <meta property="og:description" content="generic" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Kashroot" />
    <meta property="og:locale" content="he_IL" />
    <meta property="og:image" content="/icons/icon-512.png" />
    <title>Kashroot — generic</title>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

const RESTAURANT: StaticRestaurant = {
  id: "11111111-2222-4333-8444-555555555555",
  nameHe: "פיצה <b>&</b> \"שות'\" $&",
  nameEn: "Pizza Co",
  addressHe: "יפו 1",
  cityHe: "ירושלים",
  cityEn: "Jerusalem",
  citySlug: "jerusalem",
  certifiers: [{ slug: "rabbanut_jerusalem", nameHe: "רבנות ירושלים", nameEn: null }],
};

/**
 * Words that state a certificate's standing or a verdict. The static pages carry
 * the neutral `statusPending` line instead, which is removed before this runs.
 */
const STATUS_WORDS =
  /\b(?:active|expired|revoked|pending|certified|verified|match|no_match|unknown)\b|בתוקף|פג תוקף|בוטלה|ממתינה|מאומת|מתאים|לא רשומה/i;

function stripPlaceholder(html: string): string {
  return html.split(he.staticPage.statusPending).join("").split(he.staticPage.restaurantDescription("", null)).join("");
}

beforeEach(() => vi.stubEnv("VITE_SITE_ORIGIN", ORIGIN));
afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
  document.head.innerHTML = "";
});

describe("escaping", () => {
  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("keeps </script> inside JSON-LD from closing the tag", () => {
    const text = serializeJsonLd({ name: "</script><script>alert(1)</script>", sep: "a b" });
    expect(text).not.toContain("</script>");
    expect(text).not.toContain(" ");
    expect(JSON.parse(text)).toEqual({ name: "</script><script>alert(1)</script>", sep: "a b" });
  });
});

describe("renderDocument", () => {
  const page = restaurantPage(RESTAURANT, ORIGIN);
  const html = renderDocument(TEMPLATE, page.head, page.body, ORIGIN);
  const doc = new DOMParser().parseFromString(html, "text/html");
  const count = (selector: string) => doc.head.querySelectorAll(selector).length;

  it("declares each owned head tag exactly once", () => {
    for (const selector of [
      "title",
      'meta[name="description"]',
      'link[rel="canonical"]',
      'meta[property="og:title"]',
      'meta[property="og:description"]',
      'meta[property="og:url"]',
      'meta[property="og:type"]',
      'meta[property="og:locale"]',
      'meta[property="og:image"]',
      `script[${JSON_LD_ATTR}]`,
    ]) {
      expect(count(selector), selector).toBe(1);
    }
    expect(html).not.toContain("generic");
  });

  it("keeps the app's script and stylesheet so it boots as before", () => {
    expect(html).toContain('<script type="module" crossorigin src="/assets/index-abc.js"></script>');
    expect(html).toContain('<link rel="stylesheet" crossorigin href="/assets/index-abc.css">');
    expect(html).toContain('<meta property="og:site_name" content="Kashroot" />');
    expect(html.indexOf('<meta charset="utf-8" />')).toBeLessThan(html.indexOf("<title>"));
  });

  it("escapes names everywhere and treats $& as text", () => {
    expect(doc.title).toBe(`${RESTAURANT.nameHe}, יפו 1, ירושלים · Kashroot`);
    expect(doc.querySelector("h1")?.textContent).toBe(RESTAURANT.nameHe);
    expect(doc.querySelector("#root b")).toBeNull();
    expect(html).not.toContain('<div id="root"></div>');
  });

  it("sets lang and dir on <html>", () => {
    expect(doc.documentElement.getAttribute("lang")).toBe("he");
    expect(doc.documentElement.getAttribute("dir")).toBe("rtl");
  });

  it("refuses a template it cannot fill", () => {
    expect(() => renderDocument("<html><head></head><body></body></html>", page.head, "", ORIGIN)).toThrow();
  });
});

describe("restaurantPage", () => {
  it("has the runtime title, a bare canonical and the facts in the body", () => {
    const page = restaurantPage({ ...RESTAURANT, nameHe: "פיצה" }, ORIGIN);
    expect(page.path).toBe(`/r/${RESTAURANT.id}`);
    expect(page.head.title).toBe("פיצה, יפו 1, ירושלים · Kashroot");
    expect(page.head.canonical).toBe(`${ORIGIN}/r/${RESTAURANT.id}`);
    expect(page.body).toContain("<h1>פיצה</h1>");
    expect(page.body).toContain('<a href="/city/jerusalem">ירושלים</a>');
    expect(page.body).toContain('<a href="/certifier/rabbanut_jerusalem">רבנות ירושלים</a>');
    expect(page.body).toContain(he.staticPage.statusPending);
    expect(page.head.description).toContain("יפו 1, ירושלים");
    // The runtime builder agrees on the title the app will set after boot.
    const facts = restaurantFacts({ ...RESTAURANT, nameHe: "פיצה" }, "he");
    const runtime = restaurantHead(facts, RESTAURANT.id, "he", he);
    expect(`${runtime.title} · Kashroot`).toBe(page.head.title);
    // …and on the description: the runtime one is the static one, status-free.
    expect(runtime.description).toBe(page.head.description);
  });

  it("builds the title from name, address and city, without repeating the city", () => {
    const title = (overrides: Partial<StaticRestaurant>) =>
      restaurantPage({ ...RESTAURANT, nameHe: "פיצה", ...overrides }, ORIGIN).head.title;
    expect(title({})).toBe("פיצה, יפו 1, ירושלים · Kashroot");
    expect(title({ addressHe: "יפו 1, ירושלים" })).toBe("פיצה, יפו 1, ירושלים · Kashroot");
    expect(title({ addressHe: "יפו 1 ירושלים" })).toBe("פיצה, יפו 1 ירושלים · Kashroot");
    // A street that merely contains the city's name is not the city.
    expect(title({ addressHe: "שדרות הרצל 5", cityHe: "שדרות" })).toBe("פיצה, שדרות הרצל 5, שדרות · Kashroot");
    expect(title({ addressHe: null })).toBe("פיצה, ירושלים · Kashroot");
    expect(title({ cityHe: null, citySlug: null })).toBe("פיצה, יפו 1 · Kashroot");
    expect(title({ addressHe: "  ", cityHe: null, citySlug: null })).toBe("פיצה · Kashroot");
    expect(title({ addressHe: null, cityHe: null, citySlug: null })).toBe("פיצה · Kashroot");
    // English UI: the English name and city, the address as recorded.
    const en = restaurantPage({ ...RESTAURANT, nameHe: "פיצה" }, ORIGIN, "en").head.title;
    expect(en).toBe("Pizza Co, יפו 1, Jerusalem · Kashroot");
  });

  it("keeps the runtime description free of status even with certifiers or none", () => {
    for (const certifierNames of [["רבנות ירושלים"], []]) {
      const facts = { ...restaurantFacts(RESTAURANT, "he"), certifierNames };
      const head = restaurantHead(facts, RESTAURANT.id, "he", he);
      expect(head.description).not.toMatch(STATUS_WORDS);
      expect(head.description).not.toMatch(/כשרות:|רבנות ירושלים/);
      expect(JSON.stringify(head.jsonLd)).not.toMatch(STATUS_WORDS);
      for (const lang of ["en"] as const) {
        const enHead = restaurantHead(facts, RESTAURANT.id, lang, STRINGS.en);
        expect(enHead.description).not.toMatch(/Kashrut:|No kashrut certificate|rabbanut/i);
      }
    }
  });

  it("writes no certificate status anywhere, even when the API sent states", () => {
    const restaurant = restaurantFromPublic(publicOut());
    const page = restaurantPage(restaurant, ORIGIN);
    const html = renderDocument(TEMPLATE, page.head, page.body, ORIGIN);
    expect(stripPlaceholder(html)).not.toMatch(STATUS_WORDS);
    // Only the certifier on an ACTIVE certificate is named; the expired one is not.
    expect(html).toContain("גוף א");
    expect(html).not.toContain("גוף ב");
  });

  it("omits rows it has no facts for, and never says 'no certificate'", () => {
    const page = restaurantPage(
      { ...RESTAURANT, addressHe: null, cityHe: null, citySlug: null, certifiers: [] },
      ORIGIN,
    );
    expect(page.body).not.toContain("<dl>");
    expect(page.head.description).not.toMatch(STATUS_WORDS);
  });
});

function publicOut(): RestaurantPublicOut {
  return {
    restaurant_id: RESTAURANT.id,
    name_he: "פיצה",
    name_en: "Pizza Co",
    address_he: "יפו 1",
    city_he: "ירושלים",
    phone: null,
    website: null,
    diet_type: null,
    price_level: null,
    amenities: {},
    geo: null,
    updated_at: "2026-01-01T00:00:00Z",
    certificates: [
      { certifier: { id: "a", name_he: "גוף א", name_en: null }, status: "active", valid_until: "2027-01-01", attributes: { glatt: true } },
      { certifier: { id: "b", name_he: "גוף ב", name_en: null }, status: "expired", valid_until: "2025-01-01", attributes: {} },
    ],
  } as unknown as RestaurantPublicOut;
}

const CITY: CityDirectoryOut = {
  city_slug: "haifa",
  city_he: "חיפה",
  city_en: "Haifa",
  restaurant_count: 2,
  certifiers: [
    { slug: "x", name_he: "גוף א", name_en: null, restaurant_count: 1 },
    { slug: "y", name_he: "גוף ב", name_en: null, restaurant_count: 1 },
  ],
  selected_certifier: null,
  restaurants: [
    { restaurant_id: "r1", name_he: "אחת", name_en: null, address_he: "הרצל 1", certifier_names_he: ["גוף א"], certifier_names_en: [null], certifier_slugs: ["x"] },
    { restaurant_id: "r2", name_he: "שתיים", name_en: null, address_he: null, certifier_names_he: ["גוף ב"], certifier_names_en: [null], certifier_slugs: ["y"] },
  ],
};

const CERTIFIER: CertifierDirectoryOut = {
  slug: "x",
  name_he: "גוף א",
  name_en: null,
  restaurant_count: 2,
  cities: [{ city_slug: "haifa", city_he: "חיפה", city_en: "Haifa", restaurant_count: 1 }],
  restaurants: [
    { ...CITY.restaurants[0]!, city_he: "חיפה", city_en: "Haifa", city_slug: "haifa" },
    { restaurant_id: "r3", name_he: "שלוש", name_en: null, address_he: null, certifier_names_he: ["גוף א"], certifier_names_en: [null], certifier_slugs: ["x"], city_he: "עכו", city_en: null, city_slug: null },
  ],
};

describe("directory pages", () => {
  it("lists every restaurant of a city as a link", () => {
    const page = cityPage(CITY, null, ORIGIN);
    expect(page.path).toBe("/city/haifa");
    expect(page.head.title).toBe("חיפה · Kashroot");
    expect(page.head.canonical).toBe(`${ORIGIN}/city/haifa`);
    expect(page.body).toContain("<h1>חיפה</h1>");
    expect(page.body).toContain('<a href="/r/r1">אחת</a>');
    expect(page.body).toContain('<a href="/r/r2">שתיים</a>');
    expect(page.body).toContain('<a href="/city/haifa/x">');
  });

  it("narrows a city to one certifier", () => {
    const page = cityPage(CITY, "x", ORIGIN);
    expect(page.path).toBe("/city/haifa/x");
    expect(page.head.title).toBe("חיפה · גוף א · Kashroot");
    expect(page.body).toContain('<a href="/r/r1">');
    expect(page.body).not.toContain('<a href="/r/r2">');
    expect(() => cityPage(CITY, "nope", ORIGIN)).toThrow();
  });

  it("renders a certifier with its cities and restaurants", () => {
    const page = certifierPage(CERTIFIER, ORIGIN);
    expect(page.path).toBe("/certifier/x");
    expect(page.head.title).toBe("גוף א · Kashroot");
    expect(page.body).toContain('<a href="/city/haifa/x">');
    expect(page.body).toContain('<a href="/r/r3">שלוש</a>');
  });

  it("merges directory rows, preferring the city's (it has the slug)", () => {
    const all = restaurantsFromDirectories([CITY], [CERTIFIER]);
    expect([...all.keys()].sort()).toEqual(["r1", "r2", "r3"]);
    expect(all.get("r1")?.citySlug).toBe("haifa");
    expect(all.get("r3")).toMatchObject({ cityHe: "עכו", citySlug: null });
    expect(all.get("r1")?.certifiers).toEqual([{ slug: "x", nameHe: "גוף א", nameEn: null }]);
  });
});

describe("404 page", () => {
  it("is noindex with no canonical", () => {
    const page = notFoundPage();
    const html = renderDocument(TEMPLATE, page.head, page.body, ORIGIN);
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toContain("og:url");
    expect(html).toContain('<a href="/">');
  });
});

describe("sitemap routes", () => {
  it("reads <loc> values and maps them to routes and files", () => {
    const xml = `<urlset><url><loc>https://kashroot.app/</loc></url><url><loc>https://kashroot.app/city/a-b/c_d</loc></url></urlset>`;
    expect(sitemapLocs(xml)).toEqual(["https://kashroot.app/", "https://kashroot.app/city/a-b/c_d"]);
    expect(parseSitemapRoute("https://kashroot.app/")).toEqual({ kind: "home", path: "/" });
    expect(parseSitemapRoute("https://kashroot.app/city/a-b/c_d")).toEqual({
      kind: "city",
      path: "/city/a-b/c_d",
      file: "city/a-b/c_d.html",
      citySlug: "a-b",
      certifierSlug: "c_d",
    });
    expect(parseSitemapRoute(`https://kashroot.app/r/${RESTAURANT.id}`)).toMatchObject({ kind: "restaurant" });
    expect(parseSitemapRoute("https://kashroot.app/certifier/x")).toMatchObject({ certifierSlug: "x" });
    expect(parseSitemapRoute("https://kashroot.app/about")).toBeNull();
    expect(parseSitemapRoute(`https://kashroot.app/r/${RESTAURANT.id}`)).toMatchObject({
      file: `r/${RESTAURANT.id}.html`,
    });
  });

  it("decodes a Hebrew city slug for the file but keeps the sitemap's spelling as canonical", () => {
    // slugify_city falls back to the Hebrew name when a city has no English one.
    const encoded = `/city/${encodeURIComponent("קרית-ים")}/${encodeURIComponent("רבנות_קרית_ים")}`;
    const route = parseSitemapRoute(`https://kashroot.app${encoded}`);
    expect(route).toEqual({
      kind: "city",
      path: encoded,
      file: "city/קרית-ים/רבנות_קרית_ים.html",
      citySlug: "קרית-ים",
      certifierSlug: "רבנות_קרית_ים",
    });
    const city: CityDirectoryOut = {
      ...CITY,
      city_slug: "קרית-ים",
      certifiers: [{ slug: "רבנות_קרית_ים", name_he: "רבנות", name_en: null, restaurant_count: 1 }],
      restaurants: [{ ...CITY.restaurants[0]!, certifier_slugs: ["רבנות_קרית_ים"] }],
    };
    const page = cityPage(city, "רבנות_קרית_ים", ORIGIN, "he", encoded);
    expect(page.path).toBe(encoded);
    expect(page.head.canonical).toBe(`https://kashroot.app${encoded}`);
    // Links the page itself emits are encoded too.
    expect(page.body).toContain(`href="/city/${encodeURIComponent("קרית-ים")}"`);
  });

  it("refuses entries it could not write as a file", () => {
    expect(() => parseSitemapRoute("https://kashroot.app/r/not-a-uuid")).toThrow();
    expect(() => parseSitemapRoute("https://kashroot.app/city/%E0%A4%A")).toThrow(); // bad escape
    // The URL parser already resolves an encoded `..`; decodeSegment refuses it anyway.
    expect(parseSitemapRoute("https://kashroot.app/city/%2E%2E")).toEqual({ kind: "home", path: "/" });
    expect(() => decodeSegment("%2E%2E")).toThrow();
    expect(() => decodeSegment(".")).toThrow();
    expect(() => parseSitemapRoute("https://kashroot.app/city/a%2F..%2F..%2Fetc")).toThrow(); // separator
    expect(() => parseSitemapRoute("https://kashroot.app/city/a%5Cb")).toThrow(); // backslash
    expect(() => parseSitemapRoute("https://kashroot.app/city/a%00")).toThrow(); // control char
    expect(() => parseSitemapRoute("https://kashroot.app/city/")).toThrow(); // empty
    expect(() => parseSitemapRoute("https://kashroot.app/certifier/a/b")).toThrow();
  });
});

describe("the app taking over a static page", () => {
  function Page() {
    useDocumentHead({ title: "פיצה", description: "runtime", canonicalPath: `/r/${RESTAURANT.id}`, jsonLd: { a: 1 } });
    return null;
  }

  it("updates the static head tags in place instead of adding a second copy", () => {
    const page = restaurantPage(RESTAURANT, ORIGIN);
    const html = renderDocument(TEMPLATE, page.head, page.body, ORIGIN);
    document.head.innerHTML = new DOMParser().parseFromString(html, "text/html").head.innerHTML;
    render(
      <I18nProvider>
        <Page />
      </I18nProvider>,
    );
    const count = (selector: string) => document.head.querySelectorAll(selector).length;
    expect(count("title")).toBe(1);
    expect(count('meta[name="description"]')).toBe(1);
    expect(count('link[rel="canonical"]')).toBe(1);
    expect(count('meta[property="og:title"]')).toBe(1);
    expect(count('meta[property="og:url"]')).toBe(1);
    expect(count(`script[${JSON_LD_ATTR}]`)).toBe(1);
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute("content")).toBe("runtime");
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute("href")).toBe(
      `${ORIGIN}/r/${RESTAURANT.id}`,
    );
  });
});
