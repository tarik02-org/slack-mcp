import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE webhook (
      id TEXT PRIMARY KEY NOT NULL,
      owner TEXT NOT NULL,
      url TEXT NOT NULL,
      format TEXT NOT NULL CHECK (format IN ('StandardWebhooks', 'GitHub')),
      secret TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    )`;
  yield* sql`CREATE INDEX webhook_owner ON webhook (owner)`;
  yield* sql`
    CREATE TABLE webhook_secret_claim (
      nonce_hash TEXT PRIMARY KEY NOT NULL,
      webhook_id TEXT NOT NULL REFERENCES webhook (id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    )`;
  yield* sql`
    CREATE TABLE webhook_delivery (
      id TEXT PRIMARY KEY NOT NULL,
      webhook_id TEXT NOT NULL REFERENCES webhook (id) ON DELETE CASCADE,
      event_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Pending', 'Succeeded', 'Dead')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      created_at INTEGER NOT NULL,
      UNIQUE (webhook_id, event_id)
    )`;
  yield* sql`CREATE INDEX webhook_delivery_due ON webhook_delivery (status, next_attempt_at)`;
  yield* sql`
    CREATE TABLE webhook_attempt (
      delivery_id TEXT NOT NULL REFERENCES webhook_delivery (id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL,
      at INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      status INTEGER,
      duration_ms INTEGER NOT NULL,
      PRIMARY KEY (delivery_id, attempt)
    )`;
});
