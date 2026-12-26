import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopMenuBarStatusSnapshot } from "@t3tools/contracts/ipc";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import { m } from "../i18n/messages.ts";
import {
  MAC_MENU_BAR_POPOVER_MAX_HEIGHT,
  MAC_MENU_BAR_POPOVER_ORIGIN,
  MAC_MENU_BAR_POPOVER_WIDTH,
  renderMacMenuBarPopoverHtml,
  resolvePopoverBounds,
  type PopoverRect,
} from "./desktopTrayPresentation.ts";

const INITIAL_POPOVER_HEIGHT = 220;
const MIN_POPOVER_HEIGHT = 120;
// Prevents the tray click immediately following a blur-close from reopening the panel.
const REOPEN_DEBOUNCE_MS = 180;

const decodeEnvironmentId = Schema.decodeUnknownOption(EnvironmentId);
const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export interface MacMenuBarPopoverOptions {
  readonly createWindow: (
    options: Electron.BrowserWindowConstructorOptions,
  ) => Promise<Electron.BrowserWindow>;
  readonly getDisplayName: () => string;
  readonly getSnapshot: () => DesktopMenuBarStatusSnapshot;
  readonly isDarkMenuBar: () => boolean;
  readonly getTrayBounds: () => PopoverRect | null;
  readonly now: () => number;
  readonly onOpenThread: (target: ScopedThreadRef) => void;
  readonly onActivate: () => void;
  readonly onOpenSettings: () => void;
  readonly onQuit: () => void;
  readonly onWarning?: (message: string, cause: unknown) => void;
}

export interface MacMenuBarPopoverController {
  readonly toggle: () => void;
  readonly refresh: () => void;
  readonly close: () => void;
}

function clampPopoverHeight(height: number): number {
  return Math.max(MIN_POPOVER_HEIGHT, Math.min(Math.ceil(height), MAC_MENU_BAR_POPOVER_MAX_HEIGHT));
}

function positionPopoverWindow(
  win: Electron.BrowserWindow,
  trayBounds: PopoverRect | null,
  height: number,
): void {
  const display =
    trayBounds !== null && trayBounds.width > 0 && trayBounds.height > 0
      ? Electron.screen.getDisplayNearestPoint({
          x: Math.round(trayBounds.x + trayBounds.width / 2),
          y: Math.round(trayBounds.y + trayBounds.height / 2),
        })
      : Electron.screen.getPrimaryDisplay();
  const bounds = resolvePopoverBounds(trayBounds, display.workArea, {
    width: MAC_MENU_BAR_POPOVER_WIDTH,
    height,
  });
  win.setBounds(bounds);
}

