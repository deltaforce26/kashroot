/**
 * Accounts in the app: what is on screen, and what is sent when. The app runs in live
 * mode against `AccountServer`; Google's script is a stub whose button hands over a
 * credential.
 */

import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  vi.stubEnv("VITE_API_MODE", "live");
  vi.stubEnv("VITE_GOOGLE_OAUTH_CLIENT_ID", "test-client");
});

import type { AccountData, Me, WireList, WireProfile } from "../account/api";
import { GIS_SRC } from "../account/gis";
import { SIGNED_IN_KEY, SYNC_KEY } from "../account/meta";
import App from "../App";
import { I18nProvider } from "../i18n/I18nProvider";
import { STRINGS } from "../i18n/strings";
import { ProfileProvider } from "../profile/ProfileProvider";
import { PROFILE_KEY, PROFILE_SCHEMA_VERSION } from "../profile/storage";
import { SAVED_KEY } from "../saved/saved";
import { SavedProvider } from "../saved/SavedProvider";
import { ThemeProvider } from "../theme/ThemeProvider";
import { AccountServer, uuidOf } from "./accountServer";

const he = STRINGS.he;
const acc = he.account;
const R1 = uuidOf("r-nougatine");
const R2 = uuidOf("r-hapisga");

const wire = (...ids: string[]): WireProfile => ({
  preset_id: "custom",
  whitelist: ids.map((certifier_id) => ({ certifier_id, min_level: "regular" })),
  required_attributes: [],
});
const wireList = (name: string, ...places: string[]): WireList => ({
  client_id: `remote-${name}`,
  name,
  places: places.map((restaurant_id) => ({
    restaurant_id,
    verdict_at_save: "match",
    certifier_label: null,
    saved_at: "2026-01-01T00:00:00+00:00",
    name_he: "מקום מהחשבון",
    name_en: null,
    city_he: null,
    diet_type: null,
  })),
});

function seedProfile(...ids: string[]) {
  localStorage.setItem(
    PROFILE_KEY,
    JSON.stringify({
      version: PROFILE_SCHEMA_VERSION,
      presetId: "custom",
      whitelist: wire(...ids).whitelist,
      requiredAttributes: [],
      completedOnboarding: true,
    }),
  );
}
function seedSaved(name: string, ...ids: string[]) {
  localStorage.setItem(
    SAVED_KEY,
    JSON.stringify({
      lists: [
        {
          id: "local-1",
          name,
          places: ids.map((restaurantId) => ({
            restaurantId,
            nameHe: "מקום",
            verdictAtSave: "match",
            savedAt: "2026-01-01T00:00:00.000Z",
          })),
        },
      ],
    }),
  );
}
const storedProfile = () => JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "null");
const storedPlaces = (): string[] =>
  (JSON.parse(localStorage.getItem(SAVED_KEY) ?? '{"lists":[]}').lists as {
    places: { restaurantId: string }[];
  }[]).flatMap((l) => l.places.map((p) => p.restaurantId));

let server: AccountServer;
/** Whose Google account the stub button signs in with. */
let googleUser: string;
let renderButton: ReturnType<typeof vi.fn>;

function stubGoogle() {
  let callback: (r: { credential: string }) => void = () => {};
  renderButton = vi.fn((parent: HTMLElement) => {
    const button = document.createElement("button");
    button.textContent = "Google";
    button.onclick = () => callback({ credential: `google:${googleUser}` });
    parent.appendChild(button);
  });
  (window as unknown as Record<string, unknown>)["google"] = {
    accounts: {
      id: {
        initialize: (options: { callback: typeof callback }) => (callback = options.callback),
        renderButton,
      },
    },
  };
}

beforeEach(() => {
  server = new AccountServer();
  googleUser = "A";
  vi.stubGlobal("fetch", server.fetch);
  stubGoogle();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as Record<string, unknown>)["google"];
  document.head.querySelectorAll(`script[src="${GIS_SRC}"]`).forEach((s) => s.remove());
});

function renderApp(route = "/") {
  return render(
    <ThemeProvider>
      <I18nProvider>
        <ProfileProvider>
          <SavedProvider>
            <MemoryRouter initialEntries={[route]}>
              <App />
            </MemoryRouter>
          </SavedProvider>
        </ProfileProvider>
      </I18nProvider>
    </ThemeProvider>,
  );
}

