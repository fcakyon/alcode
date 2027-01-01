import * as NodeSqlite from "node:sqlite";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { ANTIGRAVITY_DATA, ANTIGRAVITY_HOME } from "./chatOnly.ts";

const ANTIGRAVITY_CHAT_FOLDERS = ["annotations", "brain", "conversations", "implicit", "log"];

/**
 * Antigravity keeps a copy of every chat, and its title and first words in an index beside them. Copilot and Pi leave
 * one when a crash ends the chat. Nothing reads one again. The hour spares another AlCore on the same folder.
 */
export const clearOldChats = Effect.fn("AlCore.clearOldChats")(function* (
  baseDir: string,
  stateDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hourAgo = DateTime.subtract(yield* DateTime.now, { hours: 1 });
  const entries = (folder: string) =>
    fs.readDirectory(folder).pipe(
      Effect.map((names) => names.map((name) => path.join(folder, name))),
      Effect.orElseSucceed(() => []),
    );
  const clearEntry = Effect.fnUntraced(
    function* (entry: string) {
      const changed = Option.getOrUndefined((yield* fs.stat(entry)).mtime);
      if (changed !== undefined && changed.getTime() < hourAgo.epochMilliseconds) {
        yield* fs.remove(entry, { recursive: true, force: true });
      }
    },
    Effect.ignoreCause({ log: true }),
  );
  const clear = (folder: string) =>
    Effect.flatMap(entries(folder), Effect.forEach(clearEntry, { discard: true }));

  yield* clear(path.join(baseDir, "copilot", "session-state"));
  yield* clear(path.join(baseDir, "pi"));
  for (const profile of yield* entries(path.join(stateDir, "providers", "antigravity"))) {
    const data = path.join(profile, ANTIGRAVITY_HOME, ANTIGRAVITY_DATA);
    for (const folder of ANTIGRAVITY_CHAT_FOLDERS) yield* clear(path.join(data, folder));
    const index = path.join(data, "conversation_summaries.db");
    if (!(yield* fs.exists(index))) continue;
    yield* Effect.sync(() => {
      const database = new NodeSqlite.DatabaseSync(index, { timeout: 1000 });
      try {
        const { changes } = database
          .prepare(
            "DELETE FROM conversation_summaries WHERE julianday(last_modified_time) < julianday(?)",
          )
          .run(DateTime.formatIso(hourAgo));
        // A deleted row stays readable in the file until this.
        if (changes > 0) database.exec("VACUUM");
      } finally {
        database.close();
      }
    }).pipe(Effect.ignoreCause({ log: true }));
  }
});
