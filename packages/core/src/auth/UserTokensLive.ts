import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as OauthV2 from "@slack-mcp/slack/web/oauth-v2";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../config/ServerConfig.ts";
import { SecretBox } from "../crypto/SecretBox.ts";
import { issueOutline } from "../schemaIssues.ts";
import type { Installation } from "../storage/InstallationStore.ts";
import { InstallationStore } from "../storage/InstallationStore.ts";
import type { Principal } from "./principal.ts";
import { UserTokens, UserTokenUnavailable } from "./UserTokens.ts";

/** Where an installation's token is sealed, so a sealed value copied to another row does not open. */
export const installationTokenContext = (appId: string, teamId: string, slackUserId: string) =>
  `installation:token:${appId}:${teamId}:${slackUserId}`;

/** A rotating token is refreshed this long before it expires (Slack issues them for 12 hours). */
const refreshAhead = Duration.minutes(5);

const contextOf = (installation: Installation) =>
  installationTokenContext(installation.appId, installation.teamId, installation.slackUserId);

const expiresSoon = (installation: Installation, now: number) =>
  installation.expiresAt !== null && installation.expiresAt - now < Duration.toMillis(refreshAhead);

export const makeUserTokens = Effect.fn("makeUserTokens")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const store = yield* InstallationStore;
  const box = yield* SecretBox;
  const unavailable = new UserTokenUnavailable({ message: "sign in with Slack again: no usable token is stored" });
  const unusable = (cause: unknown) => new UserTokenUnavailable({ message: unavailable.message, cause });

  /** One refresh at a time per installation: Slack's refresh tokens are single-use. */
  const locks = new Map<string, Semaphore.Semaphore>();
  const lockFor = (key: string) => {
    const existing = locks.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created = Semaphore.makeUnsafe(1);
    locks.set(key, created);
    return created;
  };

  const latest = (userId: string) =>
    store.latestForUser(userId).pipe(
      Effect.catchTag("StorageError", (cause) => Effect.fail(unusable(cause))),
      Effect.flatMap(Option.match({ onNone: () => Effect.fail(unavailable), onSome: Effect.succeed })),
    );

  const open = (installation: Installation) =>
    box.open(installation.sealedToken, contextOf(installation)).pipe(
      Effect.catchTags({
        SecretUnreadable: (cause) => Effect.fail(unusable(cause)),
        EncryptionUnavailable: (cause) => Effect.fail(unusable(cause)),
      }),
    );

  /** Trades the refresh token for a new token pair (`oauth.v2.access`, `grant_type=refresh_token`) and stores it. */
  const refresh = Effect.fn("UserTokens.refresh")(function* (installation: Installation) {
    const app = config.apps.find((candidate) => candidate.id === installation.appId);
    if (app === undefined || installation.sealedRefreshToken === null) {
      return yield* unavailable;
    }
    const context = contextOf(installation);
    const refreshToken = yield* box.open(installation.sealedRefreshToken, `${context}:refresh`).pipe(
      Effect.catchTags({
        SecretUnreadable: (cause) => Effect.fail(unusable(cause)),
        EncryptionUnavailable: (cause) => Effect.fail(unusable(cause)),
      }),
    );
    const answer = yield* OauthV2.access({
      client_id: app.clientId,
      client_secret: Redacted.value(app.clientSecret),
      grant_type: "refresh_token",
      refresh_token: Redacted.value(refreshToken),
    }).pipe(
      Effect.provide(
        SlackClientLive({
          credential: Credential.Credential.ClientSecret({ clientId: app.clientId, clientSecret: app.clientSecret }),
          apiUrl: config.server.slackApiUrl,
        }),
      ),
      Effect.provideService(HttpClient.HttpClient, http),
      // The answer carries tokens and a schema issue quotes it: keep where it failed, not the error.
      Effect.catchTag("SchemaError", (error) =>
        Effect.fail(unusable(`Slack's refresh answer did not decode: ${issueOutline(error).join("; ")}`)),
      ),
      Effect.mapError((error) => (error instanceof UserTokenUnavailable ? error : unusable(error))),
    );
    // A user token's refresh answers at the top level; older answers nest it under `authed_user`.
    const accessToken = answer.access_token ?? answer.authed_user?.access_token;
    const nextRefresh = answer.refresh_token ?? answer.authed_user?.refresh_token;
    const expiresIn = answer.expires_in ?? answer.authed_user?.expires_in;
    if (accessToken === undefined) {
      return yield* unusable("Slack's refresh answer carried no token");
    }
    const now = yield* Clock.currentTimeMillis;
    const token = Redacted.make(accessToken);
    yield* store
      .upsert({
        ...installation,
        sealedToken: yield* box.seal(token, context).pipe(Effect.mapError(unusable)),
        sealedRefreshToken:
          nextRefresh === undefined
            ? installation.sealedRefreshToken
            : yield* box.seal(Redacted.make(nextRefresh), `${context}:refresh`).pipe(Effect.mapError(unusable)),
        expiresAt: expiresIn === undefined ? null : now + expiresIn * 1000,
        updatedAt: now,
      })
      .pipe(Effect.mapError(unusable));
    yield* Effect.logInfo("Slack token refreshed").pipe(
      Effect.annotateLogs({ app: installation.appId, team: installation.teamId, user: installation.slackUserId }),
    );
    return token;
  });

  const forPrincipal = Effect.fn("UserTokens.forPrincipal")(function* (principal: Principal) {
    if (principal._tag === "Passthrough") {
      return principal.userToken;
    }
    const installation = yield* latest(principal.userId);
    if (!expiresSoon(installation, yield* Clock.currentTimeMillis)) {
      return yield* open(installation);
    }
    return yield* lockFor(principal.userId).withPermit(
      Effect.gen(function* () {
        // Another request may have refreshed it while this one waited.
        const current = yield* latest(principal.userId);
        const now = yield* Clock.currentTimeMillis;
        if (!expiresSoon(current, now)) {
          return yield* open(current);
        }
        return yield* refresh(current).pipe(
          Effect.catchTag("UserTokenUnavailable", (error) =>
            Effect.gen(function* () {
              // Another process (a second replica, a Workers isolate) may have used the refresh token first.
              const reread = yield* latest(principal.userId);
              if (reread.updatedAt !== current.updatedAt && !expiresSoon(reread, yield* Clock.currentTimeMillis)) {
                return yield* open(reread);
              }
              // Not expired yet: keep working with the current token and try again on the next call.
              if (current.expiresAt !== null && current.expiresAt > now) {
                yield* Effect.logWarning(
                  "Slack token refresh failed; the current token still works",
                  Cause.fail(error),
                );
                return yield* open(current);
              }
              return yield* error;
            }),
          ),
        );
      }),
    );
  });

  return UserTokens.of({ forPrincipal });
});

export const UserTokensLive = Layer.effect(UserTokens, makeUserTokens());
