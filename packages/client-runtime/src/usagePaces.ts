import { formatDuration, formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import type { M } from "gt-i18n";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  accountInitials,
  antigravityWindowGroup,
  type LimitAccount,
  accountWindowPace,
  collectLimitPools,
  displayLimitWindows,
  sortUsageWindows,
  usageWindowScope,
} from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Hash from "effect/Hash";

function accountRows<T>(
  accounts: readonly LimitAccount[],
  value: (account: LimitAccount, window: LimitAccount["limits"]["windows"][number]) => T,
  monthly = false,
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
      {
        driver: string;
        label: string;
        session: T | null;
        weekly: T | null;
        monthly?: T;
        /** Names the monthly limit when the account has several. */
        scope?: string;
      }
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
    const [tightest, ...others] =
      monthly && rows.size === 0 ? monthlyWindowsByUrgency(account) : [];
    if (tightest) {
      const scope = others.length > 0 && tightest.label.replace(/^monthly\s*/i, "");
      rows.set("", {
        driver,
        label: [provider, name].filter(Boolean).join(" · "),
        session: null,
        weekly: null,
        monthly: value(account, tightest),
        ...(scope ? { scope } : {}),
      });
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

/** Lower comes first. A used-up limit with no known pace still outranks the healthy ones. */
const urgency = ({ margin, remaining }: { margin?: number | null; remaining: number }) =>
  margin ?? (remaining <= 0 ? -100 : 101);

/** The monthly limits the app shows for an account, the one most likely to run out first. */
function monthlyWindowsByUrgency(account: LimitAccount) {
  const now = Date.parse(account.limits.checkedAt);
  return collectLimitPools([account], now)
    .flatMap(displayLimitWindows)
    .flatMap(({ kind, members }) => (kind === "monthly" ? [members[0]!.window] : []))
    .map((window) => ({ window, pace: accountWindowPace(account, window, now) }))
    .sort((a, b) => urgency(a.pace) - urgency(b.pace) || a.pace.remaining - b.pace.remaining)
    .map(({ window }) => window);
}

/** `monthly` adds accounts that report only monthly limits, for widgets that can draw them. */
export function widgetUsagePaces(accounts: readonly LimitAccount[], resolve: M, monthly = false) {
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
    monthly,
  );
  const rowUrgency = ({ session, weekly, monthly }: (typeof rows)[number]) =>
    Math.min(...[session, weekly, monthly].map((window) => (window ? urgency(window) : 101)));
  return [...rows]
    .sort((a, b) => rowUrgency(a) - rowUrgency(b))
    .flatMap(({ driver, label, session, weekly, monthly, scope }) => {
      const windows = [session, weekly, monthly].filter((window) => window != null);
      return windows.length === 0
        ? []
        : [
            {
              checkedAt: windows[0]!.checkedAt,
              driver,
              label,
              ...(session ? { session } : {}),
              ...(weekly ? { weekly } : {}),
              ...(monthly ? { monthly } : {}),
              ...(scope ? { scope } : {}),
              expiresAt: Math.min(...windows.map((window) => window.expiresAt)),
            },
          ];
    });
}

export function iosUsageSnapshot(accounts: readonly LimitAccount[], resolve: M, monthly = false) {
  const paces = widgetUsagePaces(accounts, resolve, monthly);
  return {
    paces,
    checkedAt: paces.length ? Math.min(...paces.map((row) => row.checkedAt)) : 0,
    providers: [],
  };
}
