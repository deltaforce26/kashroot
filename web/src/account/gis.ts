/**
 * Google Identity Services: the script that draws Google's own sign-in button.
 *
 * Requested only when a sign-in sheet opens, never at startup — a visitor who does not
 * ask to sign in is not announced to Google. The answer is an ID token handed to our
 * callback; it goes to our server once and is kept nowhere.
 */

import type { Lang } from "../i18n/strings";

export const GIS_SRC = "https://accounts.google.com/gsi/client";
const LOAD_TIMEOUT_MS = 12000;

interface GoogleId {
  initialize(options: {
    client_id: string;
    callback: (response: { credential?: string }) => void;
    ux_mode: "popup";
    auto_select: boolean;
  }): void;
  renderButton(
    parent: HTMLElement,
    options: {
      type: "standard";
      theme: "outline" | "filled_black";
      size: "large";
      text: "continue_with";
      shape: "pill";
      logo_alignment: "center";
      width: number;
      locale: Lang;
    },
  ): void;
}

function googleId(): GoogleId | null {
  const holder = window as unknown as { google?: { accounts?: { id?: GoogleId } } };
  return holder.google?.accounts?.id ?? null;
}

let loading: Promise<GoogleId> | null = null;

/** Rejects when the script is blocked, offline or slow; calling again tries afresh. */
export function loadGis(): Promise<GoogleId> {
  const ready = googleId();
  if (ready) return Promise.resolve(ready);
  loading ??= new Promise<GoogleId>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      loading = null;
      reject(new Error("Google sign-in did not load"));
    };
    const timer = setTimeout(fail, LOAD_TIMEOUT_MS);
    script.src = GIS_SRC;
    script.async = true;
    script.onerror = fail;
    script.onload = () => {
      const id = googleId();
      if (!id) return fail();
      clearTimeout(timer);
      loading = null;
      resolve(id);
    };
    document.head.appendChild(script);
  });
  return loading;
}

// Google allows one `initialize` per page, so it gets one callback that forwards to
// whichever sheet is open.
let initialized: GoogleId | null = null;
let deliver: (credential: string) => void = () => {};

export function renderGoogleButton(
  id: GoogleId,
  parent: HTMLElement,
  options: {
    clientId: string;
    lang: Lang;
    dark: boolean;
    width: number;
    onCredential: (credential: string) => void;
  },
): void {
  deliver = options.onCredential;
  if (initialized !== id) {
    id.initialize({
      client_id: options.clientId,
      callback: (response) => {
        if (response.credential) deliver(response.credential);
      },
      ux_mode: "popup",
      auto_select: false,
    });
    initialized = id;
  }
  parent.replaceChildren();
  id.renderButton(parent, {
    type: "standard",
    theme: options.dark ? "filled_black" : "outline",
    size: "large",
    text: "continue_with",
    shape: "pill",
    logo_alignment: "center",
    width: options.width,
    locale: options.lang,
  });
}