/** A device whose user signed in earlier. */
function signedInAs(
  id: string,
  sync: boolean,
  data: Partial<AccountData> = {},
  me: Partial<Me> = {},
) {
  server.addUser(id, sync, data, me);
  server.session = id;
  localStorage.setItem(SIGNED_IN_KEY, id);
}

const user = () => userEvent.setup();
type User = ReturnType<typeof user>;

const dialog = (name: string) => screen.findByRole("dialog", { name });
async function signInWithGoogle(u: User) {
  await u.click(await screen.findByRole("button", { name: acc.signIn }));
  const sheet = await dialog(acc.signInSheet.title);
  await u.click(await within(sheet).findByRole("button", { name: "Google" }));
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

describe("the home header", () => {
  it("offers sign-in to a visitor, and asks the server nothing about an account", async () => {
    seedProfile("cert-eda");
    const { container } = renderApp();
    expect(await screen.findByRole("button", { name: acc.signIn })).toBeInTheDocument();
    await waitFor(() => expect(server.count("POST", "/v1/search")).toBe(1));
    expect(server.accountRequests()).toEqual([]);
    // Google hears nothing either until the sheet opens.
    expect(document.querySelector(`script[src="${GIS_SRC}"]`)).toBeNull();
    // The bell promised notifications that do not exist.
    expect(container.querySelector('.shell__header path[d^="M6 8a6"]')).toBeNull();
    expect(screen.getByRole("link", { name: he.nav.profile })).toBeInTheDocument();
  });

  it("shows the Google photo without a referrer, and the initial if it fails", async () => {
    seedProfile("cert-eda");
    signedInAs("A", false, {}, { display_name: "dana", picture_url: "https://img.example/a.png" });
    renderApp();
    const link = await screen.findByRole("link", { name: acc.openProfileOf("dana") });
    expect(link).toHaveAttribute("href", "/profile");
    const img = link.querySelector("img")!;
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    act(() => void img.dispatchEvent(new Event("error")));
    expect(link).toHaveTextContent("D");
    expect(screen.queryByRole("button", { name: acc.signIn })).toBeNull();
  });

  it("does not offer sign-in to a signed-in user who is offline", async () => {
    seedProfile("cert-eda");
    signedInAs("A", false);
    server.failures.set("GET /v1/me", [0]);
    renderApp();
    expect(await screen.findByRole("link", { name: acc.openProfile })).toBeInTheDocument();
    await settle();
    expect(screen.queryByRole("button", { name: acc.signIn })).toBeNull();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe("A");
    // …and picks up when the connection returns.
    act(() => void window.dispatchEvent(new Event("online")));
    expect(await screen.findByRole("link", { name: acc.openProfileOf("User A") })).toBeInTheDocument();
  });

  it("returns to signed out on a 401, device data untouched", async () => {
    seedProfile("cert-eda");
    seedSaved("x", R1);
    signedInAs("A", true);
    server.session = null;
    renderApp();
    expect(await screen.findByRole("button", { name: acc.signIn })).toBeInTheDocument();
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(storedProfile().whitelist).toHaveLength(1);
    expect(storedPlaces()).toEqual([R1]);
  });
});

describe("signing in", () => {
  it("sends nothing of the user's before they press Sync", async () => {
    const u = user();
    seedProfile("cert-eda");
    seedSaved("Mine", R1);
    server.addUser("A", false);
    renderApp();
    await signInWithGoogle(u);

    const consent = await dialog(acc.consent.title);
    await settle();
    expect(server.accountRequests()).toEqual(["POST /v1/auth/google"]);
    expect(server.log.filter((r) => /auth|me/.test(r.path)).map((r) => r.body)).toEqual([
      { credential: "google:A" },
    ]);

    await u.click(within(consent).getByRole("button", { name: acc.consent.accept }));
    await waitFor(() => expect(server.data("A").lists).toHaveLength(1));
    // The profile follows once the certifier list has loaded.
    await waitFor(() => expect(server.data("A").profile).toEqual(wire("cert-eda")));
    expect(server.accountRequests()[1]).toBe("PUT /v1/me/sync");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays signed in, and silent, after Not now", async () => {
    const u = user();
    seedProfile("cert-eda");
    server.addUser("A", false);
    renderApp();
    await signInWithGoogle(u);
    await u.click(within(await dialog(acc.consent.title)).getByRole("button", { name: acc.notNow }));
    expect(await screen.findByRole("link", { name: acc.openProfileOf("User A") })).toBeInTheDocument();
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(server.accountRequests()).toEqual(["POST /v1/auth/google"]);
  });

  it("gives Sync and Not now the same weight", async () => {
    const u = user();
    seedProfile("cert-eda");
    server.addUser("A", false);
    renderApp();
    await signInWithGoogle(u);
    const consent = await dialog(acc.consent.title);
    const accept = within(consent).getByRole("button", { name: acc.consent.accept });
    expect(accept.className).toBe(within(consent).getByRole("button", { name: acc.notNow }).className);
  });

  it("brings a returning user from the landing page to Home, without asking again", async () => {
    const u = user();
    server.addUser("A", true, {
      profile: wire("cert-eda"),
      profile_revision: 4,
      lists: [wireList("Trip", R1)],
      lists_revision: 2,
    });
    renderApp();
    expect(await screen.findByText(acc.landingPrompt, { exact: false })).toBeInTheDocument();
    await signInWithGoogle(u);
    expect(await screen.findByRole("link", { name: acc.openProfileOf("User A") })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(storedProfile().completedOnboarding).toBe(true);
    expect(storedPlaces()).toEqual([R1]);
    expect(server.log.some((r) => r.method === "PUT")).toBe(false);
  });

  it("explains a refused credential and leaves Google's button up", async () => {
    const u = user();
    seedProfile("cert-eda");
    renderApp();
    await signInWithGoogle(u);
    expect(await screen.findByRole("alert")).toHaveTextContent(acc.signInSheet.rejected);
    server.addUser("A", false);
    await u.click(await screen.findByRole("button", { name: "Google" }));
    expect(await dialog(acc.consent.title)).toBeInTheDocument();
  });

  it("retries a 503 with the credential in hand", async () => {
    const u = user();
    seedProfile("cert-eda");
    server.addUser("A", false);
    server.failures.set("POST /v1/auth/google", [503]);
    renderApp();
    await signInWithGoogle(u);
    expect(await screen.findByRole("alert")).toHaveTextContent(acc.signInSheet.unavailable);
    await u.click(screen.getByRole("button", { name: acc.retry }));
    expect(await dialog(acc.consent.title)).toBeInTheDocument();
  });

  it("says so when Google's script is blocked, and tries it again on request", async () => {
    const u = user();
    const google = (window as unknown as Record<string, unknown>)["google"];
    delete (window as unknown as Record<string, unknown>)["google"];
    seedProfile("cert-eda");
    renderApp();
    await u.click(await screen.findByRole("button", { name: acc.signIn }));
    const script = () => document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    act(() => void script()!.dispatchEvent(new Event("error")));
    expect(await screen.findByRole("alert")).toHaveTextContent(acc.signInSheet.unavailable);
    expect(script()).toBeNull();

    await u.click(screen.getByRole("button", { name: acc.retry }));
    (window as unknown as Record<string, unknown>)["google"] = google;
    act(() => void script()!.dispatchEvent(new Event("load")));
    expect(await screen.findByRole("button", { name: "Google" })).toBeInTheDocument();
    expect(renderButton.mock.calls[0]![1]).toMatchObject({ locale: "he" });
  });
});

describe("two different profiles", () => {
  async function conflicted(u: User) {
    seedProfile("cert-eda", "cert-landa");
    server.addUser("A", true, { profile: wire("cert-rubin", "cert-landa"), profile_revision: 1 });
    renderApp();
    await signInWithGoogle(u);
    return dialog(acc.conflict.title);
  }

  it("shows both by certifier name and marks what differs", async () => {
    const sheet = await conflicted(user());
    const device = within(sheet).getByRole("region", { name: acc.conflict.device });
    const account = within(sheet).getByRole("region", { name: acc.conflict.account });
    expect(device).toHaveTextContent("בד״ץ העדה החרדית");
    expect(account).toHaveTextContent("בד״ץ מהדרין — הרב רובין");
    expect(within(device).getByText(/לנדא/)).toHaveClass("tag-static--outline");
    expect(within(device).getByText(/העדה/)).not.toHaveClass("tag-static--outline");
  });

  it("changes nothing when dismissed, does not ask again, and stays reachable", async () => {
    const u = user();
    const sheet = await conflicted(u);
    await u.click(within(sheet).getByRole("button", { name: acc.conflict.later }));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
    expect(storedProfile().whitelist).toEqual(wire("cert-eda", "cert-landa").whitelist);

    await u.click(screen.getByRole("link", { name: acc.openProfileOf("User A") }));
    await u.click(await screen.findByRole("button", { name: acc.card.choose }));
    await u.click(
      within(await dialog(acc.conflict.title)).getByRole("button", { name: acc.conflict.useAccount }),
    );
    await waitFor(() =>
      expect(storedProfile().whitelist).toEqual(wire("cert-rubin", "cert-landa").whitelist),
    );
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
  });

  it("sends the device's profile when that is the choice", async () => {
    const u = user();
    const sheet = await conflicted(u);
    await u.click(within(sheet).getByRole("button", { name: acc.conflict.useDevice }));
    await waitFor(() => expect(server.count("PUT", "/v1/me/profile")).toBe(1));
    expect(server.data("A").profile).toEqual(wire("cert-eda", "cert-landa"));
  });
});

describe("the profile screen", () => {
  it("shows who is signed in and that everything is synced", async () => {
    seedProfile("cert-eda");
    signedInAs("A", true, { profile: wire("cert-eda"), profile_revision: 1 });
    renderApp("/profile");
    const card = await screen.findByRole("region", { name: acc.card.label });
    expect(await within(card).findByText("User A")).toBeInTheDocument();
    expect(within(card).getByText("A@example.com")).toBeInTheDocument();
    expect(await within(card).findByText(acc.card.status.synced)).toBeInTheDocument();
    expect(within(card).getByRole("switch", { name: acc.card.sync })).toBeChecked();
  });

  it("turns sync off only after saying what that deletes, and keeps the device's copy", async () => {
    const u = user();
    seedProfile("cert-eda");
    seedSaved("Mine", R1);
    signedInAs("A", true);
    renderApp("/profile");
    await screen.findByText(acc.card.status.synced);
    await u.click(screen.getByRole("switch", { name: acc.card.sync }));
    const sheet = await dialog(acc.syncOff.title);
    expect(sheet).toHaveTextContent(acc.syncOff.body);
    expect(server.data("A").lists).toHaveLength(1);
    await u.click(within(sheet).getByRole("button", { name: acc.syncOff.confirm }));
    await waitFor(() => expect(screen.getByRole("switch", { name: acc.card.sync })).not.toBeChecked());
    expect(server.data("A").lists).toHaveLength(0);
    expect(storedPlaces()).toEqual([R1]);
    expect(storedProfile().whitelist).toHaveLength(1);

    // On again goes through consent, and unites instead of wiping.
    await u.click(screen.getByRole("switch", { name: acc.card.sync }));
    await u.click(
      within(await dialog(acc.consent.title)).getByRole("button", { name: acc.consent.accept }),
    );
    await waitFor(() => expect(server.data("A").lists).toHaveLength(1));
    expect(storedPlaces()).toEqual([R1]);
  });

  it("signs out keeping the data, sending what was waiting first", async () => {
    const u = user();
    seedProfile("cert-eda");
    signedInAs("A", true, { profile: wire("cert-eda"), profile_revision: 1 });
    renderApp("/profile");
    await screen.findByText(acc.card.status.synced);
    await u.click(screen.getByRole("button", { name: acc.card.signOut }));
    const sheet = await dialog(acc.signOutSheet.title);
    const keep = within(sheet).getByRole("button", { name: acc.signOutSheet.keep });
    await waitFor(() => expect(keep).toBeEnabled());
    await u.click(keep);
    expect(await screen.findByRole("button", { name: acc.signIn })).toBeInTheDocument();
    expect(server.session).toBeNull();
    expect(storedProfile().whitelist).toHaveLength(1);
  });

  it("warns when the last changes did not get through, then removes the data if told to", async () => {
    const u = user();
    seedProfile("cert-eda");
    seedSaved("Mine", R1);
    signedInAs("A", true);
    server.failures.set("PUT /v1/me/lists", [500, 500]);
    renderApp("/profile");
    await screen.findByText(acc.card.status.error);
    expect(screen.getByRole("button", { name: acc.retry })).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: acc.card.signOut }));
    const sheet = await dialog(acc.signOutSheet.title);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(acc.signOutSheet.unsaved);
    await u.click(within(sheet).getByRole("button", { name: acc.signOutSheet.remove }));
    // No profile left, so this is the landing page, not onboarding.
    expect(await screen.findByRole("link", { name: he.landing.cta })).toBeInTheDocument();
    expect(storedPlaces()).toEqual([]);
    expect(storedProfile()).toBeNull();
    expect(localStorage.getItem(SYNC_KEY)).toBeNull();
  });

  it("stays signed in, data in place, when signing out fails", async () => {
    const u = user();
    seedProfile("cert-eda");
    signedInAs("A", false);
    server.failures.set("POST /v1/auth/logout", [0]);
    renderApp("/profile");
    await u.click(await screen.findByRole("button", { name: acc.card.signOut }));
    const sheet = await dialog(acc.signOutSheet.title);
    expect(sheet).toHaveTextContent(acc.signOutSheet.deviceOnly);
    await u.click(within(sheet).getByRole("button", { name: acc.signOutSheet.remove }));
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(acc.failed);
    expect(storedProfile().whitelist).toHaveLength(1);
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe("A");
  });

  it("deletes the account after a confirmation and leaves the device alone", async () => {
    const u = user();
    seedProfile("cert-eda");
    signedInAs("A", true);
    renderApp("/profile");
    await screen.findByText(acc.card.status.synced);
    await u.click(screen.getByRole("button", { name: acc.card.delete }));
    const sheet = await dialog(acc.deleteSheet.title);
    expect(server.users.has("A")).toBe(true);
    await u.click(within(sheet).getByRole("button", { name: acc.deleteSheet.confirm }));
    expect(await screen.findByRole("button", { name: acc.signIn })).toBeInTheDocument();
    expect(server.users.has("A")).toBe(false);
    expect(storedProfile().whitelist).toHaveLength(1);
    // Still marked as that account's: the next person's sign-in must not absorb it.
    expect(JSON.parse(localStorage.getItem(SYNC_KEY)!)).toMatchObject({
      userId: "A",
      ownerDeleted: true,
      lists: null,
    });
  });

  it("remembers a reset pressed while the session could not be checked", async () => {
    const u = user();
    seedProfile("cert-eda");
    localStorage.setItem(SYNC_KEY, JSON.stringify({ userId: "A", lists: null }));
    signedInAs("A", true, { profile: wire("cert-eda"), profile_revision: 1 });
    server.failures.set("GET /v1/me", [0]);
    renderApp("/profile");
    await screen.findByText(acc.card.checking);
    await u.click(screen.getByRole("button", { name: he.profile.resetProfile }));
    await screen.findByText(he.onboarding.presetTitle);
    act(() => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(server.count("GET", "/v1/me/data")).toBeGreaterThan(0));
    await settle();
    expect(storedProfile()).toBeNull();
  });

  it("says which list is too long to sync, with no pointless retry", async () => {
    seedProfile("cert-eda");
    const ids = Array.from({ length: 501 }, (_, i) => R1.slice(0, -3) + String(i).padStart(3, "0"));
    seedSaved("Long", ...ids);
    signedInAs("A", true);
    renderApp("/profile");
    expect(await screen.findByText(acc.card.tooManyPlaces("Long", 501, 500))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: acc.retry })).toBeNull();
    expect(storedPlaces()).toHaveLength(501);
  });

  it("does not push an emptied profile, or bring the old one back, on reset", async () => {
    const u = user();
    seedProfile("cert-eda");
    signedInAs("A", true, { profile: wire("cert-eda"), profile_revision: 1 });
    renderApp("/profile");
    await screen.findByText(acc.card.status.synced);
    await u.click(screen.getByRole("button", { name: he.profile.resetProfile }));
    await screen.findByText(he.onboarding.presetTitle);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
    expect(storedProfile()).toBeNull();
    expect(server.data("A").profile).toEqual(wire("cert-eda"));
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
  });

  it("does not treat a profile discarded for a dead certifier id as a change", async () => {
    seedProfile("cert-eda", "cert-gone");
    signedInAs("A", true, { profile: wire("cert-eda", "cert-gone"), profile_revision: 1 });
    renderApp();
    await waitFor(() => expect(storedProfile()).toBeNull());
    await settle();
    expect(server.count("PUT", "/v1/me/profile")).toBe(0);
    expect(server.data("A").profile).toEqual(wire("cert-eda", "cert-gone"));
    // No fetch-apply-discard loop either.
    expect(server.count("GET", "/v1/me/data")).toBeLessThan(4);
  });
});

