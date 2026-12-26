import type { Clerk } from "@clerk/clerk-js";
import { useAuth, useClerk, useUser } from "@clerk/react";
import { clerkUIScriptUrl } from "@clerk/react/internal";
import { isClientFromClerkApi } from "@t3tools/client-runtime/relay";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useEffect, type ReactNode } from "react";

import { type CloudAuth, CloudAuthContext } from "../../cloud/cloudAuth";
import { attachManagedRelayAccount, setRestoredAccount } from "../../cloud/managedAuth";
import { resolveRelayClerkTokenOptions } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";

type ClerkInstance = ReturnType<typeof useClerk>;

function clerkTokenReader(clerk: ClerkInstance): () => Promise<string | null> {
  return async () =>
    clerk.session ? await clerk.session.getToken(resolveRelayClerkTokenOptions()) : null;
}

const CLERK_RELOAD_RETRY_MS = 2_000;
const CLERK_RELOAD_MAX_RETRY_MS = 30_000;

/**
 * clerk-js never asks again after an offline launch. Without its scripts the first
 * load fails and has to run again. With them it finishes signed out, and loading
 * again brings the client back without selecting a session.
 */
async function restoreClerkSignIn(clerk: ClerkInstance): Promise<void> {
  // Neither reload call is public API. If a Clerk update drops one, trying again cannot help.
  if (!clerk.loaded) {
    // Only a failed load may start over. A second one next to a running load would load Clerk twice.
    if (clerk.status === "error") {
      const loader = clerk as ClerkInstance & {
        readonly options: { __internal_clerkUIUrl?: string };
        readonly getEntryChunks?: () => Promise<void>;
      };
      if (!loader.getEntryChunks) return;
      // Without an address, @clerk/electron hands back its first failed script load for good.
      loader.options.__internal_clerkUIUrl = clerkUIScriptUrl({
        publishableKey: clerk.publishableKey,
      });
      await loader.getEntryChunks();
    }
    if (!clerk.loaded) throw new Error("Clerk has not loaded yet.");
  }
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- Clerk's client, not an environment RPC client
  const readClient = () => clerk.client;
  const answeredSignedOut =
    isClientFromClerkApi(readClient()) && readClient().signedInSessions.length === 0;
  if (clerk.session || answeredSignedOut) return;
  // useClerk() returns a wrapper that cannot reload. The global instance can.
  const { Clerk: loaded } = globalThis as unknown as {
    readonly Clerk: Partial<Pick<Clerk, "__internal_reloadInitialResources">>;
  };
  if (!loaded.__internal_reloadInitialResources) return;
  await loaded.__internal_reloadInitialResources();
  const reloaded = readClient();
  // A refused reload can resolve like an empty one, but Clerk's API always answers with a client.
  if (!isClientFromClerkApi(reloaded)) throw new Error("Clerk's API did not answer.");
  const session =
    reloaded.signedInSessions.find(({ id }) => id === reloaded.lastActiveSessionId) ??
    reloaded.signedInSessions[0];
  if (!session || clerk.session) return;
  setRestoredAccount(session.user.id);
  try {
    await clerk.setActive({ session: session.id });
  } catch (error) {
    setRestoredAccount(null);
    throw error;
  }
}

function restoreSignInWhenOnline(clerk: ClerkInstance): () => void {
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let queue = Promise.resolve();
  const restore = (retryDelayMs: number) => {
    queue = queue.then(async () => {
      clearTimeout(retry);
      if (stopped || !navigator.onLine) return;
      const result = await settlePromise(() => restoreClerkSignIn(clerk));
      if (result._tag === "Success" || stopped) return;
      retry = setTimeout(
        () => restore(Math.min(retryDelayMs * 2, CLERK_RELOAD_MAX_RETRY_MS)),
        retryDelayMs,
      );
    });
  };
  const onOnline = () => restore(CLERK_RELOAD_RETRY_MS);
  window.addEventListener("online", onOnline);
  return () => {
    stopped = true;
    clearTimeout(retry);
    window.removeEventListener("online", onOnline);
  };
}

export function ClerkCloudAuthProvider({ children }: { readonly children: ReactNode }) {
  // ClerkProvider creates the Clerk instance and owns its lifetime, so the
  // account service observes it for as long as this provider is mounted.
  const clerk = useClerk();
  // Pending sessions count as signed in, as they do for the account service.
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the Clerk instance to the managed relay account service for the provider's lifetime
  useEffect(
    () =>
      attachManagedRelayAccount({
        addListener: (listener) => clerk.addListener(listener),
        readToken: clerkTokenReader(clerk),
      }),
    [clerk],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the browser's online event to finish a sign-in load that failed offline
  useEffect(() => restoreSignInWhenOnline(clerk), [clerk]);
  const auth: CloudAuth = {
    isLoaded,
    isSignedIn,
    userId,
    user: user
      ? {
          id: user.id,
          email: user.primaryEmailAddress?.emailAddress ?? null,
          name: user.fullName,
        }
      : null,
    loadFailed: clerk.status === "error",
    getToken: clerkTokenReader(clerk),
    openSignIn: () => {
      // Clerk never retries a failed script load. restoreSignInWhenOnline starts it over on reconnect, otherwise reload.
      if (clerk.status === "error") window.location.reload();
      else clerk.openSignIn(resolveClerkSignInProps(window.location.href, isElectron));
    },
    signOut: () => clerk.signOut({ redirectUrl: window.location.href }),
  };
  return <CloudAuthContext value={auth}>{children}</CloudAuthContext>;
}
