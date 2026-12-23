import { ClerkProvider } from "@clerk/react";
import { clerkJSScriptUrl, clerkUIScriptUrl } from "@clerk/react/internal";
import type { ReactNode } from "react";

import { ClerkCloudAuthProvider } from "./ClerkCloudAuthProvider";
import { clerkAppearance } from "./clerkAppearance";
import { preloadClerkScript } from "./preloadClerkScript";

/** Lazy-load Clerk so cloudless local mode never downloads it. */
export default function BrowserManagedAuthShell({
  publishableKey,
  children,
}: {
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  preloadClerkScript(clerkJSScriptUrl({ publishableKey }));
  preloadClerkScript(clerkUIScriptUrl({ publishableKey }));
  return (
    <ClerkProvider appearance={clerkAppearance} publishableKey={publishableKey}>
      <ClerkCloudAuthProvider>{children}</ClerkCloudAuthProvider>
    </ClerkProvider>
  );
}
