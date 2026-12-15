import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as SqlSchema from "effect/sql/SqlSchema";

import { StorageError } from "./error.ts";
import { InstallationStore } from "./InstallationStore.ts";
import type { Installation, OAuthState } from "./InstallationStore.ts";

const InstallationRow = Schema.Struct({
  appId: Schema.String,
  teamId: Schema.String,
  slackUserId: Schema.String,
  userId: Schema.String,
  enterpriseId: Schema.NullOr(Schema.String),
  scopes: Schema.String,
  sealedToken: Schema.String,
  sealedRefreshToken: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.Finite),
  updatedAt: Schema.Finite,
});
const StateRow = Schema.Struct({
  appId: Schema.String,
  continuation: Schema.NullOr(Schema.String),
  expiresAt: Schema.Finite,
});

const failing =
  (operation: string) =>
  <A, R>(effect: Effect.Effect<A, SqlError.SqlError | Schema.SchemaError, R>) =>
    effect.pipe(
      Effect.catchTags({
        SqlError: () => Effect.fail(new StorageError({ message: `storage failed: ${operation}`, operation })),
        SchemaError: () => Effect.fail(new StorageError({ message: `unreadable row: ${operation}`, operation })),
      }),
    );

export const makeInstallationStore = Effect.fn("makeInstallationStore")(function* () {
  const sql = yield* SqlClient.SqlClient;

  const latest = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: InstallationRow,
    execute: (userId) =>
      sql`SELECT app_id AS "appId", team_id AS "teamId", slack_user_id AS "slackUserId", user_id AS "userId",
            enterprise_id AS "enterpriseId", scopes, token AS "sealedToken", refresh_token AS "sealedRefreshToken",
            expires_at AS "expiresAt", updated_at AS "updatedAt"
          FROM slack_installation WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 1`,
  });
  const takeRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: StateRow,
    execute: (hash) =>
      sql`DELETE FROM slack_oauth_state WHERE state_hash = ${hash}
          RETURNING app_id AS "appId", continuation, expires_at AS "expiresAt"`,
  });

  const upsert = (installation: Installation) =>
    sql`INSERT INTO slack_installation (app_id, team_id, slack_user_id, user_id, enterprise_id, scopes, token,
          refresh_token, expires_at, updated_at)
        VALUES (${installation.appId}, ${installation.teamId}, ${installation.slackUserId}, ${installation.userId},
          ${installation.enterpriseId}, ${installation.scopes}, ${installation.sealedToken},
          ${installation.sealedRefreshToken}, ${installation.expiresAt}, ${installation.updatedAt})
        ON CONFLICT (app_id, team_id, slack_user_id) DO UPDATE SET
          user_id = excluded.user_id, enterprise_id = excluded.enterprise_id, scopes = excluded.scopes,
          token = excluded.token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at,
          updated_at = excluded.updated_at`.pipe(Effect.asVoid, failing("installation.upsert"));

  const latestForUser = (userId: string) => latest(userId).pipe(failing("installation.latest"));

  const putState = (stateHash: string, state: OAuthState, expiresAt: number) =>
    sql`INSERT INTO slack_oauth_state (state_hash, app_id, continuation, expires_at)
        VALUES (${stateHash}, ${state.appId}, ${state.continuation}, ${expiresAt})`.pipe(
      Effect.asVoid,
      failing("oauthState.put"),
    );

  const takeState = (stateHash: string, now: number) =>
    takeRow(stateHash).pipe(
      Effect.map(
        Option.flatMap((row) =>
          row.expiresAt > now ? Option.some({ appId: row.appId, continuation: row.continuation }) : Option.none(),
        ),
      ),
      failing("oauthState.take"),
    );

  return InstallationStore.of({ upsert, latestForUser, putState, takeState });
});

export const InstallationStoreLive = Layer.effect(InstallationStore, makeInstallationStore());
