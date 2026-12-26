/**
 * The home header's last slot: "Sign in", or the account's photo leading to the profile.
 *
 * A plain profile link stands in where there is nothing to sign in to, and while the
 * session is being checked — a signed-in user must not be flashed a "Sign in".
 */

import { Link } from "react-router-dom";
import { useAccount } from "../../account/AccountProvider";
import { useI18n } from "../../i18n/I18nProvider";
import { UserIcon } from "../icons";
import { AvatarContent, accountName } from "./Avatar";

export function HeaderAccount() {
  const { t } = useI18n();
  const { status, me, open } = useAccount();

  if (status === "signedOut") {
    return (
      <button type="button" className="account-pill glass" onClick={() => open("signIn")}>
        {t.account.signIn}
      </button>
    );
  }

  const name = me ? accountName(me) : null;
  return (
    <Link
      to="/profile"
      className="circle glass avatar"
      aria-label={name ? t.account.openProfileOf(name) : t.account.openProfile}
    >
      {me ? <AvatarContent me={me} /> : <UserIcon />}
    </Link>
  );
}
