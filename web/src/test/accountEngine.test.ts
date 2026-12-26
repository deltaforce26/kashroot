/**
 * The sync engine against a contract-shaped server: races, refusals and ownership.
 * Two engines on one server stand for two devices.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountApi, type WireProfile } from "../account/api";
import { IDLE, PUSH_DELAY_MS, SyncEngine, type EngineState } from "../account/engine";
import { newRecord, parseRecord, type SyncRecord } from "../account/meta";
import { profileFromWire, profileToWire } from "../account/wire";
import { EMPTY_PROFILE, type KashrutProfile } from "../profile/profile";
import type { SavedList, SavedPlace, SavedState } from "../saved/saved";
import { AccountServer } from "./accountServer";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const place = (n: number): SavedPlace => ({
  restaurantId: id(n),
  nameHe: `שם ${id(n).slice(-2)}`,
  nameEn: null,
  cityHe: null,
  dietType: null,
  verdictAtSave: "match",
  certifierLabel: null,
  savedAt: "2026-01-01T00:00:00.000Z",
});
const list = (key: string, name: string, ...places: number[]): SavedList => ({
  id: key,
  name,
  places: places.map(place),
});
const profile = (...ids: string[]): KashrutProfile => ({
  presetId: "custom",
  whitelist: ids.map((certifier_id) => ({ certifier_id, min_level: "regular" })),
  requiredAttributes: [],
  completedOnboarding: true,
});
const wire = (...ids: string[]): WireProfile => profileToWire(profile(...ids));

const show = (lists: SavedList[]) =>
  lists.map((l) => `${l.name}[${l.places.map((p) => Number(p.restaurantId.slice(-3))).join(",")}]`);

/** One device: its stored profile and lists, its sync record and its engine. */
class Device {
  profile: KashrutProfile = EMPTY_PROFILE;
  saved: SavedState = { lists: [] };
  record: SyncRecord | null = null;
  user: string | null = null;
  known: Set<string> | null = new Set(["a", "b", "c"]);
  state: EngineState = IDLE;
  unauthorized = 0;
  syncDisabled = 0;
  engine: SyncEngine;

  constructor() {
    this.engine = new SyncEngine({
      api: accountApi,
      record: {
        get: () => this.record,
        // Through JSON, as storage would.
        set: (value) => (this.record = value && parseRecord(JSON.stringify(value))),
      },
      signedInUser: () => this.user,
      readProfile: () => this.profile,
      writeProfile: (next) => (this.profile = next),
      readLists: () => this.saved,
      writeLists: (next) => (this.saved = next),
      knownCertifiers: () => this.known,
      onState: (next) => (this.state = next),
      onUnauthorized: () => (this.unauthorized += 1),
      onSyncDisabled: () => (this.syncDisabled += 1),
    });
  }

  async start(user: string) {
    this.user = user;
    if (this.record?.userId !== user) this.record = newRecord(user);
    this.engine.start(user);
    await this.engine.sync();
  }

  get lists() {
    return show(this.saved.lists);
  }
}

