import { deadlineStore, minuteTick } from "@t3tools/client-runtime/clock";
import {
  buildDesktopMenuBarStatus,
  desktopMenuBarStatusEqual,
  EMPTY_DESKTOP_MENU_BAR_STATUS,
  isDesktopTrayEnabled,
  menuBarUsagePaces,
} from "@t3tools/client-runtime/menu-bar-status";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
} from "@t3tools/shared/usageLimits";
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getLocale, getMessages, onLocaleChange } from "gt-react";

import { isElectron } from "~/env";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { environmentPresentations, environmentSummaries } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { environmentThreadShells } from "~/state/threads";
import { revealThreadPopout } from "~/threadPopoutStore";

const usageAccounts = Atom.make((get) =>
  collectLimitAccounts(get(environmentPresentations.presentationsWithProvidersAtom)),
);

function findNextSnoozeWakeAtMs(
  threads: ReadonlyArray<{ readonly snoozedUntil?: string | null | undefined }>,
  nowMs: number,
): number | null {
  let nextWakeAtMs: number | null = null;
  for (const thread of threads) {
    const wakeAtMs = thread.snoozedUntil == null ? Number.NaN : Date.parse(thread.snoozedUntil);
    if (!(wakeAtMs > nowMs)) continue;
    if (nextWakeAtMs === null || wakeAtMs < nextWakeAtMs) nextWakeAtMs = wakeAtMs;
  }
  return nextWakeAtMs;
}

