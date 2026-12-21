import { useAuth, useClerk, useUser } from "@clerk/react";
import { useEffect, type ReactNode } from "react";

import { type CloudAuth, CloudAuthContext } from "../../cloud/cloudAuth";
import { attachManagedRelayAccount } from "../../cloud/managedAuth";
import { resolveRelayClerkTokenOptions } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";

type ClerkInstance = ReturnType<typeof useClerk>;

function clerkTokenReader(clerk: ClerkInstance): () => Promise<string | null> {
  return async () =>
    clerk.session ? await clerk.session.getToken(resolveRelayClerkTokenOptions()) : null;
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
      // Clerk caches a failed script load for the life of the page, so only a reload retries.
      if (clerk.status === "error") window.location.reload();
      else clerk.openSignIn(resolveClerkSignInProps(window.location.href, isElectron));
    },
    signOut: () => clerk.signOut({ redirectUrl: window.location.href }),
  };
  return <CloudAuthContext value={auth}>{children}</CloudAuthContext>;
}
