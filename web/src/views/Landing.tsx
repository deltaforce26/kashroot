/**
 * The front door for a visitor with no profile — which is every crawler, and every
 * first-time visitor who typed the address rather than following a shared link.
 *
 * Until now `/` sent anyone without a usable profile to onboarding, so the site's
 * root was a redirect: nothing for Google to index, and no page from which the
 * restaurant pages were linked. This screen is the root instead. Three parts: what
 * the app does and one button into onboarding; every city in the records with a
 * sample of its restaurants, each row a real anchor to `/r/<id>` — the links that
 * get the long tail crawled; and one sentence saying the rows are facts, not
 * rulings. With a profile the same address renders Home; see `HomeRoute` in App.tsx.
 *
 * What it never shows is a verdict, for the reason `RestaurantPublic` gives: a
 * verdict is (Certificate × Profile) and there is no profile here. The directory
 * the API hands it carries none either — names, addresses and certifier names.
 * Cities are listed alphabetically by the name the reader sees, each city's rows in
 * the API's alphabetical order: never a ranking. The hero and its call to
 * action do not depend on that request: a landing whose list failed to load still
 * says what the app is and still leads into onboarding.
 *
 * A returning user on a new device lands here too, so there is a small way to sign in;
 * once their account's profile arrives, this address is Home (`HomeRoute`).
 *
 * No tab bar: every tab is behind the gate, and this is the screen before the app.
 * The call to action carries no `from`: onboarding's default return is `/`, which
 * is Home the moment a profile exists.
 */

import { useId, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import type { DirectoryCityView } from "../api/viewmodel";
import { LandingAccount } from "../components/account/LandingAccount";
import { DirectoryRow } from "../components/directory";
import { ErrorState, LoadingList, OfflineBanner } from "../components/states";
import { isNetworkError, useDirectory } from "../hooks/useApi";
import { useI18n } from "../i18n/I18nProvider";
import { cityDisplayName, cityPath } from "../seo/directoryHead";
import { siteHead } from "../seo/siteHead";
import { useDocumentHead } from "../seo/useDocumentHead";

/** Where the hero's secondary link points: the city list further down this screen. */
const CITIES_ID = "cities";

/** The Kaf Bowl at rest — the launch screen's mark, drawn and still. */
function BrandMark() {
  return (
    <svg viewBox="0 0 120 120" width="36" height="36" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="landingMark" x1="20" y1="20" x2="100" y2="100" gradientUnits="userSpaceOnUse">
          <stop stopColor="var(--mark-from)" />
          <stop stopColor="var(--mark-to)" offset="1" />
        </linearGradient>
      </defs>
      <path
        d="M24 46v12c0 20 16 36 36 36s36-16 36-36V46"
        stroke="url(#landingMark)"
        strokeWidth="15"
        strokeLinecap="round"
      />
      <circle cx="60" cy="20" r="9" fill="url(#landingMark)" />
    </svg>
  );
}

function CityPanel({ city }: { city: DirectoryCityView }) {
  const { t, lang } = useI18n();
  const headingId = useId();
  // The records spell cities in Hebrew, and in Hebrew that is the heading. In
  // English: the records' own `city_en` when they have one, else the string table's
  // fallback for a launch city, else the city as the records spell it.
  const name = cityDisplayName(city.cityHe, city.cityEn, lang, t);
  // The city page lists every restaurant, where this panel samples. A city whose
  // records carry no slug has no page, and its heading stays plain text.
  const page = city.citySlug ? cityPath(city.citySlug) : null;

  return (
    <section className="panel glass" aria-labelledby={headingId}>
      <div className="landing__cityHead">
        <h3 id={headingId} className="landing__cityName">
          {page ? <Link to={page}>{name}</Link> : name}
        </h3>
        <span className="landing__count">{t.landing.restaurantCount(city.restaurantCount)}</span>
      </div>
      <ul className="landing__rows">
        {city.restaurants.map((restaurant) => (
          <DirectoryRow key={restaurant.id} restaurant={restaurant} />
        ))}
      </ul>
      {page && (
        <Link className="landing__showAll" to={page}>
          {t.landing.showAll}
        </Link>
      )}
    </section>
  );
}

export function Landing() {
  const { t, lang, setLang } = useI18n();
  useDocumentHead(siteHead(t));
  const { data, loading, error, reload } = useDirectory();

  // The list lives in the shell's own scroller, so a fragment link is scrolled by
  // hand where the browser supports it; the `href` stays for everything else.
  const browse = (event: MouseEvent<HTMLAnchorElement>) => {
    const target = document.getElementById(CITIES_ID);
    if (target && typeof target.scrollIntoView === "function") {
      event.preventDefault();
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div className="shell">
      <div className="shell__scroll" style={{ paddingTop: 28 }}>
        <header className="landing__hero">
          {/* The lockup, not UI copy — the Hebrew mark stays the mark in the English
              UI, as on the launch screen. */}
          <p className="landing__brand">
            <BrandMark />
            <span className="landing__brandHe">כשרות</span>
            <span className="landing__brandLatin">KASHROOT</span>
          </p>
          <h1 className="landing__title">{t.landing.tagline}</h1>
          <p className="landing__body">{t.landing.body}</p>
          <Link className="cta" to="/onboarding/preset">
            {t.landing.cta}
          </Link>
          <a className="landing__browse" href={`#${CITIES_ID}`} onClick={browse}>
            {t.landing.browse}
          </a>
          <LandingAccount />
        </header>

        <section id={CITIES_ID} className="landing__cities" aria-labelledby="landing-cities-title">
          <h2 id="landing-cities-title" className="landing__sectionTitle">
            {t.landing.citiesTitle}
          </h2>
          {loading ? (
            <LoadingList rows={3} label={t.landing.loading} />
          ) : error || !data ? (
            <>
              {isNetworkError(error) && <OfflineBanner />}
              <ErrorState isNetwork={isNetworkError(error)} onRetry={reload} />
            </>
          ) : (
            <>
              {/* Alphabetical by the heading the reader sees, so the order follows the
                  language toggle. The API's largest-first order stays for the search bar. */}
              {[...data.cities]
                .sort((a, b) =>
                  cityDisplayName(a.cityHe, a.cityEn, lang, t).localeCompare(
                    cityDisplayName(b.cityHe, b.cityEn, lang, t),
                    lang,
                  ),
                )
                .map((city) => (
                  <CityPanel key={city.cityHe} city={city} />
                ))}
              {/* A city's count is what we hold, not what the city has. Said here as
                  it is said under Home's list, so a number never reads as coverage. */}
              <p className="hint" style={{ margin: 0 }}>
                {t.states.coverageNoteEverywhere}
              </p>
            </>
          )}
        </section>

        <footer className="landing__foot">
          <p className="hint" style={{ margin: 0 }}>
            {t.landing.footer}
          </p>
          {/* The same control the profile screen has; this screen sits before it. */}
          <span className="segmented" role="group" aria-label={t.profile.language}>
            <button type="button" aria-pressed={lang === "he"} onClick={() => setLang("he")}>
              עברית
            </button>
            <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>
              English
            </button>
          </span>
        </footer>
      </div>
    </div>
  );
}