let server: AccountServer;
beforeEach(() => {
  server = new AccountServer();
  server.session = "A";
  vi.stubGlobal("fetch", server.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const puts = () => server.log.filter((r) => r.method === "PUT").length;

describe("first sync", () => {
  it("sends a device's profile and lists to an empty account", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.profile = profile("b", "a");
    d.saved = { lists: [list("l", "Saved", 1, 2)] };
    await d.start("A");

    expect(profileFromWire(server.data("A").profile)?.whitelist.map((e) => e.certifier_id)).toEqual(["a", "b"]);
    expect(server.data("A").lists[0]!.places).toHaveLength(2);
    expect(d.state).toEqual({ ...IDLE, status: "synced" });
    expect(d.engine.isDirty()).toBe(false);
  });

  it("fills an empty device, and unites lists without asking", async () => {
    server.addUser("A", true, { profile: wire("a"), profile_revision: 3 });
    const first = new Device();
    first.saved = { lists: [list("one", "Saved", 1)] };
    await first.start("A");
    expect(first.profile.whitelist).toEqual(profile("a").whitelist);
    expect(first.profile.completedOnboarding).toBe(true);

    const second = new Device();
    second.saved = { lists: [list("two", "saved", 2)] };
    await second.start("A");
    expect(second.lists).toEqual(["Saved[1,2]"]);
    // "Device ids stay stable": an open /saved/two keeps working.
    expect(second.saved.lists[0]!.id).toBe("two");
    await first.engine.sync();
    expect(first.lists).toEqual(["Saved[1,2]"]);

    // And then everyone is at rest.
    const before = puts();
    await second.engine.sync();
    await first.engine.sync();
    expect(puts()).toBe(before);
  });

  it("does not raise a conflict over order or the account's sorting", async () => {
    server.addUser("A", true, { profile: wire("a", "b"), profile_revision: 1 });
    const d = new Device();
    d.profile = profile("b", "a");
    await d.start("A");
    expect(d.state.conflict).toBeNull();
    expect(puts()).toBe(0);
  });
});

describe("what is never sent", () => {
  it("sends no unfinished or emptied profile", async () => {
    server.addUser("A", true, { profile: wire("a"), profile_revision: 1 });
    const d = new Device();
    await d.start("A");

    // "Reset profile": gone here, untouched in the account, and not brought back.
    d.record = { ...d.record!, profileReset: true };
    d.profile = EMPTY_PROFILE;
    expect(d.engine.isDirty()).toBe(false);
    await d.engine.sync();
    expect(d.profile).toEqual(EMPTY_PROFILE);
    d.profile = { ...profile("b"), completedOnboarding: false };
    await d.engine.sync();
    expect(puts()).toBe(0);

    // The new choice is a plain change on this device.
    d.profile = profile("b");
    await d.engine.sync();
    expect(server.data("A").profile).toEqual(wire("b"));
    expect(d.state.conflict).toBeNull();
    expect(d.record!.profileReset).toBe(false);
  });

  it("does not take or loop over an account profile with a certifier no longer in the records", async () => {
    server.addUser("A", true, { profile: wire("a", "gone"), profile_revision: 1 });
    const d = new Device();
    await d.start("A");
    d.engine.localChanged();
    await d.engine.sync();
    expect(d.profile).toEqual(EMPTY_PROFILE);
    expect(puts()).toBe(0);
  });

  it("waits with the profile, not the lists, until the certifier list is there", async () => {
    server.addUser("A", true, { profile: wire("a"), profile_revision: 1 });
    const d = new Device();
    d.known = null;
    d.saved = { lists: [list("l", "Saved", 1)] };
    await d.start("A");
    expect(d.profile).toEqual(EMPTY_PROFILE);
    expect(server.data("A").lists).toHaveLength(1);
    expect(d.state.status).toBe("pending");
    d.known = new Set(["a"]);
    await d.engine.sync();
    expect(d.profile.whitelist).toEqual(profile("a").whitelist);
    expect(d.state.status).toBe("synced");
  });
});

describe("profile conflict", () => {
  async function conflicted() {
    server.addUser("A", true, { profile: wire("b"), profile_revision: 1 });
    const d = new Device();
    d.profile = profile("a");
    await d.start("A");
    expect(d.state.conflict?.account.whitelist).toEqual(profile("b").whitelist);
    return d;
  }

  it("moves nothing until the user picks, however often it syncs", async () => {
    const d = await conflicted();
    await d.engine.sync();
    await d.engine.sync();
    expect(d.profile).toEqual(profile("a"));
    expect(server.data("A").profile).toEqual(wire("b"));
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
    expect(d.engine.isDirty()).toBe(true);
  });

  it("sends the device's when that is picked", async () => {
    const d = await conflicted();
    d.engine.resolveConflict("device");
    await d.engine.sync();
    expect(server.data("A").profile).toEqual(wire("a"));
    expect(d.state.conflict).toBeNull();
  });

  it("takes the account's when that is picked", async () => {
    const d = await conflicted();
    d.engine.resolveConflict("account");
    await d.engine.sync();
    expect(d.profile.whitelist).toEqual(profile("b").whitelist);
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
  });

  it("asks again if the account changed while the user was deciding", async () => {
    const d = await conflicted();
    server.data("A").profile = wire("c");
    server.data("A").profile_revision = 2;
    d.engine.resolveConflict("device");
    await d.engine.sync();
    expect(d.state.conflict?.account.whitelist).toEqual(profile("c").whitelist);
    expect(server.data("A").profile).toEqual(wire("c"));
  });

  it("still syncs the lists meanwhile", async () => {
    const d = await conflicted();
    d.saved = { lists: [list("l", "Saved", 1)] };
    await d.engine.sync();
    expect(server.data("A").lists).toHaveLength(1);
  });
});

describe("edits made while a request is in flight", () => {
  it("keeps and then sends them, for lists", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.saved = { lists: [list("l", "Saved", 1, 2)] };
    const held = server.hold("PUT /v1/me/lists");
    const started = d.start("A");
    await held.arrived;
    d.saved = { lists: [list("l", "Saved", 2, 3)] };
    held.release();
    await started;
    expect(d.lists).toEqual(["Saved[2,3]"]);
    expect(server.data("A").lists[0]!.places.map((p) => p.restaurant_id)).toEqual([id(2), id(3)]);
  });

  it("keeps them during the read as well", async () => {
    server.addUser("A", true);
    const d = new Device();
    const held = server.hold("GET /v1/me/data");
    const started = d.start("A");
    await held.arrived;
    d.saved = { lists: [list("l", "Saved", 7)] };
    d.profile = profile("c");
    held.release();
    await started;
    expect(server.data("A").lists[0]!.places).toHaveLength(1);
    expect(server.data("A").profile).toEqual(wire("c"));
  });

  it("keeps and then sends them, for the profile", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.profile = profile("a");
    const held = server.hold("PUT /v1/me/profile");
    const started = d.start("A");
    await held.arrived;
    d.profile = profile("a", "b");
    held.release();
    await started;
    expect(d.profile).toEqual(profile("a", "b"));
    expect(server.data("A").profile).toEqual(wire("a", "b"));
    expect(d.state.conflict).toBeNull();
  });
});

