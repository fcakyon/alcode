import {
  buildDesktopMenuBarStatus,
  desktopMenuBarStatusEqual,
  EMPTY_DESKTOP_MENU_BAR_STATUS,
  isDesktopTrayEnabled,
} from "@t3tools/client-runtime/menu-bar-status";
import { projectKey } from "@t3tools/client-runtime/state/entities";
import { scratchProjectDefaultLabel } from "@t3tools/client-runtime/state/scratch-project-title";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import type { AnyRouter } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, mSource, onLocaleChange } from "gt-react";

import { isElectron } from "~/env";
import {
  getClientSettings,
  isClientSettingsHydrated,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "~/hooks/useSettings";
import type { MessageResolver } from "~/i18n/messages";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { environmentSummaries } from "~/state/presentation";
import { environmentProjects } from "~/state/projects";
import { environmentThreadShells } from "~/state/threads";
import { revealThreadPopout } from "~/threadPopoutStore";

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
  let resolve: MessageResolver = mSource;
  let lastSent: DesktopMenuBarStatusSnapshot | null = null;
  let lastBroadcastMode: boolean | null = null;
  let stopWatching: (() => void) | null = null;
  let cachedProjects: ReturnType<typeof environmentProjects.projectsAtom.read> | null = null;
  let cachedProjectsResolve: MessageResolver | null = null;
  let cachedProjectTitles = new Map<string, string>();
  let cachedIdentities: ReturnType<typeof environmentSummaries.identitiesAtom.read> | null = null;
  let cachedEnvLabels: Map<string, string> | null = null;

  const isEnabled = () =>
    isClientSettingsHydrated() && isDesktopTrayEnabled(getClientSettings(), platform);

  const getProjectTitles = () => {
    const projects = registry.get(environmentProjects.projectsAtom);
    if (projects !== cachedProjects || resolve !== cachedProjectsResolve) {
      cachedProjects = projects;
      cachedProjectsResolve = resolve;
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

  const publish = () => {
    scheduled = false;
    if (disposed || !isEnabled()) return;
    const { broadcastMode } = getClientSettings();
    lastBroadcastMode = broadcastMode;
    const threads = registry.get(environmentThreadShells.navigationThreadShellsAtom);
    const projectTitles = broadcastMode ? null : getProjectTitles();
    const envLabels = broadcastMode ? null : getEnvLabels();
    const snapshot = buildDesktopMenuBarStatus({
      threads,
      resolveProjectTitle: (environmentId, projectId) =>
        projectTitles?.get(projectKey({ environmentId, projectId })) ?? "",
      resolveEnvironmentLabel: (environmentId) => envLabels?.get(environmentId) ?? null,
      broadcastMode,
      now: DateTime.formatIso(DateTime.nowUnsafe()),
    });
    if (lastSent !== null && desktopMenuBarStatusEqual(lastSent, snapshot)) {
      return;
    }
    lastSent = snapshot;
    void setMenuBarStatus(snapshot).catch(() => undefined);
  };

  const schedulePublish = () => {
    if (disposed || scheduled || !isEnabled()) return;
    scheduled = true;
    queueMicrotask(publish);
  };

  const refreshMessages = () => {
    void getMessages().then((messages) => {
      if (disposed || stopWatching === null) return;
      resolve = messages;
      schedulePublish();
    });
  };

  const syncWatching = () => {
    if (disposed) return;
    if (!isEnabled()) {
      if (stopWatching !== null) {
        stopWatching();
        stopWatching = null;
      }
      lastSent = null;
      lastBroadcastMode = null;
      cachedProjects = null;
      cachedProjectsResolve = null;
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
        schedulePublish,
      );
      const unsubscribeEnvironments = registry.subscribe(
        environmentSummaries.identitiesAtom,
        schedulePublish,
      );
      const unsubscribeLocale = onLocaleChange(refreshMessages);
      stopWatching = () => {
        unsubscribeThreads();
        unsubscribeProjects();
        unsubscribeEnvironments();
        unsubscribeLocale();
      };
      refreshMessages();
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
    stopWatching?.();
    stopWatching = null;
    unsubscribeSettings();
    unsubscribeHydration();
    unsubscribeOpenThread?.();
    window.removeEventListener("beforeunload", handleBeforeUnload);
  };
}
