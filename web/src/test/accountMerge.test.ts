/** The pure half of the account sync: list merging and the profile decision. */

import { describe, expect, it } from "vitest";
import type { WireList } from "../account/api";
import { decideProfile, mergeLists } from "../account/merge";
import {
  listsFromWire,
  listsToWire,
  profileFromWire,
  profileToWire,
  sameLists,
  sameProfile,
} from "../account/wire";
import type { KashrutProfile } from "../profile/profile";
import type { SavedList, SavedPlace } from "../saved/saved";

const place = (id: string, over: Partial<SavedPlace> = {}): SavedPlace => ({
  restaurantId: id,
  nameHe: id,
  nameEn: null,
  cityHe: null,
  dietType: null,
  verdictAtSave: "match",
  certifierLabel: null,
  savedAt: "2026-01-01T00:00:00.000Z",
  ...over,
});
const list = (id: string, name: string, ...places: string[]): SavedList => ({
  id,
  name,
  places: places.map((p) => place(p)),
});
/** `id:name[a,b]` — enough to read a merge at a glance. */
const show = (lists: SavedList[]) =>
  lists.map((l) => `${l.id}:${l.name}[${l.places.map((p) => p.restaurantId).join(",")}]`);

describe("mergeLists without a base (first sign-in)", () => {
  it("returns either side untouched when the other is empty", () => {
    const lists = [list("1", "A", "x")];
    expect(mergeLists(null, lists, [])).toEqual(lists);
    expect(mergeLists(null, [], lists)).toEqual(lists);
    expect(mergeLists(null, [], [])).toEqual([]);
  });

  it("keeps every list and every place from both sides", () => {
    expect(show(mergeLists(null, [list("d", "D", "x")], [list("r", "R", "y")]))).toEqual([
      "r:R[y]",
      "d:D[x]",
    ]);
  });

  it("makes same-named lists one — trimmed, any case — under the device's id", () => {
    const merged = mergeLists(null, [list("d", " saved ", "x", "y")], [list("r", "Saved", "y", "z")]);
    expect(show(merged)).toEqual(["d:Saved[y,z,x]"]);
  });

  it("folds same-named lists within one side too", () => {
    const merged = mergeLists(null, [list("d1", "A", "x"), list("d2", "a", "y")], [list("r", "A", "z")]);
    expect(show(merged)).toEqual(["d1:A[z,x,y]"]);
  });

  it("matches by id when the names differ, and never emits one id twice", () => {
    expect(show(mergeLists(null, [list("1", "A", "x")], [list("1", "B", "y")]))).toEqual(["1:B[y,x]"]);
    const crossed = mergeLists(
      null,
      [list("1", "A", "x"), list("2", "B", "y")],
      [list("1", "B", "z"), list("2", "C", "w")],
    );
    const ids = crossed.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(crossed.flatMap((l) => l.places.map((p) => p.restaurantId)).sort()).toEqual([
      "w", "x", "y", "z",
    ]);
  });

  it("is stable: merging the result again changes nothing", () => {
    const local = [list("d", "Saved", "x"), list("e", "E", "q")];
    const once = mergeLists(null, local, [list("r", "saved", "z")]);
    expect(mergeLists(null, once, once)).toEqual(once);
    expect(mergeLists(once, once, once)).toEqual(once);
  });
});

