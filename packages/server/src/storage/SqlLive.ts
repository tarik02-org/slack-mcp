/** The SQLite file of `server.database`, migrated. Better Auth opens the same file through Kysely (WAL). */
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import * as SqliteMigrator from "@effect/sql-sqlite-node/SqliteMigrator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config/ServerConfig.ts";
import webhooks from "./migrations/0001_webhooks.ts";
import subscriptions from "./migrations/0002_subscriptions.ts";
import hosted from "./migrations/0003_hosted.ts";

const SqliteLive = Layer.unwrap(
  Effect.gen(function* () {
    const filename = (yield* ServerConfig).server.database;
    if (filename !== ":memory:") {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(path.dirname(filename), { recursive: true });
    }
    return SqliteClient.layer({ filename });
  }),
);

const MigrationsLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // One connection: the pragma holds for every later query. It must precede the migrator's transaction.
    yield* sql`PRAGMA foreign_keys = ON`;
    yield* SqliteMigrator.run({
      loader: SqliteMigrator.fromRecord({
        "0001_webhooks": webhooks,
        "0002_subscriptions": subscriptions,
        "0003_hosted": hosted,
      }),
    });
  }),
);

export const SqlLive = MigrationsLive.pipe(Layer.provideMerge(SqliteLive));
