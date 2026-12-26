/**
 * Keeps this device and the account in step. No React: it reads and writes the device
 * through `ports`, so every race in here can be driven from a test.
 *
 * One pass is: read the account, merge, write the device, and send only if the account
 * still lacks something. The device is re-read after every request, because the user
 * goes on tapping while one is in flight: what comes back is merged into what is there
 * *now*, never written over it.
 *
 * Nothing runs until `start`, which the provider calls only for an account whose owner
 * agreed to sync, on a device whose data is theirs.
 *
 * What starts a pass is an outside event — a local change, the tab coming back, a retry
 * press. A pass never starts another one for its own result, so an answer the server
 * keeps refusing (a 422, a dropped place) ends in an error state or in silence, not in
 * a loop.
 */

import type { KashrutProfile } from "../profile/profile";
import type { SavedList, SavedState } from "../saved/saved";
import type { StorageMirror } from "../storageMirror";
import { hasStatus, type AccountData, type SyncApi } from "./api";
import { decideProfile, mergeLists } from "./merge";
import { withoutBase, type SyncRecord } from "./meta";
import {
  MAX_LISTS,
  MAX_PLACES_PER_LIST,
  isSendable,
  listsFromWire,
  listsToWire,
  profileFromWire,
  profileKey,
  profileToWire,
  sameLists,
  sameProfile,
  syncable,
} from "./wire";

/** Long enough to gather a burst of taps, short enough to beat closing the app. */
export const PUSH_DELAY_MS = 1500;
/** Requests one part of a pass may spend on conflicts and on edits made meanwhile. */
const MAX_ROUNDS = 5;

export type SyncStatus = "idle" | "syncing" | "synced" | "pending" | "error";

export interface ProfileConflict {
  device: KashrutProfile;
  account: KashrutProfile;
  revision: number;
  /** False when the account's profile names a certifier no longer in the records. */
  accountUsable: boolean;
}

/** More saved than an account can hold: too many lists, or too many places in one. */
export type SyncLimit =
  | { kind: "lists"; count: number }
  | { kind: "places"; list: string; count: number };

export interface EngineState {
  status: SyncStatus;
  conflict: ProfileConflict | null;
  /** Why the lists are not being sent; the user can fix it by removing some. */
  limit: SyncLimit | null;
}

export const IDLE: EngineState = { status: "idle", conflict: null, limit: null };

export interface EnginePorts {
  api: SyncApi;
  record: StorageMirror<SyncRecord | null>;
  /** The signed-in account id as every tab sees it. */
  signedInUser: () => string | null;
  readProfile: () => KashrutProfile;
  writeProfile: (profile: KashrutProfile) => void;
  readLists: () => SavedState;
  writeLists: (state: SavedState) => void;
  /** Null until the certifier list has loaded. */
  knownCertifiers: () => ReadonlySet<string> | null;
  onState: (state: EngineState) => void;
  onUnauthorized: () => void;
  onSyncDisabled: () => void;
}

/** The session, the account or the device's owner changed under a running pass. */
class Superseded extends Error {}
/** The profile has to wait for the certifier list; the lists did not. */
class NotReady extends Error {}
class GaveUp extends Error {}
class OverLimit extends Error {}
/** Sync was switched off and on elsewhere between two requests of one pass. */
class NewEpoch extends Error {}

/** One pass at a time across tabs, where the browser can arrange it. */
async function exclusively(run: () => Promise<void>): Promise<void> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  if (!locks) return run();
  await locks.request("kashroot.sync", run);
}

export class SyncEngine {
  private userId: string | null = null;
  private generation = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private state: EngineState = IDLE;

  constructor(private readonly ports: EnginePorts) {}

  get active(): boolean {
    return this.userId !== null;
  }

  start(userId: string): void {
    this.halt();
    this.userId = userId;
    this.emit({ ...IDLE, status: "syncing" });
    void this.sync();
  }

  stop(): void {
    this.halt();
    this.userId = null;
    this.emit(IDLE);
  }

