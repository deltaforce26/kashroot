/** Draws whichever account sheet is open, over whatever screen is showing. */

import { useAccount } from "../../account/AccountProvider";
import {
  ConsentSheet,
  DeleteAccountSheet,
  ForeignDataSheet,
  SignOutSheet,
  SyncOffSheet,
} from "./ConfirmSheets";
import { ConflictSheet } from "./ConflictSheet";
import { SaveNudge } from "./SaveNudge";
import { SignInSheet } from "./SignInSheet";

function OpenSheet() {
  const { sheet, sync } = useAccount();
  switch (sheet) {
    case "signIn":
      return <SignInSheet />;
    case "consent":
      return <ConsentSheet />;
    case "conflict":
      return sync.conflict ? <ConflictSheet conflict={sync.conflict} /> : null;
    case "foreign":
      return <ForeignDataSheet />;
    case "syncOff":
      return <SyncOffSheet />;
    case "signOut":
      return <SignOutSheet />;
    case "delete":
      return <DeleteAccountSheet />;
    case null:
      return null;
  }
}

export function AccountHost() {
  return (
    <>
      <OpenSheet />
      <SaveNudge />
    </>
  );
}
