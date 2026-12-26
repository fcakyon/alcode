import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  DESKTOP_MENU_BAR_STATUS_LIMITS,
  type DesktopMenuBarStatusSnapshot,
  type DesktopMenuBarThreadItem,
  type DesktopMenuBarThreadStatus,
} from "@t3tools/contracts/ipc";
import { antigravityWindowGroup, type LimitPoolWindow } from "@t3tools/shared/usageLimits";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { sameData } from "./state/sameData.ts";
import { effectiveSnoozed } from "./state/threadSettled.ts";
import { toSortableTimestamp } from "./state/threadSort.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "./state/threadStatus.ts";
import { truncateEnd } from "./threadPullRequests.ts";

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

export function menuBarUsagePaces(
  driver: string,
  provider: string,
  windows: readonly Pick<LimitPoolWindow, "id" | "kind" | "label" | "paceMarginPoints">[],
) {
  const rows = new Map<string, { label: string; session: number | null; weekly: number | null }>();
  for (const window of windows) {
    const { kind, label, paceMarginPoints } = window;
    if ((kind !== "session" && kind !== "weekly") || paceMarginPoints === null) continue;
    const family = driver === "antigravity" ? antigravityWindowGroup(window) : null;
    const scope = family
      ? label.replace(/(?:^|\s+)(?:· .+|session|weekly)$/i, "").trim()
      : label.toLowerCase() === kind
        ? ""
        : label;
    const key = family?.key ?? (scope ? window.id : "");
    const suffix = scope === provider ? key : scope;
    const row = rows.get(key) ?? {
      label: suffix ? `${provider} · ${suffix}` : provider,
      session: null,
      weekly: null,
    };
    row[kind] = paceMarginPoints;
    rows.set(key, row);
  }
  return [...rows.values()];
}

interface RankedMenuBarThread {
  readonly thread: EnvironmentThreadShell;
  readonly status: DesktopMenuBarThreadStatus;
  readonly priority: number;
  readonly timestampMs: number;
}

export function truncateMenuBarText(value: string, maxLength: number): string {
  return truncateEnd(value.replace(/\s+/g, " ").trim(), maxLength);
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

function insertTopRanked(
  target: RankedMenuBarThread[],
  entry: RankedMenuBarThread,
  limit: number,
): void {
  if (target.length === limit && compareRankedThreads(entry, target[limit - 1]!) >= 0) {
    return;
  }
  let index = target.length;
  while (index > 0 && compareRankedThreads(entry, target[index - 1]!) < 0) {
    index -= 1;
  }
  target.splice(index, 0, entry);
  if (target.length > limit) target.pop();
}

function normalizeOptionalMenuBarText(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  return truncateMenuBarText(value, maxLength) || null;
}

function materializeRankedThreads(
  ranked: ReadonlyArray<RankedMenuBarThread>,
  input: BuildDesktopMenuBarStatusInput,
): DesktopMenuBarThreadItem[] {
  return ranked.map(({ thread, status }) => ({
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
    branch: normalizeOptionalMenuBarText(
      thread.branch,
      DESKTOP_MENU_BAR_STATUS_LIMITS.maxBranchLength,
    ),
    environmentLabel: normalizeOptionalMenuBarText(
      input.resolveEnvironmentLabel(thread.environmentId),
      DESKTOP_MENU_BAR_STATUS_LIMITS.maxEnvironmentLabelLength,
    ),
    status,
  }));
}

export interface BuildDesktopMenuBarStatusInput {
  readonly usagePaces?: DesktopMenuBarStatusSnapshot["usagePaces"];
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
    limit: number,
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
    insertTopRanked(target, { thread, status, priority, timestampMs }, limit);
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
        pushRanked(
          attention,
          DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
          thread,
          "approval",
          0,
        );
        break;
      case "input":
        inputCount += 1;
        pushRanked(attention, DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems, thread, "input", 1);
        break;
      case "action":
        inputCount += 1;
        pushRanked(
          attention,
          DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
          thread,
          "action",
          2,
        );
        break;
      case "request":
        requestCount += 1;
        pushRanked(
          attention,
          DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
          thread,
          "request",
          3,
        );
        break;
      case "limited":
        if (thread.settledOverride === "settled") break;
        failedCount += 1;
        pushRanked(
          attention,
          DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
          thread,
          "limited",
          4,
        );
        break;
      case "failed":
        if (thread.settledOverride === "settled") break;
        failedCount += 1;
        pushRanked(
          attention,
          DESKTOP_MENU_BAR_STATUS_LIMITS.maxAttentionItems,
          thread,
          "failed",
          5,
        );
        break;
      case "working":
        workingCount += 1;
        pushRanked(working, DESKTOP_MENU_BAR_STATUS_LIMITS.maxWorkingItems, thread, "working", 0);
        break;
      case "preparing":
        workingCount += 1;
        pushRanked(working, DESKTOP_MENU_BAR_STATUS_LIMITS.maxWorkingItems, thread, "preparing", 1);
        break;
      case "waiting":
        workingCount += 1;
        pushRanked(working, DESKTOP_MENU_BAR_STATUS_LIMITS.maxWorkingItems, thread, "waiting", 2);
        break;
      case "ready":
        if (
          thread.settledOverride !== "settled" &&
          thread.settledAt === null &&
          hasUnseenCompletion(thread)
        ) {
          completedCount += 1;
          pushRanked(
            completed,
            DESKTOP_MENU_BAR_STATUS_LIMITS.maxCompletedItems,
            thread,
            "completed",
            0,
            thread.latestRun?.completedAt,
          );
        }
        break;
    }
  }

  return {
    broadcastMode: input.broadcastMode,
    ...(!input.broadcastMode && input.usagePaces?.length ? { usagePaces: input.usagePaces } : {}),
    approvalCount,
    inputCount,
    requestCount,
    failedCount,
    workingCount,
    completedCount,
    attentionItems: materializeRankedThreads(attention, input),
    workingItems: materializeRankedThreads(working, input),
    completedItems: materializeRankedThreads(completed, input),
  };
}

export function desktopMenuBarStatusEqual(
  left: DesktopMenuBarStatusSnapshot,
  right: DesktopMenuBarStatusSnapshot,
): boolean {
  return sameData(left, right);
}
