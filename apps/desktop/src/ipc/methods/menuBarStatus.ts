import { DesktopMenuBarStatusSnapshotSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopTray from "../../window/DesktopTray.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const setMenuBarStatus = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_MENU_BAR_STATUS_CHANNEL,
  payload: DesktopMenuBarStatusSnapshotSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.menuBarStatus.set")(function* (snapshot) {
    const tray = yield* DesktopTray.DesktopTray;
    yield* tray.updateStatus(snapshot);
  }),
});
