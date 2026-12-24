import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { runServicePreflight } from "../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import WebhookThreadKeys from "./AlCodeMigrations/001_WebhookThreadKeys.ts";
import { databaseMigrationHead } from "./databaseMigrationHead.ts";
import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";
import WorkflowStepMessage from "./Migrations/182_WorkflowStepMessage.ts";

// What earlier AlCode builds, and upstream, recorded after 181.
const shipped = {
  "head 181": {},
  "AlCode 182": { "182_WebhookThreadKeys": WebhookThreadKeys },
  "AlCode 183": {
    "182_WebhookThreadKeys": WebhookThreadKeys,
    "183_WorkflowStepMessage": WorkflowStepMessage,
  },
  "upstream 182": { "182_WorkflowStepMessage": WorkflowStepMessage },
};

it.layer(NodeServices.layer)("AlCode migrations", (it) => {
  it.effect.each(Object.keys(shipped) as Array<keyof typeof shipped>)(
    "upgrades a database at %s",
    (state) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const databasePath = path.join(
          yield* fs.makeTempDirectoryScoped({ prefix: "alcode-migrations-" }),
          "statev2.sqlite",
        );
        const hasWebhooks = "182_WebhookThreadKeys" in shipped[state];
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: 181 });
          yield* Migrator.make({})({ loader: Migrator.fromRecord(shipped[state]) });
          if (hasWebhooks) {
            yield* sql`PRAGMA foreign_keys = OFF`;
            yield* sql`
              INSERT INTO scheduled_task_webhook_threads
              VALUES ('task', 'key', 'thread', '2026-12-01')
            `;
          }

          // A service update reads the history before startup reconciles it.
          assert.strictEqual(
            runServicePreflight({ databasePath, launcherProtocol: SERVICE_LAUNCHER_PROTOCOL })
              .status,
            "ready",
          );
          assert.strictEqual(databaseMigrationHead(databasePath), BUILD_MIGRATION_HEAD);

          yield* runMigrations();
          assert.deepStrictEqual(yield* runMigrations(), []);
          const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
            SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
          `;
          assert.deepStrictEqual(
            history.map((row) => [row.migration_id, row.name] as const),
            migrationManifest,
          );
          assert.deepStrictEqual(yield* sql`SELECT migration_id, name FROM alcode_sql_migrations`, [
            { migration_id: 1, name: "WebhookThreadKeys" },
          ]);
          assert.strictEqual(
            (yield* sql`SELECT * FROM scheduled_task_webhook_threads`).length,
            hasWebhooks ? 1 : 0,
          );
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));
      }),
  );
});
