import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type AkyonUser, createAkyonSession } from "@t3tools/client-runtime/relay";
import * as Atom from "effect/reactivity/Atom";

import { isElectron } from "../env";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { T3ConnectAccountPageUrl } from "../components/clerk/T3ConnectAccountPages";
import type { ManagedRelayAccountSource } from "./managedAuth";
import { resolveCloudPublicConfig } from "./publicConfig";

const STORAGE_KEY = "t3code:akyon-session:v1";

export type AkyonAuthState =
  | { readonly status: "loading" }
  /** Restoring the saved session failed, usually offline. Saved data stays until it resolves. */
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly user: AkyonUser | null };

export type AkyonSignInPrompt =
  | { readonly status: "starting" }
  | { readonly status: "code"; readonly url: string; readonly code: string }
  | { readonly status: "failed"; readonly message: string | null };

export const akyonAuthStateAtom = Atom.make<AkyonAuthState>({ status: "loading" }).pipe(
  Atom.keepAlive,
  Atom.withLabel("akyon-auth:state"),
);

export const akyonSignInPromptAtom = Atom.make<AkyonSignInPrompt | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("akyon-auth:sign-in"),
);

export const akyonAccountPageAtom = Atom.make<T3ConnectAccountPageUrl | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("akyon-auth:account-page"),
);

interface DesktopTokenCache {
  readonly getToken: (key: string) => Promise<string | null | undefined>;
  readonly saveToken: (key: string, value: string) => Promise<void>;
  readonly clearToken: (key: string) => Promise<void>;
}

/**
 * Desktop keeps the session in the main process's safeStorage-encrypted token cache, the same
 * store its Clerk sessions use. Browsers keep it in this origin's local storage, as Clerk does.
 */
function sessionStorage() {
  const desktop = (
    window as Window & {
      readonly __clerk_internal_electron?: { readonly tokenCache: DesktopTokenCache };
    }
  ).__clerk_internal_electron?.tokenCache;
  if (desktop) {
    return {
      read: async () => (await desktop.getToken(STORAGE_KEY)) ?? null,
      write: (value: string | null) =>
        value === null ? desktop.clearToken(STORAGE_KEY) : desktop.saveToken(STORAGE_KEY, value),
    };
  }
  return {
    read: async () => window.localStorage.getItem(STORAGE_KEY),
    write: async (value: string | null) => {
      if (value === null) window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, value);
    },
  };
}

let session: ReturnType<typeof createAkyonSession> | null = null;
let signInController: AbortController | null = null;

function akyonSession() {
  session ??= createAkyonSession({
    issuer: akyonIssuer(),
    clientId: isElectron ? "akyon-desktop" : "akyon-web",
    storage: sessionStorage(),
  });
  return session;
}

/** The issuer is the relay origin, which also serves account management at its root. */
export function akyonIssuer(): string {
  const { relayUrl } = resolveCloudPublicConfig();
  if (!relayUrl) throw new Error("AlCode Connect has no relay URL.");
  return relayUrl;
}

const setUser = (user: AkyonUser | null) =>
  appAtomRegistry.set(akyonAuthStateAtom, { status: "ready", user });

export async function restoreAkyonSession(): Promise<void> {
  if (appAtomRegistry.get(akyonAuthStateAtom).status === "ready") return;
  appAtomRegistry.set(akyonAuthStateAtom, { status: "loading" });
  await akyonSession()
    .restore()
    .then(setUser, () => {
      appAtomRegistry.set(akyonAuthStateAtom, { status: "failed" });
      // Offline at launch recovers on its own once the network returns.
      window.addEventListener("online", restoreAkyonSession, { once: true });
    });
}

export function startAkyonSignIn(): void {
  const state = appAtomRegistry.get(akyonAuthStateAtom);
  if (state.status === "failed") {
    restoreAkyonSession();
    return;
  }
  if (state.status !== "ready" || state.user !== null) return;
  signInController?.abort();
  const controller = new AbortController();
  signInController = controller;
  appAtomRegistry.set(akyonSignInPromptAtom, { status: "starting" });
  akyonSession()
    .signIn((url, code) => {
      if (controller.signal.aborted) return;
      appAtomRegistry.set(akyonSignInPromptAtom, { status: "code", url, code });
      // Electron has no pop-up blocker, so the browser opens with the code already on screen.
      if (isElectron) void window.desktopBridge?.openExternal(url);
    }, controller.signal)
    .then(
      (user) => {
        if (controller.signal.aborted) return;
        signInController = null;
        appAtomRegistry.set(akyonSignInPromptAtom, null);
        setUser(user);
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        signInController = null;
        appAtomRegistry.set(akyonSignInPromptAtom, {
          status: "failed",
          message: thrownErrorMessage(error),
        });
      },
    );
}

export function closeAkyonSignIn(): void {
  signInController?.abort();
  signInController = null;
  appAtomRegistry.set(akyonSignInPromptAtom, null);
}

export async function signOutAkyon(): Promise<void> {
  appAtomRegistry.set(akyonAccountPageAtom, null);
  try {
    await akyonSession().signOut();
  } finally {
    setUser(null);
  }
}

/** A null token for a signed-in account means the session expired or was revoked. */
export async function readAkyonToken(): Promise<string | null> {
  const token = await akyonSession().token();
  const state = appAtomRegistry.get(akyonAuthStateAtom);
  if (token === null && state.status === "ready" && state.user !== null) setUser(null);
  return token;
}

export const akyonAccountSource: ManagedRelayAccountSource = {
  addListener: (listener) => {
    // A failed restore emits nothing, so saved environments survive an offline launch.
    const emit = (state: AkyonAuthState) => {
      if (state.status !== "ready") return;
      listener({ user: state.user, client: { id: "akyon" } });
    };
    emit(appAtomRegistry.get(akyonAuthStateAtom));
    return appAtomRegistry.subscribe(akyonAuthStateAtom, emit);
  },
  readToken: readAkyonToken,
};