describe("one device, two people", () => {
  it("never merges A's data into B's account", async () => {
    const u = user();
    seedProfile("cert-eda");
    seedSaved("A list", R1);
    // A signed out and kept the data here.
    localStorage.setItem(SYNC_KEY, JSON.stringify({ userId: "A", lists: null }));
    server.addUser("B", true, {
      profile: wire("cert-landa"),
      profile_revision: 1,
      lists: [wireList("B list", R2)],
      lists_revision: 1,
    });
    googleUser = "B";
    renderApp();
    await signInWithGoogle(u);

    const sheet = await dialog(acc.foreign.title);
    await settle();
    expect(server.accountRequests()).toEqual(["POST /v1/auth/google"]);
    expect(storedPlaces()).toEqual([R1]);

    await u.click(within(sheet).getByRole("button", { name: acc.foreign.replace }));
    await waitFor(() => expect(storedPlaces()).toEqual([R2]));
    await waitFor(() => expect(storedProfile().whitelist).toEqual(wire("cert-landa").whitelist));
    expect(server.log.some((r) => r.method === "PUT")).toBe(false);
  });

  /** A deleted their account here; the data stayed on the device. */
  function leftByDeletedAccount() {
    seedProfile("cert-eda");
    seedSaved("Left", R1);
    localStorage.setItem(SYNC_KEY, JSON.stringify({ userId: "A", ownerDeleted: true, lists: null }));
  }

  it("asks before taking over what a deleted account left, and still needs consent", async () => {
    const u = user();
    leftByDeletedAccount();
    server.addUser("A2", false);
    googleUser = "A2";
    renderApp();
    await signInWithGoogle(u);
    const sheet = await dialog(acc.foreign.title);
    await u.click(within(sheet).getByRole("button", { name: acc.foreign.add }));
    const consent = await dialog(acc.consent.title);
    await settle();
    expect(server.accountRequests()).toEqual(["POST /v1/auth/google"]);
    await u.click(within(consent).getByRole("button", { name: acc.consent.accept }));
    await waitFor(() => expect(server.data("A2").lists).toHaveLength(1));
    expect(storedPlaces()).toEqual([R1]);
  });

  it("does not unite a deleted account's leftovers into a syncing B unasked", async () => {
    const u = user();
    leftByDeletedAccount();
    server.addUser("B", true, { lists: [wireList("B list", R2)], lists_revision: 1 });
    googleUser = "B";
    renderApp();
    await signInWithGoogle(u);
    await dialog(acc.foreign.title);
    await settle();
    expect(server.accountRequests()).toEqual(["POST /v1/auth/google"]);
    expect(storedPlaces()).toEqual([R1]);
  });

  it("forgets the deleted owner once nothing of theirs is left", async () => {
    const u = user();
    leftByDeletedAccount();
    localStorage.removeItem(SAVED_KEY);
    renderApp("/profile");
    await u.click(await screen.findByRole("button", { name: he.profile.resetProfile }));
    await screen.findByText(he.onboarding.presetTitle);
    expect(localStorage.getItem(SYNC_KEY)).toBeNull();
  });

  it("leaves everything alone when B says not now, and keeps saying why", async () => {
    const u = user();
    seedProfile("cert-eda");
    localStorage.setItem(SYNC_KEY, JSON.stringify({ userId: "A", lists: null }));
    signedInAs("B", true, { profile: wire("cert-landa"), profile_revision: 1 });
    renderApp("/profile");
    expect(await screen.findByText(acc.card.foreign)).toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: acc.card.choose }));
    await u.click(within(await dialog(acc.foreign.title)).getByRole("button", { name: acc.notNow }));
    await settle();
    expect(server.accountRequests()).toEqual(["GET /v1/me"]);
    expect(storedProfile().whitelist).toEqual(wire("cert-eda").whitelist);
  });
});

