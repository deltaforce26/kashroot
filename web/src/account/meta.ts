/**
 * What this device remembers about the account, in `localStorage`.
 *
 * Three small things. *Who is signed in* — an account id, so that a visitor who never
 * signed in causes no account request at all, and so tabs notice each other signing
 * in and out. *The sync record* — whose data this device holds and the last copy the
 * account acknowledged, which outlives a sign-out: it is what stops one person's
 * profile from being merged into the next person's account. *The nudge* — whether the
 * one offer to sign in after a first save was already made.
 *
 * No email, name or token is stored here.
 */

import type { KashrutProfile } from "../profile/profile";
import { PROFILE_SCHEMA_VERSION, parseProfile } from "../profile/storage";
import { parseSaved, type SavedList } from "../saved/saved";
import { createMirror, readRaw } from "../storageMirror";

export const SIGNED_IN_KEY = "kashroot.account.user";
export const SYNC_KEY = "kashroot.sync.v1";
export const NUDGE_KEY = "kashroot.account.nudged";

function writeRaw(key: string, raw: string | null): void {
  try {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch {
    // Storage full or blocked: the mirror still holds the value for this session.
  }
}

/* ── Who is signed in ────────────────────────────────────────────────────── */

export function createSignedInFlag() {
  return createMirror<string | null>(
    SIGNED_IN_KEY,
    () => readRaw(SIGNED_IN_KEY),
    (id) => writeRaw(SIGNED_IN_KEY, id),
  );
}

/* ── The sync record ─────────────────────────────────────────────────────── */

export interface SyncRecord {
  /** Whose data this device holds. */
  userId: string;
  /**
   * That account was deleted from here. The data stayed, and so does the fact that it
   * is not the next person's: without this it would be united into their account.
   */
  ownerDeleted: boolean;
  /**
   * The run of sync the base belongs to. Switching sync off deletes the account's copy,
   * so a base from an earlier run would make everything look removed.
   */
  syncEpoch: number | null;
  /** Last acknowledged profile; null when there is none. */
  profile: KashrutProfile | null;
  profileRevision: number;
  /** Last acknowledged lists; null means never synced, `[]` means synced and empty. */
  lists: SavedList[] | null;
  listsRevision: number;
  /** Saved here, unknown to the account's records. Kept on the device only. */
  dropped: string[];
  /** "Reset profile" was pressed and no new profile chosen yet. */
  profileReset: boolean;
  /** The account profile the user already declined to decide about. */
  dismissedConflict: string | null;
}

export function newRecord(userId: string): SyncRecord {
  return {
    userId,
    ownerDeleted: false,
    syncEpoch: null,
    profile: null,
    profileRevision: 0,
    lists: null,
    listsRevision: 0,
    dropped: [],
    profileReset: false,
    dismissedConflict: null,
  };
}

/** The same owner with nothing agreed on: the next sync unites instead of diffing. */
export function withoutBase(record: SyncRecord): SyncRecord {
  return { ...newRecord(record.userId), profileReset: record.profileReset };
}

function revision(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function parseRecord(raw: string | null): SyncRecord | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const userId = record["userId"];
  if (typeof userId !== "string" || userId.length === 0) return null;
  const profile = record["profile"];
  const dropped = record["dropped"];
  const dismissed = record["dismissedConflict"];
  const epoch = record["syncEpoch"];
  return {
    userId,
    ownerDeleted: record["ownerDeleted"] === true,
    syncEpoch: typeof epoch === "number" ? epoch : null,
    profile:
      profile && typeof profile === "object"
        ? parseProfile(JSON.stringify({ ...profile, version: PROFILE_SCHEMA_VERSION }))
        : null,
    profileRevision: revision(record["profileRevision"]),
    lists: parseSaved(JSON.stringify({ lists: record["lists"] }))?.lists ?? null,
    listsRevision: revision(record["listsRevision"]),
    dropped: Array.isArray(dropped)
      ? dropped.filter((id): id is string => typeof id === "string")
      : [],
    profileReset: record["profileReset"] === true,
    dismissedConflict: typeof dismissed === "string" ? dismissed : null,
  };
}

export function createRecordStore() {
  return createMirror<SyncRecord | null>(
    SYNC_KEY,
    () => parseRecord(readRaw(SYNC_KEY)),
    (record) => writeRaw(SYNC_KEY, record === null ? null : JSON.stringify(record)),
  );
}

/* ── The one offer after a first save ────────────────────────────────────── */

export function wasNudged(): boolean {
  return readRaw(NUDGE_KEY) === "1";
}

export function markNudged(): void {
  writeRaw(NUDGE_KEY, "1");
}
