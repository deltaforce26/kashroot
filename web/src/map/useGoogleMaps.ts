/**
 * Loads the Google Maps JavaScript API, or reports honestly that it could not.
 *
 * Key handling: the browser key comes from `VITE_GOOGLE_MAPS_BROWSER_KEY` in
 * `web/.env.local` (gitignored). It is a separate, referrer-restricted browser key.
 * The server-side Geocoding key in the repo root `.env` is deliberately never read
 * here — a server key in a client bundle is a key published to the world.
 *
 * Three outcomes, and the map screen has a real design for all three:
 *   - `absent`  — no key configured. Expected on a fresh clone.
 *   - `error`   — script blocked, offline, bad key, quota exhausted.
 *   - `ready`   — a real map.
 * `absent` and `error` both fall back to the design's striped placeholder with a
 * short line saying why. The demo must never show a grey rectangle or a Google
 * error overlay.
 *
 * The script is fetched from Google at runtime and is deliberately not precached by
 * the service worker: an offline launch resolves to `error` and the fallback, rather
 * than hanging on a request that cannot complete.
 */

import { useEffect, useState } from "react";
import { importLibrary, setOptions } from "@googlemaps/js-api-loader";
import { SERVICE_COUNTRIES } from "../config";

export type MapsStatus = "absent" | "loading" | "ready" | "error";

/** Empty string when unset, which is how Vite renders a missing env var. */
const BROWSER_KEY: string = import.meta.env["VITE_GOOGLE_MAPS_BROWSER_KEY"] ?? "";

export function hasMapsKey(): boolean {
  return BROWSER_KEY.trim().length > 0;
}

/**
 * Map ID, required by advanced markers — a map built without one draws no pins at
 * all. `VITE_GOOGLE_MAPS_MAP_ID` names a real ID from the Cloud console, which is
 * what lets the map be restyled there without a deploy; unset, we fall back to
 * Google's documented development ID so a fresh clone still shows a working map.
 */
export const MAP_ID: string =
  import.meta.env["VITE_GOOGLE_MAPS_MAP_ID"]?.trim() || "DEMO_MAP_ID";

export interface MapsLibs {
  maps: google.maps.MapsLibrary;
  marker: google.maps.MarkerLibrary;
}

let libsPromise: Promise<MapsLibs> | null = null;
let configured = false;

/**
 * Loader options are global and may only be set once — the map screen and the
 * address lookup both go through here so the second caller cannot re-key the loader
 * out from under the first. `language` follows the UI so labels match its direction,
 * and `region: "IL"` gives Israeli place naming and boundaries.
 */
function configure(language: "he" | "en"): void {
  if (configured) return;
  setOptions({ key: BROWSER_KEY, v: "weekly", language, region: "IL" });
  configured = true;
}

/**
 * One load for the app's lifetime — mounting the map screen twice must not pull the
 * script twice.
 *
 * The two imports are deliberately sequential, not a `Promise.all`. The loader puts
 * every library requested before the bootstrap script exists into the script URL's
 * `libraries=` parameter, and a library named there is connected through the legacy
 * path — which never registers `<gmp-advanced-marker>` as a custom element. The class
 * is still handed to us, so the breakage surfaces late and obscurely: constructing an
 * advanced marker throws from inside the API. Awaiting `maps` first means `marker` is
 * requested after the bootstrap, through `importLibrary` proper, which registers it.
 */
function loadLibs(language: "he" | "en"): Promise<MapsLibs> {
  if (!libsPromise) {
    configure(language);
    libsPromise = (async () => {
      const maps = await importLibrary("maps");
      const marker = await importLibrary("marker");
      return { maps, marker };
    })();
  }
  return libsPromise;
}

/** One address candidate: what to show, and the point to measure from. */
export interface GeocodeCandidate {
  label: string;
  point: { lat: number; lon: number };
}

/** The most candidates worth offering; past this the list stops being a choice. */
const MAX_CANDIDATES = 5;

let geocoderPromise: Promise<google.maps.Geocoder> | null = null;

function loadGeocoder(language: "he" | "en"): Promise<google.maps.Geocoder> {
  if (!geocoderPromise) {
    configure(language);
    geocoderPromise = importLibrary("geocoding").then((lib) => new lib.Geocoder());
  }
  return geocoderPromise;
}

/** Whether a geocoder result lies in one of `SERVICE_COUNTRIES`. */
function inServiceCountry(result: google.maps.GeocoderResult): boolean {
  const countries: readonly string[] = SERVICE_COUNTRIES;
  return result.address_components.some(
    (component) => component.types.includes("country") && countries.includes(component.short_name),
  );
}

/**
 * Address text -> candidate points in the countries Kashroot covers
 * (`SERVICE_COUNTRIES`). The JS geocoder restricts to one country at most, so the
 * request keeps only the `IL` region bias (a Hebrew address still prefers Israel)
 * and results in any other country are dropped here.
 *
 * Rejects rather than returning an empty list when the lookup itself failed (no key,
 * blocked script, offline, quota): "we could not look that up" and "there is no such
 * place" are different answers and the sheet says different things about them. An
 * empty array means the lookup worked and found nothing.
 *
 * The typed address is sent to Google's geocoder. Together with `suggestAddresses`
 * below, this is the one place in the app where a user's location text leaves our own
 * server. It is never persisted here.
 */