export function createMacMenuBarPopover(
  options: MacMenuBarPopoverOptions,
): MacMenuBarPopoverController {
  let activeWindow: Electron.BrowserWindow | null = null;
  let currentHeight = INITIAL_POPOVER_HEIGHT;
  let lastHtml: string | null = null;
  let positionedHeight: number | null = null;
  let opening = false;
  let openGeneration = 0;
  let loadGeneration = 0;
  let lastClosedAt = 0;

  const close = () => {
    openGeneration += 1;
    loadGeneration += 1;
    opening = false;
    lastHtml = null;
    positionedHeight = null;
    const previous = activeWindow;
    activeWindow = null;
    if (previous !== null) {
      lastClosedAt = options.now();
      if (!previous.isDestroyed()) {
        previous.destroy();
      }
    }
  };

  const renderHtml = () =>
    renderMacMenuBarPopoverHtml(
      {
        displayName: options.getDisplayName(),
        darkMenuBar: options.isDarkMenuBar(),
        snapshot: options.getSnapshot(),
      },
      m,
    );

  const loadContent = (win: Electron.BrowserWindow) => {
    if (win.isDestroyed()) return;
    const html = renderHtml();
    if (html === lastHtml) return;
    lastHtml = html;
    const loadId = (loadGeneration += 1);
    const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    void win.loadURL(url).catch((cause) => {
      if (loadId !== loadGeneration || win !== activeWindow) return;
      if ((cause as { errno?: unknown } | null)?.errno === -3) return;
      options.onWarning?.("failed to load the menu bar popover", cause);
      close();
    });
  };

  const handleNavigation = (event: Electron.Event, url: string) => {
    event.preventDefault();
    const target = URL.parse(url);
    if (target?.origin !== MAC_MENU_BAR_POPOVER_ORIGIN) return;
    switch (target.pathname) {
      case "/activate":
        close();
        options.onActivate();
        return;
      case "/settings":
        close();
        options.onOpenSettings();
        return;
      case "/quit":
        close();
        options.onQuit();
        return;
      case "/open": {
        const environmentId = decodeEnvironmentId(target.searchParams.get("environmentId"));
        const threadId = decodeThreadId(target.searchParams.get("threadId"));
        if (Option.isNone(environmentId) || Option.isNone(threadId)) return;
        close();
        options.onOpenThread({
          environmentId: environmentId.value,
          threadId: threadId.value,
        });
        return;
      }
      default:
        return;
    }
  };

  const open = () => {
    if (activeWindow !== null || opening) return;
    opening = true;
    const generation = (openGeneration += 1);
    currentHeight = INITIAL_POPOVER_HEIGHT;
    lastHtml = null;
    positionedHeight = null;

    void options
      .createWindow({
        width: MAC_MENU_BAR_POPOVER_WIDTH,
        height: INITIAL_POPOVER_HEIGHT,
        useContentSize: true,
        show: false,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        roundedCorners: true,
        hasShadow: true,
        vibrancy: "popover",
        visualEffectState: "active",
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
          enablePreferredSizeMode: true,
          backgroundThrottling: true,
        },
      })
      .then((win) => {
        if (generation !== openGeneration) {
          if (!win.isDestroyed()) win.destroy();
          return;
        }
        opening = false;
        if (win.isDestroyed()) return;
        activeWindow = win;
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        win.setAlwaysOnTop(true, "pop-up-menu");
        win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        win.webContents.on("will-navigate", handleNavigation);
        win.webContents.on("before-input-event", (_, input) => {
          if (input.key === "Escape") close();
        });
        win.webContents.on("preferred-size-changed", (_, size) => {
          if (win !== activeWindow || win.isDestroyed()) return;
          const nextHeight = clampPopoverHeight(size.height);
          if (nextHeight !== currentHeight || positionedHeight === null) {
            currentHeight = nextHeight;
            positionedHeight = nextHeight;
            positionPopoverWindow(win, options.getTrayBounds(), currentHeight);
          }
        });
        win.once("blur", () => {
          if (win === activeWindow) close();
        });
        win.once("closed", () => {
          if (win === activeWindow) {
            activeWindow = null;
            lastHtml = null;
            positionedHeight = null;
            lastClosedAt = options.now();
          }
        });
        win.once("ready-to-show", () => {
          if (win !== activeWindow || win.isDestroyed()) return;
          if (positionedHeight !== currentHeight) {
            positionedHeight = currentHeight;
            positionPopoverWindow(win, options.getTrayBounds(), currentHeight);
          }
          win.show();
        });
        loadContent(win);
      })
      .catch((cause) => {
        if (generation === openGeneration) {
          opening = false;
        }
        options.onWarning?.("failed to create the menu bar popover", cause);
      });
  };

  return {
    toggle: () => {
      if (activeWindow !== null || opening) {
        close();
        return;
      }
      if (options.now() - lastClosedAt < REOPEN_DEBOUNCE_MS) return;
      open();
    },
    refresh: () => {
      if (activeWindow === null || activeWindow.isDestroyed()) return;
      loadContent(activeWindow);
    },
    close,
  };
}
