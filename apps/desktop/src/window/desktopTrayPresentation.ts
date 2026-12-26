import { truncateMenuBarText } from "@t3tools/client-runtime/menu-bar-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  DesktopMenuBarStatusSnapshot,
  DesktopMenuBarThreadItem,
  DesktopMenuBarThreadStatus,
} from "@t3tools/contracts/ipc";
import type * as Electron from "electron";
import { getLocale, msg, part, plural, type M } from "gt-i18n";

import { escapeHtml, renderHtml } from "../DesktopHtml.ts";
import popoverTemplate from "./macMenuBarPopover.html?raw";

export const MAC_MENU_BAR_POPOVER_ORIGIN = "https://menubar-popover.invalid";
export const MAC_MENU_BAR_POPOVER_WIDTH = 356;
export const MAC_MENU_BAR_POPOVER_MAX_HEIGHT = 540;
const POPOVER_BODY_MAX_HEIGHT = 432;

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

// Mirrors apps/mobile-nitro/ios/ReactNitroWidgets/Assets.xcassets/T3Mark.imageset/T3Mark.svg.
const BRAND_MARK_SVG =
  '<svg width="17" height="12" viewBox="0 0 300 210" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 198 103 12h44L49 198Z M158 12h8v186h-38v-38H83l19-38h26V71Z M184 12h39v186h-39Z M235 161h51v37h-51Z" fill="currentColor"/></svg>';

const OPEN_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="3" width="11.6" height="10" rx="2"/><path d="M2.2 6h11.6"/></svg>';

const SETTINGS_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.4M8 12.4v1.4M2.2 8h1.4M12.4 8h1.4M3.9 3.9l1 1M11.1 11.1l1 1M12.1 3.9l-1 1M4.9 11.1l-1 1"/></svg>';

const QUIT_ICON_SVG =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.3v5.1"/><path d="M4.6 4.4a5 5 0 1 0 6.8 0"/></svg>';

const PRIVACY_ICON_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 5.1A10.7 10.7 0 0 1 12 5c5 0 9 4.5 10 7-.4.9-1.1 2-2.1 3.1"/><path d="M6.6 6.6C4.4 8 2.8 10 2 12c1 2.5 5 7 10 7 1.9 0 3.7-.6 5.2-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/></svg>';

const CALM_ICON_SVG =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m8.7 12.2 2.2 2.2 4.5-4.7"/></svg>';

const CHEVRON_USE_SVG =
  '<svg class="chevron" width="13" height="13"><use href="#i-chevron"/></svg>';

function statusIconUseSvg(status: DesktopMenuBarThreadStatus): string {
  const spinClass =
    status === "working"
      ? ' class="spin-fast"'
      : status === "preparing"
        ? ' class="spin-slow"'
        : "";
  return `<svg${spinClass} width="15" height="15"><use href="#i-${status}"/></svg>`;
}

function medallionAnimationClass(status: DesktopMenuBarThreadStatus): string {
  switch (status) {
    case "approval":
    case "input":
    case "action":
      return "pulse-soft";
    case "waiting":
      return "breathe";
    default:
      return "";
  }
}

function renderHeaderPills(snapshot: DesktopMenuBarStatusSnapshot): string {
  const pills: Array<{ readonly tone: string; readonly count: number }> = [];
  if (snapshot.approvalCount > 0) {
    pills.push({ tone: "approval", count: snapshot.approvalCount });
  }
  const promptCount = snapshot.inputCount + snapshot.requestCount;
  if (promptCount > 0) {
    pills.push({ tone: "input", count: promptCount });
  }
  if (snapshot.failedCount > 0) {
    pills.push({ tone: "failed", count: snapshot.failedCount });
  }
  if (snapshot.workingCount > 0) {
    pills.push({ tone: "working", count: snapshot.workingCount });
  }
  if (pills.length === 0 && snapshot.completedCount > 0) {
    pills.push({ tone: "completed", count: snapshot.completedCount });
  }
  if (pills.length === 0) {
    return '<span class="count-pill tone-idle" aria-hidden="true"><span class="dot"></span></span>';
  }
  const shouldPulse =
    snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount + snapshot.workingCount >
    0;
  return pills
    .map(
      (pill, index) =>
        `<span class="count-pill tone-${pill.tone}"><span class="dot${shouldPulse && index === 0 ? " is-pulsing" : ""}"></span>${pill.count}</span>`,
    )
    .join("");
}

