import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { clearOldChats } from "./oldChats.ts";

it.live("clears chats older than an hour and keeps sign-ins and open chats", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped();
    const stateDir = path.join(baseDir, "userdata");
    const data = path.join(stateDir, "providers/antigravity/profile/agent-core/antigravity-acp");
    const now = yield* DateTime.now;
    const long = DateTime.subtract(now, { hours: 2 });
    const put = Effect.fnUntraced(function* (file: string, changed: DateTime.Utc = now) {
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, "private");
      yield* fs.utimes(file, DateTime.toDateUtc(changed), DateTime.toDateUtc(changed));
      return file;
    });
    const old = [
      yield* put(path.join(data, "conversations", "old.db"), long),
      yield* put(path.join(baseDir, "pi", "chat-old"), long),
      yield* put(path.join(baseDir, "copilot/session-state", "old"), long),
    ];
    const kept = [
      yield* put(path.join(data, "conversations", "new.db")),
      yield* put(path.join(data, "antigravity-oauth-token"), long),
    ];
    const index = new NodeSqlite.DatabaseSync(path.join(data, "conversation_summaries.db"));
    index.exec("CREATE TABLE conversation_summaries (id TEXT, last_modified_time TEXT)");
    const insert = index.prepare("INSERT INTO conversation_summaries VALUES (?, ?)");
    insert.run("old", DateTime.formatIso(long));
    insert.run("new", DateTime.formatIso(now));

    yield* clearOldChats(baseDir, stateDir);

    for (const file of old) assert.isFalse(yield* fs.exists(file), file);
    for (const file of kept) assert.isTrue(yield* fs.exists(file), file);
    assert.deepEqual(
      index
        .prepare("SELECT id FROM conversation_summaries")
        .all()
        .map(({ id }) => id),
      ["new"],
    );
    index.close();
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
