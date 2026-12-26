/**
 * The sign-in sheet: what an account is for, and Google's own button.
 *
 * Google's script is requested when this mounts and not before. Two things can go
 * wrong and both have a way on: the button never arrives (blocked, offline), or our
 * server does not accept the sign-in. A failure of ours is retried with the credential
 * already in hand; one Google caused needs a fresh press of its button, which stays up.
 */

import { useEffect, useRef, useState } from "react";
import { useAccount } from "../../account/AccountProvider";
import { hasStatus } from "../../account/api";
import { googleClientId } from "../../account/config";
import { loadGis, renderGoogleButton } from "../../account/gis";
import { useI18n } from "../../i18n/I18nProvider";
import { useTheme } from "../../theme/ThemeProvider";
import { CheckIcon } from "../icons";
import { AccountSheetFrame } from "./AccountSheetFrame";

type Failure = "unavailable" | "rejected" | "rateLimited" | "network";

function failureOf(error: unknown): Failure {
  if (hasStatus(error, 0)) return "network";
  if (hasStatus(error, 429)) return "rateLimited";
  if (hasStatus(error, 401) || hasStatus(error, 422)) return "rejected";
  return "unavailable";
}

/** Google accepts 200–400px. */
const MAX_WIDTH = 340;

export function SignInSheet() {
  const { t, lang } = useI18n();
  const { isDark } = useTheme();
  const { signIn, closeSheet } = useAccount();
  const strings = t.account.signInSheet;

  const slot = useRef<HTMLDivElement>(null);
  const [button, setButton] = useState<"loading" | "ready" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const credentialRef = useRef<string | null>(null);

  const submit = async (credential: string) => {
    credentialRef.current = credential;
    setBusy(true);
    setFailure(null);
    try {
      // On success the provider replaces this sheet.
      await signIn(credential);
    } catch (error) {
      const why = failureOf(error);
      if (why === "rejected") credentialRef.current = null;
      setFailure(why);
      setBusy(false);
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  useEffect(() => {
    let gone = false;
    setButton("loading");
    loadGis()
      .then((google) => {
        const parent = slot.current;
        if (gone || !parent) return;
        renderGoogleButton(google, parent, {
          clientId: googleClientId(),
          lang,
          dark: isDark,
          width: Math.max(200, Math.min(MAX_WIDTH, parent.clientWidth || MAX_WIDTH)),
          onCredential: (credential) => void submitRef.current(credential),
        });
        setButton("ready");
      })
      .catch(() => {
        if (!gone) setButton("failed");
      });
    return () => {
      gone = true;
    };
  }, [attempt, lang, isDark]);

  const retry = () => {
    const credential = credentialRef.current;
    if (credential) void submit(credential);
    else setAttempt((n) => n + 1);
  };

  const problem = failure ? strings[failure] : button === "failed" ? strings.unavailable : null;
  // A refused sign-in is retried on Google's own button, right below.
  const canRetry = button === "failed" || (failure !== null && failure !== "rejected");

  return (
    <AccountSheetFrame title={strings.title} onClose={closeSheet}>
      <p className="account__text">{strings.lead}</p>
      <ul className="account__benefits">
        {strings.benefits.map((benefit) => (
          <li key={benefit}>
            <CheckIcon />
            <span>{benefit}</span>
          </li>
        ))}
      </ul>

      {problem && (
        <p className="account__notice account__notice--error" role="alert">
          {problem}
        </p>
      )}
      {canRetry && (
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={busy}
          onClick={retry}
        >
          {t.account.retry}
        </button>
      )}

      <div className="account__google" aria-busy={busy || button === "loading"}>
        {(busy || button === "loading") && (
          <p className="hint" role="status" style={{ margin: 0 }}>
            {busy ? strings.signingIn : strings.loading}
          </p>
        )}
        {/* Google owns what is inside; React only hides it while it is not usable. */}
        <div ref={slot} className="account__google-button" hidden={busy || button === "failed"} />
      </div>
    </AccountSheetFrame>
  );
}
