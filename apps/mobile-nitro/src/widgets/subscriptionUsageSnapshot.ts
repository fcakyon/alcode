import { iosUsageSnapshot, type widgetUsagePaces } from "@t3tools/client-runtime/usage-paces";
import { collectLimitAccounts, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { msg, part, plural } from "gt-i18n";

import { m, type MessageResolver } from "../i18n/messages.ts";
import type { WidgetTheme } from "./widgetTheme.ts";

export interface SubscriptionUsageText {
  readonly session: string;
  readonly weekly: string;
  readonly monthly: string;
  readonly bothPeriods: string;
  readonly choosePeriods: string;
  readonly choosePeriodsDetail: string;
  readonly done: string;
  readonly refresh: string;
  readonly noSessionLimit: string;
  readonly noWeeklyLimit: string;
  readonly subscriptionRemaining: string;
  readonly percentLeft: string;
  readonly windowPercentLeft: string;
  readonly left: string;
  readonly notApplicable: string;
  readonly openApp: string;
  readonly noLimits: string;
  readonly asOf: string;
  readonly tapToConnect: string;
  readonly providerAccessibility: string;
  readonly windowAccessibility: string;
  readonly moreInApp: Readonly<Record<string, string>>;
}

export interface SubscriptionUsageSnapshot {
  readonly paces: ReturnType<typeof widgetUsagePaces>;
  readonly theme?: WidgetTheme;
  readonly url?: string;
  readonly text?: SubscriptionUsageText;
  readonly checkedAt: number;
}

export const WIDGET_REFRESH_INTERVAL = 5 * 60_000;

export function createWidgetRefresher<Id>(refresh: (id: Id) => Promise<unknown>) {
  const attempted = new Map<Id, number>();
  const pending = new Set<Id>();
  const run = async (connected: ReadonlyArray<Id>, now: number) => {
    await Promise.allSettled(
      connected.map(async (id) => {
        if (pending.has(id) || now - (attempted.get(id) ?? -Infinity) < WIDGET_REFRESH_INTERVAL) {
          return;
        }
        attempted.set(id, now);
        pending.add(id);
        try {
          await refresh(id);
        } finally {
          pending.delete(id);
        }
      }),
    );
  };
  return Object.assign(run, {
    /** Lets the next run refresh every environment, for a widget the user just added. */
    resetCooldown: () => attempted.clear(),
  });
}

function subscriptionUsageText(resolve: MessageResolver, maxHidden: number): SubscriptionUsageText {
  return {
    session: resolve(msg({ context: "usage limit window" })`Session`),
    weekly: resolve(msg({ context: "usage limit window" })`Weekly`),
    monthly: resolve(msg({ context: "usage limit window" })`Monthly`),
    bothPeriods: resolve(msg({ context: "the session and the weekly usage limit" })`Both`),
    choosePeriods: resolve(msg("Choose usage periods")),
    choosePeriodsDetail: resolve(msg("Pick the limits this widget shows for each provider.")),
    done: resolve(msg("Done")),
    refresh: resolve(msg`Open ${{ app: "T3" }} to refresh`),
    noSessionLimit: resolve(msg("No session limit reported")),
    noWeeklyLimit: resolve(msg("No weekly limit reported")),
    subscriptionRemaining: resolve(msg("Subscription remaining")),
    percentLeft: resolve(msg`${{ remaining: "{remaining}" }}% left`),
    windowPercentLeft: resolve(
      msg`${{ window: "{window}" }} · ${{ remaining: "{remaining}" }}% left`,
    ),
    left: resolve(msg({ context: "follows a bold percentage, as in 40% left" })`left`),
    notApplicable: resolve(msg({ context: "no usage limit for the chosen period" })`N/A`),
    openApp: resolve(msg`Open ${{ app: "T3" }}`),
    noLimits: resolve(msg("No subscription limits available.")),
    asOf: resolve(msg`As of ${{ time: "{time}" }}`),
    tapToConnect: resolve(msg`Tap to connect in ${{ app: "T3" }}`),
    providerAccessibility: resolve(
      // oxlint-disable-next-line t3code/no-untranslated-copy -- placeholders the widget fills in
      msg`${{ provider: "{provider}" }}. ${{ detail: "{detail}" }}.`,
    ),
    windowAccessibility: resolve(
      // oxlint-disable-next-line t3code/no-untranslated-copy -- placeholders the widget fills in
      msg`${{ provider: "{provider}" }}, ${{ window: "{window}" }}, ${{ remaining: "{remaining}" }} percent remaining. ${{ reset: "{reset}" }}. ${{ detail: "{detail}" }}.`,
    ),
    moreInApp: Object.fromEntries(
      Array.from({ length: maxHidden }, (_, index) => [
        String(index + 1),
        resolve(
          msg`${plural(
            { count: index + 1 },
            {
              one: part`${{ count: index + 1 }} more in ${{ app: "T3" }}`,
              other: part`${{ count: index + 1 }} more in ${{ app: "T3" }}`,
            },
          )}`,
        ),
      ]),
    ),
  };
}

export function buildSubscriptionUsageSnapshot(
  presentations: LimitPresentations,
  url: string,
  monthly = false,
  resolve: MessageResolver = m,
): SubscriptionUsageSnapshot {
  const usage = iosUsageSnapshot(collectLimitAccounts(presentations), resolve, monthly);
  return { ...usage, url, text: subscriptionUsageText(resolve, usage.paces.length) };
}

/** Future provider expiry timestamps for OS widget expiry wakeups (Android AlarmManager / iOS timeline). */
export function subscriptionUsageDeadlines(
  snapshot: SubscriptionUsageSnapshot,
  now: number,
): number[] {
  return [...new Set(snapshot.paces.map((row) => row.expiresAt))]
    .filter((deadline) => deadline > now)
    .sort((a, b) => a - b);
}
