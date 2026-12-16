import * as Credential from "@slack-mcp/slack/credential";
import type { SlackClient } from "@slack-mcp/slack/client";
import { SlackClientLive } from "@slack-mcp/slack/client-live";
import { retryRateLimited } from "@slack-mcp/slack/rate-limit";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

import type { Principal } from "../../auth/principal.ts";
import { UserTokens } from "../../auth/UserTokens.ts";
import { ServerConfig } from "../../config/ServerConfig.ts";
import { failWithLog, slackFailures, ToolFailure } from "./failure.ts";
import type { SlackCallError } from "./failure.ts";
import { SlackCalls } from "./SlackCalls.ts";

export const makeSlackCalls = Effect.fn("makeSlackCalls")(function* () {
  const config = yield* ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const tokens = yield* UserTokens;

  const userToken = Effect.fn("SlackCalls.userToken")(
    function* (principal: Principal) {
      return yield* tokens.forPrincipal(principal);
    },
    Effect.catchTag("UserTokenUnavailable", (error) => {
      const failure = new ToolFailure({ message: error.message, code: "not_signed_in" });
      // With a cause the token exists but storage or decryption failed: a server fault worth a log line.
      return error.cause === undefined ? Effect.fail(failure) : failWithLog(failure)(error);
    }),
  );

  const run = Effect.fn("SlackCalls.run")(function* <A>(
    principal: Principal,
    call: Effect.Effect<A, SlackCallError, SlackClient>,
  ) {
    const token = yield* userToken(principal);
    return yield* call.pipe(
      Effect.provide(
        SlackClientLive({
          credential: Credential.Credential.UserToken({ token }),
          apiUrl: config.server.slackApiUrl,
        }),
      ),
      Effect.provideService(HttpClient.HttpClient, http),
      // A short rate limit is waited out (the call did not run); a long one reaches the model with its wait.
      retryRateLimited({ times: 2, maxWait: Duration.seconds(5) }),
      slackFailures,
    );
  });

  return SlackCalls.of({ run, userToken });
});

export const SlackCallsLive = Layer.effect(SlackCalls, makeSlackCalls());
