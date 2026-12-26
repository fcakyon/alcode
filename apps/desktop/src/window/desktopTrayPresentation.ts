import { truncateMenuBarText } from "@t3tools/client-runtime/menu-bar-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  DesktopMenuBarStatusSnapshot,
  DesktopMenuBarThreadItem,
  DesktopMenuBarThreadStatus,
} from "@t3tools/contracts/ipc";
import type * as Electron from "electron";
import { msg, part, plural, type M } from "gt-i18n";

const MAX_MENU_TITLE_LENGTH = 52;

function escapeMnemonic(text: string): string {
  return text.replaceAll("&", "&&");
}

function formatThreadStatusLabel(status: DesktopMenuBarThreadStatus, resolve: M): string {
  switch (status) {
    case "approval":
      return resolve(msg({ context: "menu bar thread status" })`Approval`);
    case "input":
      return resolve(msg({ context: "menu bar thread status" })`Input`);
    case "action":
      return resolve(msg({ context: "menu bar thread status" })`Action needed`);
    case "request":
      return resolve(msg({ context: "menu bar thread status" })`Request`);
    case "limited":
      return resolve(msg({ context: "menu bar thread status" })`Limit reached`);
    case "failed":
      return resolve(msg({ context: "menu bar thread status" })`Failed`);
    case "preparing":
      return resolve(msg({ context: "menu bar thread status" })`Preparing`);
    case "working":
      return resolve(msg({ context: "menu bar thread status" })`Running`);
    case "waiting":
      return resolve(msg({ context: "menu bar thread status" })`Waiting`);
    case "completed":
      return resolve(msg({ context: "menu bar thread status" })`Finished`);
  }
}

function formatApprovalCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} approval`,
        other: part`${{ count }} approvals`,
      },
    )}`,
  );
}

function formatInputCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} input`,
        other: part`${{ count }} inputs`,
      },
    )}`,
  );
}

function formatRequestCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} request`,
        other: part`${{ count }} requests`,
      },
    )}`,
  );
}

function formatFailedCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} failed`,
        other: part`${{ count }} failed`,
      },
    )}`,
  );
}

