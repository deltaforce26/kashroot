/** Heading, close button and body: the frame every account sheet shares. */

import { useId, type ReactNode } from "react";
import { useI18n } from "../../i18n/I18nProvider";
import { BottomSheet } from "../BottomSheet";
import { CloseIcon } from "../icons";

export function AccountSheetFrame({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <BottomSheet labelledBy={titleId} closeLabel={t.account.close} onClose={onClose}>
      <div className="sheet__head">
        <h2 id={titleId} className="sheet__title account__title">
          {title}
        </h2>
        <button
          type="button"
          className="circle glass bsheet__close"
          aria-label={t.account.close}
          onClick={onClose}
        >
          <CloseIcon size={15} />
        </button>
      </div>
      {children}
    </BottomSheet>
  );
}
