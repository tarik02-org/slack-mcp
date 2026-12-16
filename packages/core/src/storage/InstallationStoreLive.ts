import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import { failing } from "./failing.ts";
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

  const upsert = Effect.fn("InstallationStore.upsert")(function* (installation: Installation) {
    yield* sql`INSERT INTO slack_installation (app_id, team_id, slack_user_id, user_id, enterprise_id, scopes, token,
          refresh_token, expires_at, updated_at)
        VALUES (${installation.appId}, ${installation.teamId}, ${installation.slackUserId}, ${installation.userId},
          ${installation.enterpriseId}, ${installation.scopes}, ${installation.sealedToken},
          ${installation.sealedRefreshToken}, ${installation.expiresAt}, ${installation.updatedAt})
        ON CONFLICT (app_id, team_id, slack_user_id) DO UPDATE SET
          user_id = excluded.user_id, enterprise_id = excluded.enterprise_id, scopes = excluded.scopes,
          token = excluded.token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at,
          updated_at = excluded.updated_at`;
  }, failing("installation.upsert"));

  const latestForUser = Effect.fn("InstallationStore.latestForUser")(function* (userId: string) {
    return yield* latest(userId);
  }, failing("installation.latest"));

  const putState = Effect.fn("InstallationStore.putState")(function* (
    stateHash: string,
    state: OAuthState,
    expiresAt: number,
  ) {
    yield* sql`INSERT INTO slack_oauth_state (state_hash, app_id, continuation, expires_at)
        VALUES (${stateHash}, ${state.appId}, ${state.continuation}, ${expiresAt})`;
  }, failing("oauthState.put"));

  const takeState = Effect.fn("InstallationStore.takeState")(function* (stateHash: string, now: number) {
    const row = yield* takeRow(stateHash);
    return Option.flatMap(row, (value) =>
      value.expiresAt > now ? Option.some({ appId: value.appId, continuation: value.continuation }) : Option.none(),
    );
  }, failing("oauthState.take"));

  return InstallationStore.of({ upsert, latestForUser, putState, takeState });
});

export const InstallationStoreLive = Layer.effect(InstallationStore, makeInstallationStore());
