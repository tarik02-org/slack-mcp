import * as Credential from "@slack-mcp/slack/credential";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import * as Auth from "@slack-mcp/slack/web/auth";
import * as Cache from "effect/Cache";
import * as Digest from "effect/crypto/Digest";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as RateLimiter from "effect/persistence/RateLimiter";
import * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import { AppNotAllowed, InvalidSlackToken, PassthroughDisabled, SlackUnavailable, TooManyRequests } from "./error.ts";
import { PassthroughAuth } from "./PassthroughAuth.ts";
import type { PassthroughRequest } from "./PassthroughAuth.ts";
import { Principal } from "./principal.ts";

const utf8 = new TextEncoder();

export const makePassthroughAuth = Effect.fn("makePassthroughAuth")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const limiter = yield* RateLimiter.RateLimiter;
  const { allowedApps, enabled, limits } = config.passthrough;

  // `auth.test` once per token per few minutes; a refusal is remembered briefly so a bad token cannot hammer Slack.
  const identities = yield* Cache.makeWith(
    (token: Redacted.Redacted) =>
      Auth.test().pipe(
        Effect.provide(
          SlackClientLive({
            credential: Credential.Credential.UserToken({ token }),
            apiUrl: config.server.slackApiUrl,
          }),
        ),
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    {
      capacity: 10_000,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(5) : Duration.seconds(30)),
    },
  );

  const consume = (key: string) =>
    limiter
      .consume({ key, limit: limits.requestsPerSecond, window: Duration.seconds(1), algorithm: "token-bucket" })
      .pipe(
        Effect.catchTag("RateLimiterError", (error) =>
          error.reason._tag === "RateLimitExceeded"
            ? Effect.fail(
                new TooManyRequests({
                  message: "too many requests",
                  retryAfterMillis: Duration.toMillis(error.reason.retryAfter),
                }),
              )
            : // A limiter that cannot answer lets the request through (fail open), and says so.
              Effect.logWarning("rate limiter unavailable; request allowed", Cause.fail(error)),
        ),
      );

  const authenticate = Effect.fn("PassthroughAuth.authenticate")(function* (request: PassthroughRequest) {
    if (!enabled) {
      return yield* new PassthroughDisabled({ message: "this server does not accept bring-your-own tokens" });
    }
    const tokenKey = yield* digest.digestHex(Digest.sha256, utf8.encode(Redacted.value(request.userToken)));
    yield* consume(`passthrough:token:${tokenKey}`);
    if (request.clientAddress !== undefined) {
      yield* consume(`passthrough:ip:${request.clientAddress}`);
    }

    const answer = yield* Cache.get(identities, request.userToken).pipe(
      Effect.catchTags({
        SlackUnauthorized: () => Effect.fail(new InvalidSlackToken({ message: "Slack does not accept this token" })),
        SlackForbidden: () => Effect.fail(new InvalidSlackToken({ message: "Slack does not accept this token" })),
        SlackNotFound: (cause) => Effect.fail(new SlackUnavailable({ message: "auth.test failed", cause })),
        SlackInvalidRequest: (cause) => Effect.fail(new SlackUnavailable({ message: "auth.test failed", cause })),
        SlackRateLimited: (cause) =>
          Effect.fail(new SlackUnavailable({ message: "Slack rate-limited auth.test", cause })),
        SlackServerError: (cause) => Effect.fail(new SlackUnavailable({ message: "Slack failed auth.test", cause })),
        SlackRefused: (cause) => Effect.fail(new SlackUnavailable({ message: "auth.test failed", cause })),
        SlackUnexpectedStatus: (cause) => Effect.fail(new SlackUnavailable({ message: "auth.test failed", cause })),
        HttpClientError: (cause) => Effect.fail(new SlackUnavailable({ message: "Slack is unreachable", cause })),
        SchemaError: (cause) =>
          Effect.fail(new SlackUnavailable({ message: "auth.test answered unexpectedly", cause })),
      }),
    );

    // Slack sends `app_id` with `auth.test` for app tokens; without it an allow-list cannot pass.
    if (allowedApps.length > 0 && (answer.app_id === undefined || !allowedApps.includes(answer.app_id))) {
      return yield* new AppNotAllowed({ message: "this server accepts tokens of specific Slack apps only" });
    }

    return Principal.Passthrough({
      identity: {
        teamId: answer.team_id,
        userId: answer.user_id,
        enterpriseId: answer.enterprise_id,
        appId: answer.app_id,
        appName: answer.app_name,
      },
      userToken: request.userToken,
      appToken: request.appToken,
      tokenKey,
    });
  });

  return PassthroughAuth.of({ authenticate });
});

export const PassthroughAuthLive = Layer.effect(PassthroughAuth, makePassthroughAuth());
