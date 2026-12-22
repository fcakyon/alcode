import {
  MCP_INSTALL_LINK_ERROR,
  parseMcpInstallLink,
  pendingMcpInstallAtom,
} from "@t3tools/client-runtime/mcp-server-form";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";

/** Sends `mcp/install?…` to Settings, Tools, which opens the form for the link kept here. */
export function takeMcpInstallLink(path: string): string {
  const search = /^\/*mcp\/install\/*(?:\?([^#]*))?(?:#.*)?$/.exec(path);
  if (search === null) return path;
  const link = parseMcpInstallLink(search[1] ?? "");
  appAtomRegistry.set(pendingMcpInstallAtom, link);
  if (link === null) {
    void getMessages().then((m) =>
      Dialog.alert(m(msg("Could not open link")), m(MCP_INSTALL_LINK_ERROR)),
    );
  }
  return "settings/tools";
}
