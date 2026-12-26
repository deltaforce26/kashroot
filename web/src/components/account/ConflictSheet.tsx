/**
 * Two different kashrut profiles, one on this device and one in the account.
 *
 * The whitelist decides every verdict, so the app does not pick, suggest or combine: it
 * lists the certifiers in each — alphabetically, like everywhere else — marks what only
 * one of them has, and waits. Closing the sheet leaves both exactly as they were.
 */

import { useAccount } from "../../account/AccountProvider";
import type { ProfileConflict } from "../../account/engine";
import { useI18n } from "../../i18n/I18nProvider";
import {
  certifierName,
  minLevelFor,
  sortCertifiersForDisplay,
  type KashrutProfile,
} from "../../profile/profile";
import { useProfile } from "../../profile/ProfileProvider";
import { AccountSheetFrame } from "./AccountSheetFrame";

interface Item {
  key: string;
  label: string;
  differs: boolean;
}

function useItems() {
  const { t, lang } = useI18n();
  const { certifiers } = useProfile();
  return (profile: KashrutProfile, other: KashrutProfile): Item[] => {
    const chosen = certifiers.filter((certifier) => minLevelFor(profile, certifier.id) !== null);
    return [
      ...sortCertifiersForDisplay(chosen, lang).map((certifier) => {
        const level = minLevelFor(profile, certifier.id)!;
        const otherLevel = minLevelFor(other, certifier.id);
        const name = certifierName(certifier, lang);
        // The level is worth a word only where it is what tells the two apart.
        const levelDiffers = otherLevel !== null && otherLevel !== level;
        return {
          key: certifier.id,
          label: levelDiffers ? t.account.conflict.withLevel(name, t.levels[level]) : name,
          differs: otherLevel !== level,
        };
      }),
      ...profile.requiredAttributes.map((attribute) => ({
        key: attribute,
        label: t.attributes[attribute],
        differs: !other.requiredAttributes.includes(attribute),
      })),
    ];
  };
}

function Version({
  title,
  count,
  items,
  action,
  onChoose,
  unusable,
}: {
  title: string;
  count: number;
  items: Item[];
  action: string;
  onChoose: () => void;
  unusable?: boolean;
}) {
  const { t } = useI18n();
  const strings = t.account.conflict;
  return (
    <section className="panel glass account__version" aria-label={title}>
      <div>
        <h3>{title}</h3>
        <span className="account__status">{strings.count(count)}</span>
      </div>
      <ul className="account__tags">
        {items.map((item) => (
          <li
            key={item.key}
            className={item.differs ? "tag-static" : "tag-static tag-static--outline"}
          >
            {item.label}
            {item.differs && <span className="sr-only"> ({strings.onlyHere})</span>}
          </li>
        ))}
      </ul>
      {unusable && <p className="account__notice">{strings.accountUnusable}</p>}
      <button
        type="button"
        className="cta cta--ghost bsheet__button"
        disabled={unusable === true}
        onClick={onChoose}
      >
        {action}
      </button>
    </section>
  );
}

export function ConflictSheet({ conflict }: { conflict: ProfileConflict }) {
  const { t } = useI18n();
  const { resolveConflict, closeSheet } = useAccount();
  const itemsOf = useItems();
  const { device, account } = conflict;
  const strings = t.account.conflict;

  return (
    <AccountSheetFrame title={strings.title} onClose={closeSheet}>
      <p className="account__text">{strings.lead}</p>
      <p className="account__text account__text--sub">{strings.legend}</p>
      <Version
        title={strings.device}
        count={device.whitelist.length}
        items={itemsOf(device, account)}
        action={strings.useDevice}
        onChoose={() => resolveConflict("device")}
      />
      <Version
        title={strings.account}
        count={account.whitelist.length}
        items={itemsOf(account, device)}
        action={strings.useAccount}
        onChoose={() => resolveConflict("account")}
        unusable={!conflict.accountUsable}
      />
      <button type="button" className="cta cta--ghost bsheet__button" onClick={closeSheet}>
        {strings.later}
      </button>
    </AccountSheetFrame>
  );
}
