import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Hosted sign-in. Better Auth creates and migrates its own tables in the same file. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE slack_installation (
      app_id TEXT NOT NULL,
      team_id TEXT NOT NULL,
      slack_user_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      enterprise_id TEXT,
      scopes TEXT NOT NULL,
      token TEXT NOT NULL,
      refresh_token TEXT,
      expires_at INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (app_id, team_id, slack_user_id)
    )`;
  yield* sql`CREATE INDEX slack_installation_user ON slack_installation (user_id, updated_at)`;
  yield* sql`
    CREATE TABLE slack_oauth_state (
      state_hash TEXT PRIMARY KEY NOT NULL,
      app_id TEXT NOT NULL,
      continuation TEXT,
      expires_at INTEGER NOT NULL
    )`;
});
