/**
 * `/v1/auth` and `/v1/me` — the only endpoints tied to an account.
 *
 * The session is an HttpOnly cookie this code never sees; same-origin requests carry
 * it. The `X-Kashroot-Client` header that `api()` always sends is what the server
 * requires on every write here. Nothing in this folder logs a response: they hold an
 * email address and a religious profile.
 */

import { ApiError, api } from "../api/client";
import type { CertificateAttribute, DietType, Verdict, WhitelistEntryRequest } from "../api/types";
import type { PresetId } from "../profile/profile";

export interface Me {
  id: string;
  email: string | null;
  display_name: string | null;
  picture_url: string | null;
  sync_enabled: boolean;
  /** Goes up each time sync is switched on after having been off. */
  sync_epoch: number;
}

export interface WireProfile {
  preset_id: PresetId | null;
  whitelist: WhitelistEntryRequest[];
  required_attributes: CertificateAttribute[];
}

export interface WirePlaceIn {
  restaurant_id: string;
  verdict_at_save: Verdict;
  certifier_label: string | null;
  saved_at: string;
}

/** The last four are the restaurant's current facts, filled in by the server. */
export interface WirePlace extends WirePlaceIn {
  name_he: string;
  name_en: string | null;
  city_he: string | null;
  diet_type: DietType | null;
}

export interface WireList<P extends WirePlaceIn = WirePlace> {
  client_id: string;
  name: string;
  places: P[];
}

export interface AccountData {
  /** Which run of sync this copy belongs to; see `SyncRecord.syncEpoch`. */
  sync_epoch: number;
  profile_revision: number;
  profile: WireProfile | null;
  lists_revision: number;
  lists: WireList[];
}

export interface ProfilePutResult {
  revision: number;
  profile: WireProfile;
}

export interface ListsPutResult {
  revision: number;
  lists: WireList[];
  dropped_restaurant_ids: string[];
}

export const accountApi = {
  signIn: (credential: string) =>
    api<Me>("/v1/auth/google", { method: "POST", body: { credential } }),
  signOut: () => api<void>("/v1/auth/logout", { method: "POST" }),
  getMe: () => api<Me>("/v1/me"),
  deleteAccount: () => api<void>("/v1/me", { method: "DELETE" }),
  setSync: (enabled: boolean) => api<Me>("/v1/me/sync", { method: "PUT", body: { enabled } }),
  getData: () => api<AccountData>("/v1/me/data"),
  putProfile: (base_revision: number, profile: WireProfile) =>
    api<ProfilePutResult>("/v1/me/profile", { method: "PUT", body: { base_revision, profile } }),
  putLists: (base_revision: number, lists: WireList<WirePlaceIn>[]) =>
    api<ListsPutResult>("/v1/me/lists", { method: "PUT", body: { base_revision, lists } }),
};

export type SyncApi = Pick<typeof accountApi, "getData" | "putProfile" | "putLists">;

export function hasStatus(error: unknown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}