  /** Something on the device changed. Sends it shortly, if there is anything to send. */
  localChanged(): void {
    if (!this.active) return;
    // Back under a cap may also mean back to what the account already has.
    if (!this.isDirty() && !this.state.limit) return;
    if (this.state.status !== "syncing") this.emit({ status: "pending" });
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.sync(), PUSH_DELAY_MS);
  }

  /** Sends a waiting change now — the tab is about to be hidden. */
  flushWaiting(): void {
    if (this.timer) void this.sync();
  }

  /** Runs a pass; a call during one asks for another right after it. */
  sync(): Promise<void> {
    if (!this.active) return Promise.resolve();
    this.clearTimer();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const generation = this.generation;
    const run = this.passes(generation).finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  /** Tries to get everything into the account. Resolves to whether it did. */
  async flush(timeoutMs: number): Promise<boolean> {
    if (!this.active) return false;
    if (!this.isDirty()) return true;
    await Promise.race([
      this.sync(),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    return !this.isDirty();
  }

  /** Does the device hold anything the account has not acknowledged? */
  isDirty(): boolean {
    const record = this.ports.record.get();
    if (!record || record.userId !== this.userId) return false;
    const profile = syncable(this.ports.readProfile());
    if (profile && !(record.profile && sameProfile(profile, record.profile))) return true;
    const lists = this.ports.readLists().lists;
    if (record.lists === null) return lists.length > 0;
    return !sameLists(sendable(lists, record.dropped), record.lists);
  }

  /** The user picked a side. Until then neither copy moves. */
  resolveConflict(side: "device" | "account"): void {
    const conflict = this.state.conflict;
    if (!conflict || !this.active) return;
    if (side === "account" && !conflict.accountUsable) return;
    // Agreeing on the account's copy as the base makes the device's the only change.
    this.update({
      profile: conflict.account,
      profileRevision: conflict.revision,
      dismissedConflict: null,
      profileReset: false,
    });
    if (side === "account") this.ports.writeProfile(conflict.account);
    this.emit({ conflict: null });
    void this.sync();
  }

  /* ── One pass ──────────────────────────────────────────────────────────── */

  private async passes(generation: number): Promise<void> {
    do {
      this.again = false;
      this.emit({ status: "syncing" });
      try {
        await exclusively(() => this.pass(generation));
        if (generation !== this.generation) return;
        this.emit({ status: "synced" });
      } catch (error) {
        if (generation !== this.generation) return;
        if (error instanceof Superseded) return this.emit({ status: "pending" });
        // Whatever went wrong, the device already holds everything it held before.
        if (hasStatus(error, 401)) return this.ports.onUnauthorized();
        if (hasStatus(error, 403)) return this.ports.onSyncDisabled();
        this.emit({ status: error instanceof NotReady ? "pending" : "error" });
        return;
      }
    } while (this.again);
  }

  private async pass(generation: number): Promise<void> {
    this.check(generation);
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const data = await this.ports.api.getData();
      this.check(generation);
      this.adoptEpoch(data);
      try {
        return await this.syncData(data, generation);
      } catch (error) {
        // The rest of `data` is from the old run as well: start over with a fresh read.
        if (!(error instanceof NewEpoch)) throw error;
      }
    }
    throw new GaveUp();
  }

  /**
   * A copy from a new run of sync has nothing to do with the old base: against it,
   * whatever that copy lacks would look removed and be wiped here. Without a base the
   * lists are united and a differing profile is asked about, as on a first sync.
   */
  private adoptEpoch(data: AccountData): boolean {
    const record = this.record();
    const epoch = data.sync_epoch ?? null;
    if (record.syncEpoch === epoch) return false;
    this.ports.record.set({ ...withoutBase(record), syncEpoch: epoch });
    return true;
  }

  /** The read after a 409. */
  private async refetch(generation: number): Promise<AccountData> {
    const data = await this.ports.api.getData();
    this.check(generation);
    if (this.adoptEpoch(data)) throw new NewEpoch();
    return data;
  }

  private async syncData(data: AccountData, generation: number): Promise<void> {
    let failure: unknown = null;
    try {
      await this.syncProfile(data, generation);
    } catch (error) {
      if (error instanceof Superseded || error instanceof NewEpoch) throw error;
      if (hasStatus(error, 401) || hasStatus(error, 403)) throw error;
      failure = error;
    }
    // A profile that could not be sent does not hold the lists back.
    await this.syncLists(data, generation);
    if (failure) throw failure;
  }

  private async syncProfile(data: AccountData, generation: number): Promise<void> {
    let remote = profileFromWire(data.profile);
    let revision = data.profile_revision;

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const known = this.ports.knownCertifiers();
      if (!known) throw new NotReady();
      const record = this.record();
      const local = syncable(this.ports.readProfile());
      if (local && record.profileReset) this.update({ profileReset: false });
      const accountUsable = !remote || remote.whitelist.every((e) => known.has(e.certifier_id));

      const decision = decideProfile({
        base: record.profile,
        local,
        remote,
        localReset: record.profileReset,
        remoteUsable: accountUsable,
      });
      if (decision !== "ask" && this.state.conflict) this.emit({ conflict: null });

      if (decision === "none") return;
      if (decision === "ask") {
        this.emit({
          conflict: { device: local!, account: remote!, revision, accountUsable },
        });
        return;
      }
      if (decision === "takeRemote") this.ports.writeProfile(remote!);
      if (decision !== "pushLocal") {
        this.update({ profile: remote, profileRevision: revision, dismissedConflict: null });
        return;
      }

      try {
        const answer = await this.ports.api.putProfile(revision, profileToWire(local!));
        this.check(generation);
        remote = profileFromWire(answer.profile);
        revision = answer.revision;
        this.update({ profile: remote, profileRevision: revision, dismissedConflict: null });
        // Round again: an edit made meanwhile now differs from the new base.
      } catch (error) {
        if (!hasStatus(error, 409)) throw error;
        this.check(generation);
        const fresh = await this.refetch(generation);
        remote = profileFromWire(fresh.profile);
        revision = fresh.profile_revision;
      }
    }
    throw new GaveUp();
  }

  private async syncLists(data: AccountData, generation: number): Promise<void> {
    let remote = listsFromWire(data.lists);
    let revision = data.lists_revision;

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const record = this.record();
      let base = record.lists;
      let dropped = record.dropped;
      if (base && revision === record.listsRevision) {
        // Nobody wrote since, so a place missing now left the records, not the list.
        dropped = [...new Set([...dropped, ...missingPlaces(base, remote)])];
        base = remote;
      }
      const held = new Set(remote.flatMap((list) => list.places.map((p) => p.restaurantId)));
      dropped = dropped.filter((id) => !held.has(id));

      const local = this.ports.readLists().lists;
      const merged = mergeLists(base, local, remote);
      this.writeListsIfChanged(local, merged);
      this.update({ lists: remote, listsRevision: revision, dropped });
      if (sameLists(sendable(merged, dropped), remote)) {
        if (this.state.limit) this.emit({ limit: null });
        return;
      }
      const outgoing = listsToWire(merged);
      const limit = limitOf(outgoing);
      if (limit || this.state.limit) this.emit({ limit });
      if (limit) throw new OverLimit();

      try {
        // The dropped places go along: they may be in the records by now.
        const answer = await this.ports.api.putLists(revision, outgoing);
        this.check(generation);
        remote = listsFromWire(answer.lists);
        revision = answer.revision;
        dropped = answer.dropped_restaurant_ids;
        // Three-way against what was sent, so an edit made meanwhile survives.
        const now = this.ports.readLists().lists;
        const answered = withDropped(remote, merged, new Set(dropped));
        this.writeListsIfChanged(now, mergeLists(merged, now, answered));
        this.update({ lists: remote, listsRevision: revision, dropped });
        // Round again: such an edit still has to be sent.
      } catch (error) {
        if (!hasStatus(error, 409)) throw error;
        this.check(generation);
        const fresh = await this.refetch(generation);
        remote = listsFromWire(fresh.lists);
        revision = fresh.lists_revision;
      }
    }
    throw new GaveUp();
  }

  /* ── Plumbing ──────────────────────────────────────────────────────────── */

  private writeListsIfChanged(before: SavedList[], after: SavedList[]): void {
    if (JSON.stringify(before) !== JSON.stringify(after)) this.ports.writeLists({ lists: after });
  }

  private check(generation: number): void {
    if (generation !== this.generation) throw new Superseded();
    if (this.ports.signedInUser() !== this.userId) throw new Superseded();
    this.record();
  }

  /** The sync record, provided this device's data belongs to this account. */
  private record(): SyncRecord {
    const record = this.ports.record.get();
    if (!record || record.userId !== this.userId) throw new Superseded();
    return record;
  }

  private update(patch: Partial<SyncRecord>): void {
    const record = this.record();
    this.ports.record.set({ ...record, ...patch });
  }

  private emit(patch: Partial<EngineState>): void {
    this.state = { ...this.state, ...patch };
    this.ports.onState(this.state);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private halt(): void {
    this.generation += 1;
    this.running = null;
    this.again = false;
    this.clearTimer();
  }
}

