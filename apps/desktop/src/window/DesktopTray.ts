import {
  desktopMenuBarStatusEqual,
  EMPTY_DESKTOP_MENU_BAR_STATUS,
  isDesktopTrayEnabled,
} from "@t3tools/client-runtime/menu-bar-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  buildMacQuickMenuTemplate,
  buildTrayMenuTemplate,
  formatCountSummary,
  formatMacMenuBarTitle,
  formatTrayToolTip,
  resolveMacMenuBarIconState,
} from "./desktopTrayPresentation.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { getMacMenuBarIconFrames } from "./macMenuBarIcon.ts";
import { createMacMenuBarPopover } from "./MacMenuBarPopover.ts";

// Stable UUID lets macOS persist NSStatusItem.autosaveName so Barbee keeps placement across relaunches.
const MAC_MENU_BAR_TRAY_GUID = "6f3e4b2a-9c71-4e8d-b513-2a7c8d9e10f4";
const RUNNING_ICON_INTERVAL = Duration.millis(550);
const ATTENTION_ICON_INTERVAL = Duration.millis(650);

type TrayToggleSettings = Pick<ClientSettings, "keepRunningInTray" | "macMenuBarStatusEnabled">;

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (settings: TrayToggleSettings) => Effect.Effect<void>;
    readonly updateStatus: (snapshot: DesktopMenuBarStatusSnapshot) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const { logWarning } = makeComponentLogger("desktop-tray");

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const clock = yield* Clock.Clock;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const configureMutex = yield* Semaphore.make(1);
  const iconAnimation = yield* FiberHandle.make<void>();
  const isMac = environment.platform === "darwin";
  let enabled: boolean | null = null;
  let tray: Electron.Tray | null = null;
  let currentSnapshot: DesktopMenuBarStatusSnapshot = EMPTY_DESKTOP_MENU_BAR_STATUS;
  let darkPopoverTheme = isMac ? yield* electronTheme.shouldUseDarkColors : true;
  let darkOsMenuBar = isMac
    ? Electron.systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark"
    : true;
  let suspended = false;
  let locked = false;
  let lastTitle: string | null = null;
  let lastToolTip: string | null = null;
  let lastFrames: ReadonlyArray<Electron.NativeImage> | null = null;
  let animatingFrames: ReadonlyArray<Electron.NativeImage> | null = null;
  let currentFrameIndex = 0;

  const activate = () => {
    void runPromise(
      desktopWindow.activate.pipe(
        Effect.catchCause((cause) => logWarning("failed to focus the desktop window", { cause })),
      ),
    );
  };

  const openThread = (target: ScopedThreadRef) => {
    void runPromise(
      desktopWindow
        .openThread(target)
        .pipe(
          Effect.catchCause((cause) =>
            logWarning("failed to open thread from the tray menu", { cause }),
          ),
        ),
    );
  };

  const openSettings = () => {
    void runPromise(
      desktopWindow
        .dispatchMenuAction("open-settings")
        .pipe(
          Effect.catchCause((cause) =>
            logWarning("failed to open settings from the tray menu", { cause }),
          ),
        ),
    );
  };

  const quit = () => {
    void runPromise(electronApp.quit);
  };

  const popover = isMac
    ? createMacMenuBarPopover({
        createWindow: (options) => runPromise(electronWindow.create(options, { auxiliary: true })),
        getDisplayName: () => environment.displayName,
        getSnapshot: () => currentSnapshot,
        isDarkMenuBar: () => darkPopoverTheme,
        getTrayBounds: () => (tray !== null && !tray.isDestroyed() ? tray.getBounds() : null),
        now: () => clock.currentTimeMillisUnsafe(),
        onOpenThread: openThread,
        onActivate: activate,
        onOpenSettings: openSettings,
        onQuit: quit,
        onWarning: (message, cause) => {
          void runPromise(logWarning(message, { cause }));
        },
      })
    : null;

  const syncMacTrayIcon = Effect.suspend(() => {
    if (!isMac || tray === null || tray.isDestroyed()) {
      animatingFrames = null;
      currentFrameIndex = 0;
      return FiberHandle.clear(iconAnimation);
    }
    const iconState = resolveMacMenuBarIconState(currentSnapshot);
    const frames = getMacMenuBarIconFrames(iconState, darkOsMenuBar);
    const firstFrame = frames[0];
    if (firstFrame === undefined) {
      animatingFrames = null;
      currentFrameIndex = 0;
      return FiberHandle.clear(iconAnimation);
    }
    if (frames !== lastFrames) {
      lastFrames = frames;
      currentFrameIndex = 0;
      tray.setImage(firstFrame);
    }
    const prefersReducedMotion =
      Electron.systemPreferences.getAnimationSettings().prefersReducedMotion;
    if (frames.length <= 1 || suspended || locked || prefersReducedMotion) {
      if (currentFrameIndex !== 0) {
        currentFrameIndex = 0;
        tray.setImage(firstFrame);
      }
      animatingFrames = null;
      return FiberHandle.clear(iconAnimation);
    }
    if (frames === animatingFrames) {
      return Effect.void;
    }
    animatingFrames = frames;
    const interval = iconState === "running" ? RUNNING_ICON_INTERVAL : ATTENTION_ICON_INTERVAL;
    const advanceFrame = Effect.sync(() => {
      if (tray === null || tray.isDestroyed()) return;
      currentFrameIndex = (currentFrameIndex + 1) % frames.length;
      const nextFrame = frames[currentFrameIndex];
      if (nextFrame !== undefined) {
        tray.setImage(nextFrame);
      }
    }).pipe(
      Effect.catchCause((cause) => logWarning("failed to animate the menu bar icon", { cause })),
    );
    return FiberHandle.run(
      iconAnimation,
      Effect.sleep(interval).pipe(Effect.andThen(advanceFrame), Effect.forever),
    );
  }).pipe(
    Effect.catchCause((cause) => logWarning("failed to update the menu bar icon", { cause })),
  );

  const renderTrayMeta = () => {
    if (tray === null || tray.isDestroyed()) return;
    const summaryParts = formatCountSummary(currentSnapshot, m);
    const toolTip = formatTrayToolTip(environment.displayName, currentSnapshot, m, summaryParts);
    if (toolTip !== lastToolTip) {
      tray.setToolTip(toolTip);
      lastToolTip = toolTip;
    }
    if (isMac) {
      const title = formatMacMenuBarTitle(currentSnapshot, m);
      if (title !== lastTitle) {
        tray.setTitle(title, { fontType: "monospacedDigit" });
        lastTitle = title;
      }
      popover?.refresh();
      return;
    }
    const template = buildTrayMenuTemplate(
      {
        displayName: environment.displayName,
        platform: environment.platform,
        snapshot: currentSnapshot,
        summaryParts,
        onOpenThread: openThread,
        onActivate: activate,
        onOpenSettings: openSettings,
        onQuit: quit,
      },
      m,
    );
    tray.setContextMenu(Electron.Menu.buildFromTemplate(template));
  };

  const renderTray = Effect.sync(renderTrayMeta).pipe(
    Effect.andThen(isMac ? syncMacTrayIcon : Effect.void),
    Effect.catchCause((cause) => logWarning("failed to update the tray status", { cause })),
  );

  const applySnapshot = (snapshot: DesktopMenuBarStatusSnapshot) =>
    Effect.suspend(() => {
      if (enabled === false || desktopMenuBarStatusEqual(currentSnapshot, snapshot)) {
        return Effect.void;
      }
      currentSnapshot = snapshot;
      return renderTray;
    });

  const unsubscribeLocaleChange = onLocaleChange(() => {
    if (tray === null) return;
    try {
      lastTitle = null;
      lastToolTip = null;
      renderTrayMeta();
    } catch (error) {
      void runPromise(logWarning("failed to refresh the tray menu for locale change", { error }));
    }
  });

  let osAppearanceSubscriptionId: number | null = null;
  if (isMac) {
    const syncPowerPause = () => {
      void runPromise(syncMacTrayIcon);
    };
    yield* powerMonitor.onSimpleEvent("suspend", () => {
      suspended = true;
      syncPowerPause();
    });
    yield* powerMonitor.onSimpleEvent("resume", () => {
      suspended = false;
      syncPowerPause();
    });
    yield* powerMonitor.onSimpleEvent("lock-screen", () => {
      locked = true;
      syncPowerPause();
    });
    yield* powerMonitor.onSimpleEvent("unlock-screen", () => {
      locked = false;
      syncPowerPause();
    });
    osAppearanceSubscriptionId = Electron.systemPreferences.subscribeNotification(
      "AppleInterfaceThemeChangedNotification",
      () => {
        const nextDark =
          Electron.systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark";
        if (nextDark === darkOsMenuBar) return;
        darkOsMenuBar = nextDark;
        void runPromise(syncMacTrayIcon);
      },
    );
    yield* electronTheme.onUpdated(() => {
      void runPromise(
        electronTheme.shouldUseDarkColors.pipe(
          Effect.flatMap((nextDark) => {
            if (nextDark === darkPopoverTheme) return Effect.void;
            darkPopoverTheme = nextDark;
            popover?.refresh();
            return Effect.void;
          }),
          Effect.catchCause((cause) =>
            logWarning("failed to refresh the menu bar theme", { cause }),
          ),
        ),
      );
    });
    yield* electronApp.on("window-all-closed", () => {
      void runPromise(applySnapshot(EMPTY_DESKTOP_MENU_BAR_STATUS));
    });
  }

  // Clear tray state and destroy it before awaiting fiber interruption so racing callbacks cannot restart animation.
  const destroyTray = Effect.sync(() => {
    popover?.close();
    const previous = tray;
    tray = null;
    currentSnapshot = EMPTY_DESKTOP_MENU_BAR_STATUS;
    lastTitle = null;
    lastToolTip = null;
    lastFrames = null;
    animatingFrames = null;
    currentFrameIndex = 0;
    previous?.destroy();
  }).pipe(Effect.andThen(FiberHandle.clear(iconAnimation)));

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
      if (osAppearanceSubscriptionId !== null) {
        Electron.systemPreferences.unsubscribeNotification(osAppearanceSubscriptionId);
        osAppearanceSubscriptionId = null;
      }
    }).pipe(Effect.andThen(Ref.set(state.closeToTray, false)), Effect.andThen(destroyTray)),
  );

  const isEnabled = (settings: TrayToggleSettings) =>
    isDesktopTrayEnabled(settings, environment.platform);

  const applyEnabled = Effect.gen(function* () {
    enabled = true;
    if (tray !== null) return;
    let created: Electron.Tray;
    if (isMac) {
      const idleFrames = getMacMenuBarIconFrames("idle", darkOsMenuBar);
      const idleImage = idleFrames[0];
      if (idleImage === undefined) {
        yield* logWarning("no macOS menu bar icon image is available");
        return;
      }
      lastFrames = idleFrames;
      created = yield* Effect.sync(() => new Electron.Tray(idleImage, MAC_MENU_BAR_TRAY_GUID));
    } else {
      const iconPaths = yield* assets.iconPaths;
      const nonMacTray = yield* Effect.sync(() => {
        // Tray icons need a real image. A missing or undecodable asset leaves the
        // feature off so window close keeps its normal quit behavior.
        if (environment.platform === "win32") {
          const icoPath = Option.getOrNull(iconPaths.ico);
          return icoPath === null ? null : new Electron.Tray(icoPath);
        }
        const pngPath = Option.getOrNull(iconPaths.png);
        if (pngPath === null) return null;
        const image = Electron.nativeImage
          .createFromPath(pngPath)
          .resize({ width: 32, height: 32 });
        return image.isEmpty() ? null : new Electron.Tray(image);
      });
      if (nonMacTray === null) {
        yield* logWarning("no tray icon image is available; close to tray stays off");
        return;
      }
      created = nonMacTray;
    }
    tray = created;
    if (isMac) {
      // macOS suppresses click events if setContextMenu is installed on the tray.
      tray.on("click", () => {
        popover?.toggle();
      });
      tray.on("right-click", () => {
        popover?.close();
        if (tray === null || tray.isDestroyed()) return;
        const menu = Electron.Menu.buildFromTemplate(
          buildMacQuickMenuTemplate(
            {
              displayName: environment.displayName,
              onActivate: activate,
              onOpenSettings: openSettings,
              onQuit: quit,
            },
            m,
          ),
        );
        tray.popUpContextMenu(menu);
      });
    } else {
      tray.on("click", activate);
      yield* Ref.set(state.closeToTray, true);
    }
    yield* renderTray;
  }).pipe(
    Effect.catchCause((cause) =>
      Ref.set(state.closeToTray, false).pipe(
        Effect.andThen(
          destroyTray.pipe(
            Effect.catchCause((cleanupCause) =>
              logWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(logWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  const applyDisabled = Effect.gen(function* () {
    enabled = false;
    if (tray === null) {
      currentSnapshot = EMPTY_DESKTOP_MENU_BAR_STATUS;
      return;
    }
    yield* Ref.set(state.closeToTray, false);
    yield* destroyTray;
    if (isMac) return;
    const mainWindow = yield* electronWindow.currentMainOrFirst;
    if (
      Option.isSome(mainWindow) &&
      !mainWindow.value.isDestroyed() &&
      !mainWindow.value.isVisible()
    ) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to reveal the hidden desktop window", { cause }),
        ),
      );
    }
  });

  return DesktopTray.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) =>
        isEnabled(Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS))
          ? applyEnabled
          : applyDisabled,
      ),
      // Covers the read too, so a toggle made meanwhile is applied after it, not overwritten.
      configureMutex.withPermits(1),
      Effect.catch((error) =>
        logWarning("could not read client settings for the tray toggle", {
          message: error.message,
        }),
      ),
      Effect.withSpan("desktop.tray.initialize"),
    ),
    configure: Effect.fn("desktop.tray.configure")(function* (settings) {
      yield* configureMutex
        .withPermits(1)(isEnabled(settings) ? applyEnabled : applyDisabled)
        .pipe(
          Effect.catchCause((cause) => logWarning("failed to update the system tray", { cause })),
        );
    }),
    updateStatus: Effect.fn("desktop.tray.updateStatus")(function* (snapshot) {
      yield* applySnapshot(snapshot);
    }),
  });
});

export const layer = Layer.effect(DesktopTray, make);
