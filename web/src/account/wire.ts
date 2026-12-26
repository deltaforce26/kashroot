/**
 * Device shape ↔ account shape, and what "the same" means on each side.
 *
 * Reading is strict: an answer this version cannot fully parse throws. Skipping a row
 * it did not understand would make that row look deleted, and the next push would
 * delete it for real.
 */

import { PROFILE_SCHEMA_VERSION, parseProfile } from "../profile/storage";
import { isProfileUsable, type KashrutProfile } from "../profile/profile";
import { parsePlace, type SavedList, type SavedPlace } from "../saved/saved";
import type { WireList, WirePlace, WirePlaceIn, WireProfile } from "./api";

/** The server's caps. Past them the whole write is refused, so they are checked first. */
export const MAX_LISTS = 100;
export const MAX_PLACES_PER_LIST = 500;
const MAX_LABEL = 300;
const MAX_NAME = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class UnreadableAnswerError extends Error {}

/* ── Profile ─────────────────────────────────────────────────────────────── */

/** Only a finished profile with something in it is ever sent or compared. */
export function syncable(profile: KashrutProfile): KashrutProfile | null {
  return profile.completedOnboarding && isProfileUsable(profile) ? profile : null;
}

export function profileFromWire(wire: WireProfile | null): KashrutProfile | null {
  if (wire === null) return null;
  // One validator for a profile from storage and from the account.
  const parsed = parseProfile(
    JSON.stringify({
      version: PROFILE_SCHEMA_VERSION,
      presetId: wire.preset_id,
      whitelist: wire.whitelist,
      requiredAttributes: wire.required_attributes,
      completedOnboarding: true,
    }),
  );
  if (!parsed) throw new UnreadableAnswerError();
  return syncable(parsed);
}

/** One entry per certifier: the server refuses a whitelist that names one twice. */
function uniqueWhitelist(profile: KashrutProfile): KashrutProfile["whitelist"] {
  const entries = new Map<string, KashrutProfile["whitelist"][number]>();
  for (const entry of profile.whitelist) {
    if (!entries.has(entry.certifier_id)) entries.set(entry.certifier_id, entry);
  }
  return [...entries.values()];
}

export function profileToWire(profile: KashrutProfile): WireProfile {
  return {
    preset_id: profile.presetId,
    whitelist: uniqueWhitelist(profile),
    required_attributes: [...new Set(profile.requiredAttributes)],
  };
}

/**
 * Do two profiles ask the same thing of a certificate? Order is irrelevant, and so is
 * the preset marker: it only highlights a row in onboarding.
 */
export function sameProfile(a: KashrutProfile, b: KashrutProfile): boolean {
  return profileKey(a) === profileKey(b);
}

export function profileKey(profile: KashrutProfile): string {
  return JSON.stringify([
    uniqueWhitelist(profile).map((entry) => `${entry.certifier_id}:${entry.min_level}`).sort(),
    [...new Set(profile.requiredAttributes)].sort(),
  ]);
}

/* ── Lists ───────────────────────────────────────────────────────────────── */

function placeFromWire(wire: WirePlace): SavedPlace {
  const place = parsePlace({
    restaurantId: wire.restaurant_id,
    nameHe: wire.name_he,
    nameEn: wire.name_en,
    cityHe: wire.city_he,
    dietType: wire.diet_type,
    verdictAtSave: wire.verdict_at_save,
    certifierLabel: wire.certifier_label,
    savedAt: wire.saved_at,
  });
  if (!place) throw new UnreadableAnswerError();
  return place;
}

export function listsFromWire(wire: WireList[]): SavedList[] {
  if (!Array.isArray(wire)) throw new UnreadableAnswerError();
  return wire.map((list) => {
    if (typeof list?.client_id !== "string" || typeof list.name !== "string") {
      throw new UnreadableAnswerError();
    }
    return { id: list.client_id, name: list.name, places: list.places.map(placeFromWire) };
  });
}

function instant(iso: string): number {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? 0 : time;
}

/** An id that is not a UUID cannot be in the database, and would fail the whole write. */
export function isSendable(place: SavedPlace): boolean {
  return UUID.test(place.restaurantId);
}

export function listsToWire(lists: SavedList[]): WireList<WirePlaceIn>[] {
  // Two lists under one id would fail the whole write; the merge never produces them.
  const unique = [...new Map(lists.map((list) => [list.id, list])).values()];
  return unique.map((list) => ({
    client_id: list.id,
    name: list.name.slice(0, MAX_NAME),
    places: list.places.filter(isSendable).map((place) => ({
      restaurant_id: place.restaurantId,
      verdict_at_save: place.verdictAtSave,
      certifier_label: place.certifierLabel?.slice(0, MAX_LABEL) ?? null,
      saved_at: new Date(instant(place.savedAt)).toISOString(),
    })),
  }));
}

/** What was recorded when the place was saved. Timestamps compare as instants. */
export function sameSnapshot(a: SavedPlace, b: SavedPlace): boolean {
  return (
    a.verdictAtSave === b.verdictAtSave &&
    a.certifierLabel === b.certifierLabel &&
    instant(a.savedAt) === instant(b.savedAt)
  );
}

/** Equal as far as the account stores them; restaurant names are not the user's data. */
export function sameLists(a: SavedList[], b: SavedList[]): boolean {
  return (
    a.length === b.length &&
    a.every((list, i) => {
      const other = b[i]!;
      return (
        list.id === other.id &&
        list.name === other.name &&
        list.places.length === other.places.length &&
        list.places.every((place, j) => {
          const twin = other.places[j]!;
          return place.restaurantId === twin.restaurantId && sameSnapshot(place, twin);
        })
      );
    })
  );
}
