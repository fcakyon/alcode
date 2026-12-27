import { menuBarUsagePaces } from "./usagePaces.ts";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  buildDesktopMenuBarStatus,
  desktopMenuBarStatusEqual,
  desktopMenuBarThreadsEqual,
  EMPTY_DESKTOP_MENU_BAR_STATUS,
} from "./menuBarStatus.ts";
import type { EnvironmentThreadShell } from "./state/models.ts";

const env1 = EnvironmentId.make("env-1");
const env2 = EnvironmentId.make("env-2");
const project1 = ProjectId.make("proj-1");
const NOW = "2026-12-26T02:00:00.000Z";

function makeShell(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    id: ThreadId.make(id),
    environmentId: env1,
    projectId: project1,
    title: `Thread ${id}`,
    lineage: {
      relationshipToParent: "root",
      parentThreadId: null,
      sideChat: false,
    },
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6.2-sol",
    },
    interactionMode: "default",
    runtimeMode: "auto",
    branch: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingSubagentRequest: null,
    pendingGuestMessageCount: 0,
    pendingBackgroundTasks: [],
    runtime: null,
    latestRun: null,
    connectionPhase: "connected",
    remoteWorking: false,
    blockedOnThreadWait: false,
    visibleItemCount: 1,
    createdAt: "2026-12-26T01:00:00.000Z",
    updatedAt: "2026-12-26T01:30:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    lastVisitedAt: "2026-12-26T01:00:00.000Z",
    deletedAt: null,
    source: {
      pendingRuntimeRequest: null,
      latestRunQuiet: false,
    },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

const activeRuntime = (
  status: "preparing" | "working" | "running" | "waiting" | "idle" | "failed",
  extra: Record<string, unknown> = {},
) => ({
  status: status === "working" ? "running" : status,
  activeRunId: null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: status === "failed" ? "boom" : null,
  updatedAt: "2026-12-26T01:45:00.000Z",
  ...extra,
});

