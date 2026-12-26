import { EMPTY_DESKTOP_MENU_BAR_STATUS } from "@t3tools/client-runtime/menu-bar-status";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import { describe, expect, it, vi } from "vite-plus/test";

import { m } from "../i18n/messages.ts";
import {
  buildTrayMenuTemplate,
  formatMacMenuBarTitle,
  formatTrayToolTip,
} from "./desktopTrayPresentation.ts";

describe("formatMacMenuBarTitle", () => {
  it("formats idle, single attention, mixed attention, failed, and running states", () => {
    expect(formatMacMenuBarTitle(EMPTY_DESKTOP_MENU_BAR_STATUS, m)).toBe("");
    expect(formatMacMenuBarTitle({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, workingCount: 3 }, m)).toBe(
      "3 active",
    );
    expect(formatMacMenuBarTitle({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, approvalCount: 1 }, m)).toBe(
      "Approval",
    );
    expect(
      formatMacMenuBarTitle(
        { ...EMPTY_DESKTOP_MENU_BAR_STATUS, approvalCount: 2, workingCount: 1 },
        m,
      ),
    ).toBe("2 approvals · 1 active");
    expect(formatMacMenuBarTitle({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, inputCount: 1 }, m)).toBe(
      "Input",
    );
    expect(
      formatMacMenuBarTitle(
        {
          ...EMPTY_DESKTOP_MENU_BAR_STATUS,
          approvalCount: 1,
          inputCount: 1,
          workingCount: 2,
        },
        m,
      ),
    ).toBe("2 waiting · 2 active");
    expect(formatMacMenuBarTitle({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, requestCount: 1 }, m)).toBe(
      "Request",
    );
    expect(formatMacMenuBarTitle({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, failedCount: 1 }, m)).toBe(
      "Failed",
    );
    expect(
      formatMacMenuBarTitle(
        { ...EMPTY_DESKTOP_MENU_BAR_STATUS, failedCount: 2, workingCount: 1 },
        m,
      ),
    ).toBe("2 failed · 1 active");
  });
});

describe("formatTrayToolTip", () => {
  it("returns the app name when idle and summarizes counts when busy", () => {
    expect(formatTrayToolTip("T3 Code", EMPTY_DESKTOP_MENU_BAR_STATUS, m)).toBe("T3 Code");
    expect(
      formatTrayToolTip(
        "T3 Code",
        { ...EMPTY_DESKTOP_MENU_BAR_STATUS, approvalCount: 1, workingCount: 2 },
        m,
      ),
    ).toBe("T3 Code: 1 approval, 2 active");
  });
});

describe("buildTrayMenuTemplate", () => {
  it("escapes ampersands in labels, keeps raw ampersands in macOS sublabels, and hides titles in Broadcast Mode", () => {
    const onOpenThread = vi.fn();
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      approvalCount: 2,
      workingCount: 1,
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
      workingItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-2"),
          threadTitle: "Running task",
          projectTitle: "Web",
          environmentLabel: null,
          status: "working",
        },
      ],
    };

    const macMenu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "darwin",
        snapshot,
        onOpenThread,
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );

    const threadItem = macMenu.find((item) => item.label === "R&&D fix");
    expect(threadItem?.sublabel).toBe("Approval · Core & API · fca-m5max");
    threadItem?.click?.({} as never, undefined, {} as never);
    expect(onOpenThread).toHaveBeenCalledWith({
      environmentId: "env-1",
      threadId: "t-1",
    });
    expect(macMenu.some((item) => item.label === "+1 more…")).toBe(true);

    const broadcastMenu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "darwin",
        snapshot: {
          ...snapshot,
          broadcastMode: true,
          attentionItems: [],
          workingItems: [],
        },
        onOpenThread,
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );
    expect(
      broadcastMenu.some((item) => item.label === "Thread titles hidden in Broadcast Mode"),
    ).toBe(true);
    expect(broadcastMenu.some((item) => item.label === "R&&D fix")).toBe(false);
  });
});