export function startDesktopMenuBarStatus(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const bridge = window.desktopBridge;
  if (!isElectron || bridge?.setMenuBarStatus === undefined) {
    return () => {};
  }
  const setMenuBarStatus = bridge.setMenuBarStatus;
  const platform = bridge.getClientPlatform();

  let disposed = false;
  let scheduled = false;
  let publishGeneration = 0;
  let lastSent: DesktopMenuBarStatusSnapshot | null = null;
  let lastBroadcastMode: boolean | null = null;
  let stopWatching: (() => void) | null = null;
  let snoozeWakeDeadlineMs: number | null = null;
  let unsubscribeSnoozeWake: (() => void) | null = null;
  let cachedProjects: ReturnType<typeof environmentProjects.projectsAtom.read> | null = null;
  let cachedProjectsLocale: string | null = null;
  let cachedProjectTitles = new Map<string, string>();
  let cachedIdentities: ReturnType<typeof environmentSummaries.identitiesAtom.read> | null = null;
  let cachedEnvLabels: Map<string, string> | null = null;

  let usagePaces: DesktopMenuBarStatusSnapshot["usagePaces"];
  const invalidateUsage = () => {
    usagePaces = undefined;
    schedulePublishIfNamed();
  };

  const isEnabled = () =>
    isClientSettingsHydrated() && isDesktopTrayEnabled(getClientSettings(), platform);

  const clearSnoozeWake = () => {
    unsubscribeSnoozeWake?.();
    unsubscribeSnoozeWake = null;
    snoozeWakeDeadlineMs = null;
  };

  const getProjectTitles = (locale: string, resolve: MessageResolver) => {
    const projects = registry.get(environmentProjects.projectsAtom);
    if (projects !== cachedProjects || locale !== cachedProjectsLocale) {
      cachedProjects = projects;
      cachedProjectsLocale = locale;
      cachedProjectTitles = new Map();
      for (const project of projects) {
        cachedProjectTitles.set(
          projectKey({ environmentId: project.environmentId, projectId: project.id }),
          scratchProjectDefaultLabel(project, resolve) ?? project.title,
        );
      }
    }
    return cachedProjectTitles;
  };

  const getEnvLabels = () => {
    const identities = registry.get(environmentSummaries.identitiesAtom);
    if (identities !== cachedIdentities) {
      cachedIdentities = identities;
      cachedEnvLabels =
        identities.length > 1
          ? new Map(identities.map((identity) => [identity.environmentId, identity.label] as const))
          : null;
    }
    return cachedEnvLabels;
  };

  const syncSnoozeWake = (nextWakeAtMs: number | null) => {
    if (nextWakeAtMs === snoozeWakeDeadlineMs) return;
    clearSnoozeWake();
    if (nextWakeAtMs === null) return;
    snoozeWakeDeadlineMs = nextWakeAtMs;
    unsubscribeSnoozeWake = deadlineStore(nextWakeAtMs).subscribe(schedulePublish);
  };

  const publish = async () => {
    scheduled = false;
    if (disposed || !isEnabled()) return;
    const generation = ++publishGeneration;
    const locale = getLocale();
    const { broadcastMode } = getClientSettings();
    let resolve: MessageResolver | null = null;
    if (!broadcastMode) {
      try {
        resolve = await getMessages();
      } catch {
        return;
      }
      if (disposed || !isEnabled() || generation !== publishGeneration || locale !== getLocale()) {
        return;
      }
    }
    lastBroadcastMode = broadcastMode;
    const threads = registry.get(environmentThreadShells.navigationThreadShellsAtom);
    const now = DateTime.nowUnsafe();
    syncSnoozeWake(findNextSnoozeWakeAtMs(threads, DateTime.toEpochMillis(now)));
    const projectTitles =
      broadcastMode || resolve === null ? null : getProjectTitles(locale, resolve);
    const envLabels = broadcastMode ? null : getEnvLabels();
    if (platform === "darwin" && !broadcastMode) {
      usagePaces ??= collectLimitPools(
        registry.get(usageAccounts),
        DateTime.toEpochMillis(now),
      ).flatMap((pool) =>
        menuBarUsagePaces(
          pool.driver,
          providerClients.get(pool.driver)?.label ?? pool.driver,
          displayLimitWindows(pool),
        ),
      );
    }
    const snapshot = buildDesktopMenuBarStatus({
      usagePaces,
      threads,
      resolveProjectTitle: (environmentId, projectId) =>
        projectTitles?.get(projectKey({ environmentId, projectId })) ?? "",
      resolveEnvironmentLabel: (environmentId) => envLabels?.get(environmentId) ?? null,
      broadcastMode,
      now: DateTime.formatIso(now),
    });
    if (lastSent !== null && desktopMenuBarStatusEqual(lastSent, snapshot)) {
      return;
    }
    lastSent = snapshot;
    void setMenuBarStatus(snapshot).catch(() => undefined);
  };

  function schedulePublish() {
    if (disposed || scheduled || !isEnabled()) return;
    scheduled = true;
    queueMicrotask(() => {
      void publish();
    });
  }

  const schedulePublishIfNamed = () => {
    if (!getClientSettings().broadcastMode) schedulePublish();
  };

  const syncWatching = () => {
    if (disposed) return;
    if (!isEnabled()) {
      publishGeneration += 1;
      clearSnoozeWake();
      if (stopWatching !== null) {
        stopWatching();
        stopWatching = null;
      }
      usagePaces = undefined;
      lastSent = null;
      lastBroadcastMode = null;
      cachedProjects = null;
      cachedProjectsLocale = null;
      cachedProjectTitles = new Map();
      cachedIdentities = null;
      cachedEnvLabels = null;
      return;
    }
    if (stopWatching === null) {
      // Mount navigationThreadShellsAtom only while the tray or menu bar status is enabled.
      const unsubscribeThreads = registry.subscribe(
        environmentThreadShells.navigationThreadShellsAtom,
        schedulePublish,
      );
      const unsubscribeProjects = registry.subscribe(
        environmentProjects.projectsAtom,
        schedulePublishIfNamed,
      );
      const unsubscribeEnvironments = registry.subscribe(
        environmentSummaries.identitiesAtom,
        schedulePublishIfNamed,
      );
      const unsubscribeLocale = onLocaleChange(schedulePublish);
      const mac = platform === "darwin";
      const unsubscribeUsage = mac ? registry.subscribe(usageAccounts, invalidateUsage) : null;
      const unsubscribeMinute = mac ? minuteTick.subscribe(invalidateUsage) : null;
      const unsubscribeResume = bridge.onSystemResume(() => {
        usagePaces = undefined;
        schedulePublish();
      });
      stopWatching = () => {
        unsubscribeThreads();
        unsubscribeProjects();
        unsubscribeEnvironments();
        unsubscribeLocale();
        unsubscribeResume();
        unsubscribeUsage?.();
        unsubscribeMinute?.();
      };
      schedulePublish();
      return;
    }
    const { broadcastMode } = getClientSettings();
    if (broadcastMode !== lastBroadcastMode) {
      schedulePublish();
    }
  };

  const handleBeforeUnload = () => {
    if (isEnabled()) {
      void setMenuBarStatus(EMPTY_DESKTOP_MENU_BAR_STATUS).catch(() => undefined);
    }
  };

  const unsubscribeSettings = subscribeClientSettings(syncWatching);
  const unsubscribeHydration = subscribeClientSettingsHydration(syncWatching);
  const unsubscribeOpenThread = bridge.onOpenThread?.(({ environmentId, threadId }) => {
    const threadRef = { environmentId, threadId };
    if (revealThreadPopout(threadRef)) return;
    void bridge.revealWindow().catch(() => undefined);
    const thread = registry.get(environmentThreadShells.quietThreadShellAtom(threadRef));
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: resolveThreadOpenRoute(threadRef, thread, false),
    });
  });
  window.addEventListener("beforeunload", handleBeforeUnload);

  syncWatching();

  return () => {
    disposed = true;
    publishGeneration += 1;
    clearSnoozeWake();
    stopWatching?.();
    stopWatching = null;
    unsubscribeSettings();
    unsubscribeHydration();
    unsubscribeOpenThread?.();
    window.removeEventListener("beforeunload", handleBeforeUnload);
  };
}