describe("refusals", () => {
  it("refetches, merges and retries on 409", async () => {
    server.addUser("A", true);
    const d = new Device();
    await d.start("A");
    d.saved = { lists: [list("mine", "Mine", 1)] };
    // Another device writes between this one's read and its write.
    const held = server.hold("GET /v1/me/data");
    const run = d.engine.sync();
    await held.arrived;
    const other = new Device();
    other.saved = { lists: [list("theirs", "Theirs", 2)] };
    await other.start("A");
    held.release();
    await run;
    expect(d.lists).toEqual(["Theirs[2]", "Mine[1]"]);
    expect(server.data("A").lists.map((l) => l.name)).toEqual(["Theirs", "Mine"]);
    expect(d.state.status).toBe("synced");
  });

  it("gives up after a bounded number of 409s", async () => {
    server.addUser("A", true);
    server.failures.set("PUT /v1/me/lists", Array(50).fill(409));
    const d = new Device();
    d.saved = { lists: [list("l", "Saved", 1)] };
    await d.start("A");
    expect(server.count("PUT", "/v1/me/lists")).toBeLessThanOrEqual(5);
    expect(d.state.status).toBe("error");
    expect(d.lists).toEqual(["Saved[1]"]);
  });

  it("shows a 422 as an error, once, with the device's data intact", async () => {
    server.addUser("A", true);
    server.failures.set("PUT /v1/me/lists", [422, 422]);
    server.failures.set("PUT /v1/me/profile", [422]);
    const d = new Device();
    d.profile = profile("a");
    d.saved = { lists: [list("l", "Saved", 1)] };
    await d.start("A");
    expect(d.state.status).toBe("error");
    expect(puts()).toBe(2);
    expect(d.lists).toEqual(["Saved[1]"]);
    expect(d.profile).toEqual(profile("a"));
    // The next outside event tries again, and the change is still there to send.
    await d.engine.sync();
    await d.engine.sync();
    expect(d.state.status).toBe("synced");
    expect(server.data("A").lists).toHaveLength(1);
  });

  it("reports a 401 and a 403 without touching the device", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.saved = { lists: [list("l", "Saved", 1)] };
    server.failures.set("GET /v1/me/data", [401, 403]);
    await d.start("A");
    expect(d.unauthorized).toBe(1);
    await d.engine.sync();
    expect(d.syncDisabled).toBe(1);
    expect(d.lists).toEqual(["Saved[1]"]);
  });
});