describe("mergeLists with a base", () => {
  const base = [list("1", "A", "x", "y"), list("2", "B", "z")];

  it("does nothing when nothing changed", () => {
    expect(mergeLists(base, base, base)).toEqual(base);
  });

  it.each<[string, SavedList[], SavedList[], string[]]>([
    ["place added here", [list("1", "A", "x", "y", "n"), base[1]!], base, ["1:A[x,y,n]", "2:B[z]"]],
    ["place added there", base, [list("1", "A", "x", "y", "n"), base[1]!], ["1:A[x,y,n]", "2:B[z]"]],
    ["both added one", [list("1", "A", "x", "y", "n"), base[1]!], [list("1", "A", "x", "y", "m"), base[1]!], ["1:A[x,y,m,n]", "2:B[z]"]],
    ["both added the same", [list("1", "A", "x", "y", "n"), base[1]!], [list("1", "A", "x", "y", "n"), base[1]!], ["1:A[x,y,n]", "2:B[z]"]],
    ["place removed here", [list("1", "A", "y"), base[1]!], base, ["1:A[y]", "2:B[z]"]],
    ["place removed there", base, [list("1", "A", "x"), base[1]!], ["1:A[x]", "2:B[z]"]],
    ["different places removed", [list("1", "A", "x"), base[1]!], [list("1", "A", "y"), base[1]!], ["1:A[]", "2:B[z]"]],
    ["list removed here", [base[0]!], base, ["1:A[x,y]"]],
    ["list removed there", base, [base[1]!], ["2:B[z]"]],
    ["list removed on both", [base[0]!], [base[0]!], ["1:A[x,y]"]],
    ["list removed here, edited there", [base[1]!], [list("1", "A", "x", "y", "n"), base[1]!], ["2:B[z]"]],
    ["list added here", [...base, list("3", "C", "q")], base, ["1:A[x,y]", "2:B[z]", "3:C[q]"]],
    ["list added there", base, [...base, list("3", "C", "q")], ["1:A[x,y]", "2:B[z]", "3:C[q]"]],
    ["everything removed here", [], base, []],
    ["renamed here", [list("1", "New", "x", "y"), base[1]!], base, ["1:New[x,y]", "2:B[z]"]],
    ["renamed there", base, [list("1", "New", "x", "y"), base[1]!], ["1:New[x,y]", "2:B[z]"]],
  ])("%s", (_name, local, remote, expected) => {
    expect(show(mergeLists(base, local, remote))).toEqual(expected);
  });

  it("takes the account's order, so two devices cannot swap it back and forth", () => {
    const local = [base[1]!, list("1", "A", "y", "x")];
    expect(mergeLists(base, local, base)).toEqual(base);
  });

  it("makes one list of the same new name created on two devices", () => {
    const merged = mergeLists([], [list("d", "Saved", "x")], [list("r", "saved", "y")]);
    expect(show(merged)).toEqual(["r:saved[y,x]"]);
  });

  /**
   * Another device's first sign-in gave the account's list that device's id. Read as
   * "removed there, a new one added", a place saved here meanwhile would be lost.
   */
  it("follows a list whose id changed in the account, keeping unsent places", () => {
    const merged = mergeLists(
      [list("old", "Saved", "x")],
      [list("old", "Saved", "x", "mine")],
      [list("new", "Saved", "x", "theirs")],
    );
    expect(show(merged)).toEqual(["new:Saved[x,theirs,mine]"]);
  });

  it("treats delete-and-recreate under the same name as an edit of that list", () => {
    const merged = mergeLists([list("1", "A", "x")], [list("9", "A", "n")], [list("1", "A", "x")]);
    expect(show(merged)).toEqual(["1:A[n]"]);
  });

  it("keeps two known lists apart even if they now share a name", () => {
    const merged = mergeLists(base, [list("2", "A", "z")], [list("1", "A", "x", "y")]);
    expect(show(merged)).toEqual([]);
  });

  it("keeps the newer snapshot of a place saved again on one side only", () => {
    const with_ = (p: SavedPlace): SavedList[] => [{ id: "1", name: "A", places: [p] }];
    const old = place("x");
    const again = place("x", { verdictAtSave: "unknown", savedAt: "2026-05-01T00:00:00Z" });
    expect(mergeLists(with_(old), with_(again), with_(old))[0]!.places[0]).toEqual(again);
    expect(mergeLists(with_(old), with_(old), with_(again))[0]!.places[0]).toEqual(again);
  });

  it("does not mutate its inputs", () => {
    const copies = structuredClone([base, base, base]);
    mergeLists(base, [list("1", "A", "n")], [list("2", "B", "m")]);
    expect([base, base, base]).toEqual(copies);
  });
});

