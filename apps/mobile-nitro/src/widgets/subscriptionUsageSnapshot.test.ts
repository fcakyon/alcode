import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildSubscriptionUsageSnapshot,
  createWidgetRefresher,
  WIDGET_REFRESH_INTERVAL,
} from "./subscriptionUsageSnapshot.ts";
import {
  createWidgetPresenceTracker,
  installGatedSubscriptionUsageRefresh,
} from "./subscriptionUsageWidgetGate.ts";

function presentation(overrides: {
  driver: "codex" | "claudeAgent";
  checkedAt: string;
  remainingUsedPercent: number;
  resetsAt?: string;
  email?: string;
  displayName?: string;
}) {
  return {
    entry: { target: { label: "MacBook" } },
    serverConfig: {
      providers: [
        {
          driver: overrides.driver,
          enabled: true,
          installed: true,
          instanceId: `${overrides.driver}-1`,
          displayName: overrides.displayName,
          auth: { email: overrides.email },
          usageLimits: {
            checkedAt: overrides.checkedAt,
            windows: [
              {
                kind: "session",
                label: "Session",
                usedPercent: overrides.remainingUsedPercent,
                ...(overrides.resetsAt ? { resetsAt: overrides.resetsAt } : {}),
              },
            ],
          },
        },
      ],
    },
  };
}

describe("subscriptionUsageSnapshot", () => {
  it("redacts account email addresses into initials", () => {
    const checkedAt = "2026-12-01T10:00:00.000Z";
    const resetsAt = "2026-12-01T15:00:00.000Z";
    const snapshot = buildSubscriptionUsageSnapshot(
      new Map([
        [
          "env-1",
          presentation({
            driver: "claudeAgent",
            checkedAt,
            remainingUsedPercent: 30,
            resetsAt,
            email: "alice@example.com",
          }),
        ],
      ]) as never,
      "t3nitro://settings/usage?tab=limits",
    );

    expect(snapshot.paces).toHaveLength(1);
    expect(snapshot.paces[0]?.label).toBe("Claude · AE");
    expect(snapshot.paces[0]?.session?.remaining).toBe(70);
    expect(JSON.stringify(snapshot)).not.toContain("alice@example.com");
  });

  it("shows an account's tightest monthly limit when it reports nothing shorter", () => {
    const window = {
      kind: "monthly",
      resetsAt: "2026-12-16T00:00:00.000Z",
      windowDurationMins: 30 * 24 * 60,
    };
    const presentations = new Map([
      [
        "env-1",
        {
          entry: { target: { label: "MacBook" } },
          serverConfig: {
            providers: [
              {
                driver: "githubCopilot",
                enabled: true,
                installed: true,
                instanceId: "githubCopilot-1",
                auth: {},
                usageLimits: {
                  checkedAt: "2026-12-01T00:00:00.000Z",
                  windows: [
                    { ...window, id: "premium", label: "Monthly", usedPercent: 30 },
                    { ...window, id: "chat", label: "Monthly chat", usedPercent: 60 },
                    { kind: "monthly", id: "spend", label: "Monthly spend", usedPercent: 80 },
                  ],
                },
              },
            ],
          },
        },
      ],
    ]) as never;

    const [pace, ...others] = buildSubscriptionUsageSnapshot(presentations, "", true).paces;
    expect(others).toEqual([]);
    expect(pace?.label).toBe("GitHub Copilot");
    expect(pace?.scope).toBe("chat");
    expect(pace?.monthly?.remaining).toBe(40);
    expect(buildSubscriptionUsageSnapshot(presentations, "").paces).toEqual([]);
  });

  it("throttles refreshes per environment by WIDGET_REFRESH_INTERVAL", async () => {
    const refresh = vi.fn(async (_id: string) => undefined);
    const run = createWidgetRefresher(refresh);

    await run(["env-1"], 1_000);
    await run(["env-1"], 1_000 + WIDGET_REFRESH_INTERVAL - 1);
    expect(refresh).toHaveBeenCalledTimes(1);

    await run(["env-1"], 1_000 + WIDGET_REFRESH_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(2);
  });
});

describe("installGatedSubscriptionUsageRefresh", () => {
  it("refreshes quotas only while a usage widget is installed, checking again on each return", async () => {
    vi.useFakeTimers();
    try {
      let installed = false;
      let active = true;
      let notifyAppState = () => {};
      const refreshEnvironment = vi.fn(async (_id: string) => undefined);
      const stop = installGatedSubscriptionUsageRefresh({
        isAppActive: () => active,
        isCatalogReady: () => true,
        getRefreshableEnvironments: () => ["env"],
        refreshEnvironment,
        subscribeCatalog: () => () => {},
        subscribeEnvironments: () => () => {},
        subscribeAppState: (onChange) => {
          notifyAppState = onChange;
          return () => {};
        },
        startInterval: (run) => {
          const timer = setInterval(run, WIDGET_REFRESH_INTERVAL);
          return () => clearInterval(timer);
        },
        widgetPresence: createWidgetPresenceTracker(async () => installed),
      });
      const setActive = async (next: boolean) => {
        active = next;
        notifyAppState();
        await vi.advanceTimersByTimeAsync(0);
      };

      await vi.advanceTimersByTimeAsync(WIDGET_REFRESH_INTERVAL * 3);
      expect(refreshEnvironment).toHaveBeenCalledTimes(0);

      // Added while the app was in the background: the return refreshes at once.
      await setActive(false);
      installed = true;
      await setActive(true);
      expect(refreshEnvironment).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(WIDGET_REFRESH_INTERVAL);
      expect(refreshEnvironment).toHaveBeenCalledTimes(2);

      // Removed, then added again within the cooldown of the last refresh: it still refreshes.
      await setActive(false);
      installed = false;
      await setActive(true);
      await setActive(false);
      installed = true;
      await setActive(true);
      expect(refreshEnvironment).toHaveBeenCalledTimes(3);

      // Removed in the background: the return and the interval refresh nothing.
      await setActive(false);
      installed = false;
      await setActive(true);
      await vi.advanceTimersByTimeAsync(WIDGET_REFRESH_INTERVAL * 3);
      expect(refreshEnvironment).toHaveBeenCalledTimes(3);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