describe("the offer after a first save", () => {
  const firstHeart = async () =>
    (await screen.findAllByRole("button", { name: he.restaurant.save }))[0]!;

  it("comes once, after the save, and blocks nothing", async () => {
    const u = user();
    seedProfile("cert-eda");
    renderApp();
    await u.click(await firstHeart());
    const offer = await screen.findByRole("region", { name: acc.nudge.label });
    expect(storedPlaces()).toHaveLength(1);
    expect(server.accountRequests()).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await u.click(within(offer).getByRole("button", { name: acc.notNow }));
    expect(screen.queryByRole("region", { name: acc.nudge.label })).toBeNull();

    // Empty the list and save again: already asked.
    await u.click(await screen.findByRole("button", { name: he.restaurant.saved }));
    expect(storedPlaces()).toHaveLength(0);
    await u.click(await firstHeart());
    expect(storedPlaces()).toHaveLength(1);
    expect(screen.queryByRole("region", { name: acc.nudge.label })).toBeNull();
  });

  it("leads to the sign-in sheet", async () => {
    const u = user();
    seedProfile("cert-eda");
    renderApp();
    await u.click(await firstHeart());
    const offer = await screen.findByRole("region", { name: acc.nudge.label });
    await u.click(within(offer).getByRole("button", { name: acc.signIn }));
    expect(await dialog(acc.signInSheet.title)).toBeInTheDocument();
  });

  it("is not made to someone signed in", async () => {
    const u = user();
    seedProfile("cert-eda");
    signedInAs("A", false);
    renderApp();
    await screen.findByRole("link", { name: acc.openProfileOf("User A") });
    await u.click(await firstHeart());
    expect(storedPlaces()).toHaveLength(1);
    expect(screen.queryByRole("region", { name: acc.nudge.label })).toBeNull();
  });
});

