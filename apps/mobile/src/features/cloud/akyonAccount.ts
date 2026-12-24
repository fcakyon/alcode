import { useAtomValue } from "@effect/atom-react";
import {
  type AkyonUser,
  type CloudAccountSource,
  createAkyonAccount,
  createAkyonSession,
} from "@t3tools/client-runtime/relay";
import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import { AppState } from "react-native";

import { runtime } from "../../lib/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { unregisterAgentAwarenessDeviceForCurrentUser } from "../agent-awareness/remoteRegistration";
import { cloudAccountService } from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";

const SESSION_KEY = "t3code.akyon.session";

/** The Akyon Connect issuer. Its root page manages the account. */
export const akyonIssuer = resolveCloudPublicConfig().relay.url;

const account = createAkyonAccount({
  session:
    akyonIssuer === null
      ? null
      : createAkyonSession({
          issuer: akyonIssuer,
          clientId: "akyon-mobile",
          deviceLabel: () => Constants.deviceName,
          storage: {
            read: () => SecureStore.getItemAsync(SESSION_KEY),
            write: (value) =>
              value === null
                ? SecureStore.deleteItemAsync(SESSION_KEY)
                : SecureStore.setItemAsync(SESSION_KEY, value),
          },
        }),
  registry: appAtomRegistry,
  onAppState: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
  unregisterPush: (token) =>
    runtime.runPromise(unregisterAgentAwarenessDeviceForCurrentUser(token)),
});

export const readAkyonToken = account.token;
export const signOutOfAkyon = account.signOut;
/** Opens the activation page through `open` and resolves once the browser approves it. */
export const signInToAkyon = account.signIn;

type Listener = Parameters<CloudAccountSource["addListener"]>[0];
/** Feeds the cloud account service once the session is known, never a guess made offline. */
export const akyonAccountSource = {
  addListener(listener: Listener) {
    const emit = (user: AkyonUser | null | undefined) => {
      if (user !== undefined) listener({ client: { id: "akyon" }, user: user && { id: user.id } });
    };
    emit(appAtomRegistry.get(account.userAtom));
    return appAtomRegistry.subscribe(account.userAtom, emit);
  },
  token: readAkyonToken,
};

/** Restores the stored session and keeps the cloud account service following it. */
export function installAkyonAccount(): () => void {
  void account.restore().catch(() => undefined);
  return cloudAccountService.attach(akyonAccountSource);
}

/** `isSignedIn` stays undefined until the stored session is restored. */
export function useAkyonAccount() {
  const user = useAtomValue(account.userAtom);
  return {
    isLoaded: user !== undefined,
    isSignedIn: user === undefined ? undefined : user !== null,
    user: user ?? null,
  };
}
