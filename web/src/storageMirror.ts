/**
 * A value kept in memory and in `localStorage`, where storage wins when it moves.
 *
 * Another tab writes the same keys. A tab that only read storage at startup would
 * later write its old copy over the other tab's change — and once the account sync
 * compares this device with what it last acknowledged, a change this tab never saw
 * would even look like a deletion. So every read notices a write made elsewhere.
 *
 * Where storage is full or blocked the raw text never changes, and the value in
 * memory carries on for the session.
 */

export interface StorageMirror<T> {
  /** The current value, re-read first if someone else wrote the key. */
  get(): T;
  set(value: T): void;
}

export function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function createMirror<T>(
  key: string,
  load: () => T,
  persist: (value: T) => void,
): StorageMirror<T> {
  let value = load();
  let raw = readRaw(key);
  return {
    get() {
      const now = readRaw(key);
      if (now !== raw) {
        raw = now;
        value = load();
      }
      return value;
    },
    set(next) {
      value = next;
      persist(next);
      raw = readRaw(key);
    },
  };
}
