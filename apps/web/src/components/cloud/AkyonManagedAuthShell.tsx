import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import {
  akyonAccountSource,
  akyonAuthStateAtom,
  readAkyonToken,
  restoreAkyonSession,
  signOutAkyon,
  startAkyonSignIn,
} from "../../cloud/akyonAuth";
import { type CloudAuth, CloudAuthContext } from "../../cloud/cloudAuth";
import { attachManagedRelayAccount } from "../../cloud/managedAuth";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { AkyonAuthDialogs } from "./AkyonAuthDialogs";

// The shell wraps AppRoot, outside its atom registry provider, so it reads the registry directly.
const subscribe = (onChange: () => void) => appAtomRegistry.subscribe(akyonAuthStateAtom, onChange);
const readState = () => appAtomRegistry.get(akyonAuthStateAtom);
const dialogs = <AkyonAuthDialogs />;

/** T3 Connect signed in through the relay's own issuer with a device code, no Clerk. */
export default function AkyonManagedAuthShell({ children }: { readonly children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores the saved session and feeds it to the managed relay account service for the shell's lifetime
  useEffect(() => {
    restoreAkyonSession();
    return attachManagedRelayAccount(akyonAccountSource);
  }, []);
  const state = useSyncExternalStore(subscribe, readState);
  const ready = state.status === "ready";
  const user = ready ? state.user : null;
  const auth: CloudAuth = {
    isLoaded: ready,
    isSignedIn: ready ? user !== null : undefined,
    userId: ready ? (user?.id ?? null) : undefined,
    user,
    loadFailed: state.status === "failed",
    getToken: readAkyonToken,
    openSignIn: startAkyonSignIn,
    signOut: signOutAkyon,
    dialogs,
  };
  return <CloudAuthContext value={auth}>{children}</CloudAuthContext>;
}
