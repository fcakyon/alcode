import {
  MCP_INSTALL_LINK_ERROR,
  type McpInstallLink,
  parseMcpInstallLink,
} from "@t3tools/client-runtime/mcp-server-form";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { LinkPage } from "../components/promptLinks/NewThreadLinkView";
import { useRawLocationSearch } from "../components/promptLinks/useRawLocationSearch";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Dropped once Settings, Tools opened its form, so neither a reload nor Back opens it again. */
    mcpInstall?: McpInstallLink & { readonly environmentId?: EnvironmentId };
  }
}

function McpInstallLinkRoute() {
  const gt = useGT();
  const m = useMessages();
  const mcpInstall = parseMcpInstallLink(useRawLocationSearch());
  if (mcpInstall === null) {
    return <LinkPage title={gt`Could not open the link`} description={m(MCP_INSTALL_LINK_ERROR)} />;
  }
  // Redirects while rendering, since a beforeLoad redirect would skip the hosted app's landing page.
  return (
    <Navigate
      to="/settings/tools"
      search={{ project: undefined, machine: undefined, checkout: undefined }}
      state={{ mcpInstall }}
      replace
    />
  );
}

export const Route = createFileRoute("/_chat/mcp/install")({ component: McpInstallLinkRoute });
