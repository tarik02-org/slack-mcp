/**
 * The schema migrations for databases without transactions (D1): each migration runs statement by
 * statement and is recorded once it succeeds, in the table Effect's migrator uses
 * (`effect_sql_migrations`), so the history stays compatible.
 */
import { migrations } from "@slack-mcp/core/storage/migrations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

export const migrate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS effect_sql_migrations (
    migration_id integer PRIMARY KEY NOT NULL,
    created_at datetime NOT NULL DEFAULT current_timestamp,
    name VARCHAR(255) NOT NULL
  )`;
  const [row] = yield* sql`SELECT MAX(migration_id) AS latest FROM effect_sql_migrations`;
  const latest = Number(row?.["latest"] ?? 0);
  for (const [key, migration] of Object.entries(migrations).toSorted(([a], [b]) => a.localeCompare(b))) {
    const separator = key.indexOf("_");
    const id = Number(key.slice(0, separator));
    if (id <= latest) {
      continue;
    }
    yield* migration;
    yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${key.slice(separator + 1)})`;
    yield* Effect.logInfo("migration applied").pipe(Effect.annotateLogs({ migration: key }));
  }
});

export const MigrationsLive = Layer.effectDiscard(migrate);
