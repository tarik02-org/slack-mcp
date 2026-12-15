import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE subscription (
      id TEXT PRIMARY KEY NOT NULL,
      owner TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('Passthrough', 'Hosted')),
      app_id TEXT NOT NULL,
      team_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      target TEXT NOT NULL,
      filters TEXT NOT NULL,
      sinks TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Active', 'Ended')),
      ended_reason TEXT,
      lifetime_ms INTEGER,
      expires_at INTEGER,
      memory TEXT NOT NULL DEFAULT '[]',
      read_cursor INTEGER NOT NULL DEFAULT 0,
      next_seq INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    )`;
  yield* sql`CREATE INDEX subscription_app ON subscription (app_id, team_id, status)`;
  yield* sql`CREATE INDEX subscription_owner ON subscription (owner)`;
  yield* sql`
    CREATE TABLE inbox_event (
      subscription_id TEXT NOT NULL REFERENCES subscription (id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      event TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      PRIMARY KEY (subscription_id, seq)
    )`;
  yield* sql`CREATE INDEX inbox_event_age ON inbox_event (received_at)`;
  yield* sql`
    CREATE TABLE processed_event (
      event_id TEXT PRIMARY KEY NOT NULL,
      received_at INTEGER NOT NULL
    )`;
});
