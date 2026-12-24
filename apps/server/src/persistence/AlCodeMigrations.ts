/**
 * AlCode's own migrations. They have their own ids and table so upstream's numbering stays free.
 */
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import WebhookThreadKeys from "./AlCodeMigrations/001_WebhookThreadKeys.ts";

type MigrationRow = { readonly id: number; readonly name: string };

const table = "alcode_sql_migrations";
const migrations = { "1_WebhookThreadKeys": WebhookThreadKeys };
const run = Migrator.make({});

// Earlier AlCode builds recorded WebhookThreadKeys as 182 and upstream's 182 as 183.
const isShippedAlCodeRow = ({ id, name }: MigrationRow) =>
  id === 182 && name === "WebhookThreadKeys";

/** The upstream history as startup's reconciliation leaves it. */
export function upstreamHistory(history: ReadonlyArray<MigrationRow>) {
  if (!history.some(isShippedAlCodeRow)) return history;
  return history
    .filter((row) => !isShippedAlCodeRow(row))
    .map((row) =>
      row.id === 183 && row.name === "WorkflowStepMessage" ? { id: 182, name: row.name } : row,
    );
}

export const reconcileAlCodeHistory = Effect.fn("reconcileAlCodeHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  // Look before the transaction: BEGIN IMMEDIATE would take a write lock on a current database.
  const shipped = yield* sql`
    SELECT 1 FROM effect_sql_migrations WHERE migration_id = 182 AND name = 'WebhookThreadKeys'
  `;
  if (shipped.length === 0) return;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      // The schema is already there, so only record it.
      yield* run({ table, loader: Migrator.fromRecord({ "1_WebhookThreadKeys": Effect.void }) });
      yield* sql`
        DELETE FROM effect_sql_migrations WHERE migration_id = 182 AND name = 'WebhookThreadKeys'
      `;
      yield* sql`
        UPDATE effect_sql_migrations SET migration_id = 182
        WHERE migration_id = 183 AND name = 'WorkflowStepMessage'
      `;
    }),
  );
});

export const alCodeMigrationsPending = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables =
    yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${table}`;
  if (tables.length === 0) return true;
  const recorded = yield* sql`SELECT migration_id FROM ${sql(table)}`;
  return recorded.length < Object.keys(migrations).length;
});

// The migrator creates its table first, which a read-only recheck of a current database must not do.
export const runAlCodeMigrations = Effect.gen(function* () {
  if (yield* alCodeMigrationsPending) {
    yield* run({ table, loader: Migrator.fromRecord(migrations) });
  }
});
