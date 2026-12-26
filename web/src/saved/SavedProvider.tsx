/**
 * Saved-list state. Every mutation writes straight back to
 * `localStorage` so a reload — or an offline launch from the home screen — sees
 * exactly what the user saved.
 *
 * Every mutation is one commit over the pure functions in `./saved`, applied to the
 * latest state rather than to the one captured in this render: another tab, or a sync
 * landing between a render and a tap, must not be written over by the tap.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createMirror } from "../storageMirror";
import {
  SAVED_KEY,
  addPlace,
  createList,
  isSaved,
  loadSaved,
  persistSaved,
  removeList,
  removePlace,
  removePlaceFromList,
  type SavedList,
  type SavedPlace,
  type SavedState,
} from "./saved";

interface SavedValue {
  state: SavedState;
  isSaved: (restaurantId: string) => boolean;
  /** Saves into the named list, creating it on first use. The heart's quick path. */
  save: (place: SavedPlace, listName: string) => void;
  /** Saves into one existing list, by id — what every list picker commits through. */
  addToList: (listId: string, place: SavedPlace) => void;
  /** Removes the place from every list — what un-hearting a restaurant means. */
  unsave: (restaurantId: string) => void;
  /** Creates a list, optionally already holding places. One commit. */
  addList: (name: string, places?: SavedPlace[]) => SavedList;
  /** Removes one place from one list, leaving any other list holding it alone. */
  removeFromList: (listId: string, restaurantId: string) => void;
  deleteList: (listId: string) => void;
  /** The state right now, for code that runs outside a render (the account sync). */
  current: () => SavedState;
  /** Swaps in a whole state: a sync result, or an empty one. */
  replaceAll: (next: SavedState) => void;
}

const SavedContext = createContext<SavedValue | null>(null);

export function SavedProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => createMirror(SAVED_KEY, loadSaved, persistSaved));
  const [state, setState] = useState<SavedState>(() => store.get());

  const commit = useCallback(
    (next: SavedState) => {
      store.set(next);
      setState(next);
    },
    [store],
  );

  // A save made in another tab shows up here too.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SAVED_KEY || event.key === null) setState(store.get());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [store]);

  const value = useMemo<SavedValue>(
    () => ({
      state,
      isSaved: (restaurantId) => isSaved(state, restaurantId),
      save: (place, listName) => {
        let next = store.get();
        let list = next.lists.find((candidate) => candidate.name === listName);
        if (!list) {
          const [created, madeList] = createList(next, listName);
          next = created;
          list = madeList;
        }
        commit(addPlace(next, list.id, place));
      },
      addToList: (listId, place) => commit(addPlace(store.get(), listId, place)),
      unsave: (restaurantId) => commit(removePlace(store.get(), restaurantId)),
      addList: (name, places = []) => {
        const [next, list] = createList(store.get(), name, places);
        commit(next);
        return list;
      },
      removeFromList: (listId, restaurantId) =>
        commit(removePlaceFromList(store.get(), listId, restaurantId)),
      deleteList: (listId) => commit(removeList(store.get(), listId)),
      current: store.get,
      replaceAll: commit,
    }),
    [state, commit, store],
  );

  return <SavedContext.Provider value={value}>{children}</SavedContext.Provider>;
}

export function useSaved(): SavedValue {
  const value = useContext(SavedContext);
  if (!value) throw new Error("useSaved must be used inside <SavedProvider>");
  return value;
}
