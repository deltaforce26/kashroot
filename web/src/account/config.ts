/**
 * Is Google sign-in part of this build?
 *
 * `VITE_GOOGLE_OAUTH_CLIENT_ID` turns it on. Without it — a fresh clone, a preview
 * deploy — or against the fixture server, which has no accounts, no sign-in control
 * is drawn anywhere and no account request is ever made.
 */

import { API_MODE } from "../api";

export function googleClientId(): string {
  return (import.meta.env["VITE_GOOGLE_OAUTH_CLIENT_ID"] ?? "").trim();
}

export function accountsEnabled(): boolean {
  return API_MODE === "live" && googleClientId().length > 0;
}
