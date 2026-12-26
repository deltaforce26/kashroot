/**
 * A stand-in for `/v1` with accounts, behind `fetch`: the contract's status codes,
 * revisions and consent rules, held in memory. Everything that is not an account
 * endpoint is answered by the fixture server.
 *
 * `log` records every request in order, which is how the tests prove what was *not*
 * sent. `hold(path)` keeps one request in flight until released.
 */

import type { AccountData, Me, WireList, WirePlaceIn, WireProfile } from "../account/api";
import { RESTAURANTS } from "../api/mock/fixtures";
import { mockCertifiers, mockDirectory, mockSearch } from "../api/mock/server";

interface User {
  me: Me;
  data: AccountData;
}

export interface LoggedRequest {
  method: string;
  path: string;
  body: unknown;
}

/** The fixtures' readable ids as the UUIDs the real API speaks. */
export const uuidOf = (id: string): string => {
  const index = RESTAURANTS.findIndex((restaurant) => restaurant.id === id);
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
};

export const EMPTY_DATA: AccountData = {
  sync_epoch: 1,
  profile_revision: 0,
  profile: null,
  lists_revision: 0,
  lists: [],
};

export class AccountServer {
  users = new Map<string, User>();
  session: string | null = null;
  log: LoggedRequest[] = [];
  /** Restaurants missing from the records. */
  unknownRestaurants = new Set<string>();
  /** Fails the next matching requests: `"PUT /v1/me/lists" -> [500, 422]`; 0 is offline. */
  failures = new Map<string, number[]>();
  private held = new Map<string, { arrived: () => void; released: Promise<void> }>();

  addUser(id: string, sync: boolean, data: Partial<AccountData> = {}, me: Partial<Me> = {}): User {
    const user: User = {
      me: {
        id,
        email: `${id}@example.com`,
        display_name: `User ${id}`,
        picture_url: null,
        sync_enabled: sync,
        sync_epoch: 1,
        ...me,
      },
      data: structuredClone({ ...EMPTY_DATA, ...data }),
    };
    this.users.set(id, user);
    return user;
  }

  data(id: string): AccountData {
    return this.users.get(id)!.data;
  }

  /** The next `method path` waits; resolves `arrived` when it does. */
  hold(key: string): { arrived: Promise<void>; release: () => void } {
    let release = () => {};
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.held.set(key, { arrived: arrive, released });
    return { arrived, release };
  }

  count(method: string, path: string): number {
    return this.log.filter((r) => r.method === method && r.path === path).length;
  }

  accountRequests(): string[] {
    return this.log
      .filter((r) => /^\/v1\/(me|auth)/.test(r.path))
      .map((r) => `${r.method} ${r.path}`);
  }

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const path = String(input);
    const method = init.method ?? "GET";
    const body: unknown = init.body ? JSON.parse(String(init.body)) : undefined;
    this.log.push({ method, path, body });
    const key = `${method} ${path}`;

    const failure = this.failures.get(key)?.shift();
    if (failure === 0) throw new TypeError("offline");
    if (failure) return json(failure, { detail: "scripted" });

    // Applied on arrival, answered on release — the order of a slow response.
    const [status, answer] = await this.answer(method, path, body, init);
    const hold = this.held.get(key);
    if (hold) {
      this.held.delete(key);
      hold.arrived();
      await hold.released;
    }
    return json(status, answer);
  };

  private async answer(
    method: string,
    path: string,
    body: unknown,
    init: RequestInit,
  ): Promise<[number, unknown]> {
    if (!/^\/v1\/(me|auth)/.test(path)) return [200, await fixture(path, body)];

    const headers = init.headers as Record<string, string>;
    if (method !== "GET" && !headers["X-Kashroot-Client"]) return [403, { detail: "header" }];

    if (path === "/v1/auth/google") {
      const id = (body as { credential: string }).credential.replace("google:", "");
      const user = this.users.get(id);
      if (!user) return [401, { detail: "invalid_credential" }];
      this.session = id;
      return [200, user.me];
    }
    if (path === "/v1/auth/logout") {
      this.session = null;
      return [204, null];
    }

    const user = this.session ? this.users.get(this.session) : undefined;
    if (!user) return [401, { detail: "not_authenticated" }];
    if (path === "/v1/me" && method === "GET") return [200, user.me];
    if (path === "/v1/me" && method === "DELETE") {
      this.users.delete(user.me.id);
      this.session = null;
      return [204, null];
    }
    const { data } = user;
    if (path === "/v1/me/sync") {
      const { enabled } = body as { enabled: boolean };
      if (!enabled) {
        data.profile = null;
        data.lists = [];
        data.profile_revision += 1;
        data.lists_revision += 1;
      }
      if (enabled && !user.me.sync_enabled) data.sync_epoch += 1;
      user.me = { ...user.me, sync_enabled: enabled, sync_epoch: data.sync_epoch };
      return [200, user.me];
    }
    if (!user.me.sync_enabled) return [403, { detail: "sync_disabled" }];
    if (path === "/v1/me/data") return [200, structuredClone(data)];
    if (path === "/v1/me/profile") {
      const put = body as { base_revision: number; profile: WireProfile };
      if (put.base_revision !== data.profile_revision) return [409, { detail: "revision_conflict" }];
      // Stored sorted, as the real API answers.
      const whitelist = [...put.profile.whitelist].sort((a, b) =>
        a.certifier_id.localeCompare(b.certifier_id),
      );
      data.profile = { ...put.profile, whitelist };
      data.profile_revision += 1;
      return [200, { revision: data.profile_revision, profile: structuredClone(data.profile) }];
    }
    if (path === "/v1/me/lists") {
      const put = body as { base_revision: number; lists: WireList<WirePlaceIn>[] };
      if (put.base_revision !== data.lists_revision) return [409, { detail: "revision_conflict" }];
      const dropped = new Set<string>();
      data.lists = put.lists.map((list) => ({
        ...list,
        places: list.places
          .filter((place) => {
            if (!this.unknownRestaurants.has(place.restaurant_id)) return true;
            dropped.add(place.restaurant_id);
            return false;
          })
          .map((place) => ({
            ...place,
            // The same instant in Python's spelling.
            saved_at: place.saved_at.replace(/\.000Z$|Z$/, "+00:00"),
            name_he: `שם ${place.restaurant_id.slice(-2)}`,
            name_en: null,
            city_he: null,
            diet_type: null,
          })),
      }));
      data.lists_revision += 1;
      return [
        200,
        {
          revision: data.lists_revision,
          lists: structuredClone(data.lists),
          dropped_restaurant_ids: [...dropped],
        },
      ];
    }
    return [404, { detail: "not_found" }];
  }
}

function json(status: number, body: unknown): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function fixture(path: string, body: unknown): Promise<unknown> {
  const answer =
    path === "/v1/certifiers"
      ? await mockCertifiers()
      : path === "/v1/directory"
        ? await mockDirectory()
        : path === "/v1/search"
          ? await mockSearch(body as Parameters<typeof mockSearch>[0])
          : null;
  let text = JSON.stringify(answer);
  for (const { id } of RESTAURANTS) text = text.replaceAll(`"${id}"`, `"${uuidOf(id)}"`);
  return JSON.parse(text);
}
