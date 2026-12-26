import * as NodeOS from "node:os";

import {
  desktopMenuBarStatusEqual,
  EMPTY_DESKTOP_MENU_BAR_STATUS,
  isDesktopTrayEnabled,
} from "@t3tools/client-runtime/menu-bar-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  buildTrayMenuTemplate,
  formatCountSummary,
  formatMacMenuBarTitle,
  formatTrayToolTip,
} from "./desktopTrayPresentation.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { createMacMenuBarIcon } from "./macMenuBarIcon.ts";

// Stable UUID lets macOS persist NSStatusItem.autosaveName so Barbee keeps placement across relaunches.
const MAC_MENU_BAR_TRAY_GUID = "6f3e4b2a-9c71-4e8d-b513-2a7c8d9e10f4";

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
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const configureMutex = yield* Semaphore.make(1);
  const isMac = environment.platform === "darwin";
  const [darwinMajor = 0, darwinMinor = 0] = isMac
    ? NodeOS.release().split(".").map(Number)
    : [0, 0];
  const useMacSublabel = isMac && (darwinMajor > 23 || (darwinMajor === 23 && darwinMinor >= 4));
  let enabled: boolean | null = null;
  let tray: Electron.Tray | null = null;
  let currentSnapshot: DesktopMenuBarStatusSnapshot = EMPTY_DESKTOP_MENU_BAR_STATUS;
  let lastTitle: string | null = null;
  let lastToolTip: string | null = null;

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

  const renderTray = () => {
    if (tray === null) return;
    if (isMac) {
      const title = formatMacMenuBarTitle(currentSnapshot, m);
      if (title !== lastTitle) {
        tray.setTitle(title, { fontType: "monospacedDigit" });
        lastTitle = title;
      }
    }
    const summaryParts = formatCountSummary(currentSnapshot, m);
    const toolTip = formatTrayToolTip(environment.displayName, currentSnapshot, m, summaryParts);
    if (toolTip !== lastToolTip) {
      tray.setToolTip(toolTip);
      lastToolTip = toolTip;
    }
    const template = buildTrayMenuTemplate(
      {
        displayName: environment.displayName,
        platform: environment.platform,
        useMacSublabel,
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

  const applySnapshot = (snapshot: DesktopMenuBarStatusSnapshot) =>
    Effect.suspend(() => {
      if (enabled === false || desktopMenuBarStatusEqual(currentSnapshot, snapshot)) {
        return Effect.void;
      }
      currentSnapshot = snapshot;
      return Effect.sync(renderTray).pipe(
        Effect.catchCause((cause) => logWarning("failed to update the tray status", { cause })),
      );
    });

  const unsubscribeLocaleChange = onLocaleChange(() => {
    if (tray === null) return;
    try {
      lastTitle = null;
      lastToolTip = null;
      renderTray();
    } catch (error) {
      void runPromise(logWarning("failed to refresh the tray menu for locale change", { error }));
    }
  });

  if (isMac) {
    yield* electronApp.on("window-all-closed", () => {
      void runPromise(applySnapshot(EMPTY_DESKTOP_MENU_BAR_STATUS));
    });
  }

  const destroyTray = Effect.sync(() => {
    const previous = tray;
    tray = null;
    currentSnapshot = EMPTY_DESKTOP_MENU_BAR_STATUS;
    lastTitle = null;
    lastToolTip = null;
    previous?.destroy();
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
    }).pipe(Effect.andThen(Ref.set(state.closeToTray, false)), Effect.andThen(destroyTray)),
  );

  const isEnabled = (settings: TrayToggleSettings) =>
    isDesktopTrayEnabled(settings, environment.platform);

  const applyEnabled = Effect.gen(function* () {
    enabled = true;
    if (tray !== null) return;
    let created: Electron.Tray;
    if (isMac) {
      created = yield* Effect.sync(
        () => new Electron.Tray(createMacMenuBarIcon(), MAC_MENU_BAR_TRAY_GUID),
      );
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
    lastTitle = null;
    lastToolTip = null;
    renderTray();
    if (!isMac) {
      tray.on("click", activate);
      yield* Ref.set(state.closeToTray, true);
    }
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