describe("buildDesktopMenuBarStatus", () => {
  it("classifies and sorts attention, running, and unseen completed threads by priority and recency", () => {
    const threads = [
      makeShell("completed-old", {
        latestRun: {
          runId: RunId.make("run-1"),
          status: "completed",
          requestedAt: "2026-12-26T01:00:00.000Z",
          startedAt: "2026-12-26T01:00:00.000Z",
          completedAt: "2026-12-26T01:10:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeShell("completed-new", {
        latestRun: {
          runId: RunId.make("run-2"),
          status: "completed",
          requestedAt: "2026-12-26T01:20:00.000Z",
          startedAt: "2026-12-26T01:20:00.000Z",
          completedAt: "2026-12-26T01:40:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeShell("waiting", { runtime: activeRuntime("idle") }),
      makeShell("preparing", { runtime: activeRuntime("preparing") }),
      makeShell("working-new", {
        runtime: activeRuntime("running"),
        updatedAt: "2026-12-26T01:55:00.000Z",
      }),
      makeShell("failed", {
        runtime: activeRuntime("failed"),
        latestRun: {
          runId: RunId.make("run-f"),
          status: "failed",
          requestedAt: "2026-12-26T01:00:00.000Z",
          startedAt: "2026-12-26T01:00:00.000Z",
          completedAt: "2026-12-26T01:20:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeShell("limited", {
        runtime: activeRuntime("failed", { lastErrorClass: "usage_limit" }),
      }),
      makeShell("request", { pendingGuestMessageCount: 1 }),
      makeShell("action", {
        hasPendingUserInput: true,
        pendingBackgroundTasks: [
          { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
        ] as unknown as EnvironmentThreadShell["pendingBackgroundTasks"],
      }),
      makeShell("input", {
        hasPendingUserInput: true,
        updatedAt: "2026-12-26T01:50:00.000Z",
      }),
      makeShell("approval", {
        hasPendingApprovals: true,
        environmentId: env2,
        branch: "feat/menu-bar",
      }),
    ];

    const snapshot = buildDesktopMenuBarStatus({
      threads,
      resolveProjectTitle: () => "T3 Code",
      resolveEnvironmentLabel: (environmentId) => (environmentId === env2 ? "fca-m5max" : null),
      broadcastMode: false,
      now: NOW,
    });

    expect(snapshot.approvalCount).toBe(1);
    expect(snapshot.inputCount).toBe(2);
    expect(snapshot.requestCount).toBe(1);
    expect(snapshot.failedCount).toBe(2);
    expect(snapshot.workingCount).toBe(3);
    expect(snapshot.completedCount).toBe(2);

    expect(snapshot.attentionItems.map((item) => item.threadId)).toEqual([
      "approval",
      "input",
      "action",
      "request",
      "limited",
      "failed",
    ]);
    expect(snapshot.attentionItems[0]?.environmentLabel).toBe("fca-m5max");
    expect(snapshot.attentionItems[0]?.branch).toBe("feat/menu-bar");
    expect(snapshot.attentionItems[1]?.branch).toBeNull();
    expect(snapshot.workingItems.map((item) => item.threadId)).toEqual([
      "working-new",
      "preparing",
      "waiting",
    ]);
    expect(snapshot.completedItems.map((item) => item.threadId)).toEqual([
      "completed-new",
      "completed-old",
    ]);
  });

  it("filters offline, connecting, snoozed, seen failures, and settled outcomes", () => {
    const threads = [
      makeShell("offline-running", {
        connectionPhase: "offline",
        runtime: activeRuntime("running"),
      }),
      makeShell("connecting-running", {
        connectionPhase: "connecting",
        runtime: activeRuntime("running"),
      }),
      makeShell("reconnecting-running", {
        connectionPhase: "reconnecting",
        runtime: activeRuntime("running"),
      }),
      makeShell("snoozed-working", {
        runtime: activeRuntime("running"),
        snoozedUntil: "2026-12-26T03:00:00.000Z",
      }),
      makeShell("seen-failure", {
        runtime: activeRuntime("failed"),
        lastVisitedAt: "2026-12-26T01:50:00.000Z",
        latestRun: {
          runId: RunId.make("run-sf"),
          status: "failed",
          requestedAt: "2026-12-26T01:00:00.000Z",
          startedAt: "2026-12-26T01:00:00.000Z",
          completedAt: "2026-12-26T01:20:00.000Z",
          assistantMessageId: null,
        },
      }),
      makeShell("settled-failure", {
        runtime: activeRuntime("failed"),
        settledOverride: "settled",
      }),
      makeShell("settled-done", {
        settledAt: "2026-12-26T01:40:00.000Z",
        latestRun: {
          runId: RunId.make("run-sd"),
          status: "completed",
          requestedAt: "2026-12-26T01:00:00.000Z",
          startedAt: "2026-12-26T01:00:00.000Z",
          completedAt: "2026-12-26T01:30:00.000Z",
          assistantMessageId: null,
        },
      }),
    ];

    const snapshot = buildDesktopMenuBarStatus({
      threads,
      resolveProjectTitle: () => "Project",
      resolveEnvironmentLabel: () => null,
      broadcastMode: false,
      now: NOW,
    });

    expect(desktopMenuBarStatusEqual(snapshot, EMPTY_DESKTOP_MENU_BAR_STATUS)).toBe(true);
  });

  it("keeps counts accurate and drops all titles in broadcast mode", () => {
    const snapshot = buildDesktopMenuBarStatus({
      threads: [
        makeShell("secret-approval", {
          title: "Secret customer issue",
          hasPendingApprovals: true,
        }),
        makeShell("secret-working", {
          title: "Private repo work",
          runtime: activeRuntime("running"),
        }),
      ],
      resolveProjectTitle: () => "Confidential",
      resolveEnvironmentLabel: () => "prod-host",
      broadcastMode: true,
      usagePaces: [
        {
          label: "Private",
          driver: "codex",
          session: { remaining: 53, target: 50, margin: 3, over: false },
          weekly: null,
        },
      ],
      now: NOW,
    });

    expect(snapshot.broadcastMode).toBe(true);
    expect(snapshot.usagePaces).toBeUndefined();
    expect(snapshot.approvalCount).toBe(1);
    expect(snapshot.workingCount).toBe(1);
    expect(snapshot.attentionItems).toEqual([]);
    expect(snapshot.workingItems).toEqual([]);
    expect(snapshot.completedItems).toEqual([]);
  });

  it("caps item arrays while preserving full totals and truncates long labels", () => {
    const threads = [
      ...Array.from({ length: 15 }, (_, index) =>
        makeShell(`approval-${index}`, {
          hasPendingApprovals: true,
          title: `A${"x".repeat(250)}`,
          branch: `feat/${"b".repeat(120)}`,
        }),
      ),
      ...Array.from({ length: 14 }, (_, index) =>
        makeShell(`working-${index}`, { runtime: activeRuntime("running") }),
      ),
      ...Array.from({ length: 8 }, (_, index) =>
        makeShell(`done-${index}`, {
          latestRun: {
            runId: RunId.make(`run-${index}`),
            status: "completed",
            requestedAt: "2026-12-26T01:00:00.000Z",
            startedAt: "2026-12-26T01:00:00.000Z",
            completedAt: "2026-12-26T01:30:00.000Z",
            assistantMessageId: null,
          },
        }),
      ),
    ];

    const snapshot = buildDesktopMenuBarStatus({
      threads,
      resolveProjectTitle: () => "P".repeat(150),
      resolveEnvironmentLabel: () => "E".repeat(100),
      broadcastMode: false,
      now: NOW,
    });

    expect(snapshot.approvalCount).toBe(15);
    expect(snapshot.attentionItems).toHaveLength(12);
    expect(snapshot.workingCount).toBe(14);
    expect(snapshot.workingItems).toHaveLength(12);
    expect(snapshot.completedCount).toBe(8);
    expect(snapshot.completedItems).toHaveLength(6);
    expect(snapshot.attentionItems[0]!.threadTitle.length).toBeLessThanOrEqual(200);
    expect(snapshot.attentionItems[0]!.projectTitle.length).toBeLessThanOrEqual(120);
    expect(snapshot.attentionItems[0]!.branch!.length).toBeLessThanOrEqual(80);
    expect(snapshot.attentionItems[0]!.environmentLabel!.length).toBeLessThanOrEqual(80);

    const copy = { ...snapshot, attentionItems: [...snapshot.attentionItems] };
    expect(desktopMenuBarStatusEqual(snapshot, copy)).toBe(true);
    const updated = {
      ...copy,
      usagePaces: [
        {
          label: "Codex",
          driver: "codex",
          session: { remaining: 53, target: 50, margin: 3, over: false },
          weekly: null,
        },
      ],
    };
    expect(desktopMenuBarStatusEqual(snapshot, updated)).toBe(false);
    expect(desktopMenuBarThreadsEqual(snapshot, updated)).toBe(true);
    expect(desktopMenuBarThreadsEqual(snapshot, { ...updated, broadcastMode: true })).toBe(false);
    expect(desktopMenuBarStatusEqual(snapshot, { ...copy, workingCount: 13 })).toBe(false);
  });
});

it("shows each account, pairs subscription windows and omits Antigravity's shared allowance", () => {
  const weekly = {
    id: "secondary",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 25,
    windowDurationMins: 10080,
    resetsAt: "2026-12-29T14:00:00.000Z",
  } as const;
  const session = {
    id: "primary",
    kind: "session",
    label: "Session",
    usedPercent: 50,
    windowDurationMins: 300,
    resetsAt: "2026-12-26T04:30:00.000Z",
  } as const;
  const account = {
    key: "first",
    driver: ProviderDriverKind.make("codex"),
    displayName: "Personal",
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [],
    providerInstances: [],
    sourceLabel: null,
    redeem: null,
    limits: { checkedAt: NOW, windows: [session, weekly] },
  };
  const rows = menuBarUsagePaces(
    [
      account,
      {
        ...account,
        key: "second",
        displayName: "Work",
        limits: {
          checkedAt: NOW,
          windows: [
            { ...weekly, id: "primary" },
            { ...weekly, usedPercent: 70 },
          ],
        },
      },
      {
        ...account,
        key: "third",
        driver: ProviderDriverKind.make("antigravity"),
        displayName: null,
        limits: {
          checkedAt: NOW,
          windows: [
            { ...weekly, id: "gemini-weekly" },
            { ...weekly, id: "3p-weekly", label: "Claude and GPT weekly" },
          ],
        },
      },
      {
        ...account,
        key: "fourth",
        driver: ProviderDriverKind.make("opencode"),
        displayName: null,
        limits: {
          checkedAt: NOW,
          windows: [
            { ...session, id: "go_rolling", label: "Go session" },
            { ...weekly, id: "go_weekly", label: "Go weekly" },
          ],
        },
      },
      ...["first@example.org", "second@example.org"].map((email) => ({
        ...account,
        key: email,
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: null,
        email,
      })),
      {
        ...account,
        key: "free",
        displayName: "Free",
        limits: { checkedAt: NOW, windows: [{ ...weekly, kind: "monthly", label: "Monthly" }] },
      },
    ],
    Date.parse(NOW),
  );
  expect(rows.map((row) => row.label)).toEqual([
    "Codex · Personal",
    "Codex · Work",
    "Codex · Work · secondary",
    "Antigravity",
    "OpenCode · Go",
    "Claude · FE",
    "Claude · SE",
    "Codex · Free",
  ]);
  expect(rows[0]?.session).toEqual({ remaining: 50, target: 50, margin: 0, over: false });
  expect(rows[1]?.session).toBeNull();
  expect(rows[2]?.weekly?.margin).toBe(-20);
  expect(rows[4]?.weekly).toEqual({ remaining: 75, target: 50, margin: 25, over: false });
});
