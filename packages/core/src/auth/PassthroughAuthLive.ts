import * as Auth from "@distilled.cloud/slack/auth";
import * as Cache from "effect/Cache";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { ServerConfig } from "../config/ServerConfig.ts";
import { provideSlack } from "../slack/client.ts";
import { AppNotAllowed, InvalidSlackToken, PassthroughDisabled, SlackUnavailable } from "./error.ts";
import { PassthroughAuth } from "./PassthroughAuth.ts";
import type { PassthroughRequest } from "./PassthroughAuth.ts";
import { Principal } from "./principal.ts";

const utf8 = new TextEncoder();

export const makePassthroughAuth = Effect.fn("makePassthroughAuth")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const digest = yield* Digest.Digest;
  const { allowedApps, enabled } = config.passthrough;

  // `auth.test` once per token per few minutes; a refusal is remembered briefly so a bad token cannot hammer Slack.
  const identities = yield* Cache.makeWith(
    (token: Redacted.Redacted) =>
      Auth.testAuth({}).pipe(provideSlack({ token, apiUrl: config.server.slackApiUrl, http })),
    {
      capacity: 10_000,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(5) : Duration.seconds(30)),
    },
  );

  const authenticate = Effect.fn("PassthroughAuth.authenticate")(function* (request: PassthroughRequest) {
    if (!enabled) {
      return yield* new PassthroughDisabled({ message: "this server does not accept bring-your-own tokens" });
    }
    const tokenKey = yield* digest.digestHex(Digest.sha256, utf8.encode(Redacted.value(request.userToken)));

    const answer = yield* Cache.get(identities, request.userToken).pipe(
      Effect.catchTags({
        Unauthorized: () => Effect.fail(new InvalidSlackToken({ message: "Slack does not accept this token" })),
        Forbidden: () => Effect.fail(new InvalidSlackToken({ message: "Slack does not accept this token" })),
        SlackRateLimited: (cause) =>
          Effect.fail(new SlackUnavailable({ message: "Slack rate-limited auth.test", cause })),
        TooManyRequests: (cause) =>
          Effect.fail(new SlackUnavailable({ message: "Slack rate-limited auth.test", cause })),
        HttpClientError: (cause) => Effect.fail(new SlackUnavailable({ message: "Slack is unreachable", cause })),
        SlackParseError: (cause) =>
          Effect.fail(new SlackUnavailable({ message: "auth.test answered unexpectedly", cause })),
      }),
      Effect.catchIf(
        (cause) => cause._tag !== "InvalidSlackToken" && cause._tag !== "SlackUnavailable",
        (cause) => Effect.fail(new SlackUnavailable({ message: "auth.test failed", cause })),
      ),
    );

    if (answer.team_id === undefined || answer.user_id === undefined) {
      return yield* new SlackUnavailable({ message: "auth.test answered without team or user id" });
    }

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
