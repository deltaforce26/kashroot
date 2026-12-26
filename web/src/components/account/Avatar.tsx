/** The account's Google photo, or its initial when there is none or it will not load. */

import { useState } from "react";
import type { Me } from "../../account/api";
import { UserIcon } from "../icons";

export function accountName(me: Me): string | null {
  return me.display_name?.trim() || me.email;
}

export function AvatarContent({ me }: { me: Me }) {
  const [broken, setBroken] = useState<string | null>(null);
  const picture = me.picture_url;
  if (picture && picture !== broken) {
    // Google's image host refuses requests that carry a foreign referrer.
    return (
      <img
        src={picture}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setBroken(picture)}
      />
    );
  }
  const initial = Array.from(accountName(me) ?? "")[0];
  return initial ? <span aria-hidden="true">{initial.toLocaleUpperCase()}</span> : <UserIcon />;
}
