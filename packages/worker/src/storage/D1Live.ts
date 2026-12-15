/**
 * Storage on D1: the Effect SQL client, `SqlAtomic` as one atomic batch, and the schema migrations.
 * D1 has no interactive transactions, so migrations run statement by statement, each recorded once
 * it succeeds, in the table Effect's migrator uses (`effect_sql_migrations`).
 */
import type { D1Database } from "@cloudflare/workers-types";
import * as D1Client from "@effect/sql-d1/D1Client";
import { migrations } from "@slack-mcp/core/storage/migrations";
import { SqlAtomic } from "@slack-mcp/core/storage/SqlAtomic";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

const migrate = Effect.gen(function* () {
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

const SqlAtomicD1 = Layer.effect(
  SqlAtomic,
  Effect.map(Effect.service(D1Client.D1Client), (d1) => SqlAtomic.of({ run: (statements) => d1.batch(statements) })),
);

export const D1Live = (db: D1Database) =>
  Layer.mergeAll(SqlAtomicD1, Layer.effectDiscard(migrate)).pipe(Layer.provideMerge(D1Client.layer({ db })));
