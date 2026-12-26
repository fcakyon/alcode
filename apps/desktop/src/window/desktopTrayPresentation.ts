import { truncateMenuBarText } from "@t3tools/client-runtime/menu-bar-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  DesktopMenuBarStatusSnapshot,
  DesktopMenuBarThreadItem,
  DesktopMenuBarThreadStatus,
} from "@t3tools/contracts/ipc";
import type * as Electron from "electron";
import { getLocale, msg, part, plural, type M } from "gt-i18n";

import claudeLogo from "../../../mobile-nitro/src/features/modelPicker/icons/claudeAgent-dark.svg?raw";
import codexLogo from "../../../mobile-nitro/src/features/modelPicker/icons/codex-dark.svg?raw";
import grokLogo from "../../../mobile-nitro/src/features/modelPicker/icons/grok-dark.svg?raw";
import openCodeLogo from "../../../mobile-nitro/src/features/modelPicker/icons/opencode-dark.svg?raw";
import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import popoverTemplate from "./macMenuBarPopover.html?raw";

export const MAC_MENU_BAR_POPOVER_ORIGIN = "https://menubar-popover.invalid";
export const MAC_MENU_BAR_POPOVER_WIDTH = 356;
export const MAC_MENU_BAR_POPOVER_MAX_HEIGHT = 540;

const MAX_MENU_TITLE_LENGTH = 52;
const POPOVER_SCREEN_MARGIN = 8;
const POPOVER_TRAY_GAP = 6;

export type MacMenuBarIconState =
  | "idle"
  | "running"
  | "approval"
  | "input"
  | "failed"
  | "completed";

export function resolveMacMenuBarIconState(
  snapshot: DesktopMenuBarStatusSnapshot,
): MacMenuBarIconState {
  if (snapshot.approvalCount > 0) return "approval";
  if (snapshot.inputCount > 0 || snapshot.requestCount > 0) return "input";
  if (snapshot.failedCount > 0) return "failed";
  if (snapshot.workingCount > 0) return "running";
  if (snapshot.completedCount > 0) return "completed";
  return "idle";
}

export interface PopoverRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function resolvePopoverBounds(
  trayBounds: PopoverRect | null,
  workArea: PopoverRect,
  size: { readonly width: number; readonly height: number },
): PopoverRect {
  const maxX = Math.max(
    workArea.x + POPOVER_SCREEN_MARGIN,
    workArea.x + workArea.width - size.width - POPOVER_SCREEN_MARGIN,
  );
  const minX = workArea.x + POPOVER_SCREEN_MARGIN;
  const centeredX =
    trayBounds !== null && trayBounds.width > 0
      ? Math.round(trayBounds.x + trayBounds.width / 2 - size.width / 2)
      : Math.round(workArea.x + workArea.width - size.width - POPOVER_SCREEN_MARGIN);
  const x = Math.min(maxX, Math.max(minX, centeredX));

  const maxY = Math.max(
    workArea.y + 4,
    workArea.y + workArea.height - size.height - POPOVER_SCREEN_MARGIN,
  );
  const desiredY =
    trayBounds !== null && trayBounds.height > 0
      ? Math.round(trayBounds.y + trayBounds.height + POPOVER_TRAY_GAP)
      : workArea.y + POPOVER_TRAY_GAP;
  const y = Math.min(maxY, Math.max(workArea.y + 4, desiredY));
  return { x, y, width: size.width, height: size.height };
}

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

function formatCompletedCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} finished`,
        other: part`${{ count }} finished`,
      },
    )}`,
  );
}

interface CountEntry {
  readonly tone: string;
  readonly label: string;
}

function buildCountEntries(
  snapshot: DesktopMenuBarStatusSnapshot,
  resolve: M,
  includeCompletedWhenBusy: boolean,
): CountEntry[] {
  const entries: CountEntry[] = [];
  if (snapshot.approvalCount > 0) {
    entries.push({ tone: "approval", label: formatApprovalCount(snapshot.approvalCount, resolve) });
  }
  if (snapshot.inputCount > 0) {
    entries.push({ tone: "input", label: formatInputCount(snapshot.inputCount, resolve) });
  }
  if (snapshot.requestCount > 0) {
    entries.push({ tone: "request", label: formatRequestCount(snapshot.requestCount, resolve) });
  }
  if (snapshot.failedCount > 0) {
    entries.push({ tone: "failed", label: formatFailedCount(snapshot.failedCount, resolve) });
  }
  if (snapshot.workingCount > 0) {
    entries.push({
      tone: "working",
      label: resolve(msg`${{ count: snapshot.workingCount }} active`),
    });
  }
  if (snapshot.completedCount > 0 && (includeCompletedWhenBusy || entries.length === 0)) {
    entries.push({
      tone: "completed",
      label: formatCompletedCount(snapshot.completedCount, resolve),
    });
  }
  return entries;
}

