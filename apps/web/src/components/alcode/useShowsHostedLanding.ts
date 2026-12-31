import { useAtomValue } from "@effect/atom-react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { environmentCatalog } from "~/connection/catalog";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";

/** Whether home is the landing page: the hosted app, able to sign in, with no computer added. */
export function useShowsHostedLanding(hostedStatic: boolean): boolean {
  const noComputer = useAtomValue(
    environmentCatalog.catalogValueAtom,
    (catalog) => catalog.isReady && catalog.entries.size === 0,
  );
  return hostedStatic && noComputer && hasCloudPublicConfig() && !isLocalEnvironmentDisabled();
}
