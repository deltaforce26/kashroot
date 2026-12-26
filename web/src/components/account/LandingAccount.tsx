/** The landing page's way in for someone who already has an account. */

import { useAccount } from "../../account/AccountProvider";
import { useI18n } from "../../i18n/I18nProvider";
import { accountName } from "./Avatar";

export function LandingAccount() {
  const { t } = useI18n();
  const { status, me, open } = useAccount();

  if (status === "signedOut") {
    return (
      <p className="landing__account">
        {t.account.landingPrompt}{" "}
        <button type="button" onClick={() => open("signIn")}>
          {t.account.signIn}
        </button>
      </p>
    );
  }
  // Signed in, but the account holds no profile: say so, or the entry just vanishes.
  const name = me ? accountName(me) : null;
  if (!name) return null;
  return <p className="landing__account">{t.account.signedInAs(name)}</p>;
}
