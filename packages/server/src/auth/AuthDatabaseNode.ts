/**
 * Platform seam: Better Auth's database is a `node:sqlite` `DatabaseSync` on the server's SQLite
 * file (shared with the Effect client, WAL), and CIMD fetches use Better Auth's Node transport,
 * which resolves once, pins the address and refuses redirects.
 */
import { DatabaseSync } from "node:sqlite";

import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ServerConfig } from "@slack-mcp/core/config/ServerConfig";
import { AuthDatabase } from "@slack-mcp/core/auth/AuthDatabase";

export const AuthDatabaseNode = Layer.effect(
  AuthDatabase,
  Effect.gen(function* () {
    const filename = (yield* ServerConfig).server.database;
    const database = yield* Effect.acquireRelease(
      Effect.sync(() => new DatabaseSync(filename, { timeout: 5_000 })),
      (opened) => Effect.sync(() => opened.close()),
    );
    return AuthDatabase.of({ database, fetchClientMetadataResource });
  }),
);