/** The account profile a conflict is about, to remember that it was already asked. */
export function conflictKey(conflict: ProfileConflict): string {
  return profileKey(conflict.account);
}

function limitOf(lists: { name: string; places: unknown[] }[]): SyncLimit | null {
  if (lists.length > MAX_LISTS) return { kind: "lists", count: lists.length };
  const long = lists.find((list) => list.places.length > MAX_PLACES_PER_LIST);
  return long ? { kind: "places", list: long.name, count: long.places.length } : null;
}

/** Lists as the account can hold them: without the places it does not know. */
function sendable(lists: SavedList[], dropped: string[]): SavedList[] {
  const without = new Set(dropped);
  return lists.map((list) => ({
    ...list,
    places: list.places.filter(
      (place) => isSendable(place) && !without.has(place.restaurantId),
    ),
  }));
}

function missingPlaces(base: SavedList[], remote: SavedList[]): string[] {
  return base.flatMap((list) => {
    const twin = remote.find((other) => other.id === list.id);
    return list.places
      .filter((place) => !twin?.places.some((p) => p.restaurantId === place.restaurantId))
      .map((place) => place.restaurantId);
  });
}

/** Puts the places the server left out back into its answer, so they stay on the device. */
function withDropped(
  answer: SavedList[],
  sent: SavedList[],
  dropped: ReadonlySet<string>,
): SavedList[] {
  return answer.map((list) => {
    const own = sent.find((other) => other.id === list.id);
    const kept = (own?.places ?? []).filter(
      (place) => dropped.has(place.restaurantId) || !isSendable(place),
    );
    return { ...list, places: [...list.places, ...kept] };
  });
}