export function formatCountSummary(snapshot: DesktopMenuBarStatusSnapshot, resolve: M): string[] {
  return buildCountEntries(snapshot, resolve, false).map((entry) => entry.label);
}

function formatSummaryText(summaryParts: ReadonlyArray<string>, resolve: M): string {
  return summaryParts.length > 0 ? summaryParts.join(" · ") : resolve(msg("No active agents"));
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
  return {
    label: escapeMnemonic(`${statusLabel}: ${title}`),
    click: () => onOpenThread(target),
  };
}

export interface BuildMacQuickMenuTemplateInput {
  readonly displayName: string;
  readonly onActivate: () => void;
  readonly onOpenSettings: () => void;
  readonly onQuit: () => void;
}

export function buildMacQuickMenuTemplate(
  input: BuildMacQuickMenuTemplateInput,
  resolve: M,
): Electron.MenuItemConstructorOptions[] {
  return [
    {
      label: escapeMnemonic(resolve(msg`Open ${{ appName: input.displayName }}`)),
      click: input.onActivate,
    },
    {
      label: escapeMnemonic(resolve(msg("Settings..."))),
      click: input.onOpenSettings,
    },
    { type: "separator" },
    {
      label: escapeMnemonic(resolve(msg`Quit ${{ appName: input.displayName }}`)),
      click: input.onQuit,
    },
  ];
}

export interface BuildTrayMenuTemplateInput {
  readonly displayName: string;
  readonly platform: NodeJS.Platform;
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
  const { displayName, snapshot, onOpenThread, onActivate, onOpenSettings, onQuit } = input;
  const attentionCount = snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount;
  const summaryParts = input.summaryParts ?? formatCountSummary(snapshot, resolve);
  const template: Electron.MenuItemConstructorOptions[] = [
    { label: escapeMnemonic(formatSummaryText(summaryParts, resolve)), enabled: false },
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
      template.push(buildThreadMenuItem(item, onOpenThread, resolve));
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
    ...buildMacQuickMenuTemplate({ displayName, onActivate, onOpenSettings, onQuit }, resolve),
  );

  return template;
}

const QUIT_ICON_SVG =
  '<svg width="14" height="14" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.3v5.1"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/></svg>';

const PROVIDER_LOGOS: Readonly<Record<string, string>> = {
  codex: codexLogo,
  claudeAgent: claudeLogo,
  grok: grokLogo,
  opencode: openCodeLogo,
  antigravity: '<svg><use href="#i-antigravity"/></svg>',
};

type UsagePace = NonNullable<DesktopMenuBarStatusSnapshot["usagePaces"]>[number];

function renderPaceCell(
  pace: UsagePace["session"],
  resolve: M,
  percent: Intl.NumberFormat,
): string {
  const margin = pace?.margin ?? null;
  const tone = margin === null ? "unknown" : pace?.over ? "behind" : "ok";
  const value =
    margin === null
      ? `<span aria-hidden="true">–</span><span class="sr-only">${escapeHtml(resolve(msg("Unavailable")))}</span>`
      : escapeHtml(percent.format(margin / 100));
  if (pace === null) return `<td class="pace ${tone}">${value}</td>`;
  const { remaining, target } = pace;
  const detail = escapeHtml(
    target === null
      ? resolve(msg`${{ remaining }}% left`)
      : resolve(msg`${{ remaining }}% left, ${{ target }}% at even pace`),
  );
  const tick = target === null ? "" : `<b style="left:${target}%"></b>`;
  return `<td class="pace ${tone}" title="${detail}">${value}<span class="meter" role="img" aria-label="${detail}"><i style="width:${remaining}%"></i>${tick}</span></td>`;
}

function renderUsagePaces(
  usagePaces: DesktopMenuBarStatusSnapshot["usagePaces"],
  resolve: M,
): string {
  if (!usagePaces?.length) return "";
  const percent = new Intl.NumberFormat(getLocale(), {
    style: "percent",
    signDisplay: "exceptZero",
  });
  const rows = usagePaces.map(
    (pace) =>
      `<tr><th scope="row"><span class="provider"><span class="logo ${escapeHtml(pace.driver)}" aria-hidden="true">${PROVIDER_LOGOS[pace.driver] ?? ""}</span><span>${escapeHtml(pace.label)}</span></span></th>${renderPaceCell(pace.session, resolve, percent)}${renderPaceCell(pace.weekly, resolve, percent)}</tr>`,
  );
  const session = escapeHtml(resolve(msg({ context: "usage limit window" })`Session`));
  const weekly = escapeHtml(resolve(msg({ context: "usage limit window" })`Weekly`));
  return `<section class="group"><table class="paces"><thead><tr><th scope="col">${escapeHtml(resolve(msg("Usage pace")))}</th><th scope="col" class="window">${session}</th><th scope="col" class="window">${weekly}</th></tr></thead><tbody>${rows.join("")}</tbody></table></section>`;
}