describe("places the account does not know", () => {
  it("stay on the device and are not pushed over and over", async () => {
    server.addUser("A", true);
    server.unknownRestaurants.add(id(2));
    const d = new Device();
    d.saved = { lists: [list("l", "Saved", 1, 2)] };
    await d.start("A");
    expect(d.lists).toEqual(["Saved[1,2]"]);
    expect(server.data("A").lists[0]!.places).toHaveLength(1);
    expect(d.engine.isDirty()).toBe(false);
    const before = puts();
    await d.engine.sync();
    await d.engine.sync();
    expect(puts()).toBe(before);

    // Sent along with the next real change, and picked up once the records have it.
    server.unknownRestaurants.clear();
    d.saved = { lists: [list("l", "Saved", 1, 2, 3)] };
    await d.engine.sync();
    expect(server.data("A").lists[0]!.places).toHaveLength(3);
    expect(d.record!.dropped).toEqual([]);
  });

  it("stay when the records lose a place that had already synced", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.saved = { lists: [list("l", "Saved", 1, 2)] };
    await d.start("A");
    // Gone with its restaurant row: no write, so no new revision.
    server.data("A").lists[0]!.places.pop();
    const before = puts();
    await d.engine.sync();
    expect(d.lists).toEqual(["Saved[1,2]"]);
    expect(puts()).toBe(before);
  });

  it("never put an id the server would refuse outright on the wire", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.saved = {
      lists: [{ id: "l", name: "Saved", places: [place(1), { ...place(2), restaurantId: "r-demo" }] }],
    };
    await d.start("A");
    expect(d.state.status).toBe("synced");
    expect(d.saved.lists[0]!.places).toHaveLength(2);
    expect(d.engine.isDirty()).toBe(false);
  });
});

describe("consent withdrawn elsewhere", () => {
  it("does not read the deleted account copy as deletions", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.profile = profile("a");
    d.saved = { lists: [list("l", "Saved", 1)] };
    await d.start("A");
    // Off and on again from another device: empty, at a higher revision.
    await accountApi.setSync(false);
    await accountApi.setSync(true);
    await d.engine.sync();
    expect(d.lists).toEqual(["Saved[1]"]);
    expect(server.data("A").lists).toHaveLength(1);
    expect(server.data("A").profile).toEqual(wire("a"));
  });
});

describe("sync switched off and on elsewhere", () => {
  /** A phone in step, and a laptop that has restarted sync with a new profile. */
  async function restarted() {
    server.addUser("A", true);
    const phone = new Device();
    phone.profile = profile("a");
    phone.saved = { lists: [list("l", "Saved", 1, 2)] };
    await phone.start("A");
    const restart = async () => {
      await accountApi.setSync(false);
      await accountApi.setSync(true);
      const laptop = new Device();
      laptop.profile = profile("b");
      await laptop.start("A");
      expect(server.data("A")).toMatchObject({ profile: wire("b"), lists: [] });
    };
    return { phone, restart };
  }

  it("keeps the phone's lists, sends them, and asks about the profile", async () => {
    const { phone, restart } = await restarted();
    await restart();
    phone.saved = { lists: [...phone.saved.lists, list("m", "New", 3)] };
    await phone.engine.sync();
    expect(phone.lists).toEqual(["Saved[1,2]", "New[3]"]);
    expect(server.data("A").lists).toHaveLength(2);
    expect(phone.profile).toEqual(profile("a"));
    expect(phone.state.conflict?.account.whitelist).toEqual(profile("b").whitelist);
    expect(phone.record!.syncEpoch).toBe(2);

    // The new run has a base of its own: a removal is a removal again.
    phone.saved = { lists: [list("m", "New", 3)] };
    await phone.engine.sync();
    expect(server.data("A").lists.map((l) => l.name)).toEqual(["New"]);
  });

  it.each(["lists", "profile"])("does so when it only finds out after a 409 on the %s", async (part) => {
    const { phone, restart } = await restarted();
    if (part === "lists") phone.saved = { lists: [list("l", "Saved", 1, 2, 3)] };
    else phone.profile = profile("c");
    const mine = phone.profile;
    const kept = phone.lists;
    const held = server.hold("GET /v1/me/data");
    const run = phone.engine.sync();
    await held.arrived;
    await restart();
    held.release();
    await run;
    expect(phone.lists).toEqual(kept);
    expect(server.data("A").lists[0]!.places).toHaveLength(phone.saved.lists[0]!.places.length);
    expect(phone.profile).toEqual(mine);
    expect(server.data("A").profile).toEqual(wire("b"));
    expect(phone.state.conflict?.account.whitelist).toEqual(profile("b").whitelist);
  });
});

