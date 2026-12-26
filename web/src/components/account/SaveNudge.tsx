/**
 * The one offer made after someone signed out saves their first place. The save has
 * already happened; this blocks nothing, takes no focus, and never comes back.
 */

import { createPortal } from "react-dom";
import { useAccount } from "../../account/AccountProvider";
import { useI18n } from "../../i18n/I18nProvider";

export function SaveNudge() {
  const { t } = useI18n();
  const { nudge, dismissNudge, open } = useAccount();
  if (!nudge) return null;
  const strings = t.account.nudge;
  return createPortal(
    <section className="nudge" aria-label={strings.label}>
      <div role="status">
        <div style={{ fontWeight: 700, fontSize: 15 }}>{strings.title}</div>
        <div style={{ fontSize: 13, color: "var(--sub)", marginTop: 2 }}>{strings.body}</div>
      </div>
      <div className="install__row">
        <button
          type="button"
          className="cta"
          onClick={() => {
            dismissNudge();
            open("signIn");
          }}
        >
          {t.account.signIn}
        </button>
        <button type="button" className="cta cta--ghost" onClick={dismissNudge}>
          {t.account.notNow}
        </button>
      </div>
    </section>,
    document.body,
  );
}
