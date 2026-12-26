/**
 * Profile state for the app: the stored profile plus the certifier list it is
 * expressed against. Certifiers come from `GET /v1/certifiers`; until they load,
 * the presets cannot be expanded, so the onboarding screen waits on them.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { kashrootApi } from "../api";
import type { CertifierView } from "../api/viewmodel";
import { EMPTY_PROFILE, type KashrutProfile } from "./profile";
import { createMirror } from "../storageMirror";
import { PROFILE_KEY, clearProfile, loadProfile, saveProfile } from "./storage";

interface ProfileValue {
  profile: KashrutProfile;
  setProfile: (profile: KashrutProfile) => void;
  reset: () => void;
  /** The profile right now, for code that runs outside a render (the account sync). */
  current: () => KashrutProfile;
  certifiers: CertifierView[];
  certifiersLoading: boolean;
  /** A flag, not a message — server text never reaches the UI. */
  certifiersFailed: boolean;
  reloadCertifiers: () => void;
}

/** An empty profile is stored as no profile at all. */
function persistProfile(profile: KashrutProfile): void {
  if (profile === EMPTY_PROFILE) clearProfile();
  else saveProfile(profile);
}

const ProfileContext = createContext<ProfileValue | null>(null);

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => createMirror(PROFILE_KEY, loadProfile, persistProfile));
  const [profile, setProfileState] = useState<KashrutProfile>(() => store.get());
  const [certifiers, setCertifiers] = useState<CertifierView[]>([]);
  const [certifiersLoading, setLoading] = useState(true);
  const [certifiersFailed, setFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    kashrootApi
      .getCertifiers(controller.signal)
      .then((response) => {
        setCertifiers(response);
        setLoading(false);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.error("[kashroot] GET /v1/certifiers failed:", error);
        setFailed(true);
        setLoading(false);
      });
    return () => controller.abort();
  }, [reloadToken]);

  /**
   * Reconcile the stored profile against the certifiers the server actually knows.
   *
   * A version bump catches a schema change, but not a profile whose ids were valid
   * when written and are not any more — a reseeded database, a certifier merged
   * away, or a profile carried over from the fixture server. Any unresolvable id
   * would make every subsequent request fail validation, so the profile is discarded
   * and the user is routed to onboarding. Silent: nothing here is the user's fault.
   * It is not the user's choice either, so the account sync sends nothing for it: an
   * empty profile is never pushed.
   */
  useEffect(() => {
    if (certifiersLoading || certifiers.length === 0) return;
    if (profile.whitelist.length === 0) return;
    const known = new Set(certifiers.map((certifier) => certifier.id));
    const unresolved = profile.whitelist.filter((entry) => !known.has(entry.certifier_id));
    if (unresolved.length === 0) return;
    console.warn(
      "[kashroot] discarding a stored profile with %d unrecognised certifier id(s)",
      unresolved.length,
    );
    store.set(EMPTY_PROFILE);
    setProfileState(EMPTY_PROFILE);
  }, [certifiers, certifiersLoading, profile.whitelist, store]);

  // The same profile in every open tab: two tabs answering from two whitelists would
  // show two verdicts for one restaurant.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PROFILE_KEY || event.key === null) setProfileState(store.get());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [store]);

  const setProfile = useCallback(
    (next: KashrutProfile) => {
      store.set(next);
      setProfileState(next);
    },
    [store],
  );

  const reset = useCallback(() => setProfile(EMPTY_PROFILE), [setProfile]);

  const value = useMemo<ProfileValue>(
    () => ({
      profile,
      setProfile,
      reset,
      current: store.get,
      certifiers,
      certifiersLoading,
      certifiersFailed,
      reloadCertifiers: () => setReloadToken((token) => token + 1),
    }),
    [profile, setProfile, reset, store, certifiers, certifiersLoading, certifiersFailed],
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile(): ProfileValue {
  const value = useContext(ProfileContext);
  if (!value) throw new Error("useProfile must be used inside <ProfileProvider>");
  return value;
}
