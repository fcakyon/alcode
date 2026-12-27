import { formatDuration, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import type { M } from "gt-i18n";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  accountInitials,
  antigravityWindowGroup,
  type LimitAccount,
  accountWindowPace,
  sortUsageWindows,
  usageWindowScope,
} from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Hash from "effect/Hash";

function accountRows<T>(
  accounts: readonly LimitAccount[],
  value: (account: LimitAccount, window: LimitAccount["limits"]["windows"][number]) => T,
) {
  const counts = new Map<string, number>();
  const entries = accounts.flatMap((account) => {
    const { driver, displayName } = account;
    const provider = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
    const email = account.email ?? (displayName?.includes("@") ? displayName : null);
    const name =
      displayName &&
      !displayName.includes("@") &&
      displayName.toLowerCase() !== provider.toLowerCase()
        ? displayName
        : email
          ? accountInitials(email)
          : null;
    const rows = new Map<
      string,
      { driver: string; label: string; session: T | null; weekly: T | null }
    >();
    for (const window of sortUsageWindows(driver, account.limits.windows)) {
      const { kind, label } = window;
      if (kind !== "session" && kind !== "weekly") continue;
      const family = driver === "antigravity" ? antigravityWindowGroup(window) : null;
      if (family?.sharedClaudeGpt) continue;
      const scope = usageWindowScope(label) ?? (label.toLowerCase() === kind ? "" : label);
      const group = family?.key ?? scope;
      const slot = rows.get(group)?.[kind] ? window.id : null;
      const key = slot ?? group;
      const suffix = slot ?? (scope === provider ? key : scope);
      const row = rows.get(key) ?? {
        driver,
        label: [provider, name, suffix].filter(Boolean).join(" · "),
        session: null,
        weekly: null,
      };
      row[kind] = value(account, window);
      rows.set(key, row);
    }
    if (rows.size === 0 && (driver === "codex" || driver === "claudeAgent")) {
      rows.set("", {
        driver,
        label: [provider, name].filter(Boolean).join(" · "),
        session: null,
        weekly: null,
      });
    }
    return [...rows].map(([key, row]) => {
      counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
      return { row, identity: `${account.key}:${key}` };
    });
  });
  return entries.map(({ row, identity }) => {
    if (counts.get(row.label) === 1) return row;
    return {
      ...row,
      label: `${row.label} · ${(Hash.string(identity) >>> 0).toString(36).slice(-4)}`,
    };
  });
}

export function menuBarUsagePaces(accounts: readonly LimitAccount[], now: number) {
  return accountRows(accounts, (account, window) => accountWindowPace(account, window, now));
}

// toLocaleString builds a new ICU NSDateFormatter per call, which costs milliseconds on Hermes.
let timeFormatter: Intl.DateTimeFormat | undefined;
let weekdayTimeFormatter: Intl.DateTimeFormat | undefined;
let monthDayFormatter: Intl.DateTimeFormat | undefined;

export function widgetResetLabel(at: number, from: number): string {
  const atDate = DateTime.toDateUtc(DateTime.makeUnsafe(at));
  const fromDate = DateTime.toDateUtc(DateTime.makeUnsafe(from));
  if (
    atDate.getFullYear() === fromDate.getFullYear() &&
    atDate.getMonth() === fromDate.getMonth() &&
    atDate.getDate() === fromDate.getDate()
  ) {
    timeFormatter ??= new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
    return timeFormatter.format(atDate);
  }
  if (at - from < 6 * 86_400_000) {
    weekdayTimeFormatter ??= new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    });
    return weekdayTimeFormatter.format(atDate);
  }
  monthDayFormatter ??= new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  return monthDayFormatter.format(atDate);
}

export const WIDGET_MAX_AGE = 15 * 60_000;

export function widgetUsagePaces(accounts: readonly LimitAccount[], resolve: M) {
  const rows = accountRows(
    accounts.filter((account) => Number.isFinite(Date.parse(account.limits.checkedAt))),
    (account, window) => {
      const checkedAt = Date.parse(account.limits.checkedAt);
      const reset = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
      const { margin, target, ...pace } = accountWindowPace(account, window, checkedAt);
      return {
        ...pace,
        checkedAt,
        ...(margin === null || target === null ? {} : { margin, target }),
        reset: Number.isFinite(reset) ? formatDuration(reset - checkedAt, resolve) : "",
        resetSpoken: formatResetsIn(window, checkedAt, resolve) ?? "",
        expiresAt: Math.min(checkedAt + WIDGET_MAX_AGE, Number.isFinite(reset) ? reset : Infinity),
      };
    },
  );
  return rows
    .filter((row) => row.session || row.weekly)
    .map((row) => ({
      checkedAt: row.session?.checkedAt ?? row.weekly!.checkedAt,
      driver: row.driver,
      label: row.label,
      ...(row.session ? { session: row.session } : {}),
      ...(row.weekly ? { weekly: row.weekly } : {}),
      expiresAt: Math.min(row.session?.expiresAt ?? Infinity, row.weekly?.expiresAt ?? Infinity),
    }))
    .sort(
      (a, b) =>
        Math.min(a.session?.margin ?? 101, a.weekly?.margin ?? 101) -
        Math.min(b.session?.margin ?? 101, b.weekly?.margin ?? 101),
    );
}

export function iosUsageSnapshot(accounts: readonly LimitAccount[], resolve: M) {
  const paces = widgetUsagePaces(accounts, resolve);
  return {
    paces,
    checkedAt: paces.length ? Math.min(...paces.map((row) => row.checkedAt)) : 0,
    providers: [],
  };
}