describe("decideProfile", () => {
  const profile = (...ids: string[]): KashrutProfile => ({
    presetId: "custom",
    whitelist: ids.map((certifier_id) => ({ certifier_id, min_level: "regular" })),
    requiredAttributes: [],
    completedOnboarding: true,
  });
  const A = profile("a");
  const B = profile("b");
  const C = profile("c");

  it.each([
    ["nothing anywhere", null, null, null, "none"],
    ["only here", null, A, null, "pushLocal"],
    ["only in the account", null, null, A, "takeRemote"],
    ["the same, no base", null, A, A, "agreed"],
    ["the same, both moved", B, A, A, "agreed"],
    ["unchanged", A, A, A, "agreed"],
    ["changed here", A, B, A, "pushLocal"],
    ["changed there", A, A, B, "takeRemote"],
    ["changed on both", A, B, C, "ask"],
    ["different, no base", null, A, B, "ask"],
    ["gone here", A, null, A, "takeRemote"],
    ["gone there", A, A, null, "pushLocal"],
  ] as const)("%s", (_name, base, local, remote, expected) => {
    expect(decideProfile({ base, local, remote })).toBe(expected);
  });

  it("does not undo a reset by bringing the account's profile back", () => {
    expect(decideProfile({ base: A, local: null, remote: A, localReset: true })).toBe("none");
    expect(decideProfile({ base: A, local: null, remote: B, localReset: true })).toBe("none");
  });

  it("never takes an account profile this app would have to throw away", () => {
    const remoteUsable = false;
    expect(decideProfile({ base: null, local: null, remote: B, remoteUsable })).toBe("none");
    expect(decideProfile({ base: A, local: A, remote: B, remoteUsable })).toBe("none");
    expect(decideProfile({ base: B, local: A, remote: B, remoteUsable })).toBe("pushLocal");
    expect(decideProfile({ base: null, local: A, remote: B, remoteUsable })).toBe("ask");
  });

  it("compares as sets: order, repeats and the preset marker are not differences", () => {
    const one: KashrutProfile = { ...profile("a", "b"), requiredAttributes: ["glatt", "yashan"] };
    const two: KashrutProfile = {
      ...profile("b", "a", "a"),
      presetId: "any",
      requiredAttributes: ["yashan", "glatt", "glatt"],
    };
    expect(sameProfile(one, two)).toBe(true);
    expect(sameProfile(one, { ...one, requiredAttributes: ["glatt"] })).toBe(false);
    const level: KashrutProfile = { ...A, whitelist: [{ certifier_id: "a", min_level: "mehadrin" }] };
    expect(sameProfile(A, level)).toBe(false);
  });
});

describe("the wire", () => {
  const ID = "9d4f3a7c-0000-4000-8000-000000000001";
  const wire: WireList[] = [
    {
      client_id: "l1",
      name: "A",
      places: [
        {
          restaurant_id: ID,
          verdict_at_save: "unknown",
          certifier_label: "L",
          saved_at: "2026-01-01T00:00:00+00:00",
          name_he: "ש",
          name_en: null,
          city_he: null,
          diet_type: "meat",
        },
      ],
    },
  ];

  it("round-trips a list, comparing timestamps as instants", () => {
    const lists = listsFromWire(wire);
    const [sent] = listsToWire(lists);
    expect(sent).toEqual({
      client_id: "l1",
      name: "A",
      places: [
        {
          restaurant_id: ID,
          verdict_at_save: "unknown",
          certifier_label: "L",
          saved_at: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const local = structuredClone(lists);
    local[0]!.places[0]!.savedAt = "2026-01-01T02:00:00+02:00";
    expect(sameLists(lists, local)).toBe(true);
  });

  it("stays inside the server's limits, which refuse the whole write", () => {
    const lists: SavedList[] = [
      {
        id: "l1",
        name: "n".repeat(250),
        places: [place(ID, { certifierLabel: "c".repeat(400), savedAt: "nonsense" }), place("not-a-uuid")],
      },
      list("l1", "same id"),
    ];
    const sent = listsToWire([lists[0]!]);
    expect(sent[0]!.name).toHaveLength(200);
    expect(sent[0]!.places).toHaveLength(1);
    expect(sent[0]!.places[0]!.certifier_label).toHaveLength(300);
    expect(sent[0]!.places[0]!.saved_at).toBe("1970-01-01T00:00:00.000Z");
    expect(listsToWire(lists)).toHaveLength(1);
  });

  it("sends each certifier once", () => {
    const entry = { certifier_id: "a", min_level: "regular" } as const;
    const sent = profileToWire({
      presetId: null,
      whitelist: [entry, entry],
      requiredAttributes: ["glatt", "glatt"],
      completedOnboarding: true,
    });
    expect(sent).toEqual({ preset_id: null, whitelist: [entry], required_attributes: ["glatt"] });
  });

  it("throws on an answer it cannot read, rather than taking a row for deleted", () => {
    expect(() => listsFromWire([{ client_id: "x" } as unknown as WireList])).toThrow();
    const odd = structuredClone(wire);
    (odd[0]!.places[0] as unknown as Record<string, unknown>)["verdict_at_save"] = "maybe";
    expect(() => listsFromWire(odd)).toThrow();
    expect(() => profileFromWire({ whitelist: "?" } as never)).toThrow();
    expect(profileFromWire(null)).toBeNull();
  });
});
