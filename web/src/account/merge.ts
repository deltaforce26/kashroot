/**
 * How a device and an account come back together. Pure functions, no I/O.
 *
 * `base` is the last copy both sides agreed on. With it a missing row means someone
 * removed it; without it (first sign-in) nothing can be read as a removal, so the two
 * are united.
 *
 * Lists merge by themselves, because a union of saved places is what anyone would
 * want. Profiles never do: the whitelist decides every verdict, so two different ones
 * are a question for their owner and are never blended.
 */

import type { KashrutProfile } from "../profile/profile";
import type { SavedList, SavedPlace } from "../saved/saved";
import { sameProfile, sameSnapshot } from "./wire";

/* ── Lists ───────────────────────────────────────────────────────────────── */

const nameKey = (list: SavedList): string => list.name.trim().toLocaleLowerCase();
const byId = (lists: SavedList[]) => new Map(lists.map((list) => [list.id, list]));

/** Account order first, then what only this device has — so every device converges. */
function mergePlaces(
  base: SavedPlace[] | null,
  local: SavedPlace[],
  remote: SavedPlace[],
): SavedPlace[] {
  const was = new Map((base ?? []).map((place) => [place.restaurantId, place]));
  const mine = new Map(local.map((place) => [place.restaurantId, place]));
  const theirs = new Map(remote.map((place) => [place.restaurantId, place]));

  const merged: SavedPlace[] = [];
  for (const [id, place] of theirs) {
    const own = mine.get(id);
    const before = was.get(id);
    if (!own) {
      if (!before) merged.push(place);
      continue;
    }
    // Saved again here since the last sync: this device's snapshot is the newer one.
    const keepOwn = before && !sameSnapshot(own, before) && sameSnapshot(place, before);
    merged.push(
      keepOwn
        ? {
            ...place,
            verdictAtSave: own.verdictAtSave,
            certifierLabel: own.certifierLabel,
            savedAt: own.savedAt,
          }
        : place,
    );
  }
  for (const [id, place] of mine) {
    if (!theirs.has(id) && !was.has(id)) merged.push(place);
  }
  return merged;
}

function mergeList(base: SavedList | null, local: SavedList, remote: SavedList): SavedList {
  const renamedHere = base !== null && local.name !== base.name && remote.name === base.name;
  return {
    id: remote.id,
    name: renamedHere ? local.name : remote.name,
    places: mergePlaces(base?.places ?? null, local.places, remote.places),
  };
}

/** Folds lists sharing a name into the first of them. */
function foldByName(lists: SavedList[]): SavedList[] {
  const folded = new Map<string, SavedList>();
  for (const list of lists) {
    const key = nameKey(list);
    const first = folded.get(key);
    folded.set(
      key,
      first ? { ...first, places: mergePlaces(null, list.places, first.places) } : list,
    );
  }
  return [...folded.values()];
}

/** First sign-in: everything from both sides, one list per name, device ids kept. */
function uniteLists(local: SavedList[], remote: SavedList[]): SavedList[] {
  const mine = foldByName(local);
  const theirs = foldByName(remote);
  const used = new Set<string>();
  const united = theirs.map((list) => {
    const twin =
      mine.find((own) => nameKey(own) === nameKey(list)) ??
      mine.find((own) => own.id === list.id && !used.has(own.id));
    if (!twin || used.has(twin.id)) return list;
    used.add(twin.id);
    return { ...mergeList(null, twin, list), id: twin.id };
  });
  // A name match may have taken an id that another account list was already using.
  const seen = new Set<string>();
  const unique: SavedList[] = [];
  for (const list of [...united, ...mine.filter((own) => !used.has(own.id))]) {
    if (seen.has(list.id)) {
      const at = unique.findIndex((kept) => kept.id === list.id);
      const kept = unique[at]!;
      unique[at] = { ...kept, places: mergePlaces(null, list.places, kept.places) };
      continue;
    }
    seen.add(list.id);
    unique.push(list);
  }
  return unique;
}

/**
 * Three-way merge of the whole set. `base === null` means there was never a sync.
 *
 * Two devices that each start a list called "Saved" mean the same list, and the first
 * sign-in of a device can give an account list that device's id. So a list one side
 * has under a new id is paired with the other side's list of the same name; from then
 * on the account's id wins, which is what makes the devices settle on one.
 */
export function mergeLists(
  base: SavedList[] | null,
  local: SavedList[],
  remote: SavedList[],
): SavedList[] {
  if (base === null) return uniteLists(local, remote);

  const was = byId(base);
  const mine = byId(local);
  const theirs = byId(remote);

  // remote id -> the local list that is the same list under another id.
  const twinOf = new Map<string, SavedList>();
  const paired = new Set<string>();
  for (const list of remote) {
    if (mine.has(list.id)) continue;
    const twin = local.find(
      (own) =>
        !theirs.has(own.id) &&
        !paired.has(own.id) &&
        nameKey(own) === nameKey(list) &&
        // At least one of the two ids is new. Two known ids are two known lists.
        !(was.has(own.id) && was.has(list.id)),
    );
    if (!twin) continue;
    twinOf.set(list.id, twin);
    paired.add(twin.id);
  }

  const merged: SavedList[] = [];
  for (const list of remote) {
    const own = mine.get(list.id) ?? twinOf.get(list.id);
    if (own) {
      merged.push(mergeList(was.get(list.id) ?? was.get(own.id) ?? null, own, list));
    } else if (!was.has(list.id)) {
      merged.push(list);
    }
  }
  for (const list of local) {
    if (!theirs.has(list.id) && !paired.has(list.id) && !was.has(list.id)) merged.push(list);
  }
  return merged;
}

/* ── Profile ─────────────────────────────────────────────────────────────── */

export type ProfileDecision =
  /** Nothing to do, and nothing newly agreed on. */
  | "none"
  /** Both sides say the same; remember it as the base. */
  | "agreed"
  | "takeRemote"
  | "pushLocal"
  | "ask";

/**
 * `local` and `remote` are finished, usable profiles or null.
 *
 * `localReset`: the user pressed "reset profile" and has not chosen a new one yet.
 * The account copy must not undo that by reappearing under them.
 *
 * `remoteUsable`: false when the account names a certifier the records no longer
 * hold. Taking it would get it discarded on arrival, so it is never taken.
 */
export function decideProfile({
  base,
  local,
  remote,
  localReset = false,
  remoteUsable = true,
}: {
  base: KashrutProfile | null;
  local: KashrutProfile | null;
  remote: KashrutProfile | null;
  localReset?: boolean;
  remoteUsable?: boolean;
}): ProfileDecision {
  if (!remote) return local ? "pushLocal" : "none";
  if (!local) return localReset || !remoteUsable ? "none" : "takeRemote";
  if (sameProfile(local, remote)) return "agreed";
  if (base) {
    if (sameProfile(remote, base)) return "pushLocal";
    if (sameProfile(local, base)) return remoteUsable ? "takeRemote" : "none";
  }
  return "ask";
}