function renderPopoverRow(item: DesktopMenuBarThreadItem, resolve: M): string {
  const title = escapeHtml(item.threadTitle || resolve(msg("Untitled thread")));
  const params = new URLSearchParams({
    environmentId: item.environmentId,
    threadId: item.threadId,
  });
  // The section heading already names these two.
  const statusHtml =
    item.status === "working" || item.status === "completed"
      ? ""
      : `<span class="status tone-${item.status}">${escapeHtml(formatThreadStatusLabel(item.status, resolve))}</span>`;
  const metaSpecs: ReadonlyArray<readonly [string, string | null]> = [
    ["", item.projectTitle],
    ["i-branch", item.branch],
    ["i-machine", item.environmentLabel],
  ];
  const meta = metaSpecs
    .filter(([, value]) => value)
    .map(([iconId, value]) => {
      const icon = iconId
        ? `<svg width="10" height="10" aria-hidden="true"><use href="#${iconId}"/></svg>`
        : "";
      return `<span${iconId === "i-branch" ? ' class="branch"' : ""}>${icon}${escapeHtml(value ?? "")}</span>`;
    });
  const metaHtml = meta.length > 0 ? `<span class="meta">${meta.join("")}</span>` : "";
  return `<a class="row" href="${MAC_MENU_BAR_POPOVER_ORIGIN}/open?${escapeHtml(params.toString())}"><svg class="tone-${item.status}" width="16" height="16" aria-hidden="true"><use href="#i-${item.status}"/></svg><span class="title" title="${title}">${title}</span>${statusHtml}${metaHtml}</a>`;
}

function renderPopoverSection(
  heading: string,
  items: ReadonlyArray<DesktopMenuBarThreadItem>,
  totalCount: number,
  resolve: M,
): string {
  if (items.length === 0) return "";
  const overflow = totalCount - items.length;
  const overflowHtml =
    overflow > 0
      ? `<div class="more">${escapeHtml(resolve(msg`+${{ count: overflow }} more…`))}</div>`
      : "";
  return `<section class="group"><h2 class="heading"><span>${escapeHtml(heading)}</span><span>${totalCount}</span></h2>${items.map((item) => renderPopoverRow(item, resolve)).join("")}${overflowHtml}</section>`;
}

export interface RenderMacMenuBarPopoverInput {
  readonly displayName: string;
  readonly darkMenuBar: boolean;
  readonly snapshot: DesktopMenuBarStatusSnapshot;
}

export function renderMacMenuBarPopoverHtml(
  input: RenderMacMenuBarPopoverInput,
  resolve: M,
): string {
  const { displayName, darkMenuBar, snapshot } = input;

  let bodyHtml: string;
  if (snapshot.broadcastMode) {
    const counts = buildCountEntries(snapshot, resolve, true).map(
      (entry) => `<span class="tone-${entry.tone}">${escapeHtml(entry.label)}</span>`,
    );
    const countsHtml = counts.length > 0 ? `<div class="counts">${counts.join("")}</div>` : "";
    bodyHtml = `<section class="group state">${escapeHtml(resolve(msg("Thread titles hidden in Broadcast Mode")))}${countsHtml}</section>`;
  } else {
    const sections = [
      renderPopoverSection(
        resolve(msg("Needs attention")),
        snapshot.attentionItems,
        snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount + snapshot.failedCount,
        resolve,
      ),
      renderPopoverSection(
        resolve(msg("Running")),
        snapshot.workingItems,
        snapshot.workingCount,
        resolve,
      ),
      renderPopoverSection(
        resolve(msg("Finished")),
        snapshot.completedItems,
        snapshot.completedCount,
        resolve,
      ),
    ].join("");
    bodyHtml =
      renderUsagePaces(snapshot.usagePaces, resolve) +
      (sections ||
        `<section class="group state">${escapeHtml(resolve(msg("No active agents")))}</section>`);
  }

  return renderHtml(popoverTemplate, {
    locale: escapeHtml(getLocale()),
    origin: MAC_MENU_BAR_POPOVER_ORIGIN,
    width: String(MAC_MENU_BAR_POPOVER_WIDTH),
    maxHeight: String(MAC_MENU_BAR_POPOVER_MAX_HEIGHT),
    theme: darkMenuBar ? "dark" : "light",
    displayName: escapeHtml(displayName),
    body: bodyHtml,
    openLabel: escapeHtml(resolve(msg`Open ${{ appName: displayName }}`)),
    settingsLabel: escapeHtml(resolve(msg("Settings..."))),
    quitIcon: QUIT_ICON_SVG,
    quitLabel: escapeHtml(resolve(msg`Quit ${{ appName: displayName }}`)),
  });
}
