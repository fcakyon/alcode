import { createContext, type ReactNode, use } from "react";

export interface CloudAuthUser {
  readonly id: string;
  readonly email: string | null;
  readonly name: string | null;
}

/** The signed-in T3 Connect account, whichever provider signs people in. */
export interface CloudAuth {
  /** False until the provider knows whether a session exists. */
  readonly isLoaded: boolean;
  /** Undefined until loaded. Pending sessions count as signed in. */
  readonly isSignedIn: boolean | undefined;
  readonly userId: string | null | undefined;
  readonly user: CloudAuthUser | null;
  /** The provider could not start. `openSignIn` retries. */
  readonly loadFailed: boolean;
  /** A relay bearer token, or null while signed out. */
  readonly getToken: () => Promise<string | null>;
  readonly openSignIn: () => void;
  readonly signOut: () => Promise<void>;
  /** Provider screens that need the app's providers, so AppRoot renders them. */
  readonly dialogs?: ReactNode;
}

export const CloudAuthContext = createContext<CloudAuth | null>(null);

/** Needs the managed auth shell, which main.tsx mounts only when T3 Connect is configured. */
export function useCloudAuth(): CloudAuth {
  const auth = use(CloudAuthContext);
  if (auth === null) throw new Error("useCloudAuth is used outside the managed auth shell.");
  return auth;
}

/** Renders the provider's own screens, or nothing when T3 Connect is off. */
export function CloudAuthDialogs(): ReactNode {
  return use(CloudAuthContext)?.dialogs ?? null;
}