function renderPopoverRow(item: DesktopMenuBarThreadItem, resolve: M): string {
  const statusLabel = escapeHtml(formatThreadStatusLabel(item.status, resolve));
  const title = escapeHtml(item.threadTitle || resolve(msg("Untitled thread")));
  const params = new URLSearchParams({
    environmentId: item.environmentId,
    threadId: item.threadId,
  });
  const chipSpecs: ReadonlyArray<readonly [string, string, string | null]> = [
    ["project", "i-folder", item.projectTitle],
    ["branch", "i-branch", item.branch],
    ["machine", "i-machine", item.environmentLabel],
  ];
  const metaChips = chipSpecs
    .filter(
      (spec): spec is readonly [string, string, string] => spec[2] !== null && spec[2].length > 0,
    )
    .map(
      ([kind, iconId, value]) =>
        `<span class="meta-chip ${kind}"><svg width="10" height="10"><use href="#${iconId}"/></svg><span>${escapeHtml(value)}</span></span>`,
    );
  const animClass = medallionAnimationClass(item.status);
  const metaHtml = metaChips.length > 0 ? `<div class="row-meta">${metaChips.join("")}</div>` : "";
  return `<a class="row" href="${MAC_MENU_BAR_POPOVER_ORIGIN}/open?${escapeHtml(params.toString())}"><div class="medallion tone-${item.status}${animClass ? ` ${animClass}` : ""}" aria-hidden="true">${statusIconUseSvg(item.status)}</div><div class="row-content"><div class="row-top"><span class="row-title">${title}</span><span class="status-pill tone-${item.status}">${statusLabel}</span></div>${metaHtml}</div>${CHEVRON_USE_SVG}</a>`;
}

function renderPopoverSection(
  heading: string,
  dotColor: string,
  items: ReadonlyArray<DesktopMenuBarThreadItem>,
  totalCount: number,
  resolve: M,
): string {
  if (items.length === 0) return "";
  const overflow = totalCount - items.length;
  const overflowHtml =
    overflow > 0
      ? `<div class="overflow-note">${escapeHtml(resolve(msg`+${{ count: overflow }} more…`))}</div>`
      : "";
  return `<div class="section"><div class="section-header"><span class="section-title"><span class="section-dot" style="background:${dotColor};"></span>${escapeHtml(heading)}</span><span class="section-count">${totalCount}</span></div><div class="section-list">${items.map((item) => renderPopoverRow(item, resolve)).join("")}</div>${overflowHtml}</div>`;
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
  const summaryParts = formatCountSummary(snapshot, resolve);
  const attentionCount = snapshot.approvalCount + snapshot.inputCount + snapshot.requestCount;

  let bodyHtml: string;
  if (snapshot.broadcastMode) {
    const breakdownChips = buildCountEntries(snapshot, resolve, true).map(
      (entry) => `<span class="count-pill tone-${entry.tone}">${escapeHtml(entry.label)}</span>`,
    );
    const chipsHtml =
      breakdownChips.length > 0 ? `<div class="state-chips">${breakdownChips.join("")}</div>` : "";
    bodyHtml = `<div class="state-card"><div class="state-icon tone-request" aria-hidden="true">${PRIVACY_ICON_SVG}</div><div class="state-title">${escapeHtml(resolve(msg("Thread titles hidden in Broadcast Mode")))}</div>${chipsHtml}</div>`;
  } else {
    const sections = [
      renderPopoverSection(
        resolve(msg("Needs attention")),
        "var(--amber-fg)",
        snapshot.attentionItems,
        attentionCount + snapshot.failedCount,
        resolve,
      ),
      renderPopoverSection(
        resolve(msg("Running")),
        "var(--emerald-fg)",
        snapshot.workingItems,
        snapshot.workingCount,
        resolve,
      ),
      renderPopoverSection(
        resolve(msg("Finished")),
        "var(--green-fg)",
        snapshot.completedItems,
        snapshot.completedCount,
        resolve,
      ),
    ].filter((section) => section.length > 0);
    bodyHtml =
      sections.length > 0
        ? sections.join("")
        : `<div class="state-card"><div class="state-icon tone-idle" aria-hidden="true">${CALM_ICON_SVG}</div><div class="state-title">${escapeHtml(resolve(msg("No active agents")))}</div></div>`;
  }

  return renderHtml(popoverTemplate, {
    locale: escapeHtml(getLocale()),
    origin: MAC_MENU_BAR_POPOVER_ORIGIN,
    width: String(MAC_MENU_BAR_POPOVER_WIDTH),
    maxHeight: String(MAC_MENU_BAR_POPOVER_MAX_HEIGHT),
    bodyMaxHeight: String(POPOVER_BODY_MAX_HEIGHT),
    theme: darkMenuBar ? "dark" : "light",
    displayName: escapeHtml(displayName),
    brandMark: BRAND_MARK_SVG,
    summary: escapeHtml(formatSummaryText(summaryParts, resolve)),
    headerPills: renderHeaderPills(snapshot),
    body: bodyHtml,
    openIcon: OPEN_ICON_SVG,
    openLabel: escapeHtml(resolve(msg`Open ${{ appName: displayName }}`)),
    settingsIcon: SETTINGS_ICON_SVG,
    settingsLabel: escapeHtml(resolve(msg("Settings..."))),
    quitIcon: QUIT_ICON_SVG,
    quitLabel: escapeHtml(resolve(msg`Quit ${{ appName: displayName }}`)),
  });
}