export function formatCountSummary(snapshot: DesktopMenuBarStatusSnapshot, resolve: M): string[] {
  const attentionCount = snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount;
  const parts: string[] = [];
  if (attentionCount > 0) {
    if (snapshot.approvalCount > 0) {
      parts.push(formatApprovalCount(snapshot.approvalCount, resolve));
    }
    if (snapshot.inputCount > 0) {
      parts.push(formatInputCount(snapshot.inputCount, resolve));
    }
    if (snapshot.requestCount > 0) {
      parts.push(formatRequestCount(snapshot.requestCount, resolve));
    }
  }
  if (snapshot.failedCount > 0) {
    parts.push(formatFailedCount(snapshot.failedCount, resolve));
  }
  if (snapshot.workingCount > 0) {
    parts.push(resolve(msg`${{ count: snapshot.workingCount }} active`));
  }
  if (parts.length === 0 && snapshot.completedCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: snapshot.completedCount },
          {
            one: part`${{ count: snapshot.completedCount }} finished`,
            other: part`${{ count: snapshot.completedCount }} finished`,
          },
        )}`,
      ),
    );
  }
  return parts;
}

export function formatMacMenuBarTitle(snapshot: DesktopMenuBarStatusSnapshot, resolve: M): string {
  const attentionCount = snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount;
  const activeLabel =
    snapshot.workingCount > 0 ? resolve(msg`${{ count: snapshot.workingCount }} active`) : null;
  if (attentionCount > 0) {
    let attentionLabel: string;
    if (snapshot.approvalCount === attentionCount) {
      attentionLabel =
        snapshot.approvalCount === 1
          ? resolve(msg({ context: "menu bar status title" })`Approval`)
          : formatApprovalCount(snapshot.approvalCount, resolve);
    } else if (snapshot.inputCount === attentionCount) {
      attentionLabel =
        snapshot.inputCount === 1
          ? resolve(msg({ context: "menu bar status title" })`Input`)
          : formatInputCount(snapshot.inputCount, resolve);
    } else if (snapshot.requestCount === attentionCount) {
      attentionLabel =
        snapshot.requestCount === 1
          ? resolve(msg({ context: "menu bar status title" })`Request`)
          : formatRequestCount(snapshot.requestCount, resolve);
    } else {
      attentionLabel = resolve(
        msg`${plural(
          { count: attentionCount },
          {
            one: part`${{ count: attentionCount }} waiting`,
            other: part`${{ count: attentionCount }} waiting`,
          },
        )}`,
      );
    }
    return activeLabel !== null
      ? resolve(msg`${{ attention: attentionLabel }} · ${{ active: activeLabel }}`)
      : attentionLabel;
  }

  if (snapshot.failedCount > 0) {
    const failedLabel =
      snapshot.failedCount === 1
        ? resolve(msg({ context: "menu bar status title" })`Failed`)
        : formatFailedCount(snapshot.failedCount, resolve);
    return activeLabel !== null
      ? resolve(msg`${{ failed: failedLabel }} · ${{ active: activeLabel }}`)
      : failedLabel;
  }

  return activeLabel ?? "";
}

export function formatTrayToolTip(
  displayName: string,
  snapshot: DesktopMenuBarStatusSnapshot,
  resolve: M,
  summaryParts = formatCountSummary(snapshot, resolve),
): string {
  if (summaryParts.length === 0) return displayName;
  return `${displayName}: ${summaryParts.join(", ")}`;
}

function buildThreadMenuItem(
  item: DesktopMenuBarThreadItem,
  useMacSublabel: boolean,
  onOpenThread: (target: ScopedThreadRef) => void,
  resolve: M,
): Electron.MenuItemConstructorOptions {
  const statusLabel = formatThreadStatusLabel(item.status, resolve);
  const title = truncateMenuBarText(
    item.threadTitle || resolve(msg("Untitled thread")),
    MAX_MENU_TITLE_LENGTH,
  );
  const target: ScopedThreadRef = {
    environmentId: item.environmentId,
    threadId: item.threadId,
  };
  if (useMacSublabel) {
    const meta = [statusLabel, item.projectTitle, item.environmentLabel].filter(
      (part): part is string => part !== null && part.length > 0,
    );
    return {
      label: escapeMnemonic(title),
      // macOS renders sublabel natively via NSMenuItem.subtitle without mnemonic stripping.
      sublabel: meta.join(" · "),
      click: () => onOpenThread(target),
    };
  }
  return {
    label: escapeMnemonic(`${statusLabel}: ${title}`),
    click: () => onOpenThread(target),
  };
}

export interface BuildTrayMenuTemplateInput {
  readonly displayName: string;
  readonly platform: NodeJS.Platform;
  readonly useMacSublabel?: boolean;
  readonly snapshot: DesktopMenuBarStatusSnapshot;
  readonly summaryParts?: ReadonlyArray<string>;
  readonly onOpenThread: (target: ScopedThreadRef) => void;
  readonly onActivate: () => void;
  readonly onOpenSettings: () => void;
  readonly onQuit: () => void;
}

export function buildTrayMenuTemplate(
  input: BuildTrayMenuTemplateInput,
  resolve: M,
): Electron.MenuItemConstructorOptions[] {
  const { displayName, platform, snapshot, onOpenThread, onActivate, onOpenSettings, onQuit } =
    input;
  const useMacSublabel = input.useMacSublabel ?? platform === "darwin";
  const attentionCount = snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount;
  const summaryParts = input.summaryParts ?? formatCountSummary(snapshot, resolve);
  const summaryLabel =
    summaryParts.length > 0 ? summaryParts.join(" · ") : resolve(msg("No active agents"));
  const template: Electron.MenuItemConstructorOptions[] = [
    { label: escapeMnemonic(summaryLabel), enabled: false },
  ];

  const appendSection = (
    heading: string,
    items: ReadonlyArray<DesktopMenuBarThreadItem>,
    totalCount: number,
  ) => {
    if (items.length === 0) return;
    template.push({ type: "separator" });
    template.push({ label: escapeMnemonic(heading), enabled: false });
    for (const item of items) {
      template.push(buildThreadMenuItem(item, useMacSublabel, onOpenThread, resolve));
    }
    const overflow = totalCount - items.length;
    if (overflow > 0) {
      template.push({
        label: escapeMnemonic(resolve(msg`+${{ count: overflow }} more…`)),
        enabled: false,
      });
    }
  };

  if (snapshot.broadcastMode) {
    if (summaryParts.length > 0) {
      template.push({ type: "separator" });
      template.push({
        label: escapeMnemonic(resolve(msg("Thread titles hidden in Broadcast Mode"))),
        enabled: false,
      });
    }
  } else {
    appendSection(
      resolve(msg("Needs attention")),
      snapshot.attentionItems,
      attentionCount + snapshot.failedCount,
    );
    appendSection(resolve(msg("Running")), snapshot.workingItems, snapshot.workingCount);
    appendSection(resolve(msg("Finished")), snapshot.completedItems, snapshot.completedCount);
  }

  template.push(
    { type: "separator" },
    {
      label: escapeMnemonic(resolve(msg`Open ${{ appName: displayName }}`)),
      click: onActivate,
    },
    {
      label: escapeMnemonic(resolve(msg("Settings..."))),
      click: onOpenSettings,
    },
    { type: "separator" },
    {
      label: escapeMnemonic(resolve(msg`Quit ${{ appName: displayName }}`)),
      click: onQuit,
    },
  );

  return template;
}
