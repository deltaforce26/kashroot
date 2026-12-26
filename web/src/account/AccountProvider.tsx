/**
 * The optional account: who is signed in, whether their data syncs, and which account
 * sheet is open. The syncing itself is `SyncEngine`; this decides when it may run.
 *
 * Signing in stores nothing but the account. The kashrut profile and the lists leave
 * the device only after the owner says yes on the consent sheet (or has said so
 * before, for this account), and only from a device whose data is theirs.
 *
 * A device remembers whose data it holds. When someone else signs in on it, that data
 * is never merged into their account unasked: they choose to remove it or to take it
 * over, and until they do nothing syncs in either direction. Deleting an account leaves
 * that mark in place, because its data stays on the device.
 *
 * Outside a provider, and in a build without a client id, the context is `DISABLED`:
 * every account control renders nothing and nothing is requested.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router-dom";
import { useProfile } from "../profile/ProfileProvider";
import { EMPTY_PROFILE, isProfileUsable, type KashrutProfile } from "../profile/profile";
import { EMPTY_SAVED, type SavedState } from "../saved/saved";
import { useSaved } from "../saved/SavedProvider";
import { accountApi, hasStatus, type Me } from "./api";
import { accountsEnabled } from "./config";
import { IDLE, SyncEngine, conflictKey, type EngineState } from "./engine";
import {
  SIGNED_IN_KEY,
  createRecordStore,
  createSignedInFlag,
  markNudged,
  newRecord,
  wasNudged,
  withoutBase,
} from "./meta";

/** How long signing out waits for the last changes to reach the account. */
const FLUSH_TIMEOUT_MS = 10000;

/** `checking` also covers "could not ask": offline, a signed-in user is not signed out. */
export type SessionStatus = "disabled" | "checking" | "signedOut" | "signedIn";

export type AccountSheet =
  | "signIn"
  | "consent"
  | "conflict"
  | "foreign"
  | "syncOff"
  | "signOut"
  | "delete";

interface AccountValue {
  status: SessionStatus;
  me: Me | null;
  sync: EngineState;
  /** This device holds another account's data, so nothing syncs here. */
  foreign: boolean;
  sheet: AccountSheet | null;
  open: (sheet: AccountSheet) => void;
  closeSheet: () => void;
  signIn: (credential: string) => Promise<void>;
  enableSync: () => Promise<void>;
  disableSync: () => Promise<void>;
  retrySync: () => void;
  replaceForeignData: () => void;
  /** Takes the data on this device over into the signed-in account. */
  addForeignData: () => void;
  resolveConflict: (side: "device" | "account") => void;
  /** Sends what is waiting; resolves to whether the account now has everything. */
  flush: () => Promise<boolean>;
  signOut: (removeDeviceData: boolean) => Promise<void>;
  deleteAccount: () => Promise<void>;
  /** "Reset profile" was pressed: the account's copy must not bring it straight back. */
  noteProfileReset: () => void;
  /** The one offer to sign in after a first save. */
  nudge: boolean;
  dismissNudge: () => void;
}

/** No profile to speak of and no lists: nothing here belongs to anyone. */
function holdsNothing(profile: KashrutProfile, saved: SavedState): boolean {
  return !isProfileUsable(profile) && saved.lists.length === 0;
}

const nothing = () => {};
const nothingAsync = async () => {};

const DISABLED: AccountValue = {
  status: "disabled",
  me: null,
  sync: IDLE,
  foreign: false,
  sheet: null,
  open: nothing,
  closeSheet: nothing,
  signIn: nothingAsync,
  enableSync: nothingAsync,
  disableSync: nothingAsync,
  retrySync: nothing,
  replaceForeignData: nothing,
  addForeignData: nothing,
  resolveConflict: nothing,
  flush: async () => true,
  signOut: nothingAsync,
  deleteAccount: nothingAsync,
  noteProfileReset: nothing,
  nudge: false,
  dismissNudge: nothing,
};

const AccountContext = createContext<AccountValue>(DISABLED);

export function useAccount(): AccountValue {
  return useContext(AccountContext);
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [enabled] = useState(accountsEnabled);
  if (!enabled) return <>{children}</>;
  return <EnabledAccountProvider>{children}</EnabledAccountProvider>;
}

function EnabledAccountProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const profiles = useProfile();
  const saved = useSaved();

  const [flag] = useState(createSignedInFlag);
  const [record] = useState(createRecordStore);
  const [status, setStatus] = useState<SessionStatus>(() => (flag.get() ? "checking" : "signedOut"));
  const [me, setMe] = useState<Me | null>(null);
  const [sync, setSync] = useState<EngineState>(IDLE);
  const [foreign, setForeign] = useState(false);
  const [sheet, setSheet] = useState<AccountSheet | null>(null);
  const [nudge, setNudge] = useState(false);

  // What the engine and the listeners read: always this render's values.
  const latest = useRef({ profiles, saved, status, me, foreign });
  latest.current = { profiles, saved, status, me, foreign };

  /** Signed out as far as this device is concerned. Its data is not touched. */
  const forgetSession = useCallback(() => {
    engineRef.current?.stop();
    flag.set(null);
    setMe(null);
    setForeign(false);
    setStatus("signedOut");
    setSheet((open) => (open === "signIn" ? open : null));
  }, [flag]);

  const engineRef = useRef<SyncEngine | null>(null);
  const sessionLost = useRef(forgetSession);
  sessionLost.current = forgetSession;
  const reloadMe = useRef<() => Promise<void>>(nothingAsync);
  if (!engineRef.current) {
    engineRef.current = new SyncEngine({
      api: accountApi,
      record,
      signedInUser: flag.get,
      readProfile: () => latest.current.profiles.current(),
      writeProfile: (profile) => latest.current.profiles.setProfile(profile),
      readLists: () => latest.current.saved.current(),
      writeLists: (state) => latest.current.saved.replaceAll(state),
      knownCertifiers: () => {
        const { certifiers } = latest.current.profiles;
        return certifiers.length > 0 ? new Set(certifiers.map((c) => c.id)) : null;
      },
      onState: setSync,
      onUnauthorized: () => sessionLost.current(),
      // Switched off from another device, most likely; the account says for sure.
      onSyncDisabled: () => void reloadMe.current(),
    });
  }
  const engine = engineRef.current;

  /** Takes in an account answer and starts syncing if that is allowed. */
  const adopt = useCallback(
    (next: Me, justSignedIn: boolean) => {
      flag.set(next.id);
      setMe(next);
      setStatus("signedIn");

      const { profiles: p, saved: s } = latest.current;
      const existing = record.get();
      const empty = holdsNothing(p.current(), s.current());
      if (existing && existing.userId !== next.id && !empty) {
        engine.stop();
        setForeign(true);
        setSheet(justSignedIn ? "foreign" : null);
        return;
      }
      setForeign(false);
      const own = existing?.userId === next.id ? existing : newRecord(next.id);
      // Signing in asks for the account's profile; a reset from before does not veto it.
      const current = justSignedIn ? { ...own, profileReset: false } : own;
      record.set(next.sync_enabled ? current : withoutBase(current));

      if (next.sync_enabled) {
        if (justSignedIn) setSheet(null);
        engine.start(next.id);
      } else {
        engine.stop();
        if (justSignedIn) setSheet("consent");
      }
    },
    [engine, flag, record],
  );

  const loadMe = useCallback(async () => {
    const asked = flag.get();
    if (!asked) return;
    try {
      const answer = await accountApi.getMe();
      // Signed out, or in as someone else, while this was on its way.
      if (flag.get() === asked) adopt(answer, false);
    } catch (error) {
      if (hasStatus(error, 401) && flag.get() === asked) forgetSession();
      // Anything else says nothing about the session: ask again when the tab returns.
    }
  }, [adopt, flag, forgetSession]);
  reloadMe.current = loadMe;

  // A visitor who never signed in makes no request here: `loadMe` looks at the flag.
  useEffect(() => {
    void loadMe();
    return () => engine.stop();
  }, [engine, loadMe]);

  useEffect(() => {
    const wake = () => {
      const { status: now } = latest.current;
      if (now === "checking") void loadMe();
      else void engine.sync();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") wake();
      else engine.flushWaiting();
    };
    // Another tab signed in, out, or as someone else.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SIGNED_IN_KEY && event.key !== null) return;
      const id = flag.get();
      if (!id) {
        if (latest.current.status !== "signedOut") forgetSession();
      } else if (id !== latest.current.me?.id) {
        engine.stop();
        setMe(null);
        setStatus("checking");
        void loadMe();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", wake);
    window.addEventListener("storage", onStorage);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", wake);
      window.removeEventListener("storage", onStorage);
    };
  }, [engine, flag, forgetSession, loadMe]);

  // The engine works out whether a change is news to the account; its own writes, and
  // a profile discarded for dead certifier ids, are not.
  const { profile, certifiers, certifiersFailed, reloadCertifiers } = profiles;
  useEffect(() => engine.localChanged(), [engine, profile, saved.state]);
  useEffect(() => {
    if (certifiers.length > 0) void engine.sync();
  }, [engine, certifiers]);

  // Nothing of the previous owner's is left here, so nothing is left to keep apart.
  useEffect(() => {
    if (!holdsNothing(profile, saved.state)) return;
    if (foreign && me) adopt(me, false);
    else if (record.get()?.ownerDeleted) record.set(null);
  }, [adopt, foreign, me, profile, record, saved.state]);

  // Ask about two different profiles once per account version, then leave it to the
  // card on the profile screen.
  const conflict = sync.conflict;
  const conflictId = conflict ? conflictKey(conflict) : null;
  useEffect(() => {
    if (!conflictId) {
      setSheet((open) => (open === "conflict" ? null : open));
    } else if (record.get()?.dismissedConflict !== conflictId) {
      setSheet((open) => open ?? "conflict");
    }
  }, [conflictId, record]);

  // The first place ever saved, by someone signed out: offer once to keep it safe.
  const placeCount = saved.state.lists.reduce((sum, list) => sum + list.places.length, 0);
  const previousCount = useRef(placeCount);
  useEffect(() => {
    const before = previousCount.current;
    previousCount.current = placeCount;
    if (before > 0 || placeCount === 0 || status !== "signedOut" || wasNudged()) return;
    markNudged();
    setNudge(true);
  }, [placeCount, status]);

  /** Runs an account request, noticing a session that has ended. */
  const guarded = useCallback(
    async <T,>(request: Promise<T>): Promise<T> => {
      try {
        return await request;
      } catch (error) {
        if (hasStatus(error, 401)) forgetSession();
        throw error;
      }
    },
    [forgetSession],
  );

  const closeSheet = useCallback(() => {
    const current = record.get();
    if (sheet === "conflict" && conflictId && current) {
      record.set({ ...current, dismissedConflict: conflictId });
    }
    setSheet(null);
  }, [conflictId, record, sheet]);

  const value = useMemo<AccountValue>(
    () => ({
      status,
      me,
      sync,
      foreign,
      sheet,
      open: setSheet,
      closeSheet,
      signIn: async (credential) => {
        // A 401 here is a refused credential, not a lost session.
        const next = await accountApi.signIn(credential);
        setNudge(false);
        adopt(next, true);
      },
      enableSync: async () => {
        adopt(await guarded(accountApi.setSync(true)), false);
        setSheet(null);
      },
      disableSync: async () => {
        engine.stop();
        try {
          adopt(await guarded(accountApi.setSync(false)), false);
        } catch (error) {
          if (!hasStatus(error, 401) && me && !foreign) engine.start(me.id);
          throw error;
        }
        setSheet(null);
      },
      retrySync: () => {
        if (certifiersFailed) reloadCertifiers();
        void engine.sync();
      },
      replaceForeignData: () => {
        if (!me) return;
        profiles.reset();
        saved.replaceAll(EMPTY_SAVED);
        record.set(null);
        adopt(me, true);
      },
      addForeignData: () => {
        if (!me) return;
        // Theirs from here on. `adopt` still asks for sync consent if there is none, so
        // nothing is sent on the strength of this choice alone.
        record.set(null);
        adopt(me, true);
      },
      resolveConflict: (side) => {
        setSheet(null);
        engine.resolveConflict(side);
      },
      flush: () => engine.flush(FLUSH_TIMEOUT_MS),
      signOut: async (removeDeviceData) => {
        // The cookie is the server's to clear, so nothing here changes unless it did.
        await accountApi.signOut();
        if (removeDeviceData) navigate("/", { replace: true });
        forgetSession();
        if (removeDeviceData) {
          record.set(null);
          profiles.setProfile(EMPTY_PROFILE);
          saved.replaceAll(EMPTY_SAVED);
        }
      },
      deleteAccount: async () => {
        engine.stop();
        try {
          await guarded(accountApi.deleteAccount());
        } catch (error) {
          if (!hasStatus(error, 401) && me?.sync_enabled && !foreign) engine.start(me.id);
          throw error;
        }
        forgetSession();
        // The data stays, and stays marked as not belonging to whoever signs in next.
        const current = record.get();
        if (current && !foreign) record.set({ ...withoutBase(current), ownerDeleted: true });
      },
      noteProfileReset: () => {
        // By the stored id: offline at launch there is no `me` yet, and the reset counts.
        const current = record.get();
        if (current && current.userId === flag.get()) record.set({ ...current, profileReset: true });
      },
      nudge,
      dismissNudge: () => setNudge(false),
    }),
    [
      status, me, sync, foreign, sheet, nudge, closeSheet, adopt, guarded, forgetSession,
      engine, flag, record, navigate, profiles, saved, certifiersFailed, reloadCertifiers,
    ],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}