describe("another tab", () => {
  it("signing out there signs out here", async () => {
    seedProfile("cert-eda");
    signedInAs("A", false);
    renderApp();
    await screen.findByRole("link", { name: acc.openProfileOf("User A") });
    localStorage.removeItem(SIGNED_IN_KEY);
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: SIGNED_IN_KEY })));
    expect(await screen.findByRole("button", { name: acc.signIn })).toBeInTheDocument();
  });

  it("a place saved there is not taken for a deletion here", async () => {
    seedProfile("cert-eda");
    seedSaved("Mine", R1);
    signedInAs("A", true);
    renderApp("/profile");
    await screen.findByText(acc.card.status.synced);
    // The other tab saves and syncs; this one has not re-read anything yet.
    seedSaved("Mine", R1, R2);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(server.data("A").lists[0]!.places).toHaveLength(2));
    expect(storedPlaces()).toEqual([R1, R2]);
  });
});

describe("a build without a client id", () => {
  it.each([
    ["no client id", "live", ""],
    ["the fixture server", "mock", "test-client"],
  ])("shows no sign-in anywhere: %s", async (_name, mode, clientId) => {
    vi.resetModules();
    vi.stubEnv("VITE_API_MODE", mode);
    vi.stubEnv("VITE_GOOGLE_OAUTH_CLIENT_ID", clientId);
    try {
      const { default: FreshApp } = await import("../App");
      const { I18nProvider: I18n } = await import("../i18n/I18nProvider");
      const { ProfileProvider: Profiles } = await import("../profile/ProfileProvider");
      const { SavedProvider: SavedLists } = await import("../saved/SavedProvider");
      const { ThemeProvider: Theme } = await import("../theme/ThemeProvider");
      const { MemoryRouter: Router } = await import("react-router-dom");
      const fresh = (route: string) =>
        render(
          <Theme>
            <I18n>
              <Profiles>
                <SavedLists>
                  <Router initialEntries={[route]}>
                    <FreshApp />
                  </Router>
                </SavedLists>
              </Profiles>
            </I18n>
          </Theme>,
        );

      // Even a leftover flag from an earlier build asks nothing.
      localStorage.setItem(SIGNED_IN_KEY, "A");
      fresh("/");
      await screen.findByRole("link", { name: he.landing.cta });
      expect(screen.queryByText(acc.landingPrompt, { exact: false })).toBeNull();
      cleanup();

      seedProfile("cert-eda");
      fresh("/");
      const link = await screen.findByRole("link", { name: acc.openProfile });
      expect(link).toHaveAttribute("href", "/profile");
      const u = user();
      await u.click((await screen.findAllByRole("button", { name: he.restaurant.save }))[0]!);
      expect(screen.queryByRole("region", { name: acc.nudge.label })).toBeNull();
      await u.click(link);
      await screen.findByRole("heading", { name: he.profile.title });
      expect(screen.queryByRole("region", { name: acc.card.label })).toBeNull();
      expect(screen.queryByRole("button", { name: acc.signIn })).toBeNull();
      expect(server.accountRequests()).toEqual([]);
    } finally {
      vi.stubEnv("VITE_API_MODE", "live");
      vi.stubEnv("VITE_GOOGLE_OAUTH_CLIENT_ID", "test-client");
    }
  });
});