describe("more than an account can hold", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => list(`l${i}`, `L${i}`, 1));

  it("says so instead of sending, and resumes once lists are deleted", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.profile = profile("a");
    await d.start("A");
    const before = server.count("PUT", "/v1/me/lists");
    d.saved = { lists: many(101) };
    await d.engine.sync();
    expect(d.state).toMatchObject({ status: "error", limit: { kind: "lists", count: 101 } });
    expect(server.count("PUT", "/v1/me/lists")).toBe(before);
    expect(d.saved.lists).toHaveLength(101);
    expect(d.engine.isDirty()).toBe(true);

    vi.useFakeTimers();
    d.saved = { lists: many(100) };
    d.engine.localChanged();
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS);
    expect(d.state).toEqual({ ...IDLE, status: "synced" });
    expect(server.data("A").lists).toHaveLength(100);

    // Over and straight back to what the account has: nothing to send, error gone.
    d.saved = { lists: many(101) };
    d.engine.localChanged();
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS);
    expect(d.state.limit).not.toBeNull();
    d.saved = { lists: many(100) };
    d.engine.localChanged();
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS);
    expect(d.state).toEqual({ ...IDLE, status: "synced" });
  });

  it("names the list that is too long, and still syncs the profile", async () => {
    server.addUser("A", true);
    const d = new Device();
    d.profile = profile("a");
    const places = (n: number) => Array.from({ length: n }, (_, i) => i);
    d.saved = { lists: [list("s", "Short", 1), list("l", "Long", ...places(501))] };
    await d.start("A");
    expect(d.state.limit).toEqual({ kind: "places", list: "Long", count: 501 });
    expect(server.count("PUT", "/v1/me/lists")).toBe(0);
    expect(server.data("A").profile).toEqual(wire("a"));
    d.saved = { lists: [list("s", "Short", 1), list("l", "Long", ...places(500))] };
    await d.engine.sync();
    expect(d.state).toEqual({ ...IDLE, status: "synced" });
  });
});

describe("whose data", () => {
  it("does nothing on a device holding another account's data", async () => {
    server.addUser("A", true);
    server.addUser("B", true);
    const d = new Device();
    d.profile = profile("a");
    d.saved = { lists: [list("l", "Saved", 1)] };
    d.record = newRecord("A");
    server.session = "B";
    d.user = "B";
    d.engine.start("B");
    await d.engine.sync();
    expect(server.log).toEqual([]);
    expect(d.lists).toEqual(["Saved[1]"]);
  });

  it("drops an answer that arrives after someone else signed in", async () => {
    server.addUser("A", true, { lists: [], profile: wire("a"), profile_revision: 1 });
    const d = new Device();
    const held = server.hold("GET /v1/me/data");
    const started = d.start("A");
    await held.arrived;
    d.user = "B"; // another tab
    held.release();
    await started;
    expect(d.profile).toEqual(EMPTY_PROFILE);
    expect(puts()).toBe(0);
  });

  it("drops an answer that arrives after signing out", async () => {
    server.addUser("A", true, { profile: wire("a"), profile_revision: 1 });
    const d = new Device();
    const held = server.hold("GET /v1/me/data");
    const started = d.start("A");
    await held.arrived;
    d.engine.stop();
    held.release();
    await started;
    expect(d.profile).toEqual(EMPTY_PROFILE);
    expect(d.state.status).toBe("idle");
  });
});

describe("timing", () => {
  it("gathers a burst of changes into one push", async () => {
    server.addUser("A", true);
    const d = new Device();
    await d.start("A");
    vi.useFakeTimers();
    for (const n of [1, 2, 3]) {
      d.saved = { lists: [list("l", "Saved", ...Array.from({ length: n }, (_, i) => i))] };
      d.engine.localChanged();
      await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS / 2);
    }
    expect(d.state.status).toBe("pending");
    expect(server.count("PUT", "/v1/me/lists")).toBe(0);
    await vi.advanceTimersByTimeAsync(PUSH_DELAY_MS);
    expect(server.count("PUT", "/v1/me/lists")).toBe(1);
    expect(d.state.status).toBe("synced");
  });

  it("flush says whether everything arrived", async () => {
    server.addUser("A", true);
    const d = new Device();
    await d.start("A");
    d.saved = { lists: [list("l", "Saved", 1)] };
    server.failures.set("GET /v1/me/data", [0]);
    expect(await d.engine.flush(1000)).toBe(false);
    expect(await d.engine.flush(1000)).toBe(true);
    expect(server.data("A").lists).toHaveLength(1);
  });
});
