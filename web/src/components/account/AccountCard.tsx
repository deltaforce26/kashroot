/**
 * The account card at the top of the profile screen. Signed out it is the way in;
 * signed in it says who, whether this device is in step, and how to undo all of it.
 */

import { useAccount } from "../../account/AccountProvider";
import { MAX_LISTS, MAX_PLACES_PER_LIST } from "../../account/wire";
import { useI18n } from "../../i18n/I18nProvider";
import { useProfile } from "../../profile/ProfileProvider";
import { AvatarContent } from "./Avatar";

export function AccountCard() {
  const { t } = useI18n();
  const { status, me, sync, foreign, open, retrySync } = useAccount();
  const { certifiersFailed } = useProfile();
  const strings = t.account.card;

  if (status === "disabled") return null;

  if (status === "signedOut") {
    return (
      <section className="panel glass" aria-label={strings.label}>
        <div className="panel__title" style={{ fontSize: 15 }}>
          {strings.signedOutTitle}
        </div>
        <p className="account__text account__text--sub" style={{ margin: "4px 0 12px" }}>
          {strings.signedOutBody}
        </p>
        <button type="button" className="cta bsheet__button" onClick={() => open("signIn")}>
          {t.account.signIn}
        </button>
      </section>
    );
  }

  if (!me) {
    return (
      <section className="panel glass" aria-label={strings.label}>
        <span className="account__status">{strings.checking}</span>
      </section>
    );
  }

  const syncing = me.sync_enabled;
  // A profile cannot be compared without the certifier list, so its failure is one too.
  // Over a cap, trying again changes nothing; removing something does, by itself.
  const { limit } = sync;
  const stuck = (sync.status === "error" && !limit) || (sync.status === "pending" && certifiersFailed);
  const syncText = limit
    ? limit.kind === "lists"
      ? strings.tooManyLists(limit.count, MAX_LISTS)
      : strings.tooManyPlaces(limit.list, limit.count, MAX_PLACES_PER_LIST)
    : strings.status[sync.status];
  return (
    <section className="panel glass rows" aria-label={strings.label}>
      <div className="account__identity">
        <span className="circle glass avatar">
          <AvatarContent me={me} />
        </span>
        <div className="account__who">
          {me.display_name && <div className="account__name">{me.display_name}</div>}
          {me.email && (
            // An address reads left to right in either language.
            <div className="account__email">
              <bdi dir="ltr">{me.email}</bdi>
            </div>
          )}
        </div>
      </div>

      {foreign ? (
        <div className="row">
          <span className="account__status account__status--alert">{strings.foreign}</span>
          <button type="button" className="account__link" onClick={() => open("foreign")}>
            {strings.choose}
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="row"
          role="switch"
          aria-checked={syncing}
          aria-label={strings.sync}
          aria-describedby="account-sync-status"
          onClick={() => open(syncing ? "syncOff" : "consent")}
        >
          <span>
            <span style={{ display: "block" }}>{strings.sync}</span>
            <span
              id="account-sync-status"
              className={`account__status${
                syncing && (stuck || limit) ? " account__status--alert" : ""
              }`}
            >
              {syncing ? syncText : strings.syncOffStatus}
            </span>
          </span>
          <span className="toggle account__toggle" aria-checked={syncing} aria-hidden="true">
            <span className="toggle__knob" />
          </span>
        </button>
      )}

      {!foreign && syncing && sync.conflict && (
        <div className="row">
          <span className="account__status account__status--alert">{strings.conflict}</span>
          <button type="button" className="account__link" onClick={() => open("conflict")}>
            {strings.choose}
          </button>
        </div>
      )}
      {!foreign && syncing && stuck && (
        <div className="row">
          <button type="button" className="account__link" onClick={retrySync}>
            {t.account.retry}
          </button>
        </div>
      )}

      <div className="account__actions">
        <button type="button" onClick={() => open("signOut")}>
          {strings.signOut}
        </button>
        <button type="button" className="account__delete" onClick={() => open("delete")}>
          {strings.delete}
        </button>
      </div>
    </section>
  );
}
