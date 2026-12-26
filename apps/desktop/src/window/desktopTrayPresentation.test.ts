import { EMPTY_DESKTOP_MENU_BAR_STATUS } from "@t3tools/client-runtime/menu-bar-status";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../i18n/messages.ts";
import { buildTrayMenuTemplate } from "./desktopTrayPresentation.ts";

describe("buildTrayMenuTemplate", () => {
  it("escapes ampersands in labels while preserving raw ampersands in macOS sublabels", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      approvalCount: 1,
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "R&D fix",
          projectTitle: "Core & API",
          environmentLabel: "fca-m5max",
          status: "approval",
        },
      ],
    };

    const macMenu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "darwin",
        useMacSublabel: true,
        snapshot,
        onOpenThread: () => {},
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );

    const threadItem = macMenu.find((item) => item.label === "R&&D fix");
    expect(threadItem?.sublabel).toBe("Approval · Core & API · fca-m5max");
  });

  it("inlines the status prefix when macOS sublabels are unavailable", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      approvalCount: 1,
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "R&D fix",
          projectTitle: "Core",
          environmentLabel: null,
          status: "approval",
        },
      ],
    };

    const legacyMacMenu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "darwin",
        useMacSublabel: false,
        snapshot,
        onOpenThread: () => {},
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );

    const threadItem = legacyMacMenu.find((item) => item.label === "Approval: R&&D fix");
    expect(threadItem).toBeDefined();
    expect(threadItem?.sublabel).toBeUndefined();
  });

  it("omits thread sections in Broadcast Mode even if an inconsistent payload includes items", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      broadcastMode: true,
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "Secret task",
          projectTitle: "Private",
          environmentLabel: null,
          status: "approval",
        },
      ],
    };

    const menu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "darwin",
        snapshot,
        onOpenThread: () => {},
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );

    expect(menu.some((item) => item.label === "Secret task")).toBe(false);
  });
});
