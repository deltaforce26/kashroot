/**
 * The account's questions, one sheet each: sync consent, another account's data on this
 * device, turning sync off, signing out, deleting the account.
 *
 * Closing any of them — the scrim, Escape, back — is always the answer that changes
 * nothing.
 */

import { useEffect, useRef, useState } from "react";
import { useAccount } from "../../account/AccountProvider";
import { useI18n } from "../../i18n/I18nProvider";
import { AccountSheetFrame } from "./AccountSheetFrame";
import { useAction } from "./useAction";

function Failed({ show }: { show: boolean }) {
  const { t } = useI18n();
  if (!show) return null;
  return (
    <p className="account__notice account__notice--error" role="alert">
      {t.account.failed}
    </p>
  );
}

/** Nothing has left the device yet; only "Sync" changes that. */
export function ConsentSheet() {
  const { t } = useI18n();
  const { enableSync, closeSheet } = useAccount();
  const { busy, failed, run } = useAction();
  const strings = t.account.consent;
  return (
    <AccountSheetFrame title={strings.title} onClose={closeSheet}>
      <p className="account__text">{strings.body}</p>
      <p className="account__text account__text--sub">{strings.detail}</p>
      <Failed show={failed} />
      <div className="account__choices">
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void run(enableSync)}
        >
          {strings.accept}
        </button>
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={busy}
          onClick={closeSheet}
        >
          {t.account.notNow}
        </button>
      </div>
    </AccountSheetFrame>
  );
}

export function ForeignDataSheet() {
  const { t } = useI18n();
  const { replaceForeignData, addForeignData, closeSheet } = useAccount();
  const strings = t.account.foreign;
  return (
    <AccountSheetFrame title={strings.title} onClose={closeSheet}>
      <p className="account__text">{strings.body}</p>
      <p className="account__notice">{strings.warning}</p>
      <div className="account__stack">
        <button type="button" className="cta cta--ghost bsheet__button" onClick={addForeignData}>
          {strings.add}
        </button>
        <button
          type="button"
          className="cta cta--danger bsheet__button"
          onClick={replaceForeignData}
        >
          {strings.replace}
        </button>
        <button type="button" className="cta cta--ghost bsheet__button" onClick={closeSheet}>
          {t.account.notNow}
        </button>
      </div>
    </AccountSheetFrame>
  );
}

function DangerSheet({
  title,
  body,
  confirm,
  action,
}: {
  title: string;
  body: string;
  confirm: string;
  action: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { closeSheet } = useAccount();
  const { busy, failed, run } = useAction();
  return (
    <AccountSheetFrame title={title} onClose={closeSheet}>
      <p className="account__text">{body}</p>
      <Failed show={failed} />
      <div className="account__stack">
        <button
          type="button"
          className="cta cta--danger bsheet__button"
          disabled={busy}
          aria-busy={busy}
          onClick={() => void run(action)}
        >
          {confirm}
        </button>
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={busy}
          onClick={closeSheet}
        >
          {t.account.cancel}
        </button>
      </div>
    </AccountSheetFrame>
  );
}

export function SyncOffSheet() {
  const { t } = useI18n();
  const { disableSync } = useAccount();
  return <DangerSheet {...t.account.syncOff} action={disableSync} />;
}

export function DeleteAccountSheet() {
  const { t } = useI18n();
  const { deleteAccount } = useAccount();
  return <DangerSheet {...t.account.deleteSheet} action={deleteAccount} />;
}

/** Opening it sends whatever is still waiting, so the choice below is an informed one. */
export function SignOutSheet() {
  const { t } = useI18n();
  const { me, foreign, flush, signOut, closeSheet } = useAccount();
  const { busy, failed, run } = useAction();
  const strings = t.account.signOutSheet;
  const syncing = me?.sync_enabled === true && !foreign;

  const [sent, setSent] = useState<"sending" | "all" | "some">(syncing ? "sending" : "all");
  const flushRef = useRef(flush);
  useEffect(() => {
    if (!syncing) return;
    let gone = false;
    void flushRef.current().then((all) => {
      if (!gone) setSent(all ? "all" : "some");
    });
    return () => {
      gone = true;
    };
  }, [syncing]);

  const waiting = busy || sent === "sending";
  return (
    <AccountSheetFrame title={strings.title} onClose={closeSheet}>
      <p className="account__text">{strings.body}</p>
      {sent === "sending" && (
        <p className="account__text account__text--sub" role="status">
          {strings.flushing}
        </p>
      )}
      {sent === "some" && (
        <p className="account__notice" role="alert">
          {strings.unsaved}
        </p>
      )}
      {!syncing && !foreign && <p className="account__notice">{strings.deviceOnly}</p>}
      <Failed show={failed} />
      <div className="account__stack">
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={waiting}
          aria-busy={waiting}
          onClick={() => void run(() => signOut(false))}
        >
          {strings.keep}
        </button>
        <button
          type="button"
          className="cta cta--ghost bsheet__button"
          disabled={waiting}
          onClick={() => void run(() => signOut(true))}
        >
          {strings.remove}
        </button>
      </div>
    </AccountSheetFrame>
  );
}