export async function geocodeAddress(
  query: string,
  language: "he" | "en",
): Promise<GeocodeCandidate[]> {
  if (!hasMapsKey()) throw new Error("No maps key configured");
  const geocoder = await loadGeocoder(language);
  let response: google.maps.GeocoderResponse;
  try {
    response = await geocoder.geocode({
      address: query,
      region: "IL",
    });
  } catch (error) {
    // ZERO_RESULTS arrives as a rejection, and it is the one failure that means
    // "no such place" rather than "the lookup broke".
    if (String(error).includes("ZERO_RESULTS")) return [];
    throw error;
  }
  return response.results
    .filter(inServiceCountry)
    .slice(0, MAX_CANDIDATES)
    .map((result) => ({
      label: result.formatted_address,
      point: {
        lat: result.geometry.location.lat(),
        lon: result.geometry.location.lng(),
      },
    }));
}

/** Address components naming an area, finest first: the first one a result has is the name. */
const AREA_COMPONENT_TYPES = ["neighborhood", "sublocality", "locality"] as const;

/**
 * A point -> the name of the area it is in (neighbourhood, else sublocality, else city),
 * for a label such as "restaurants near Florentin". Null when Google has no such name.
 *
 * Rejects without a key or when the lookup itself failed, like `geocodeAddress`; the
 * caller falls back to a generic label, since a name is a nicety and never a reason to
 * say anything out loud.
 *
 * This sends the point to Google's geocoder. It is the one place the device position
 * leaves the app other than to our own server. It happens once per device fix (also for
 * one silently restored on load; never again on a language toggle or on another screen)
 * and only for the placeholder's sake, and the point is never persisted or logged here.
 */
export async function reverseGeocodeArea(
  point: { lat: number; lon: number },
  language: "he" | "en",
): Promise<string | null> {
  if (!hasMapsKey()) throw new Error("No maps key configured");
  const geocoder = await loadGeocoder(language);
  let response: google.maps.GeocoderResponse;
  try {
    response = await geocoder.geocode({ location: { lat: point.lat, lng: point.lon } });
  } catch (error) {
    if (String(error).includes("ZERO_RESULTS")) return null;
    throw error;
  }
  const components = response.results[0]?.address_components ?? [];
  for (const type of AREA_COMPONENT_TYPES) {
    const name = components.find((component) => component.types.includes(type))?.long_name;
    if (name) return name;
  }
  return null;
}

/**
 * One completion offered while the user is still typing. It carries no point: a
 * prediction is only a name, and looking the point up is a second, billed call, so it
 * is made for the one suggestion that gets picked and for none of the others.
 */
export interface AddressSuggestion {
  id: string;
  label: string;
  resolve(): Promise<GeocodeCandidate>;
}

let placesPromise: Promise<google.maps.PlacesLibrary> | null = null;

function loadPlaces(language: "he" | "en"): Promise<google.maps.PlacesLibrary> {
  if (!placesPromise) {
    configure(language);
    placesPromise = importLibrary("places").catch((error: unknown) => {
      // Cleared so the next keystroke can retry once the network is back.
      placesPromise = null;
      throw error;
    });
  }
  return placesPromise;
}

/**
 * Google bills autocomplete per session, not per keystroke, as long as every request
 * of one typing run carries the same token and the run ends in a details fetch. The
 * token is therefore kept across calls and dropped by `resolve`, which is that fetch.
 */
let sessionToken: google.maps.places.AutocompleteSessionToken | null = null;

/**
 * Partial address text -> completions, restricted to the countries Kashroot covers.
 *
 * Needs "Places API (New)" enabled on the browser key. Rejects when the lookup itself
 * failed, like `geocodeAddress`; an empty array means it worked and had nothing to
 * offer. The sheet treats a rejection here as silence rather than as an error, because
 * nobody asked a question yet — the submitted lookup is what answers out loud.
 *
 * This sends the text to Google as it is typed, not only on submit. It is never
 * persisted here.
 */
export async function suggestAddresses(
  query: string,
  language: "he" | "en",
): Promise<AddressSuggestion[]> {
  if (!hasMapsKey()) throw new Error("No maps key configured");
  const places = await loadPlaces(language);
  sessionToken ??= new places.AutocompleteSessionToken();
  const { suggestions } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
    input: query,
    language,
    region: "il",
    includedRegionCodes: SERVICE_COUNTRIES.map((country) => country.toLowerCase()),
    sessionToken,
  });
  return suggestions
    .flatMap((suggestion) => (suggestion.placePrediction ? [suggestion.placePrediction] : []))
    .slice(0, MAX_CANDIDATES)
    .map((prediction) => {
      const label = prediction.text.text;
      return {
        id: prediction.placeId,
        label,
        resolve: async () => {
          const place = prediction.toPlace();
          try {
            await place.fetchFields({ fields: ["location"] });
          } finally {
            sessionToken = null;
          }
          if (!place.location) throw new Error("Place has no location");
          return { label, point: { lat: place.location.lat(), lon: place.location.lng() } };
        },
      };
    });
}

export function useGoogleMaps(language: "he" | "en"): {
  status: MapsStatus;
  libs: MapsLibs | null;
} {
  const [status, setStatus] = useState<MapsStatus>(() => (hasMapsKey() ? "loading" : "absent"));
  const [libs, setLibs] = useState<MapsLibs | null>(null);

  useEffect(() => {
    if (!hasMapsKey()) {
      setStatus("absent");
      return;
    }
    let cancelled = false;
    setStatus("loading");
    loadLibs(language)
      .then((loaded) => {
        if (cancelled) return;
        setLibs(loaded);
        setStatus("ready");
      })
      .catch(() => {
        if (cancelled) return;
        // Offline, blocked, bad key, quota — all the same to the user: no map.
        // Cleared so a later mount can retry once the network is back.
        libsPromise = null;
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [language]);

  return { status, libs };
}
