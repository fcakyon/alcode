import { EMPTY_DESKTOP_MENU_BAR_STATUS } from "@t3tools/client-runtime/menu-bar-status";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import { describe, expect, it } from "vite-plus/test";

import { m } from "../i18n/messages.ts";
import {
  buildTrayMenuTemplate,
  renderMacMenuBarPopoverHtml,
  resolveMacMenuBarIconState,
  resolvePopoverBounds,
} from "./desktopTrayPresentation.ts";

describe("buildTrayMenuTemplate", () => {
  it("escapes ampersands and inlines the status prefix on non-macOS tray menus", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      approvalCount: 1,
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "R&D fix",
          projectTitle: "Core & API",
          branch: "feat/menu-bar",
          environmentLabel: "fca-m5max",
          status: "approval",
        },
      ],
    };

    const menu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "linux",
        snapshot,
        onOpenThread: () => {},
        onActivate: () => {},
        onOpenSettings: () => {},
        onQuit: () => {},
      },
      m,
    );

    const threadItem = menu.find((item) => item.label === "Approval: R&&D fix");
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
          branch: "secret/branch",
          environmentLabel: null,
          status: "approval",
        },
      ],
    };

    const menu = buildTrayMenuTemplate(
      {
        displayName: "T3 Code",
        platform: "win32",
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

describe("resolveMacMenuBarIconState", () => {
  it("prioritizes approval, input, failed, running, completed, and idle", () => {
    expect(resolveMacMenuBarIconState(EMPTY_DESKTOP_MENU_BAR_STATUS)).toBe("idle");
    expect(
      resolveMacMenuBarIconState({ ...EMPTY_DESKTOP_MENU_BAR_STATUS, completedCount: 2 }),
    ).toBe("completed");
    expect(
      resolveMacMenuBarIconState({
        ...EMPTY_DESKTOP_MENU_BAR_STATUS,
        completedCount: 2,
        workingCount: 1,
      }),
    ).toBe("running");
    expect(
      resolveMacMenuBarIconState({
        ...EMPTY_DESKTOP_MENU_BAR_STATUS,
        workingCount: 1,
        failedCount: 1,
      }),
    ).toBe("failed");
    expect(
      resolveMacMenuBarIconState({
        ...EMPTY_DESKTOP_MENU_BAR_STATUS,
        failedCount: 1,
        requestCount: 1,
      }),
    ).toBe("input");
    expect(
      resolveMacMenuBarIconState({
        ...EMPTY_DESKTOP_MENU_BAR_STATUS,
        inputCount: 1,
        approvalCount: 1,
      }),
    ).toBe("approval");
  });
});

describe("resolvePopoverBounds", () => {
  it("centers below the tray item and clamps within the display work area", () => {
    const workArea = { x: 0, y: 30, width: 1440, height: 870 };
    expect(
      resolvePopoverBounds({ x: 1000, y: 0, width: 60, height: 30 }, workArea, {
        width: 356,
        height: 300,
      }),
    ).toEqual({ x: 852, y: 36, width: 356, height: 300 });

    expect(
      resolvePopoverBounds({ x: 1400, y: 0, width: 40, height: 30 }, workArea, {
        width: 356,
        height: 300,
      }),
    ).toEqual({ x: 1076, y: 36, width: 356, height: 300 });

    expect(resolvePopoverBounds(null, workArea, { width: 356, height: 950 })).toEqual({
      x: 1076,
      y: 34,
      width: 356,
      height: 950,
    });
  });
});

describe("renderMacMenuBarPopoverHtml", () => {
  it("escapes user text, renders branch and machine metadata, and applies theme", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      approvalCount: 2,
      workingCount: 1,
      usagePaces: [
        {
          driver: "claudeAgent",
          label: "Claude & GPT",
          session: { remaining: 50, target: 50, margin: 0, over: false },
          weekly: { remaining: 32, target: 35, margin: -3, over: false },
        },
      ],
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "<script>alert(1)</script>",
          projectTitle: "Core & API",
          branch: "feat/menu-bar",
          environmentLabel: "fca-m5max",
          status: "approval",
        },
      ],
      workingItems: [
        {
          environmentId: EnvironmentId.make("env-2"),
          threadId: ThreadId.make("t-2"),
          threadTitle: "Run checks",
          projectTitle: "App",
          branch: null,
          environmentLabel: null,
          status: "working",
        },
      ],
    };

    const html = renderMacMenuBarPopoverHtml(
      { displayName: "T3 Code", darkMenuBar: false, snapshot },
      m,
    );

    expect(html).toContain('data-theme="light"');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("Core &amp; API");
    expect(html).toContain("Claude &amp; GPT");
    expect(html).toContain("0%");
    expect(html).toContain("feat/menu-bar");
    expect(html).toContain("fca-m5max");
    expect(html).toContain("+1 more…");
    expect(html).toContain(
      "https://menubar-popover.invalid/open?environmentId=env-1&amp;threadId=t-1",
    );
  });

  it("hides thread details in Broadcast Mode even if payload includes items", () => {
    const snapshot: DesktopMenuBarStatusSnapshot = {
      ...EMPTY_DESKTOP_MENU_BAR_STATUS,
      broadcastMode: true,
      usagePaces: [
        {
          driver: "codex",
          label: "Private model",
          session: null,
          weekly: { remaining: 32, target: 35, margin: -3, over: false },
        },
      ],
      approvalCount: 1,
      attentionItems: [
        {
          environmentId: EnvironmentId.make("env-1"),
          threadId: ThreadId.make("t-1"),
          threadTitle: "Confidential launch",
          projectTitle: "Secret",
          branch: "secret/branch",
          environmentLabel: "prod",
          status: "approval",
        },
      ],
    };

    const html = renderMacMenuBarPopoverHtml(
      { displayName: "T3 Code", darkMenuBar: true, snapshot },
      m,
    );

    expect(html).toContain('data-theme="dark"');
    expect(html).toContain("Thread titles hidden in Broadcast Mode");
    expect(html).toContain("1 approval");
    expect(html).not.toContain("Confidential launch");
    expect(html).not.toContain("Private model");
    expect(html).not.toContain("secret/branch");
  });
});
