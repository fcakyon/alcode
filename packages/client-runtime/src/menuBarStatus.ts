import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_MENU_BAR_STATUS_LIMITS,
  type DesktopMenuBarStatusSnapshot,
  type DesktopMenuBarThreadItem,
  type DesktopMenuBarThreadStatus,
} from "@t3tools/contracts/ipc";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { sameData } from "./state/sameData.ts";
import { effectiveSnoozed } from "./state/threadSettled.ts";
import { toSortableTimestamp } from "./state/threadSort.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./state/threadStatus.ts";

export const EMPTY_DESKTOP_MENU_BAR_STATUS: DesktopMenuBarStatusSnapshot = {
  broadcastMode: false,
  approvalCount: 0,
  inputCount: 0,
  requestCount: 0,
  failedCount: 0,
  workingCount: 0,
  completedCount: 0,
  attentionItems: [],
  workingItems: [],
  completedItems: [],
};

interface RankedMenuBarThread {
  readonly thread: EnvironmentThreadShell;
  readonly status: DesktopMenuBarThreadStatus;
  readonly priority: number;
  readonly timestampMs: number;
}

export function truncateMenuBarText(value: string, maxLength: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

export function isDesktopTrayEnabled(
  settings: {
    readonly keepRunningInTray: boolean;
    readonly macMenuBarStatusEnabled: boolean;
  },
  platform: string,
): boolean {
  return platform === "darwin" ? settings.macMenuBarStatusEnabled : settings.keepRunningInTray;
}

function compareRankedThreads(left: RankedMenuBarThread, right: RankedMenuBarThread): number {
  if (left.priority !== right.priority) return left.priority - right.priority;
  if (left.timestampMs !== right.timestampMs) return right.timestampMs - left.timestampMs;
  if (left.thread.id < right.thread.id) return -1;
  if (left.thread.id > right.thread.id) return 1;
  if (left.thread.environmentId < right.thread.environmentId) return -1;
  if (left.thread.environmentId > right.thread.environmentId) return 1;
  return 0;
}

function materializeRankedThreads(
  ranked: RankedMenuBarThread[],
  limit: number,
  input: BuildDesktopMenuBarStatusInput,
): DesktopMenuBarThreadItem[] {
  if (ranked.length === 0) return [];
  ranked.sort(compareRankedThreads);
  const top = ranked.length > limit ? ranked.slice(0, limit) : ranked;
  return top.map(({ thread, status }) => {
    const environmentLabel = input.resolveEnvironmentLabel(thread.environmentId);
    const trimmedEnv =
      environmentLabel === null
        ? null
        : truncateMenuBarText(
            environmentLabel,
            DESKTOP_MENU_BAR_STATUS_LIMITS.maxEnvironmentLabelLength,
          ) || null;
    return {
      environmentId: thread.environmentId,
      threadId: thread.id,
      threadTitle: truncateMenuBarText(
        thread.title,
        DESKTOP_MENU_BAR_STATUS_LIMITS.maxThreadTitleLength,
      ),
      projectTitle: truncateMenuBarText(
        input.resolveProjectTitle(thread.environmentId, thread.projectId),
        DESKTOP_MENU_BAR_STATUS_LIMITS.maxProjectTitleLength,
      ),
      environmentLabel: trimmedEnv,
      status,
    };
  });
}

export interface BuildDesktopMenuBarStatusInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly resolveProjectTitle: (environmentId: EnvironmentId, projectId: ProjectId) => string;
  readonly resolveEnvironmentLabel: (environmentId: EnvironmentId) => string | null;
  readonly broadcastMode: boolean;
  readonly now: string;
}

export function buildDesktopMenuBarStatus(
  input: BuildDesktopMenuBarStatusInput,
): DesktopMenuBarStatusSnapshot {
  const nowOption = { now: input.now };
  const attention: RankedMenuBarThread[] = [];
  const working: RankedMenuBarThread[] = [];
  const completed: RankedMenuBarThread[] = [];

  let approvalCount = 0;
  let inputCount = 0;
  let requestCount = 0;
  let failedCount = 0;
  let workingCount = 0;
  let completedCount = 0;

  const pushRanked = (
    target: RankedMenuBarThread[],
    thread: EnvironmentThreadShell,
    status: DesktopMenuBarThreadStatus,
    priority: number,
    timestampIso?: string | null,
  ) => {
    if (input.broadcastMode) return;
    const timestampMs =
      (timestampIso ? toSortableTimestamp(timestampIso) : null) ??
      toSortableTimestamp(thread.updatedAt) ??
      0;
    target.push({ thread, status, priority, timestampMs });
  };

  for (const thread of input.threads) {
    if (effectiveSnoozed(thread, nowOption)) continue;

    const status = resolveThreadListRowStatus(thread);
    if (status === "offline" || status === "connecting" || status === "reconnecting") {
      continue;
    }

    switch (status) {
      case "approval":
        approvalCount += 1;
        pushRanked(attention, thread, "approval", 0);
        break;
      case "input":
        inputCount += 1;
        pushRanked(attention, thread, "input", 1);
        break;
      case "action":
        inputCount += 1;
        pushRanked(attention, thread, "action", 2);
        break;
      case "request":
        requestCount += 1;
        pushRanked(attention, thread, "request", 3);
        break;
      case "limited":
        if (thread.settledOverride === "settled") break;
        failedCount += 1;
        pushRanked(attention, thread, "limited", 4);
        break;
      case "failed":
        if (thread.settledOverride === "settled") break;
        failedCount += 1;
        pushRanked(attention, thread, "failed", 5);
        break;
      case "working":
        workingCount += 1;
        pushRanked(working, thread, "working", 0);
        break;
      case "preparing":
        workingCount += 1;
        pushRanked(working, thread, "preparing", 1);
        break;
      case "waiting":
        workingCount += 1;
        pushRanked(working, thread, "waiting", 2);
        break;
      case "ready":
        if (
          thread.settledOverride !== "settled" &&
          thread.settledAt === null &&
          hasUnseenCompletion(thread)
        ) {
          completedCount += 1;
          pushRanked(completed, thread, "completed", 0, thread.latestRun?.completedAt);
        }
        break;
    }
  }

  return {
    broadcastMode: input.broadcastMode,
    approvalCount,
    inputCount,
    requestCount,
    failedCount,
    workingCount,
    completedCount,
    attentionItems: materializeRankedThreads(
      attention,
      DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
      input,
    ),
    workingItems: materializeRankedThreads(
      working,
      DESKTOP_MENU_BAR_STATUS_LIMITS.maxWorkingItems,
      input,
    ),
    completedItems: materializeRankedThreads(
      completed,
      DESKTOP_MENU_BAR_STATUS_LIMITS.maxCompletedItems,
      input,
    ),
  };
}

export function desktopMenuBarStatusEqual(
  left: DesktopMenuBarStatusSnapshot,
  right: DesktopMenuBarStatusSnapshot,
): boolean {
  return sameData(left, right);
}
