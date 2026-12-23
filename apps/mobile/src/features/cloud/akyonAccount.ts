import { useAtomValue } from "@effect/atom-react";
import {
  type AkyonUser,
  type CloudAccountSource,
  createAkyonSession,
} from "@t3tools/client-runtime/relay";
import * as Atom from "effect/reactivity/Atom";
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

const session =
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
      });

/** `undefined` until the stored session is restored, then the signed-in user or `null`. */
const akyonUserAtom = Atom.make<AkyonUser | null | undefined>(session ? undefined : null).pipe(
  Atom.keepAlive,
);

type Listener = Parameters<CloudAccountSource["addListener"]>[0];
function publish(user: AkyonUser | null): void {
  appAtomRegistry.set(akyonUserAtom, user);
}

/** A revoked session reads no token, which signs this device out. */
export async function readAkyonToken(): Promise<string | null> {
  if (!session) return null;
  const token = await session.token();
  if (token === null && appAtomRegistry.get(akyonUserAtom)) publish(null);
  return token;
}

/** Feeds the cloud account service once the session is known, never a guess made offline. */
export const akyonAccountSource = {
  addListener(listener: Listener) {
    const emit = (user: AkyonUser | null | undefined) => {
      if (user !== undefined) listener({ client: { id: "akyon" }, user: user && { id: user.id } });
    };
    emit(appAtomRegistry.get(akyonUserAtom));
    return appAtomRegistry.subscribe(akyonUserAtom, emit);
  },
  token: readAkyonToken,
};

let restoring: Promise<void> | undefined;
function restore(): void {
  if (!session || appAtomRegistry.get(akyonUserAtom) !== undefined) return;
  // A failed restore (offline, locked Keychain) stays loading and retries on the next foreground.
  restoring ??= session.restore().then(publish, () => {
    restoring = undefined;
  });
}

/** Restores the stored session and keeps the cloud account service following it. */
export function installAkyonAccount(): () => void {
  restore();
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") restore();
  });
  const detach = cloudAccountService.attach(akyonAccountSource);
  return () => {
    foreground.remove();
    detach();
  };
}

/** Opens the activation page through `open` and resolves once the browser approves it. */
export async function signInToAkyon(
  open: (url: string, code: string) => void | Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  if (!session) throw new Error("This build has no AlCode Connect issuer.");
  publish(await session.signIn(open, signal));
}

export async function signOutOfAkyon(): Promise<void> {
  if (!session) return;
  // While the token still works, so the relay stops pushing to this device.
  await runtime.runPromise(unregisterAgentAwarenessDeviceForCurrentUser(readAkyonToken));
  await session.signOut();
  publish(null);
}

/** `isSignedIn` stays undefined until the stored session is restored. */
export function useAkyonAccount() {
  const user = useAtomValue(akyonUserAtom);
  return {
    isLoaded: user !== undefined,
    isSignedIn: user === undefined ? undefined : user !== null,
    user: user ?? null,
  };
}
