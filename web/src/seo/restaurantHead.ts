/**
 * What a restaurant page tells search engines — the same head whether the visitor
 * has a profile (the verdict screen) or not (the public facts page), because both
 * live at `/r/<id>` and a crawler only ever sees the second.
 *
 * Facts only, by construction. The title is the name, address and city; the
 * description is the same place facts and a line saying the certificate's status is
 * checked live — never a certifier as a present-tense "Kashrut: X", never "no
 * certificate on record", because either is a status claim a cached snippet would
 * keep showing after it went stale. The description is the one the build-time
 * static page carries (`prerender.ts`), so the snippet does not change when the
 * app boots. The JSON-LD is a `schema.org/Restaurant` with
 * its address and coordinates. There is no `aggregateRating`, no `review`, no
 * `servesCuisine`, no `kashrut` field and no word about whether the place matches
 * anyone — a verdict is the answer to (Certificate × Profile), and a crawler has no
 * profile. Structured data that implied an app judgement would also be the one
 * place that judgement escaped the app into a search result, where the fail-safe
 * rule cannot follow it.
 *
 * `servesCuisine: "Kosher"` is deliberately absent, not conditional. A certificate
 * on record says "certified by X"; it is the app that would be saying "kosher", and
 * the app never rules on kashrut. A restaurant with no certificate at all would get
 * the same label, which is exactly the doubt the fail-safe rule resolves to UNKNOWN.
 * Ratings and reviews are absent for the same reason: the app has no opinion on a
 * restaurant, and nothing in the head should suggest one.
 */

import type { GeoPointOut } from "../api/types";
import { pickName } from "../i18n/I18nProvider";
import type { Lang, Strings } from "../i18n/strings";
import { cityDisplayName } from "./directoryHead";
import { absoluteUrl } from "./head";
import type { DocumentHeadOptions } from "./useDocumentHead";

/** The subset of a restaurant either screen holds that the head needs. */
export interface RestaurantFacts {
  id: string;
  nameHe: string;
  nameEn: string | null;
  cityHe: string | null;
  /** The city's English name when the caller has one; otherwise the UI's city table. */
  cityEn?: string | null;
  addressHe: string | null;
  phone: string | null;
  website: string | null;
  geo: GeoPointOut | null;
  /** Display names of every certifier on the record, in the API's order, deduplicated. */
  certifierNames: string[];
}

/** A certifier's name in the UI language, Hebrew when no English one was published. */
interface NamedCertifier {
  id: string;
  name_he: string;
  name_en: string | null;
}

export function uniqueCertifierNames(certifiers: NamedCertifier[], lang: Lang): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const certifier of certifiers) {
    if (seen.has(certifier.id)) continue;
    seen.add(certifier.id);
    names.push(pickName(lang, certifier.name_he, certifier.name_en));
  }
  return names;
}

/**
 * Whether an address already ends in, or has as one of its comma-separated parts,
 * the city's name. Not a substring test: "שדרות הרצל 5" is a street, not Sderot.
 */
function addressNames(address: string, city: string): boolean {
  return address.split(",").some((part) => part.trim() === city) || address.endsWith(` ${city}`);
}

/**
 * "יפו 1, ירושלים" — address and city, the city left out when the address already
 * names it; null when neither is on record.
 */
export function restaurantPlace(facts: RestaurantFacts, lang: Lang, t: Strings): string | null {
  const address = facts.addressHe?.trim() || null;
  const city = facts.cityHe ? cityDisplayName(facts.cityHe, facts.cityEn ?? null, lang, t) : null;
  const cityInAddress = !!address && [city, facts.cityHe].some((name) => !!name && addressNames(address, name));
  return [address, cityInAddress ? null : city].filter(Boolean).join(", ") || null;
}

/**
 * "אייס סטורי, דיזנגוף 50, תל אביב־יפו" — the name in the UI language, then the
 * place, so two branches of a chain do not share a title.
 */
export function restaurantTitle(facts: RestaurantFacts, lang: Lang, t: Strings): string {
  const name = pickName(lang, facts.nameHe, facts.nameEn);
  const place = restaurantPlace(facts, lang, t);
  return place ? `${name}, ${place}` : name;
}

/** Name and place, and that status is checked live — the static page's own text. */
export function restaurantDescription(facts: RestaurantFacts, lang: Lang, t: Strings): string {
  return t.staticPage.restaurantDescription(
    pickName(lang, facts.nameHe, facts.nameEn),
    restaurantPlace(facts, lang, t),
  );
}

export function restaurantJsonLd(facts: RestaurantFacts, lang: Lang): Record<string, unknown> {
  const name = pickName(lang, facts.nameHe, facts.nameEn);
  const alternate = name === facts.nameHe ? facts.nameEn : facts.nameHe;
  return {
    "@context": "https://schema.org",
    "@type": "Restaurant",
    name,
    ...(alternate && alternate !== name ? { alternateName: alternate } : {}),
    url: absoluteUrl(`/r/${facts.id}`),
    address: {
      "@type": "PostalAddress",
      ...(facts.addressHe ? { streetAddress: facts.addressHe } : {}),
      ...(facts.cityHe ? { addressLocality: facts.cityHe } : {}),
      addressCountry: "IL",
    },
    ...(facts.geo
      ? { geo: { "@type": "GeoCoordinates", latitude: facts.geo.lat, longitude: facts.geo.lon } }
      : {}),
    ...(facts.phone ? { telephone: facts.phone } : {}),
    ...(facts.website ? { sameAs: facts.website } : {}),
  };
}

/**
 * The head for `/r/<id>` in each of its three states: still loading (the brand
 * title, so the previous route's title does not linger over a page that is not it),
 * loaded, and not in our records — which is a page not worth indexing.
 */
export function restaurantHead(
  facts: RestaurantFacts | null,
  id: string,
  lang: Lang,
  t: Strings,
  missing = false,
): DocumentHeadOptions {
  const canonicalPath = `/r/${id}`;
  if (missing) {
    return { title: t.states.notFound, description: t.seo.siteDescription, noindex: true };
  }
  if (!facts) return { description: t.seo.siteDescription, canonicalPath };
  return {
    title: restaurantTitle(facts, lang, t),
    description: restaurantDescription(facts, lang, t),
    canonicalPath,
    ogType: "place",
    jsonLd: restaurantJsonLd(facts, lang),
  };
}
