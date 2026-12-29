import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

export const stripGroupAndOtherWrite = Effect.fn("DeviceDirectory.stripGroupAndOtherWrite")(
  function* (fs: FileSystem.FileSystem, directory: string) {
    if ((yield* HostProcess.Platform) === "win32") return;
    const uid = yield* HostProcess.UserId;
    if (uid === undefined) return;
    const info = yield* fs.lstat(directory).pipe(Effect.option);
    if (
      Option.isSome(info) &&
      info.value.type === "Directory" &&
      Option.contains(info.value.uid, uid) &&
      (info.value.mode & 0o022) !== 0
    ) {
      yield* fs.chmod(directory, info.value.mode & 0o777 & ~0o022);
    }
  },
);

// The daemon checks every ancestor. mkdir mode leaves existing directories unchanged.
export const ensureDeviceDirectory = Effect.fn("DeviceDirectory.ensure")(function* (
  stateDir: string,
  directory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!path.normalize(directory).startsWith(path.join(stateDir, "device") + path.sep))
    return yield* PlatformError.badArgument({
      module: "DeviceDirectory",
      method: "ensure",
      description: "Invalid device state path",
    });
  const isWindows = (yield* HostProcess.Platform) === "win32";
  let current = stateDir;
  for (const part of path.relative(stateDir, directory).split(path.sep)) {
    current = path.join(current, part);
    yield* fs.makeDirectory(current, { recursive: true, mode: 0o700 });
    if (isWindows) continue;
    const info = yield* fs.lstat(current);
    if (info.type !== "Directory")
      return yield* PlatformError.badArgument({
        module: "DeviceDirectory",
        method: "ensure",
        description: "Expected a device state directory",
      });
    if ((info.mode & 0o777) !== 0o700) yield* fs.chmod(current, 0o700);
  }
});
